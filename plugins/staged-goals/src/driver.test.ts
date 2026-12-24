import { describe, expect, test } from "bun:test"
import { createQueueDriver, type Changed } from "./driver"
import { onGoalChanged, planSucceeded, stop } from "./machine"
import type { GoalState } from "./official"
import type { Queue } from "./stages"
import { createQueue } from "./stages"
import { load, loadDraft, save, saveDraft, type QueueIO } from "./store"
import { DRAFT_PROMPT, briefMessage, type DraftOptions } from "./transfer"

const T0 = 1_000

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })

  return { promise, resolve }
}

function memory(pageSize = 20) {
  const values = new Map<string, unknown>()
  const io: QueueIO = {
    get: async (key) => values.get(key),
    set: async (key, value) => {
      values.set(key, value)
    },
    remove: async (key) => {
      values.delete(key)
    },
    scan: async (query) => {
      const keys = [...values.keys()]
        .filter((key) => key.startsWith(query.prefix) && (query.after === undefined || key > query.after))
        .sort()
      const page = keys.slice(0, pageSize)

      return {
        entries: page.map((key) => ({ key, value: values.get(key) })),
        next: keys.length > pageSize ? page[page.length - 1] : undefined,
      }
    },
  }

  return { io, values }
}

function harness(options?: { directory?: string }) {
  const { io, values } = memory()
  const notifications: Changed[] = []
  const commands: Array<{ sessionID: string; text: string }> = []
  const generates: Array<{ sessionID: string; prompt: string }> = []
  const synth: Array<{ sessionID: string; text: string; metadata?: Readonly<Record<string, string>>; resume?: boolean }> = []
  const created: Array<{ title: string; agent: string; model: { id: string; providerID: string; variant?: string }; directory: string }> = []
  const removed: string[] = []
  const logs: Array<{ where: string; detail: string }> = []
  const parents = new Map<string, string>()
  let goal: GoalState | null | "unknown" = null
  let generateImpl: (sessionID: string, prompt: string, call: number) => Promise<string> = async () => "[]"
  let commandImpl: (sessionID: string, text: string) => Promise<unknown> = async () => undefined
  let syntheticImpl: (input: (typeof synth)[number]) => Promise<unknown> = async () => undefined
  let createImpl: (input: (typeof created)[number]) => Promise<{ readonly id: string }> = async () => ({
    id: `ses_new_${created.length}`,
  })
  let optionsImpl: () => Promise<DraftOptions> = async () => ({
    agents: [{ id: "build", name: "build" }],
    models: [{ id: "m1", providerID: "p1", name: "Model 1", variants: ["fast"] }],
  })
  let onNotify: ((event: Changed) => void) | undefined

  const driver = createQueueDriver({
    directory: options?.directory ?? "/repo",
    io,
    session: {
      get: async (sessionID) => ({ parentID: parents.get(sessionID) }),
      generate: (sessionID, prompt) => {
        generates.push({ sessionID, prompt })
        return generateImpl(sessionID, prompt, generates.length)
      },
      command: async (sessionID, text) => {
        commands.push({ sessionID, text })
        return commandImpl(sessionID, text)
      },
      synthetic: async (input) => {
        synth.push(input)
        return syntheticImpl(input)
      },
      create: async (input) => {
        created.push(input)
        return createImpl(input)
      },
      remove: async (sessionID) => {
        removed.push(sessionID)
      },
    },
    options: () => optionsImpl(),
    goal: async () => goal,
    notify: (event) => {
      notifications.push(event)
      onNotify?.(event)
    },
    log: (where, detail) => {
      logs.push({ where, detail })
    },
  })

  return {
    driver,
    io,
    values,
    notifications,
    commands,
    generates,
    synth,
    created,
    removed,
    logs,
    parents,
    setGoal(next: GoalState | null | "unknown") {
      goal = next
    },
    setGenerate(impl: typeof generateImpl) {
      generateImpl = impl
    },
    setCommand(impl: typeof commandImpl) {
      commandImpl = impl
    },
    setSynthetic(impl: typeof syntheticImpl) {
      syntheticImpl = impl
    },
    setCreate(impl: typeof createImpl) {
      createImpl = impl
    },
    setOptions(impl: typeof optionsImpl) {
      optionsImpl = impl
    },
    setOnNotify(fn: ((event: Changed) => void) | undefined) {
      onNotify = fn
    },
  }
}

