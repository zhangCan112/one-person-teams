// meter.ts 纯函数直测：分部计量、真值缩放、聚合。
import assert from "node:assert/strict"
import { test } from "node:test"
import { measureContext, scaleMeasure, summarizeTotals, sumChars, applyTotals, diffTotals } from "./meter.ts"

// SAFETY: 测试只供给 meter 读取的字段。
const asAny = (value: Record<string, unknown>): unknown => value as unknown

test("measureContext 按 message 类型分桶：system/tools/user/synthetic/skill/assistant", () => {
  const m = measureContext(
    asAny({
      sessionID: "s1",
      model: { id: "glm-5" },
      system: [{ text: "abcd" }, { text: "ef" }],
      tools: { bash: { description: "run it", input: { type: "object" } } },
      messages: [
        { type: "user", text: "hello world" },
        { type: "synthetic", payload: { text: "wakeup" } },
        { type: "skill", text: "skill body" },
        {
          type: "assistant",
          parts: [
            { type: "text", text: "history reply" },
            {
              type: "tool",
              state: { status: "completed", output: { items: [{ text: "result line" }] } },
            },
            { type: "text", text: "more" },
          ],
        },
      ],
    }),
  )

  assert.equal(m.chars.system, 6)
  assert.equal(m.chars.tools, "run it".length + JSON.stringify({ type: "object" }).length)
  assert.equal(m.chars.user, 11)
  assert.equal(m.chars.injected, 6)
  assert.equal(m.chars.skill, 10)
  assert.equal(m.chars.tool, "result line".length)
  assert.equal(m.chars.history, "history reply".length + "more".length)
  assert.equal(sumChars(m.chars), 6 + m.chars.tools! + 11 + 6 + 10 + "result line".length + "history reply".length + "more".length)
})

test("measureContext 对未知形状空计量不抛错", () => {
  const empty = { system: 0, tools: 0, user: 0, injected: 0, skill: 0, tool: 0, history: 0 }

  assert.deepEqual(measureContext(undefined).chars, empty)
  assert.deepEqual(measureContext("junk").chars, empty)
  assert.deepEqual(measureContext(asAny({ messages: "junk", system: null })).chars, empty)
})

test("scaleMeasure 真值总量按字符占比摊分；思考/回复取真值", () => {
  const measure = { chars: { system: 300, user: 100, tool: 600 } }
  const usage = { input: 40, output: 25, reasoning: 35, cache: { read: 900, write: 60 } }

  const record = scaleMeasure(measure, usage, { messageID: "m1", ts: 1000, model: "glm-5" })!

  // prompt 总量 = 40 + 900 + 60 = 1000，占比 30/10/60
  assert.equal(record.promptTotal, 1000)
  assert.equal(record.prompt.system, 300)
  assert.equal(record.prompt.user, 100)
  assert.equal(record.prompt.tool, 600)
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

test("diffTotals/applyTotals：增量叠加，零值不记", () => {
  const record = scaleMeasure({ chars: { system: 500, user: 500 } }, { input: 10, output: 4, reasoning: 6, cache: { read: 0, write: 0 } }, { messageID: "m", ts: 1 })!

  const delta = diffTotals(record)

  assert.equal(delta.system, 5)
  assert.equal(delta.user, 5)
  assert.equal(delta.reasoning, 6)
  assert.equal(delta.output, 4)
  assert.equal(delta.steps, 1)

  const totals = applyTotals(applyTotals({}, delta), delta)

  assert.equal(totals.system, 10)
  assert.equal(totals.steps, 2)
})

test("summarizeTotals：purposes 降序，思考/回复并入列表", () => {
  const totals = applyTotals({}, { system: 100, tool: 900, reasoning: 500, output: 10, steps: 7 })
  const summary = summarizeTotals(totals, totals.steps ?? 0, 42, 1000, [
    { sessionID: "s1", purposes: [{ key: "tool", tokens: 900 }, { key: "output", tokens: 10 }] },
  ])

  assert.equal(summary.promptTotal, 1000)
  assert.equal(summary.steps, 7)
  assert.equal(summary.firstAt, 42)
  assert.equal(summary.purposes[0]?.key, "tool")
  assert.equal(summary.purposes[0]?.tokens, 900)
  assert.ok(summary.purposes.some((p) => p.key === "reasoning" && p.tokens === 500))
  assert.deepEqual(summary.sessions, [{ sessionID: "s1", purposes: [{ key: "tool", tokens: 900 }, { key: "output", tokens: 10 }] }])
})
