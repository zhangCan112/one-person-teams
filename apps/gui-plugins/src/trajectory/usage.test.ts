import { describe, expect, test } from "bun:test"
import type { SessionMessageAssistant } from "@opencode/client/promise"
import { MIN_GENERATION_MS, stepUsage, summarizeUsage, usageRows } from "./usage"

type Message = Record<string, unknown>

// SAFETY: the fixture supplies every field `stepUsage` reads.
const assistant = (value: Message): SessionMessageAssistant => value as unknown as SessionMessageAssistant

// 取自真实会话的一条消息（2026-12-08 13:12）。
const real = assistant({
  id: "msg_1",
  type: "assistant",
  time: { created: 1796710724409, firstToken: 1796710734034, streamed: 1796710742080, completed: 1796710742333 },
  content: [],
  tokens: { input: 1355, output: 602, reasoning: 24, cache: { read: 60032, write: 0 } },
  cost: 0,
})

describe("stepUsage", () => {
  test("四个数按时间戳相除得到；生成里的词元是输出加思考", () => {
    expect(stepUsage(real)).toEqual({
      id: "msg_1",
      created: 1796710724409,
      firstToken: 9625,
      generation: 8046,
      throughput: 626 / 8.046,
      cacheHit: 60032 / (1355 + 60032),
      prompt: 61387,
      output: 626,
      cost: 0,
      costKind: "plan",
    })
  })

  test("按每一步各自的模型计算实际或参考费用，推理词元按输出价计算", () => {
    const glm = assistant({
      id: "msg_glm",
      type: "assistant",
      model: { providerID: "zhipuai-coding-plan", id: "glm-5.4" },
      time: { created: 1000, firstToken: 1500, streamed: 2500 },
      content: [],
      tokens: { input: 1_000_000, output: 200_000, reasoning: 300_000, cache: { read: 500_000, write: 0 } },
      cost: 0,
    })
    const claude = assistant({
      id: "msg_claude",
      type: "assistant",
      model: { providerID: "anthropic", id: "claude-sonnet-4" },
      time: { created: 3000, firstToken: 3500, streamed: 4500 },
      content: [],
      tokens: { input: 10_000, output: 1_000, reasoning: 0, cache: { read: 0, write: 0 } },
      cost: 0.045,
    })
    const unpriced = assistant({
      id: "msg_plan",
      type: "assistant",
      model: { providerID: "opencode-go", id: "free" },
      time: { created: 5000, firstToken: 5500, streamed: 6500 },
      content: [],
      tokens: { input: 1_000, output: 200, reasoning: 0, cache: { read: 0, write: 0 } },
      cost: 0,
    })

    const priceOf = (ref: { providerID: string; modelID: string }) =>
      ref.providerID === "zhipuai-coding-plan" && ref.modelID === "glm-5.4"
        ? { input: 1, output: 4, cacheRead: 0.2, cacheWrite: 0 }
        : undefined

    const rows = usageRows([glm, claude, unpriced], priceOf)
    // GLM: 1M*$1 + (0.2M+0.3M)*$4 + 0.5M*$0.2 = 1 + 2 + 0.1 = 3.1
    expect(rows[0]?.costKind).toBe("reference")
    expect(rows[0]?.cost).toBeCloseTo(3.1, 6)
    expect(rows[1]?.costKind).toBe("actual")
    expect(rows[1]?.cost).toBeCloseTo(0.045, 6)
    expect(rows[2]?.costKind).toBe("plan")
    expect(rows[2]?.cost).toBe(0)

    const summary = summarizeUsage(rows)
    expect(summary.actualCost).toBeCloseTo(0.045, 6)
    expect(summary.referenceCost).toBeCloseTo(3.1, 6)
    expect(summary.hasReference).toBe(true)
  })

  test("出错或中断的消息没有首 token 和流结束时间：这四个数都没有，词元照给", () => {
    const failed = assistant({ id: "msg_2", type: "assistant", time: { created: 1, completed: 3 }, content: [], error: { type: "aborted", message: "x" } })
    expect(stepUsage(failed)).toMatchObject({ id: "msg_2", firstToken: undefined, generation: undefined, throughput: undefined, cacheHit: undefined, output: 0 })
  })

  test("流结束得和首 token 同一毫秒时不除以零，吞吐量没有", () => {
    const same = assistant({ id: "msg_3", type: "assistant", time: { created: 0, firstToken: 10, streamed: 10 }, content: [], tokens: { input: 1, output: 5, reasoning: 0, cache: { read: 0, write: 0 } } })
    expect(stepUsage(same)).toMatchObject({ generation: 0, throughput: undefined, cacheHit: 0 })
  })

  test("生成只有几毫秒（一次把内容全吐完的回复）不算吞吐量，免得出每秒上万个词元", () => {
    const burst = assistant({ id: "msg_4", type: "assistant", time: { created: 0, firstToken: 4_000, streamed: 4_003 }, content: [], tokens: { input: 1, output: 44, reasoning: 0, cache: { read: 0, write: 0 } } })
    expect(stepUsage(burst)).toMatchObject({ generation: 3, throughput: undefined })
    const slow = assistant({ ...burst, id: "msg_5", time: { created: 0, firstToken: 4_000, streamed: 4_050 } })
    expect(stepUsage(slow).throughput).toBeCloseTo(44 / 0.05)
    expect(MIN_GENERATION_MS).toBe(50)
  })
})

describe("summarizeUsage", () => {
  test("按全部步骤合计：吞吐量是总词元除以总生成时间，命中率是总命中除以总提示词元；没有的数跳过", () => {
    const a = assistant({ id: "a", type: "assistant", time: { created: 0, firstToken: 1000, streamed: 2000 }, content: [], tokens: { input: 1000, output: 100, reasoning: 0, cache: { read: 0, write: 0 } }, cost: 0.5 })
    const b = assistant({ id: "b", type: "assistant", time: { created: 0, firstToken: 3000, streamed: 4000 }, content: [], tokens: { input: 0, output: 300, reasoning: 0, cache: { read: 9000, write: 0 } }, cost: 0.25 })
    const c = assistant({ id: "c", type: "assistant", time: { created: 0, completed: 1 }, content: [] })
    expect(summarizeUsage([stepUsage(a), stepUsage(b), stepUsage(c)])).toEqual({
      steps: 3,
      firstToken: 2000,
      generation: 1000,
      throughput: 400 / 2,
      cacheHit: 9000 / 10000,
      output: 400,
      cost: 0.75,
      actualCost: 0.75,
      referenceCost: 0,
      hasReference: false,
    })
  })

  test("没有步骤时全是 undefined", () => {
    expect(summarizeUsage([])).toMatchObject({ steps: 0, firstToken: undefined, throughput: undefined, cost: undefined })
  })
})

describe("usageRows", () => {
  test("只要带词元的助手消息，按时间先后", () => {
    const withTokens = assistant({ ...real, id: "later", time: { ...real.time, created: 20 } })
    const earlier = assistant({ ...real, id: "earlier", time: { ...real.time, created: 10 } })
    const none = assistant({ id: "none", type: "assistant", time: { created: 0 }, content: [] })
    const user = { id: "u", type: "user", text: "x", time: { created: 0 } } as unknown as SessionMessageAssistant
    expect(usageRows([withTokens, none, user, earlier]).map((row) => row.id)).toEqual(["earlier", "later"])
  })
})
