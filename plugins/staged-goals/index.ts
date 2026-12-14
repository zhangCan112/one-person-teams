// staged-goals 插件 · server 部件 —— 阶段目标的队列：规划、落盘、把每个阶段依次交给官方 `/goal`、评审确认后
// 自动接下一个，并通过 RPC 让界面读写。
//
// 一个会话至多一个队列（`queue/<会话 id>`）。每个阶段都是一条独立的官方目标：独立的评审、独立的 50 轮上限；
// 续行、停滞检测、暂停/继续/清除都是官方 goal 插件的事，本插件只在目标变化时决定队列怎么走（machine.ts）。
//
// 隔离：规划走 `session.generate`（瞬时请求，不写回会话记录），阶段清单只存在这里；主会话每次只拿到当前
// 那一个阶段的目标（`/goal <目标>` 在会话记录里是一条消息），看不到后面的阶段。`/stages` 命令自己的文字也
// 不进会话记录（实测，见 docs/staged-goals.md）。
//
// 实例：托管服务按工作目录（location）各建一套实例，共用 storage。实测（2026-12-14，官方 2.5.1）：官方目标的
// `changed` 事件经 RPC 只送到会话所属目录的那一个实例，公开事件流才送给全部实例。所以这里用 RPC 订阅；
// 界面调 RPC 时带上会话的目录，落在同一个实例上。
import { Plugin } from "@opencode/plugin"
import { readGoal, type GoalState } from "./src/official"
import { applyPending, halt, onGoalChanged, planFailed, planSucceeded, resume, skip, stop, sweep } from "./src/machine"
import { planPrompt, readPlan } from "./src/planner"
import { OfficialGoal, Stages } from "./src/rpc"
import * as store from "./src/store"
import {
  MAX_OVERALL,
  createQueue,
  currentStage,
  readObjective,
  type ActionResult,
  type Queue,
} from "./src/stages"

type Json = Parameters<Plugin.Context["storage"]["set"]>[1]

type Changed = { readonly sessionID: string; readonly queue: Queue | null }

/** 过一遍 JSON：去掉值为 undefined 的可选字段。存进存储、发给界面的都是这个形状。 */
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

const NO_QUEUE: ActionResult = { ok: false, code: "no-queue" }

const INVALID_SESSION: ActionResult = { ok: false, code: "invalid", detail: "sessionID is required" }

