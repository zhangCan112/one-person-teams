// meter.ts 纯函数直测：分部计量（模型消息形状，2026-12-10 线上实测夹具）、真值缩放、聚合。
import assert from "node:assert/strict"
import { test } from "node:test"
import { measureContext, scaleMeasure, summarizeTotals, sumChars, applyTotals, diffTotals } from "./meter.ts"

// SAFETY: 测试只供给 meter 读取的字段。
const asAny = (value: Record<string, unknown>): unknown => value as unknown

test("measureContext 按模型消息形状分桶：role+content 部件（线上实测形状）", () => {
  const toolCallInput = { path: "a.ts" }
  const jsonResult = { hits: 2 }
  const m = measureContext(
    asAny({
      sessionID: "s1",
      model: { id: "glm-5" },
      system: [
        { text: "identity" },
        { text: "rules", metadata: { experimental: { instructions: [{ key: "core/instructions", text: "AGENTS.md" }] } } },
      ],
      tools: { bash: { description: "run it", input: { type: "object" } } },
      messages: [
        // 真实用户消息
        { id: "m1", role: "user", content: [{ type: "text", text: "hello world" }], metadata: { agent: "build", model: "glm-5" } },
        // 指令文件注入：metadata.instruction 标记（实测 obj{paths}）
        {
          id: "m2",
          role: "user",
          content: [
            { type: "text", text: "Instructions from: AGENTS.md" },
            { type: "media", media: { source: { type: "url", url: "x" } } },
          ],
          metadata: { instruction: { paths: ["AGENTS.md"] } },
        },
        // 助手消息：思考回放、文本回显、工具调用
        {
          id: "m3",
          role: "assistant",
          content: [
            { type: "reasoning", text: "thinking..." },
            { type: "text", text: "reply" },
            { type: "tool-call", id: "c1", name: "read", input: toolCallInput },
          ],
        },
        // 工具消息：工具结果回灌；skill 工具的结果是技能注入
        {
          role: "tool",
          content: [
            { type: "tool-result", id: "c1", name: "read", result: { type: "text", value: "file body" } },
            { type: "tool-result", id: "c2", name: "skill", result: { type: "text", value: "skill body" } },
          ],
        },
        // 嵌在助手消息里的工具结果（另一通道）
        {
          id: "m4",
          role: "assistant",
          content: [{ type: "tool-result", id: "c3", name: "grep", result: { type: "json", value: jsonResult } }],
        },
        // messages 里出现 role "system"：也按系统侧文本记
        { role: "system", content: [{ type: "text", text: "sys" }] },
        // 未知形状：整条跳过，不抛错
        { junk: true },
        { role: "user", content: "string content" },
        { id: "m5", role: "assistant", content: [{ type: "effort", effort: "high" }] },
      ],
    }),
  )

  assert.equal(m.chars.system, "identity".length + "rules".length + "sys".length)
  assert.equal(m.chars.tools, "run it".length + JSON.stringify({ type: "object" }).length)
  assert.equal(m.chars.user, "hello world".length)
  assert.equal(m.chars.injected, "Instructions from: AGENTS.md".length)
  assert.equal(m.chars.skill, "skill body".length)
  assert.equal(
    m.chars.tool,
    "read".length + JSON.stringify(toolCallInput).length + "file body".length + JSON.stringify(jsonResult).length,
  )
  assert.equal(m.chars.history, "reply".length)
  assert.equal(m.chars.reasoningReplay, "thinking...".length)
  assert.equal(
    sumChars(m.chars),
    ("identity".length + "rules".length + "sys".length) +
      ("run it".length + JSON.stringify({ type: "object" }).length) +
      "hello world".length +
      "Instructions from: AGENTS.md".length +
      "skill body".length +
      ("read".length + JSON.stringify(toolCallInput).length + "file body".length + JSON.stringify(jsonResult).length) +
      "reply".length +
      "thinking...".length,
  )
})

test("measureContext 对未知形状空计量不抛错", () => {
  const empty = { system: 0, tools: 0, user: 0, injected: 0, skill: 0, tool: 0, history: 0, reasoningReplay: 0 }

  assert.deepEqual(measureContext(undefined).chars, empty)
  assert.deepEqual(measureContext("junk").chars, empty)
  assert.deepEqual(measureContext(asAny({ messages: "junk", system: null })).chars, empty)
})

