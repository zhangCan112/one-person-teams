import { describe, expect, test } from "bun:test"
import { AutoResumer, isAutoResumable, isUserPause } from "./resume"
import type { GoalState, ReadGoal } from "./state"

const FAILED: GoalState = {
  id: "goal_1",
  objective: "Ship the release",
  status: "paused",
  reason: "The session failed: 429 quota exhausted",
  updatedAt: 100,
}

const ACTIVE: GoalState = {
  id: "goal_1",
  objective: "Ship the release",
  status: "active",
  updatedAt: 90,
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })

  return { promise, resolve }
}

function harness() {
  const commands: string[] = []
  const logs: string[] = []
  let read: (sessionID: string) => Promise<ReadGoal> = async () => null
  let resume: (sessionID: string) => Promise<unknown> = async () => undefined

  const resumer = new AutoResumer({
    goal: (sessionID) => read(sessionID),
    resume: async (sessionID) => {
      commands.push(sessionID)
      return resume(sessionID)
    },
    log: (where, detail) => logs.push(`${where}: ${detail}`),
  })

  return {
    resumer,
    commands,
    logs,
    setRead(fn: (sessionID: string) => Promise<ReadGoal>) {
      read = fn
    },
    setResume(fn: (sessionID: string) => Promise<unknown>) {
      resume = fn
    },
  }
}