function stoppedQueue(sessionID = "ses_1", directory = "/repo"): Queue {
  const empty = createQueue({ sessionID, directory, objective: "Build the shop", planID: "p1", now: T0 })
  const planned = planSucceeded(empty, ["Stage 1", "Stage 2"], T0 + 1).queue
  const first = planned.stages[0]!
  const decision = onGoalChanged(
    planned,
    { id: "g1", objective: first.objective, status: "active", rounds: 0, maxRounds: 50 },
    T0 + 2,
  )

  if (decision.type !== "save") throw new Error("expected the goal change to save")
  return stop(decision.queue, T0 + 3)
}

describe("queue driver", () => {
  test("交接被 /goal 拒绝：队列停下并记下原因", async () => {
    const h = harness()
    let resolveStopped!: () => void
    const stopped = new Promise<void>((resolve) => {
      resolveStopped = resolve
    })

    h.setOnNotify((event) => {
      if (event.queue?.error?.code === "goal-refused") resolveStopped()
    })
    h.setGenerate(async () => JSON.stringify([{ objective: "Stage 1" }, { objective: "Stage 2" }]))
    h.setCommand(async () => {
      throw new Error("goal refused")
    })

    const result = await h.driver.plan({ sessionID: "ses_1", objective: "Build the shop" })

    expect(result).toMatchObject({ ok: true, queue: { status: "planning" } })
    await stopped

    expect(await load(h.io, "ses_1")).toMatchObject({
      status: "stopped",
      error: { code: "goal-refused", detail: "goal refused" },
      stages: [
        { objective: "Stage 1", status: "active" },
        { objective: "Stage 2", status: "pending" },
      ],
    })
    expect(h.commands).toEqual([{ sessionID: "ses_1", text: "Stage 1" }])
    expect(h.notifications.map((event) => event.queue?.status ?? null)).toEqual(["planning", "running", "stopped"])
  })

  test("迟到的规划结果不覆盖已经放弃或重新规划的队列", async () => {
    const h = harness()
    const first = deferred<string>()
    const second = deferred<string>()
    const third = deferred<string>()
    h.setGenerate((_, __, call) => [first, second, third][call - 1]!.promise)

    const flush = async () => {
      // 先让生成器的异步结果跑完并把规划结果排进会话链，再用同一条链上的 follow 等它结束。
      for (let i = 0; i < 8; i++) await Promise.resolve()
      await h.driver.follow("ses_1", null)
    }

    // 规划中被放弃：结果回来时队列已经不存在，作废。
    await h.driver.plan({ sessionID: "ses_1", objective: "Build the shop" })
    expect(await h.driver.discard({ sessionID: "ses_1" })).toEqual({ ok: true, queue: null })
    first.resolve(JSON.stringify([{ objective: "Stale after discard" }]))
    await flush()

    expect(await load(h.io, "ses_1")).toBeUndefined()
    expect(h.commands).toEqual([])
    expect(h.notifications.map((event) => event.queue?.status ?? null)).toEqual(["planning", null])

    // 规划中被放弃并重新规划：旧结果不能覆盖新队列。
    await h.driver.plan({ sessionID: "ses_1", objective: "Build the shop" })
    await h.driver.discard({ sessionID: "ses_1" })
    const restarted = await h.driver.plan({ sessionID: "ses_1", objective: "Build the shop" })
    expect(restarted).toMatchObject({ ok: true, queue: { status: "planning" } })

    if (!restarted.ok || !restarted.queue) throw new Error("expected a planning queue")
    const fresh = restarted.queue

    second.resolve(JSON.stringify([{ objective: "Stale after restart" }]))
    await flush()

    expect(await load(h.io, "ses_1")).toMatchObject({
      status: "planning",
      planID: fresh.planID,
      stages: [],
    })
    expect(h.commands).toEqual([])
    expect(
      h.notifications.some((event) => event.queue?.stages.some((stage) => stage.objective.startsWith("Stale"))),
    ).toBe(false)

    third.resolve(JSON.stringify([{ objective: "Fresh stage" }]))
    await flush()

    expect(await load(h.io, "ses_1")).toMatchObject({
      status: "running",
      planID: fresh.planID,
      stages: [{ objective: "Fresh stage", status: "active" }],
    })
    expect(h.commands).toEqual([{ sessionID: "ses_1", text: "Fresh stage" }])
  })

  test("规划回复读不出来时重试一次，两次都失败则停下", async () => {
    const h = harness()
    let resolveFailed!: () => void
    const failed = new Promise<void>((resolve) => {
      resolveFailed = resolve
    })
    h.setOnNotify((event) => {
      if (event.queue?.status === "failed") resolveFailed()
    })
    h.setGenerate(async () => "not json")

    await h.driver.plan({ sessionID: "ses_1", objective: "Build the shop" })
    await failed

    expect(h.generates).toHaveLength(2)
    expect(h.generates[1]?.prompt).toContain("previous reply could not be read")
    expect(await load(h.io, "ses_1")).toMatchObject({
      status: "failed",
      error: { code: "planning-failed" },
    })
  })

  test("启动清理：中断本目录里规划中的队列、忘掉过期结束的队列，不碰别的目录", async () => {
    const h = harness({ directory: "C:/Repo" })
    const now = Date.now()
    const planning = createQueue({
      sessionID: "ses_planning",
      directory: "c:\\repo",
      objective: "A",
      planID: "p1",
      now,
    })
    const recent = stop(
      planSucceeded(
        createQueue({ sessionID: "ses_recent", directory: "C:/Repo", objective: "B", planID: "p2", now }),
        ["Stage"],
        now + 1,
      ).queue,
      now + 2,
    )
    const old = stop(
      planSucceeded(
        createQueue({ sessionID: "ses_old", directory: "C:\\Repo", objective: "C", planID: "p3", now: T0 }),
        ["Stage"],
        T0 + 1,
      ).queue,
      T0 + 2,
    )
    const running = planSucceeded(
      createQueue({ sessionID: "ses_running", directory: "C:/Repo", objective: "D", planID: "p4", now: T0 }),
      ["Stage"],
      T0 + 1,
    ).queue
    const other = createQueue({
      sessionID: "ses_other",
      directory: "D:\\Elsewhere",
      objective: "E",
      planID: "p5",
      now,
    })

    for (const queue of [planning, recent, old, running, other]) await save(h.io, queue)

    await h.driver.housekeep()

    expect(await load(h.io, "ses_planning")).toMatchObject({ status: "failed", error: { code: "interrupted" } })
    expect(await load(h.io, "ses_recent")).toMatchObject({ status: "stopped", updatedAt: recent.updatedAt })
    expect(await load(h.io, "ses_old")).toBeUndefined()
    expect(await load(h.io, "ses_running")).toMatchObject({ status: "running", updatedAt: running.updatedAt })
    expect(await load(h.io, "ses_other")).toMatchObject({ status: "planning", updatedAt: other.updatedAt })
    expect(h.notifications).toHaveLength(0)
    expect(h.logs).toHaveLength(0)
  })

  test("清除队列时一并清除仍属于当前阶段的官方目标", async () => {
    const h = harness()
    const queue = stoppedQueue()
    await save(h.io, queue)
    h.setGoal({ id: "g1", objective: "Stage 1", status: "active", rounds: 0, maxRounds: 50 })

    const result = await h.driver.discard({ sessionID: "ses_1" })

    expect(result).toEqual({ ok: true, queue: null })
    expect(h.commands).toEqual([{ sessionID: "ses_1", text: "clear" }])
    expect(await load(h.io, "ses_1")).toBeUndefined()
    expect(h.notifications).toEqual([{ sessionID: "ses_1", queue: null, draft: null }])
  })

  test("会话被删除时清掉阶段队列与交接计划草稿并通知界面", async () => {
    const h = harness()
    await save(h.io, stoppedQueue())
    await saveDraft(h.io, {
      sessionID: "ses_1",
      directory: "/repo",
      objective: "Build the shop",
      brief: "## Background",
      stages: [{ id: "s1", objective: "Stage one" }],
      confirmAfterOpening: true,
      createdAt: T0,
      updatedAt: T0,
    })

    await h.driver.forgetSession("ses_1")

    expect(await load(h.io, "ses_1")).toBeUndefined()
    expect(await loadDraft(h.io, "ses_1")).toBeUndefined()
    expect(h.notifications).toEqual([{ sessionID: "ses_1", queue: null, draft: null }])

    await h.driver.forgetSession("ses_1")
    expect(h.notifications).toHaveLength(1)
  })
})