test("scaleMeasure 真值总量按字符占比摊分（思考回放也是 prompt 的一类）；生成真值单独带出", () => {
  const measure = { chars: { system: 300, user: 100, tool: 600, reasoningReplay: 200 } }
  const usage = { input: 40, output: 25, reasoning: 35, cache: { read: 1100, write: 60 } }

  const record = scaleMeasure(measure, usage, { messageID: "m1", ts: 1000, model: "glm-5" })!

  // prompt 总量 = 40 + 1100 + 60 = 1200，字符比恰为 25%/8.3%/50%/16.7% → 300/100/600/200
  assert.equal(record.promptTotal, 1200)
  assert.equal(record.prompt.system, 300)
  assert.equal(record.prompt.user, 100)
  assert.equal(record.prompt.tool, 600)
  assert.equal(record.reasoningReplay, 200)
  assert.equal(record.reasoning, 35)
  assert.equal(record.output, 25)
  assert.equal(record.messageID, "m1")
})

test("scaleMeasure 空上下文不丢步骤（prompt 全 0），无真值返回 undefined", () => {
  const empty = scaleMeasure({ chars: {} }, { input: 10, output: 2, reasoning: 3 }, { messageID: "m2", ts: 1 })!

  assert.equal(empty.promptTotal, 10)
  assert.equal(empty.prompt.system, 0)
  assert.equal(empty.reasoning, 3)

  assert.equal(scaleMeasure({ chars: { user: 5 } }, {}, { messageID: "m3", ts: 1 }), undefined)
  assert.equal(scaleMeasure({ chars: { user: 5 } }, { input: 5 }, { messageID: "", ts: 1 }), undefined)
})

test("diffTotals/applyTotals：思考分两键入账（回放摊分 reasoningReplay / 生成真值 reasoning），增量叠加，零值不记", () => {
  const record = scaleMeasure(
    { chars: { reasoningReplay: 200, tool: 800 } },
    { input: 10, output: 4, reasoning: 6, cache: { read: 0, write: 0 } },
    { messageID: "m", ts: 1 },
  )!

  // 回放摊分 = 10 × 0.2 = 2；生成真值 6 是另一键
  const delta = diffTotals(record)

  assert.equal(delta.reasoningReplay, 2)
  assert.equal(delta.reasoning, 6)
  assert.equal(delta.tool, 8)
  assert.equal(delta.output, 4)
  assert.equal(delta.steps, 1)

  const totals = applyTotals(applyTotals({}, delta), delta)

  assert.equal(totals.reasoningReplay, 4)
  assert.equal(totals.reasoning, 12)
  assert.equal(totals.tool, 16)
  assert.equal(totals.steps, 2)
})

test("diffTotals：没有思考就没有 reasoning / reasoningReplay 键（摊分与真值都为 0 不记）", () => {
  const record = scaleMeasure(
    { chars: { user: 500 } },
    { input: 10, output: 4, reasoning: 0, cache: { read: 0, write: 0 } },
    { messageID: "m", ts: 1 },
  )!

  const delta = diffTotals(record)

  assert.equal(delta.reasoning, undefined)
  assert.equal(delta.reasoningReplay, undefined)
  assert.equal(delta.user, 10)
})

test("summarizeTotals：purposes 降序（思考=回放摊分+生成真值合并展示），模型回复单独入列", () => {
  const totals = applyTotals({}, { system: 100, tool: 900, reasoning: 500, output: 10, steps: 7 })
  const summary = summarizeTotals(totals, totals.steps ?? 0, 42, 1000, [
    { sessionID: "s1", purposes: [{ key: "tool", tokens: 900 }, { key: "output", tokens: 10 }] },
  ])

  // prompt 合计 = 100 + 900 = 1000（生成真值不进 prompt 总量；旧数据没有回放键）
  assert.equal(summary.promptTotal, 1000)
  assert.equal(summary.reasoning, 500)
  assert.equal(summary.steps, 7)
  assert.equal(summary.firstAt, 42)
  assert.equal(summary.purposes[0]?.key, "tool")
  assert.equal(summary.purposes[0]?.tokens, 900)
  assert.ok(summary.purposes.some((p) => p.key === "reasoning" && p.tokens === 500))
  assert.ok(summary.purposes.some((p) => p.key === "output" && p.tokens === 10))
  assert.equal(summary.purposes.length, 9)
  assert.deepEqual(summary.sessions, [{ sessionID: "s1", purposes: [{ key: "tool", tokens: 900 }, { key: "output", tokens: 10 }] }])
})

test("summarizeTotals：回放摊分与生成真值分键时合并展示，promptTotal 仍是计费的 prompt 真值", () => {
  const totals = applyTotals({}, { tool: 900, reasoning: 500, reasoningReplay: 100, output: 10, steps: 7 })
  const summary = summarizeTotals(totals, totals.steps ?? 0, undefined, 1000, [])

  assert.equal(summary.promptTotal, 1000)
  assert.equal(summary.reasoning, 600)
  assert.ok(summary.purposes.some((p) => p.key === "reasoning" && p.tokens === 600))
  assert.ok(summary.purposes.some((p) => p.key === "output" && p.tokens === 10))
})