describe("AutoResumer", () => {
  test("会话开始时目标已因会话失败暂停，跑完后仍停着同一条：自动执行官方 /goal resume", async () => {
    const h = harness()
    h.setRead(async () => FAILED)

    await h.resumer.started("ses_1")
    await h.resumer.succeeded("ses_1")

    expect(h.commands).toEqual(["ses_1"])
    expect(h.logs).toEqual([])
  })

  test("用户主动暂停的两种官方原因都不恢复：暂停按钮 / /goal pause，停止按钮", async () => {
    for (const reason of ["Paused by the user", "Stopped by the user"]) {
      const h = harness()
      h.setRead(async () => ({ ...FAILED, reason }))

      await h.resumer.started("ses_1")
      await h.resumer.succeeded("ses_1")

      expect(h.commands).toEqual([])
    }
  })

  test("会话开始时目标还在进行，是这一轮跑完才被停下的：不立刻恢复，下一次跑起来才恢复", async () => {
    const h = harness()
    let current: ReadGoal = ACTIVE
    h.setRead(async () => current)

    await h.resumer.started("ses_1")
    current = { ...FAILED, reason: "The user asked to pause the goal", updatedAt: 200 }
    await h.resumer.succeeded("ses_1")

    expect(h.commands).toEqual([])

    await h.resumer.started("ses_1")
    await h.resumer.succeeded("ses_1")

    expect(h.commands).toEqual(["ses_1"])
  })

  test("评审受阻、轮数用完、停滞、服务重启等非用户暂停：开始时停着，成功后恢复", async () => {
    const reasons = [
      "The reviewer needs the API key before continuing",
      "Reached the limit of 50 rounds",
      "Not making progress: tests still fail",
      "The server restarted while the goal was active",
      "The goal stopped after an error",
    ]

    for (const reason of reasons) {
      const h = harness()
      h.setRead(async () => ({ ...FAILED, reason }))

      await h.resumer.started("ses_1")
      await h.resumer.succeeded("ses_1")

      expect(h.commands).toEqual(["ses_1"])
    }
  })

  test("暂停没有原因时按非用户暂停处理", async () => {
    const h = harness()
    h.setRead(async () => ({ id: "goal_1", objective: "Ship the release", status: "paused" }))

    await h.resumer.started("ses_1")
    await h.resumer.succeeded("ses_1")

    expect(h.commands).toEqual(["ses_1"])
  })

  test("会话失败或被中断收尾：不恢复，也不把快照留给下一次成功运行", async () => {
    const h = harness()
    h.setRead(async () => FAILED)

    await h.resumer.started("ses_1")
    await h.resumer.ended("ses_1")
    await h.resumer.succeeded("ses_1")

    expect(h.commands).toEqual([])

    await h.resumer.started("ses_1")
    await h.resumer.succeeded("ses_1")

    expect(h.commands).toEqual(["ses_1"])
  })

  test("中途被手动恢复、清除或换成另一条目标：成功收尾时不再插手", async () => {
    const changed: ReadGoal[] = [
      null,
      { ...ACTIVE, updatedAt: 200 },
      { ...FAILED, id: "goal_2", updatedAt: 200 },
      { ...FAILED, reason: "Paused by the user", updatedAt: 200 },
      { ...FAILED, updatedAt: 200 },
    ]

    for (const next of changed) {
      const h = harness()
      let current: ReadGoal = FAILED
      h.setRead(async () => current)

      await h.resumer.started("ses_1")
      current = next
      await h.resumer.succeeded("ses_1")

      expect(h.commands).toEqual([])
    }
  })

  test("开始时目标已经进行或已完成：不记快照", async () => {
    for (const goal of [ACTIVE, { ...ACTIVE, status: "complete" as const }, null]) {
      const h = harness()
      h.setRead(async () => goal)

      await h.resumer.started("ses_1")
      await h.resumer.succeeded("ses_1")

      expect(h.commands).toEqual([])
    }
  })

  test("读取开始时目标失败或形状不对：只记日志，不恢复", async () => {
    const broken: Array<() => Promise<ReadGoal>> = [
      async () => {
        throw new Error("rpc unavailable")
      },
      async () => "unknown",
    ]

    for (const read of broken) {
      const h = harness()
      let first = true
      h.setRead(async () => {
        if (first) {
          first = false
          return read()
        }
        return Promise.resolve(FAILED)
      })

      await h.resumer.started("ses_1")
      await h.resumer.succeeded("ses_1")

      expect(h.commands).toEqual([])
      expect(h.logs.some((line) => line.startsWith("reading the goal when a session started"))).toBe(true)
    }
  })

  test("成功收尾时读取目标失败或形状不对：只记日志，不恢复", async () => {
    const broken: Array<() => Promise<ReadGoal>> = [
      async () => {
        throw new Error("rpc unavailable")
      },
      async () => "unknown",
    ]

    for (const read of broken) {
      const h = harness()
      let first = true
      h.setRead(async () => {
        if (first) {
          first = false
          return Promise.resolve(FAILED)
        }
        return read()
      })

      await h.resumer.started("ses_1")
      await h.resumer.succeeded("ses_1")

      expect(h.commands).toEqual([])
      expect(h.logs.some((line) => line.startsWith("reading the goal after a session succeeded"))).toBe(true)
    }
  })

  test("恢复命令失败只记日志，不影响后面的会话事件", async () => {
    const h = harness()
    h.setRead(async () => FAILED)
    h.setResume(async () => {
      throw new Error("goal refused")
    })

    await h.resumer.started("ses_1")
    await h.resumer.succeeded("ses_1")
    await h.resumer.started("ses_2")
    await h.resumer.succeeded("ses_2")

    expect(h.commands).toEqual(["ses_1", "ses_2"])
    expect(h.logs.some((line) => line.startsWith("resuming the goal after a session succeeded: goal refused"))).toBe(
      true,
    )
  })

  test("同一会话的事件按到达顺序串行：开始时的读取还没回来，成功事件也等它先定下快照", async () => {
    const h = harness()
    const first = deferred<ReadGoal>()
    let call = 0
    h.setRead(async () => {
      call += 1
      return call === 1 ? first.promise : Promise.resolve(FAILED)
    })

    const started = h.resumer.started("ses_1")
    const succeeded = h.resumer.succeeded("ses_1")
    first.resolve(FAILED)
    await Promise.all([started, succeeded])

    expect(h.commands).toEqual(["ses_1"])
  })

  test("不同会话互不等待", async () => {
    const h = harness()
    const slow = deferred<ReadGoal>()
    h.setRead((sessionID) => (sessionID === "ses_slow" ? slow.promise : Promise.resolve(FAILED)))

    const pending = h.resumer.started("ses_slow")
    await h.resumer.started("ses_1")
    await h.resumer.succeeded("ses_1")

    expect(h.commands).toEqual(["ses_1"])

    slow.resolve(FAILED)
    await pending
  })
})

describe("暂停原因判定", () => {
  test("只有两种用户主动暂停原因算用户暂停", () => {
    expect(isUserPause({ ...FAILED, reason: "Paused by the user" })).toBe(true)
    expect(isUserPause({ ...FAILED, reason: " Stopped by the user " })).toBe(true)
    expect(isUserPause(FAILED)).toBe(false)
    expect(isUserPause({ ...FAILED, reason: undefined })).toBe(false)
    expect(isUserPause({ ...FAILED, status: "active" })).toBe(false)
  })

  test("意外暂停可以自动恢复，其他状态不行", () => {
    expect(isAutoResumable(FAILED)).toBe(true)
    expect(isAutoResumable({ ...FAILED, reason: undefined })).toBe(true)
    expect(isAutoResumable({ ...FAILED, reason: "Paused by the user" })).toBe(false)
    expect(isAutoResumable({ ...FAILED, reason: "Stopped by the user" })).toBe(false)
    expect(isAutoResumable(ACTIVE)).toBe(false)
    expect(isAutoResumable({ ...ACTIVE, status: "complete" })).toBe(false)
    expect(isAutoResumable(null)).toBe(false)
  })
})