export default Plugin.define({
  id: "staged-goals",
  async setup(ctx) {
    const directory = ctx.location.directory
    const log = (where: string, error: unknown) => console.error(`[staged-goals] ${where}: ${describe(error)}`)

    const io: store.QueueIO = {
      get: (key) => ctx.storage.get(key),
      set: (key, value) => ctx.storage.set(key, plain(value) as Json),
      remove: (key) => ctx.storage.remove(key),
      scan: (query) => ctx.storage.scan(query),
    }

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

    /** 队列落盘后通知界面。登记 RPC 之后才有了发送的入口。 */
    let notify = async (_event: Changed): Promise<void> => {}

    const publish = async (event: Changed) => {
      try {
        await notify(event)
      } catch (error) {
        log("could not notify the window", error)
      }
    }

    const commit = async (queue: Queue) => {
      await store.save(io, queue)
      await publish({ sessionID: queue.sessionID, queue: plain(queue) })
    }

    /** 官方 goal 插件里这个会话的当前目标；读不到就抛。 */
    const goalOf = async (sessionID: string): Promise<GoalState | null> => {
      const goal = readGoal(await ctx.rpc(OfficialGoal).get({ sessionID }))

      if (goal === "unknown") throw new Error("the goal plugin answered with an unexpected shape")
      return goal
    }

    /** 官方的 `/goal`：`text` 是目标文字，或者 pause / resume / clear。 */
    const command = (sessionID: string, text: string) => ctx.session.command({ sessionID, name: "goal", text })

    /** 侧通道：让模型带着会话的上下文回答，回答不进会话记录。 */
    const ask = async (sessionID: string, prompt: string): Promise<string> =>
      String((await ctx.session.generate({ sessionID, prompt })).text)

    /**
     * 队列里已经把一个阶段记成当前的；这里把它的目标交给官方。没收下就把队列停下。
     * 在会话的链上调用：先落盘再交目标，官方随后的 `changed` 才找得到这个阶段。
     */
    const handOver = async (queue: Queue, objective: string): Promise<void> => {
      let refused: string | undefined

      try {
        await command(queue.sessionID, objective)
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
      serial(sessionID, work).catch((error: unknown): ActionResult => ({ ok: false, code: "internal", detail: describe(error) }))

    /** RPC 的入参按不可信数据收窄。 */
    const sessionOf = (input: unknown): string | undefined => {
      const value = field(input, "sessionID")
      return typeof value === "string" && value !== "" ? value : undefined
    }

    /** 作用于已有队列的动作：读出队列再交给 `work`；没有队列就回答 no-queue。 */
    const withQueue = (input: unknown, work: (queue: Queue, now: number) => Promise<ActionResult>): Promise<ActionResult> => {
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
        const first = readPlan(await ask(sessionID, planPrompt(queue.objective, false)))

        if ("objectives" in first) outcome = first
        else {
          const second = readPlan(await ask(sessionID, planPrompt(queue.objective, true)))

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
      }).catch((error) => log("planning", error))
    }

    /** 把总目标交给侧通道拆分，然后从第一个阶段开始。规划在后台跑，这里立刻返回。 */
    const plan = (input: { sessionID: string; directory?: string; objective: unknown }): Promise<ActionResult> => {
      const sessionID = input.sessionID
      const objective = readObjective(input.objective, MAX_OVERALL)

      if (!sessionID) return Promise.resolve(INVALID_SESSION)
      if (!objective)
        return Promise.resolve<ActionResult>({
          ok: false,
          code: "invalid",
          detail: `the objective is empty or longer than ${MAX_OVERALL} characters`,
        })

      return act(sessionID, async () => {
        const session = await ctx.session.get({ sessionID })

        // 子会话带不了阶段目标：和 goal-tool 的 create_goal 一样，目标会让会话一轮轮自己续行。
        if (session.parentID) return { ok: false, code: "subagent" }

        const goal = await goalOf(sessionID)

        if (goal && goal.status !== "complete") return { ok: false, code: "goal-active", detail: goal.objective }

        const existing = await store.load(io, sessionID)

        if (existing && (existing.status === "planning" || existing.status === "running"))
          return { ok: false, code: "queue-active" }

        const queue = createQueue({
          sessionID,
          directory: input.directory ?? directory,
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
    const follow = (sessionID: string, goal: GoalState | null) =>
      serial(sessionID, async () => {
        const queue = await store.load(io, sessionID)

        if (!queue) return

        const decision = onGoalChanged(queue, goal, Date.now())

        if (decision.type === "ignore") return

        await commit(decision.queue)
        if (decision.type === "advance" && decision.objective) await handOver(decision.queue, decision.objective)
      })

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
        else if (next.clear) await command(queue.sessionID, "clear").catch((error) => log("clearing the goal", error))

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

        if (goal && goal.id === stage?.goalID && goal.status !== "complete")
          await command(queue.sessionID, "clear").catch((error) => log("clearing the goal", error))

        await store.remove(io, queue.sessionID)
        await publish({ sessionID: queue.sessionID, queue: null })
        return { ok: true, queue: null }
      })

    const registration = await ctx.rpc.register(Stages, {
      get: async (input) => {
        const sessionID = sessionOf(input)
        const queue = sessionID ? await store.load(io, sessionID) : undefined

        return queue ? plain(queue) : null
      },
      plan: (input) => plan({ sessionID: sessionOf(input) ?? "", directory: text(field(input, "directory")), objective: field(input, "objective") }),
      update,
      skip: skipStage,
      stop: stopQueue,
      resume: resumeQueue,
      retry: retryPlan,
      discard: discardQueue,
    })

    notify = (event) => registration.events.emit("changed", event)

    // 官方目标一变就跟着走。事件里带着目标本身，不用再读一次。
    const unfollow = ctx.rpc(OfficialGoal).events.on("changed", (event) => {
      const sessionID = event.data.sessionID
      const goal = readGoal(event.data.goal)

      if (typeof sessionID !== "string" || goal === "unknown") return
      void follow(sessionID, goal).catch((error) => log("following the goal", error))
    })

    const commands = await ctx.command.transform((editor) => {
      editor.add({
        name: "stages",
        description: "Plan a staged goal: split the overall objective into stages the session takes one at a time",
        execute: async (input) => {
          const objective = readObjective(input.prompt.text, MAX_OVERALL)

          if (objective) await plan({ sessionID: input.sessionID, directory, objective })
        },
      })
    })

    // 启动时过一遍存储：这个目录里停在规划中的队列，规划器已经随上一个实例没了；结束很久的队列忘掉。
    const housekeep = async () => {
      for (const queue of await store.list(io)) {
        if (!sameDirectory(queue.directory, directory)) continue

        const next = sweep(queue, Date.now(), true)

        if (next === undefined) continue
        if (next === null) await store.remove(io, queue.sessionID)
        else await store.save(io, next)
      }
    }

    void housekeep().catch((error) => log("housekeeping", error))

    return () => {
      unfollow()
      void commands.dispose()
      void registration.dispose()
    }
  },
})