describe("cross-session plan drafts", () => {
  const draftInput = {
    objective: "Build the shop",
    brief: "## Background\nKeep it small.",
    stages: ["Stage 0: understand", "Stage 1: implement"],
    confirmAfterOpening: true,
  }

  test("起草按钮向会话注入提示词，保存草稿后快照与通知都带上草稿", async () => {
    const h = harness()

    expect(await h.driver.requestDraft({ sessionID: "ses_1" })).toEqual({ ok: true, draft: null })
    expect(h.synth).toEqual([
      {
        sessionID: "ses_1",
        text: DRAFT_PROMPT,
        metadata: { source: "staged-goals", kind: "draft-request" },
      },
    ])

    const saved = await h.driver.saveDraft({ sessionID: "ses_1", ...draftInput })
    expect(saved).toMatchObject({
      ok: true,
      draft: {
        sessionID: "ses_1",
        directory: "/repo",
        objective: "Build the shop",
        brief: "## Background\nKeep it small.",
        stages: [
          { id: "s1", objective: "Stage 0: understand" },
          { id: "s2", objective: "Stage 1: implement" },
        ],
        confirmAfterOpening: true,
      },
    })
    expect(await h.driver.get({ sessionID: "ses_1" })).toMatchObject({
      queue: null,
      draft: { objective: "Build the shop" },
    })
    expect(h.notifications.at(-1)).toMatchObject({
      sessionID: "ses_1",
      queue: null,
      draft: { objective: "Build the shop" },
    })
    expect(h.commands).toEqual([])
    expect(h.created).toEqual([])
  })

  test("子会话、未完成目标和已有队列都会拒绝起草或保存草稿", async () => {
    const h = harness()
    h.parents.set("ses_child", "ses_parent")
    expect(await h.driver.requestDraft({ sessionID: "ses_child" })).toEqual({ ok: false, code: "subagent" })
    expect(await h.driver.saveDraft({ sessionID: "ses_child", ...draftInput })).toEqual({
      ok: false,
      code: "subagent",
    })
    expect(h.synth).toEqual([])

    h.setGoal({ id: "g1", objective: "Keep going", status: "active", rounds: 1, maxRounds: 50 })
    expect(await h.driver.requestDraft({ sessionID: "ses_1" })).toEqual({
      ok: false,
      code: "goal-active",
      detail: "Keep going",
    })
    expect(await h.driver.saveDraft({ sessionID: "ses_1", ...draftInput })).toEqual({
      ok: false,
      code: "goal-active",
      detail: "Keep going",
    })
    h.setGoal(null)

    await save(h.io, stoppedQueue())
    expect(await h.driver.requestDraft({ sessionID: "ses_1" })).toMatchObject({ ok: false, code: "queue-active" })
    expect(await h.driver.saveDraft({ sessionID: "ses_1", ...draftInput })).toMatchObject({
      ok: false,
      code: "queue-active",
    })
    expect(await loadDraft(h.io, "ses_1")).toBeUndefined()
  })

  test("派发：创建目标会话，先写简报与队列，再交 /goal 阶段 0，原草稿留下派发记录", async () => {
    const h = harness()
    h.setCreate(async () => ({ id: "ses_new" }))
    await h.driver.saveDraft({ sessionID: "ses_1", ...draftInput })
    h.synth.length = 0
    h.commands.length = 0

    const result = await h.driver.dispatch({
      sessionID: "ses_1",
      agent: "build",
      model: { id: "m1", providerID: "p1", variant: "fast" },
    })

    expect(result).toMatchObject({
      ok: true,
      targetSessionID: "ses_new",
      draft: { sessionID: "ses_1", dispatched: { sessionID: "ses_new" } },
    })
    expect(h.created).toEqual([
      {
        title: "Build the shop",
        agent: "build",
        model: { id: "m1", providerID: "p1", variant: "fast" },
        directory: "/repo",
      },
    ])
    expect(await load(h.io, "ses_new")).toMatchObject({
      sessionID: "ses_new",
      directory: "/repo",
      objective: "Build the shop",
      status: "running",
      confirmAfterOpening: true,
      stages: [
        { id: "s1", objective: "Stage 0: understand", status: "active" },
        { id: "s2", objective: "Stage 1: implement", status: "pending" },
      ],
    })
    expect(h.synth).toEqual([
      {
        sessionID: "ses_new",
        text: briefMessage("## Background\nKeep it small."),
        metadata: { source: "staged-goals", kind: "brief" },
        resume: false,
      },
    ])
    expect(h.commands).toEqual([{ sessionID: "ses_new", text: "Stage 0: understand" }])
    expect(await loadDraft(h.io, "ses_1")).toMatchObject({ dispatched: { sessionID: "ses_new" } })

    const again = await h.driver.dispatch({ sessionID: "ses_1", agent: "build", model: { id: "m1", providerID: "p1" } })
    expect(again).toEqual({ ok: false, code: "already-dispatched", detail: "ses_new" })
    expect(h.created).toHaveLength(1)
  })

  test("派发前校验目标模式、模型和变体，不对时不创建会话", async () => {
    const h = harness()
    await h.driver.saveDraft({ sessionID: "ses_1", ...draftInput })

    expect(await h.driver.dispatch({ sessionID: "ses_1", agent: "nope", model: { id: "m1", providerID: "p1" } })).toMatchObject({
      ok: false,
      code: "invalid",
    })
    expect(await h.driver.dispatch({ sessionID: "ses_1", agent: "build", model: { id: "m1", providerID: "p1", variant: "slow" } })).toMatchObject({
      ok: false,
      code: "invalid",
    })
    expect(h.created).toEqual([])
    expect(await loadDraft(h.io, "ses_1")).toMatchObject({ sessionID: "ses_1" })
    expect((await loadDraft(h.io, "ses_1"))?.dispatched).toBeUndefined()
  })

  test("派发失败回滚新会话与队列，原草稿保持可重试", async () => {
    const h = harness()
    h.setCreate(async () => ({ id: "ses_new" }))
    h.setCommand(async () => {
      throw new Error("/goal refused")
    })
    await h.driver.saveDraft({ sessionID: "ses_1", ...draftInput })

    const result = await h.driver.dispatch({
      sessionID: "ses_1",
      agent: "build",
      model: { id: "m1", providerID: "p1" },
    })

    expect(result).toEqual({ ok: false, code: "internal", detail: "/goal refused" })
    expect(h.removed).toEqual(["ses_new"])
    expect(await load(h.io, "ses_new")).toBeUndefined()
    expect((await loadDraft(h.io, "ses_1"))?.dispatched).toBeUndefined()
  })

  test("没有草稿时派发回答 no-draft；重新保存草稿会覆盖旧的派发记录", async () => {
    const h = harness()
    expect(await h.driver.dispatch({ sessionID: "ses_1", agent: "build", model: { id: "m1", providerID: "p1" } })).toEqual({
      ok: false,
      code: "no-draft",
    })

    h.setCreate(async () => ({ id: "ses_new" }))
    await h.driver.saveDraft({ sessionID: "ses_1", ...draftInput })
    await h.driver.dispatch({ sessionID: "ses_1", agent: "build", model: { id: "m1", providerID: "p1" } })
    expect((await loadDraft(h.io, "ses_1"))?.dispatched).toBeDefined()

    await h.driver.saveDraft({ sessionID: "ses_1", ...draftInput, objective: "Next try" })
    expect(await loadDraft(h.io, "ses_1")).toMatchObject({ objective: "Next try" })
    expect((await loadDraft(h.io, "ses_1"))?.dispatched).toBeUndefined()
  })

  test("阶段 0 达成后等待用户确认，确认后把阶段 1 交给 /goal", async () => {
    const h = harness()
    h.setCreate(async () => ({ id: "ses_new" }))
    await h.driver.saveDraft({ sessionID: "ses_1", ...draftInput })
    await h.driver.dispatch({ sessionID: "ses_1", agent: "build", model: { id: "m1", providerID: "p1" } })
    h.commands.length = 0
    const target = await load(h.io, "ses_new")
    if (!target) throw new Error("expected a target queue")

    const activated = onGoalChanged(
      target,
      { id: "g0", objective: target.stages[0]!.objective, status: "active", rounds: 0, maxRounds: 50 },
      T0,
    )
    if (activated.type !== "save") throw new Error("expected active goal to save")
    await save(h.io, activated.queue)
    await h.driver.follow("ses_new", {
      id: "g0",
      objective: target.stages[0]!.objective,
      status: "complete",
      reason: "understood",
      rounds: 1,
      maxRounds: 50,
    })

    expect(await load(h.io, "ses_new")).toMatchObject({
      status: "awaiting",
      stages: [
        { objective: "Stage 0: understand", status: "complete" },
        { objective: "Stage 1: implement", status: "pending" },
      ],
    })
    expect(h.commands).toEqual([])

    expect((await h.driver.confirm({ sessionID: "ses_new" })).ok).toBe(true)
    expect(await load(h.io, "ses_new")).toMatchObject({
      status: "running",
      stages: [
        { objective: "Stage 0: understand", status: "complete" },
        { objective: "Stage 1: implement", status: "active" },
      ],
    })
    expect(h.commands).toEqual([{ sessionID: "ses_new", text: "Stage 1: implement" }])
    expect(await h.driver.confirm({ sessionID: "ses_new" })).toEqual({ ok: false, code: "not-awaiting" })
  })

  test("派发拿到目录可用的模式与模型清单", async () => {
    const h = harness()
    const reply = {
      agents: [{ id: "build", name: "build" }],
      models: [{ id: "m1", providerID: "p1", name: "Model 1", variants: ["fast"] }],
    }
    h.setOptions(async () => reply)

    expect(await h.driver.draftOptions()).toEqual(reply)
  })
})
