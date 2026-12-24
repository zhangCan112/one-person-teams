// staged-goals 服务端队列驱动：队列的一切推进都从这里走。
//
// 它负责按会话串行、读队列、调用 machine.ts 做转换、落盘、把阶段的目标交给官方 `/goal`、处理拒绝、
// 规划（含重试一次与迟到结果作废）、启动清理，以及在落盘后通知界面。机器变化本身仍是 machine.ts 的纯函数；
// 这里只负责把它们接成一条完整的动作链。index.ts 只把插件 SDK 接到这个接口上。
//
// 隔离：规划走注入的 generate 端口（index.ts 适配成 `session.generate`，瞬时请求，不写回会话记录），
// 阶段清单只存在插件存储里；主会话每次只拿到当前那一个阶段的目标。

import type { GoalState } from "./official"
import {
  applyPending,
  confirm,
  halt,
  onGoalChanged,
  planFailed,
  planSucceeded,
  resume,
  skip,
  stop,
  sweep,
} from "./machine"
import { planPrompt, readPlan } from "./planner"
import * as store from "./store"
import {
  MAX_OVERALL,
  createQueue,
  currentStage,
  readObjective,
  type ActionErrorCode,
  type ActionResult,
  type Queue,
} from "./stages"
import {
  DRAFT_PROMPT,
  briefMessage,
  createTransferDraft,
  createTransferQueue,
  readDispatchTarget,
  sessionTitleFor,
  validateDispatchTarget,
  type DraftActionResult,
  type DraftInput,
  type DraftOptions,
  type ModelRef,
  type Snapshot,
  type TransferDraft,
} from "./transfer"

export type Changed = {
  readonly sessionID: string
  readonly queue: Queue | null
  readonly draft: TransferDraft | null
}

export type QueueDriverPorts = {
  /** 这个插件实例所属的工作目录，规划默认放在这里，启动清理也只处理这个目录的队列。 */
  readonly directory: string
  readonly io: store.QueueIO
  readonly session: {
    readonly get: (sessionID: string) => Promise<{ readonly parentID?: string | null }>
    /** 侧通道：让模型带着会话上下文回答，回答不进会话记录。 */
    readonly generate: (sessionID: string, prompt: string) => Promise<string>
    /** 官方的 `/goal`：`text` 是目标文字，或者 pause / resume / clear。 */
    readonly command: (sessionID: string, text: string) => Promise<unknown>
    /** 往会话里放一条模型可见的输入；是否立即开始由 resume 决定。 */
    readonly synthetic: (input: {
      readonly sessionID: string
      readonly text: string
      readonly metadata?: Readonly<Record<string, string>>
      readonly resume?: boolean
    }) => Promise<unknown>
    /** 为跨会话交接创建新的执行会话。 */
    readonly create: (input: {
      readonly title: string
      readonly agent: string
      readonly model: ModelRef
      readonly directory: string
    }) => Promise<{ readonly id: string }>
    /** 派发失败时清掉刚创建的执行会话。 */
    readonly remove: (sessionID: string) => Promise<unknown>
  }
  /** 官方 goal 插件里这个会话的当前目标；形状对不上时返回 "unknown"。 */
  readonly goal: (sessionID: string) => Promise<GoalState | null | "unknown">
  /** 当前目录可用的目标模式与模型清单。 */
  readonly options: () => Promise<DraftOptions>
  /** 队列或草稿落盘、删除后通知界面。 */
  readonly notify: (event: Changed) => Promise<void> | void
  /** 后台失败不向调用方抛出，只在这里记录（插件入口接到 console.error）。 */
  readonly log: (where: string, detail: string) => void
}

export interface QueueDriver {
  get(input: unknown): Promise<Snapshot>
  plan(input: unknown): Promise<ActionResult>
  update(input: unknown): Promise<ActionResult>
  skip(input: unknown): Promise<ActionResult>
  stop(input: unknown): Promise<ActionResult>
  resume(input: unknown): Promise<ActionResult>
  confirm(input: unknown): Promise<ActionResult>
  retry(input: unknown): Promise<ActionResult>
  discard(input: unknown): Promise<ActionResult>
  requestDraft(input: unknown): Promise<DraftActionResult>
  saveDraft(input: DraftInput & { readonly sessionID: string }): Promise<DraftActionResult>
  draftOptions(): Promise<DraftOptions>
  dispatch(input: unknown): Promise<DraftActionResult>
  follow(sessionID: string, goal: GoalState | null): Promise<void>
  housekeep(): Promise<void>
  forgetSession(sessionID: string): Promise<void>
}

