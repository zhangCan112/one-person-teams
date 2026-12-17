import { describe, expect, test } from "bun:test"
import type { Row } from "./rows"
import { buildRhythm, MIN_ACTION_SHARE, MIN_REPLY_SHARE, stepShares } from "./rhythm"

type RowOverrides = Record<string, unknown>

const turn = (id: string, index: number) => ({ kind: "turn", id, index, created: index * 1_000, text: "", body: "" }) as unknown as Row

const step = (id: string, value: number, extra: RowOverrides = {}) =>
  ({
    kind: "step",
    id,
    messageID: id,
    created: value * 100,
    step: 1,
    firstToken: undefined,
    duration: undefined,
    replied: undefined,
    tokens: undefined,
    cost: undefined,
    error: undefined,
    text: "",
    reply: "",
    thinking: "",
    reasoning: "",
    reasoningTokens: 0,
    outputTokens: 0,
    reasoningDuration: undefined,
    toolCount: 0,
    requestNumber: 1,
    attempt: undefined,
    ...extra,
  }) as unknown as Row

const tool = (id: string, name: string) =>
  ({
    kind: "tool",
    id,
    messageID: "m",
    toolID: id,
    name,
    status: "completed",
    created: 0,
    duration: undefined,
    ran: undefined,
    completed: undefined,
    text: "",
    result: "",
    error: undefined,
  }) as unknown as Row

const subtool = (id: string, name: string, call: string) =>
  ({
    kind: "subtool",
    id,
    call,
    sessionID: "ses_child",
    messageID: "m",
    toolID: id,
    name,
    status: "completed",
    created: 0,
    duration: undefined,
    ran: undefined,
    completed: undefined,
    text: "",
    result: "",
    error: undefined,
  }) as unknown as Row

describe("buildRhythm", () => {
  test("按轮汇总步骤：每步带思考/输出 token、工具名、第一条行动行 id 和思考耗时", () => {
    const rows = [
      { kind: "context", id: "context/before" },
      turn("turn/u1", 1),
      step("step/a1", 1, { step: 1, reasoningTokens: 800, outputTokens: 200, reasoningDuration: 3_200, reply: "收到" }),
      tool("tool/a1/t1", "shell"),
      tool("tool/a1/t2", "read"),
      step("step/a2", 2, { step: 2, reasoningTokens: 100, outputTokens: 900, error: "boom" }),
      tool("tool/a2/t3", "write"),
      subtool("subtool/ses_child/m/t4", "grep", "tool/a2/t3"),
      turn("turn/u2", 2),
    ] as unknown as Row[]
    const rhythm = buildRhythm(rows)
    expect(rhythm.map((item) => [item.turnID, item.turn, item.steps.length, item.generatedTokens, item.actionCount])).toEqual([
      ["turn/u1", 1, 2, 2_000, 4],
      ["turn/u2", 2, 0, 0, 0],
    ])
    const first = rhythm[0]!
    expect(first.toolCounts).toEqual([
      { name: "grep", count: 1 },
      { name: "read", count: 1 },
      { name: "shell", count: 1 },
      { name: "write", count: 1 },
    ])
    expect(first.steps[0]).toMatchObject({
      id: "step/a1",
      step: 1,
      reasoningTokens: 800,
      outputTokens: 200,
      generatedTokens: 1_000,
      tools: ["shell", "read"],
      actionID: "tool/a1/t1",
      hasReply: true,
      reasoningDuration: 3_200,
      error: false,
    })
    expect(first.steps[1]).toMatchObject({
      id: "step/a2",
      generatedTokens: 1_000,
      tools: ["write", "grep"],
      actionID: "tool/a2/t3",
      error: true,
    })
  })

  test("轮次之前的行忽略；没有 token 或计时的旧步骤按 0 和 undefined 处理", () => {
    const rows = [
      { kind: "step", id: "step/orphan" },
      turn("turn/u1", 1),
      { kind: "step", id: "step/a1", step: 1 },
    ] as unknown as Row[]
    const rhythm = buildRhythm(rows)
    expect(rhythm).toHaveLength(1)
    expect(rhythm[0]!.steps[0]).toMatchObject({
      reasoningTokens: 0,
      outputTokens: 0,
      generatedTokens: 0,
      tools: [],
      actionID: undefined,
      hasReply: false,
      reasoningDuration: undefined,
      error: false,
    })
  })
})

describe("stepShares", () => {
  test("带工具调用的步骤：输出占比高于 15% 按实际，低于 15% 保底 15%", () => {
    const natural = stepShares({ reasoningTokens: 600, outputTokens: 400, tools: ["shell"], hasReply: false })
    expect(natural.act).toBeCloseTo(0.4)
    expect(natural.think).toBeCloseTo(0.6)
    expect(natural.reply).toBe(0)

    const small = stepShares({ reasoningTokens: 900, outputTokens: 100, tools: ["shell"], hasReply: false })
    expect(small.act).toBeCloseTo(MIN_ACTION_SHARE)
    expect(small.think).toBeCloseTo(1 - MIN_ACTION_SHARE)
    expect(small.act + small.think + small.reply).toBeCloseTo(1)

    const huge = stepShares({ reasoningTokens: 20, outputTokens: 980, tools: ["write"], hasReply: false })
    expect(huge.act).toBeCloseTo(0.98)
    expect(huge.think).toBeCloseTo(0.02)
  })

  test("纯回复步骤：没有工具区，回复占比低于 20% 保底 20%；没有正文的步骤全是思考", () => {
    const reply = stepShares({ reasoningTokens: 800, outputTokens: 200, tools: [], hasReply: true })
    expect(reply.act).toBe(0)
    expect(reply.reply).toBeCloseTo(0.2)
    expect(reply.think).toBeCloseTo(0.8)

    const naturalReply = stepShares({ reasoningTokens: 200, outputTokens: 800, tools: [], hasReply: true })
    expect(naturalReply.reply).toBeCloseTo(0.8)

    const thinking = stepShares({ reasoningTokens: 500, outputTokens: 0, tools: [], hasReply: false })
    expect(thinking).toEqual({ think: 1, act: 0, reply: 0 })
    expect(MIN_REPLY_SHARE).toBe(0.2)
  })
})
