import { describe, expect, test } from "bun:test"
import {
  CREATE_DESCRIPTION,
  CREATE_INPUT,
  MAX_OBJECTIVE,
  readGoal,
  setGoal,
  type CurrentGoal,
  type Ports,
} from "./goal"

/**
 * 三个假接口，`goal` 是官方 goal 插件里已有的目标。默认实现按调用顺序记下碰过哪些；
 * `overrides` 换掉其中某个，换上的那个不记录。
 */
function harness(goal: CurrentGoal | null = null, overrides: Partial<Ports> = {}) {
  const calls: string[] = []
  const ports: Ports = {
    session: async () => {
      calls.push("session")
      return {}
    },
    goal: async () => {
      calls.push("goal")
      return goal
    },
    command: async (objective) => {
      calls.push(`command:${objective}`)
    },
    ...overrides,
  }
  return { ports, calls }
}

const ship: CurrentGoal = { objective: "Ship the release", status: "active" }

describe("setGoal", () => {
  test("没有目标时读会话、读目标，再把目标原样交给 /goal，并告诉模型目标已生效", async () => {
    const { ports, calls } = harness()

    const outcome = await setGoal({ objective: "  Make the tests pass  " }, ports)

    expect(calls).toEqual(["session", "goal", "command:Make the tests pass"])
    expect(outcome.metadata).toEqual({ outcome: "created" })
    expect(outcome.content).toMatch(/^Goal active: Make the tests pass\n\n/)
  })

  test("已完成的目标可以被新目标替换", async () => {
    const { ports, calls } = harness({ ...ship, status: "complete" })

    const outcome = await setGoal({ objective: "Write the changelog" }, ports)

    expect(calls).toEqual(["session", "goal", "command:Write the changelog"])
    expect(outcome.metadata).toEqual({ outcome: "created" })
  })

  test("目标不合法时不碰任何接口", async () => {
    for (const input of [undefined, null, "text", {}, { objective: 42 }, { objective: "   " }]) {
      const { ports, calls } = harness()

      const outcome = await setGoal(input, ports)

      expect(outcome.metadata).toEqual({ outcome: "invalid" })
      expect(outcome.content).toMatch(/^No goal was set: /)
      expect(calls).toEqual([])
    }
  })

  test("目标超过官方的长度上限时不碰任何接口，并说出实际长度", async () => {
    const { ports, calls } = harness()

    const outcome = await setGoal({ objective: "x".repeat(MAX_OBJECTIVE + 1) }, ports)

    expect(outcome.metadata).toEqual({ outcome: "invalid" })
    expect(outcome.content).toContain(`(got ${MAX_OBJECTIVE + 1})`)
    expect(calls).toEqual([])
  })

  test("正好到上限的目标照常设置", async () => {
    const objective = "x".repeat(MAX_OBJECTIVE)
    const { ports, calls } = harness()

    await setGoal({ objective }, ports)

    expect(calls).toEqual(["session", "goal", `command:${objective}`])
  })

  test("已有进行中的目标时拒绝，不调命令，并带上那个目标", async () => {
    const { ports, calls } = harness({ ...ship, reason: "Tests in auth still fail" })

    const outcome = await setGoal({ objective: "Write the changelog" }, ports)

    expect(outcome.metadata).toEqual({ outcome: "refused", status: "active" })
    expect(outcome.content).toMatch(/^No goal was set: a goal is already active: Ship the release\n/)
    expect(outcome.content).toContain("Tests in auth still fail")
    expect(outcome.content).toContain("Only the user can pause, resume or clear a goal")
    expect(calls).toEqual(["session", "goal"])
  })

  test("已暂停的目标同样拒绝：恢复还是清除只能由用户决定", async () => {
    const { ports, calls } = harness({ ...ship, status: "paused", reason: "Paused by the user" })

    const outcome = await setGoal({ objective: "Write the changelog" }, ports)

    expect(outcome.metadata).toEqual({ outcome: "refused", status: "paused" })
    expect(outcome.content).toContain("a goal is already paused: Ship the release")
    expect(outcome.content).toContain("Paused by the user")
    expect(calls).toEqual(["session", "goal"])
  })

  test("已有目标没有原因时不留空行", async () => {
    const { ports } = harness(ship)

    const outcome = await setGoal({ objective: "Write the changelog" }, ports)

    expect(outcome.content).not.toContain("\n\n")
  })

  test("子会话里拒绝，连目标都不读", async () => {
    const { ports, calls } = harness(null, { session: async () => ({ parentID: "ses_parent" }) })

    const outcome = await setGoal({ objective: "Write the changelog" }, ports)

    expect(outcome.metadata).toEqual({ outcome: "subagent" })
    expect(outcome.content).toContain("a subagent cannot set one")
    expect(calls).toEqual([])
  })

  test("官方 goal 插件读不到时不设目标，并说明原因", async () => {
    const cases: [unknown, string][] = [
      [new Error("plugin not loaded"), "plugin not loaded"],
      ["boom", "boom"],
      [42, "unknown error"],
    ]

    for (const [error, shown] of cases) {
      const { ports, calls } = harness(null, {
        goal: async () => {
          throw error
        },
      })

      const outcome = await setGoal({ objective: "Write the changelog" }, ports)

      expect(outcome.metadata).toEqual({ outcome: "unavailable" })
      expect(outcome.content).toBe(
        `No goal was set: the goal plugin could not be read (${shown}). Tell the user the goal could not be set.`,
      )
      expect(calls).toEqual(["session"])
    }
  })

  test("官方 goal 插件应答的形状不认识时同样不设目标", async () => {
    const { ports, calls } = harness(null, {
      goal: async () => {
        throw new Error("its answer had an unexpected shape")
      },
    })

    const outcome = await setGoal({ objective: "Write the changelog" }, ports)

    expect(outcome.metadata).toEqual({ outcome: "unavailable" })
    expect(outcome.content).toContain("could not be read (its answer had an unexpected shape)")
    expect(calls).toEqual(["session"])
  })

  test("会话记录读不到时不设目标", async () => {
    const { ports, calls } = harness(null, {
      session: async () => {
        throw new Error("gone")
      },
    })

    const outcome = await setGoal({ objective: "Write the changelog" }, ports)

    expect(outcome.metadata).toEqual({ outcome: "unavailable" })
    expect(outcome.content).toBe("No goal was set: the session could not be read (gone).")
    expect(calls).toEqual([])
  })

  test("/goal 自己拒绝时把官方的话原样带给模型", async () => {
    const { ports, calls } = harness(null, {
      command: async () => {
        throw new Error("A goal objective is limited to 4000 characters (got 4001).")
      },
    })

    const outcome = await setGoal({ objective: "Write the changelog" }, ports)

    expect(outcome.metadata).toEqual({ outcome: "failed" })
    expect(outcome.content).toBe(
      "No goal was set: /goal refused the objective (A goal objective is limited to 4000 characters (got 4001).). Tell the user.",
    )
    expect(calls).toEqual(["session", "goal"])
  })
})

