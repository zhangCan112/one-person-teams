import { describe, expect, test } from "bun:test"
import { readGoal } from "./state"

describe("readGoal", () => {
  test("没有目标时返回 null", () => {
    expect(readGoal(null)).toBeNull()
  })

  test("有目标时留下本插件读的字段，其余字段丢掉", () => {
    const goal = readGoal({
      id: "g1",
      objective: "Ship it",
      status: "active",
      reason: "Tests still fail",
      rounds: 3,
      maxRounds: 50,
      stalls: 0,
      boot: "b1",
      updatedAt: 1,
    })

    expect(goal).toEqual({
      id: "g1",
      objective: "Ship it",
      status: "active",
      reason: "Tests still fail",
      updatedAt: 1,
    })
    expect(readGoal({ id: "g1", objective: "Ship it", status: "complete" })).toEqual({
      id: "g1",
      objective: "Ship it",
      status: "complete",
    })
  })

  test("原因不是文字时只是不带原因，目标照样认得", () => {
    expect(readGoal({ id: "g1", objective: "Ship it", status: "paused", reason: 3 })).toEqual({
      id: "g1",
      objective: "Ship it",
      status: "paused",
    })
  })

  test("更新时间不是有限数字时丢掉它", () => {
    expect(readGoal({ id: "g1", objective: "Ship it", status: "paused", updatedAt: Number.NaN })).toEqual({
      id: "g1",
      objective: "Ship it",
      status: "paused",
    })
  })

  test("别的形状一律当作不认识：缺字段、类型不对、状态不认识、不是对象", () => {
    for (const value of [
      undefined,
      "goal",
      42,
      {},
      { objective: "Ship it", status: "active" },
      { id: "", objective: "Ship it", status: "active" },
      { id: "g1", status: "active" },
      { id: "g1", objective: 7, status: "active" },
      { id: "g1", objective: "Ship it", status: "blocked" },
    ])
      expect(readGoal(value)).toBe("unknown")
  })
})
