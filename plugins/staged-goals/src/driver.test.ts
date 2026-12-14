import { describe, expect, test } from "bun:test"
import { createQueueDriver, type Changed } from "./driver"
import { onGoalChanged, planSucceeded, stop } from "./machine"
import type { GoalState } from "./official"
import { createQueue, type Queue } from "./stages"
import { load, save, type QueueIO } from "./store"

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
  const logs: Array<{ where: string; detail: string }> = []
  const parents = new Map<string, string>()
  let goal: GoalState | null | "unknown" = null
  let generateImpl: (sessionID: string, prompt: string, call: number) => Promise<string> = async () => "[]"
  let commandImpl: (sessionID: string, text: string) => Promise<unknown> = async () => undefined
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
    },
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
    expect(h.notifications).toEqual([{ sessionID: "ses_1", queue: null }])
  })
})