describe("readGoal", () => {
  test("没有目标是 null", () => {
    expect(readGoal(null)).toBeNull()
  })

  test("有目标时只留下读的三个字段，其余字段丢掉", () => {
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

    expect(goal).toEqual({ objective: "Ship it", status: "active", reason: "Tests still fail" })
    expect(readGoal({ id: "g1", objective: "Ship it", status: "complete" })).toEqual({
      objective: "Ship it",
      status: "complete",
    })
  })

  test("原因不是文字时只是不带原因，目标照样认得", () => {
    expect(readGoal({ objective: "Ship it", status: "paused", reason: 3 })).toEqual({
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
      { objective: "Ship it" },
      { status: "active" },
      { objective: 7, status: "active" },
      { objective: "Ship it", status: "blocked" },
    ])
      expect(readGoal(value)).toBe("unknown")
  })
})

describe("工具定义", () => {
  test("描述讲清了什么时候用、什么时候不用、什么时候会被拒", () => {
    expect(CREATE_DESCRIPTION).toContain("until a reviewer confirms the objective is met")
    expect(CREATE_DESCRIPTION).toContain('even if they did not say "goal"')
    expect(CREATE_DESCRIPTION).toContain("not for single-turn work")
    expect(CREATE_DESCRIPTION).toContain("refuses while a goal is active or paused, and in a subagent")
  })

  test("参数只要一个 objective", () => {
    expect(CREATE_INPUT.required).toEqual(["objective"])
    expect(Object.keys(CREATE_INPUT.properties)).toEqual(["objective"])
    expect(CREATE_INPUT.additionalProperties).toBe(false)
  })
})
