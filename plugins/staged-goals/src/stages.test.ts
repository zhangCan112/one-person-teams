import { describe, expect, test } from "bun:test"
import { liveOf, readGoal, type GoalState } from "./official"
import {
  MAX_OBJECTIVE,
  createQueue,
  currentStage,
  nextPending,
  progress,
  readObjective,
  stageList,
  type Queue,
  type Stage,
} from "./stages"

const ship: GoalState = { id: "g1", objective: "Ship it", status: "active", rounds: 0, maxRounds: 50 }

/** 三个阶段，第一个是当前阶段。 */
const queue: Queue = {
  ...createQueue({ sessionID: "ses_1", directory: "", objective: "Build the shop", planID: "p", now: 1 }),
  status: "running",
  stages: [
    { id: "s1", objective: "List", status: "active" },
    { id: "s2", objective: "Cart", status: "pending" },
    { id: "s3", objective: "Pay", status: "pending" },
  ],
}

const stage = (status: Stage["status"]) => queue.stages.find((item) => item.status === status)

describe("readGoal", () => {
  test("没有目标是 null，完整的答案是目标，reason 可有可无", () => {
    expect(readGoal(null)).toBeNull()
    expect(readGoal(ship)).toEqual(ship)
    expect(readGoal({ ...ship, reason: "done" })).toEqual({ ...ship, reason: "done" })
  })

  test("别的形状返回 unknown", () => {
    for (const value of [undefined, "x", 7, {}, { ...ship, id: 7 }, { ...ship, status: "later" }, { ...ship, maxRounds: "50" }])
      expect(readGoal(value)).toBe("unknown")
  })
})

describe("liveOf", () => {
  test("进行中的目标带着轮数和原因；已达成的不算进行中", () => {
    expect(liveOf({ ...ship, status: "paused", rounds: 3, reason: "stalled" })).toEqual({
      status: "paused",
      rounds: 3,
      maxRounds: 50,
      reason: "stalled",
    })
    expect(liveOf({ ...ship, status: "complete" })).toBeUndefined()
  })
})

describe("selectors", () => {
  test("当前阶段是 active 的那一个，下一个是第一个 pending 的", () => {
    expect(stage("active")?.id).toBe("s1")
    expect(currentStage(queue)?.id).toBe("s1")
    expect(nextPending(queue)?.id).toBe("s2")
  })

  test("进度是当前阶段排在第几；没有当前阶段时就是走完了", () => {
    expect(progress(queue)).toEqual({ current: 1, total: 3 })
    expect(progress({ ...queue, stages: [] })).toBeUndefined()
    expect(progress({ ...queue, status: "done", stages: stageList(["a", "b"]).map((item) => ({ ...item, status: "complete" })) })).toEqual({
      current: 2,
      total: 2,
    })
  })
})

describe("readObjective", () => {
  test("裁掉首尾空白；不是字符串、空的、太长的都不可用", () => {
    expect(readObjective("  Ship it  ")).toBe("Ship it")
    expect(readObjective(`x`.repeat(MAX_OBJECTIVE))).toHaveLength(MAX_OBJECTIVE)
    for (const value of [undefined, null, 7, "", "   ", "x".repeat(MAX_OBJECTIVE + 1)])
      expect(readObjective(value)).toBeUndefined()
    expect(readObjective("x".repeat(MAX_OBJECTIVE + 1), MAX_OBJECTIVE + 2)).toHaveLength(MAX_OBJECTIVE + 1)
  })
})