const NO_QUEUE: ActionResult = { ok: false, code: "no-queue" }

const INVALID_SESSION: ActionResult = { ok: false, code: "invalid", detail: "sessionID is required" }

const INVALID_DRAFT_SESSION: DraftActionResult = { ok: false, code: "invalid", detail: "sessionID is required" }

/** 过一遍 JSON：去掉值为 undefined 的可选字段。发给界面的都是这个形状。 */
const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value))

const describe = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).slice(0, 300) || "unknown error"

const newPlanID = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`

/** `value[name]`，仅当 `value` 是对象。 */
const field = (value: unknown, name: string): unknown =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>)[name] : undefined

const text = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined)

/** 同一个目录的两种写法（盘符大小写、斜杠方向）算相等。 */
const sameDirectory = (a: string, b: string) =>
  a.replaceAll("\\", "/").toLowerCase() === b.replaceAll("\\", "/").toLowerCase()

export function createQueueDriver(ports: QueueDriverPorts): QueueDriver {
  const { io, directory, session, log } = ports

  /** 每个会话一条链：对它队列的读-改-写和交给 `/goal` 依次进行，迟到的官方事件不会插在中间。 */
  const chains = new Map<string, Promise<void>>()

  const serial = <T>(sessionID: string, work: () => Promise<T>): Promise<T> => {
    const run = (chains.get(sessionID) ?? Promise.resolve()).then(work, work)

    chains.set(
      sessionID,
      run.then(
        () => undefined,
        () => undefined,
      ),
    )
    return run
  }

  const publish = async (event: Changed) => {
    try {
      await ports.notify(event)
    } catch (error) {
      log("could not notify the window", describe(error))
    }
  }

  const publishSnapshot = async (sessionID: string, queue: Queue | null, draft: TransferDraft | null) => {
    await publish({ sessionID, queue: queue ? plain(queue) : null, draft: draft ? plain(draft) : null })
  }

  const commit = async (queue: Queue) => {
    await store.save(io, queue)
    const draft = (await store.loadDraft(io, queue.sessionID)) ?? null
    await publishSnapshot(queue.sessionID, queue, draft)
  }

  const commitDraft = async (draft: TransferDraft) => {
    await store.saveDraft(io, draft)
    const queue = (await store.load(io, draft.sessionID)) ?? null
    await publishSnapshot(draft.sessionID, queue, draft)
  }

  /** 官方 goal 插件里这个会话的当前目标；读不到就抛。 */
  const goalOf = async (sessionID: string): Promise<GoalState | null> => {
    const goal = await ports.goal(sessionID)

    if (goal === "unknown") throw new Error("the goal plugin answered with an unexpected shape")
    return goal
  }

  /** 起草、保存草稿或派发前会话要能承接跨会话计划：顶层会话，没有未完成目标，也没有旧队列。 */
  const draftAllowed = async (
    sessionID: string,
  ): Promise<{ readonly ok: true } | { readonly ok: false; readonly code: ActionErrorCode; readonly detail?: string }> => {
    const info = await session.get(sessionID)

    if (info.parentID) return { ok: false, code: "subagent" }

    const goal = await goalOf(sessionID)

    if (goal && goal.status !== "complete") return { ok: false, code: "goal-active", detail: goal.objective }

    const existing = await store.load(io, sessionID)

    if (existing)
      return {
        ok: false,
        code: "queue-active",
        detail: "this session already has a staged-goal queue; clear it before drafting a cross-session plan",
      }

    return { ok: true }
  }

  const clearGoal = (sessionID: string) =>
    session.command(sessionID, "clear").catch((error) => log("clearing the goal", describe(error)))

  /**
   * 队列里已经把一个阶段记成当前的；这里把它的目标交给官方。没收下就把队列停下。
   * 在会话的链上调用：先落盘再交目标，官方随后的 `changed` 才找得到这个阶段。
   */
  const handOver = async (queue: Queue, objective: string): Promise<void> => {
    let refused: string | undefined

    try {
      await session.command(queue.sessionID, objective)
    } catch (error) {
      refused = describe(error)
    }

    if (refused === undefined) return

    const latest = await store.load(io, queue.sessionID)
    const stage = latest && currentStage(latest)

    if (latest?.status === "running" && stage?.objective === objective)
      await commit(halt(latest, { code: "goal-refused", detail: refused }, Date.now()))
  }

  /** 在会话的链上跑一个动作；抛出的错误变成给界面的回答，不进会话。 */
  const act = (sessionID: string, work: () => Promise<ActionResult>): Promise<ActionResult> =>
    serial(sessionID, work).catch((error: unknown): ActionResult => ({
      ok: false,
      code: "internal",
      detail: describe(error),
    }))

  /** RPC 的入参按不可信数据收窄。 */
  const sessionOf = (input: unknown): string | undefined => {
    const value = field(input, "sessionID")
    return typeof value === "string" && value !== "" ? value : undefined
  }

  /** 作用于已有队列的动作：读出队列再交给 `work`；没有队列就回答 no-queue。 */
  const withQueue = (
    input: unknown,
    work: (queue: Queue, now: number) => Promise<ActionResult>,
  ): Promise<ActionResult> => {
    const sessionID = sessionOf(input)

    if (!sessionID) return Promise.resolve(INVALID_SESSION)

    return act(sessionID, async () => {
      const queue = await store.load(io, sessionID)
      return queue ? work(queue, Date.now()) : NO_QUEUE
    })
  }

  /**
   * 规划器跑完把结果记进队列。规划期间用户可能放弃了或者重新规划了：`planID` 对不上、或者队列已经不在
   * 规划中，这份结果就作废。
   */
  const runPlanner = async (queue: Queue) => {
    const sessionID = queue.sessionID
    let outcome: { readonly objectives: readonly string[] } | { readonly problem: string }

    try {
      const first = readPlan(await session.generate(sessionID, planPrompt(queue.objective, false)))

      if ("objectives" in first) outcome = first
      else {
        const second = readPlan(await session.generate(sessionID, planPrompt(queue.objective, true)))

        outcome = "problem" in second ? { problem: `${first.problem}; on retry: ${second.problem}` } : second
      }
    } catch (error) {
      outcome = { problem: describe(error) }
    }

    await serial(sessionID, async () => {
      const current = await store.load(io, sessionID)

      if (!current || current.planID !== queue.planID || current.status !== "planning") return

      if ("problem" in outcome) {
        await commit(planFailed(current, { code: "planning-failed", detail: outcome.problem }, Date.now()))
        return
      }

      const done = planSucceeded(current, outcome.objectives, Date.now())

      await commit(done.queue)
      if (done.objective) await handOver(done.queue, done.objective)
    }).catch((error) => log("planning", describe(error)))
  }

  /** 把总目标交给侧通道拆分，然后从第一个阶段开始。规划在后台跑，这里立刻返回。 */
  const plan = (input: unknown): Promise<ActionResult> => {
    const sessionID = sessionOf(input) ?? ""
    const objective = readObjective(field(input, "objective"), MAX_OVERALL)

    if (!sessionID) return Promise.resolve(INVALID_SESSION)
    if (!objective)
      return Promise.resolve<ActionResult>({
        ok: false,
        code: "invalid",
        detail: `the objective is empty or longer than ${MAX_OVERALL} characters`,
      })

    const requestedDirectory = text(field(input, "directory"))

    return act(sessionID, async () => {
      const info = await session.get(sessionID)

      // 子会话带不了阶段目标：和 goal-tool 的 create_goal 一样，目标会让会话一轮轮自己续行。
      if (info.parentID) return { ok: false, code: "subagent" }

      const goal = await goalOf(sessionID)

      if (goal && goal.status !== "complete") return { ok: false, code: "goal-active", detail: goal.objective }

      const existing = await store.load(io, sessionID)

      if (existing && (existing.status === "planning" || existing.status === "running"))
        return { ok: false, code: "queue-active" }

      const queue = createQueue({
        sessionID,
        directory: requestedDirectory ?? directory,
        objective,
        planID: newPlanID(),
        now: Date.now(),
      })

      await commit(queue)
      void runPlanner(queue)
      return { ok: true, queue: plain(queue) }
    })
  }

  /** 官方目标变了：队列跟着走——记账、接下一个阶段，或者停下。 */
  const follow = (sessionID: string, goal: GoalState | null): Promise<void> =>
    serial(sessionID, async () => {
      const queue = await store.load(io, sessionID)

      if (!queue) return

      const decision = onGoalChanged(queue, goal, Date.now())

      if (decision.type === "ignore") return

      await commit(decision.queue)
      if (decision.type === "advance" && decision.objective) await handOver(decision.queue, decision.objective)
    }).catch((error) => log("following the goal", describe(error)))

  const update = (input: unknown) =>
    withQueue(input, async (queue, now) => {
      const next = applyPending(queue, field(input, "pending"), now)

      if ("code" in next) return { ok: false, code: next.code, detail: next.detail }

      await commit(next)
      return { ok: true, queue: plain(next) }
    })

  const skipStage = (input: unknown) =>
    withQueue(input, async (queue, now) => {
      const next = skip(queue, now)

      if ("code" in next) return { ok: false, code: next.code }

      await commit(next.queue)
      if (next.objective) await handOver(next.queue, next.objective)
      else if (next.clear) await clearGoal(queue.sessionID)

      return { ok: true, queue: plain(next.queue) }
    })

  const stopQueue = (input: unknown) =>
    withQueue(input, async (queue, now) => {
      const next = stop(queue, now)

      if (next !== queue) await commit(next)
      return { ok: true, queue: plain(next) }
    })

  const resumeQueue = (input: unknown) =>
    withQueue(input, async (queue, now) => {
      const next = resume(queue, await goalOf(queue.sessionID), now)

      if ("code" in next) return { ok: false, code: next.code }

      await commit(next.queue)
      if (next.objective) await handOver(next.queue, next.objective)
      return { ok: true, queue: plain(next.queue) }
    })

  const confirmStage = (input: unknown) =>
    withQueue(input, async (queue, now) => {
      const next = confirm(queue, now)

      if ("code" in next) return { ok: false, code: next.code }

      await commit(next.queue)
      if (next.objective) await handOver(next.queue, next.objective)
      return { ok: true, queue: plain(next.queue) }
    })

  const retryPlan = (input: unknown) =>
    withQueue(input, async (queue) => {
      if (queue.status !== "failed")
        return { ok: false, code: "invalid", detail: "only a queue whose planning failed can be planned again" }

      const goal = await goalOf(queue.sessionID)

      if (goal && goal.status !== "complete") return { ok: false, code: "goal-active", detail: goal.objective }

      const next: Queue = {
        ...queue,
        status: "planning",
        stages: [],
        error: undefined,
        planID: newPlanID(),
        updatedAt: Date.now(),
      }

      await commit(next)
      void runPlanner(next)
      return { ok: true, queue: plain(next) }
    })

  const discardQueue = (input: unknown) =>
    withQueue(input, async (queue) => {
      const stage = currentStage(queue)
      // 当前阶段还是会话的目标：一并清除。先清目标再删队列，两者在同一条链上，随后的 `changed` 找到的已是空。
      const goal = stage?.goalID ? await goalOf(queue.sessionID) : null

      if (goal && goal.id === stage?.goalID && goal.status !== "complete") await clearGoal(queue.sessionID)

      await store.remove(io, queue.sessionID)
      const draft = (await store.loadDraft(io, queue.sessionID)) ?? null
      await publishSnapshot(queue.sessionID, null, draft)
      return { ok: true, queue: null }
    })

  const requestDraft = (input: unknown): Promise<DraftActionResult> => {
    const sessionID = sessionOf(input)

    if (!sessionID) return Promise.resolve(INVALID_DRAFT_SESSION)

    return serial(sessionID, async (): Promise<DraftActionResult> => {
      const allowed = await draftAllowed(sessionID)

      if (!allowed.ok) return allowed

      await session.synthetic({
        sessionID,
        text: DRAFT_PROMPT,
        metadata: { source: "staged-goals", kind: "draft-request" },
      })
      const draft = (await store.loadDraft(io, sessionID)) ?? null
      return { ok: true, draft: draft ? plain(draft) : null }
    }).catch((error) => ({ ok: false, code: "internal", detail: describe(error) }))
  }

  const saveDraft = (input: DraftInput & { readonly sessionID: string }): Promise<DraftActionResult> => {
    const sessionID = input.sessionID

    if (!sessionID) return Promise.resolve(INVALID_DRAFT_SESSION)

    return serial(sessionID, async (): Promise<DraftActionResult> => {
      const allowed = await draftAllowed(sessionID)

      if (!allowed.ok) return allowed

      const draft = createTransferDraft({
        sessionID,
        directory,
        objective: input.objective,
        brief: input.brief,
        stages: input.stages,
        confirmAfterOpening: input.confirmAfterOpening,
        now: Date.now(),
      })

      await commitDraft(draft)
      return { ok: true, draft: plain(draft) }
    }).catch((error) => ({ ok: false, code: "internal", detail: describe(error) }))
  }

  const draftOptions = (): Promise<DraftOptions> => ports.options()

  const rollbackTarget = async (sessionID: string, queue: Queue | undefined) => {
    if (queue) {
      await clearGoal(sessionID)
      await store.remove(io, sessionID).catch((error) => log("rolling back the target queue", describe(error)))
    }

    await session.remove(sessionID).catch((error) => log("rolling back the target session", describe(error)))
  }

  const dispatch = (input: unknown): Promise<DraftActionResult> => {
    const sessionID = sessionOf(input)

    if (!sessionID) return Promise.resolve(INVALID_DRAFT_SESSION)

    const target = readDispatchTarget(input)

    if ("problem" in target) return Promise.resolve({ ok: false, code: "invalid", detail: target.problem })

    return serial(sessionID, async (): Promise<DraftActionResult> => {
      const draft = await store.loadDraft(io, sessionID)

      if (!draft) return { ok: false, code: "no-draft" }
      if (draft.dispatched) return { ok: false, code: "already-dispatched", detail: draft.dispatched.sessionID }

      const options = await ports.options()
      const problem = validateDispatchTarget(options, target)

      if (problem) return { ok: false, code: "invalid", detail: problem }

      const now = Date.now()
      let created: { readonly id: string }

      try {
        created = await session.create({
          title: sessionTitleFor(draft.objective),
          agent: target.agent,
          model: target.model,
          directory: draft.directory,
        })
      } catch (error) {
        return { ok: false, code: "internal", detail: `could not create the new session: ${describe(error)}` }
      }

      const newSessionID = created.id
      let queue: Queue | undefined

      try {
        if (!newSessionID) throw new Error("the new session has no id")

        queue = createTransferQueue({
          sessionID: newSessionID,
          directory: draft.directory,
          objective: draft.objective,
          stages: draft.stages,
          confirmAfterOpening: draft.confirmAfterOpening,
          planID: newPlanID(),
          now,
        })

        await store.save(io, queue)
        await session.synthetic({
          sessionID: newSessionID,
          text: briefMessage(draft.brief),
          metadata: { source: "staged-goals", kind: "brief" },
          resume: false,
        })

        const first = currentStage(queue)

        if (!first) throw new Error("the plan has no stage to start")

        await session.command(newSessionID, first.objective)
      } catch (error) {
        await rollbackTarget(newSessionID, queue)
        return { ok: false, code: "internal", detail: describe(error) }
      }

      const dispatched: TransferDraft = {
        ...draft,
        dispatched: { sessionID: newSessionID, at: now },
        updatedAt: now,
      }

      await store.saveDraft(io, dispatched)
      await publishSnapshot(sessionID, (await store.load(io, sessionID)) ?? null, dispatched)
      return { ok: true, draft: plain(dispatched), targetSessionID: newSessionID }
    }).catch((error) => ({ ok: false, code: "internal", detail: describe(error) }))
  }

  const get = async (input: unknown): Promise<Snapshot> => {
    const sessionID = sessionOf(input)

    if (!sessionID) return { queue: null, draft: null }

    const [queue, draft] = await Promise.all([store.load(io, sessionID), store.loadDraft(io, sessionID)])

    return { queue: queue ? plain(queue) : null, draft: draft ? plain(draft) : null }
  }

  // 启动时过一遍存储：这个目录里停在规划中的队列，规划器已经随上一个实例没了；结束很久的队列忘掉。
  const housekeep = async (): Promise<void> => {
    try {
      for (const queue of await store.list(io)) {
        if (!sameDirectory(queue.directory, directory)) continue

        const next = sweep(queue, Date.now(), true)

        if (next === undefined) continue
        if (next === null) await store.remove(io, queue.sessionID)
        else await store.save(io, next)
      }
    } catch (error) {
      log("housekeeping", describe(error))
    }
  }

  /** 会话被删除：清掉它的阶段队列与交接计划草稿；有东西被删才通知界面。 */
  const forgetSession = (sessionID: string): Promise<void> =>
    serial(sessionID, async () => {
      let had = false

      try {
        had = Boolean(await store.load(io, sessionID))
      } catch {
        // 读失败时仍然尝试删键
      }

      if (!had) {
        try {
          had = Boolean(await store.loadDraft(io, sessionID))
        } catch {
          // 同上
        }
      }

      await store.remove(io, sessionID)
      await store.removeDraft(io, sessionID)
      if (had) await publishSnapshot(sessionID, null, null)
    }).catch((error) => log("forgetting the session", describe(error)))

  return {
    get,
    plan,
    update,
    skip: skipStage,
    stop: stopQueue,
    resume: resumeQueue,
    confirm: confirmStage,
    retry: retryPlan,
    discard: discardQueue,
    requestDraft,
    saveDraft,
    draftOptions,
    dispatch,
    follow,
    housekeep,
    forgetSession,
  }
}
