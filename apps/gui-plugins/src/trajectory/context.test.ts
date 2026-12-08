import { describe, expect, test } from "bun:test"
import type {
  SessionContextUsageBucketID,
  SessionContextUsageInfo,
  SessionContextUsageRawPart,
} from "@opencode/client/promise"
import {
  BUCKET_IDS,
  bucketLabelKey,
  cacheView,
  composition,
  rawPartsFor,
  stepRows,
  stepTotals,
  windowView,
} from "./context"
import en from "./i18n/en"
import zh from "./i18n/zh"
import zht from "./i18n/zht"

// SAFETY: the fixtures below supply every field the readers read.
const info = (value: Record<string, unknown>): SessionContextUsageInfo => value as unknown as SessionContextUsageInfo

const bucket = (id: SessionContextUsageBucketID, tokens: number, count = 1, items: unknown[] = []) => ({
  id,
  tokens,
  count,
  items,
})

const base = info({
  sessionID: "ses_1",
  throughSeq: 42,
  compacted: true,
  compactionCount: 2,
  estimatedTotal: 1000,
  window: {
    measured: 600,
    limit: 800,
    compactionTrigger: 700,
    reserve: 100,
    lastOutput: 300,
    lastReasoning: 40,
    model: { id: "glm-5.4", providerID: "zai", variant: "fast" },
  },
  cache: {
    last: { input: 10, cacheRead: 20, cacheWrite: 30 },
    session: { input: 100, cacheRead: 300, cacheWrite: 100 },
    misses: 4,
  },
  media: { count: 2, bytes: 1024, dims: [{ width: 1, height: 1, mime: "image/png" }] },
  prompt: { source: "live", system: [], tools: [] },
  buckets: [
    bucket("chat", 200, 3, [{ id: "m1", label: "Hello", tokens: 200, chars: 800 }]),
    bucket("baseline", 500),
    bucket("compaction", 0),
    bucket("shell", 300),
  ],
  steps: [
    {
      seq: 2,
      messageID: "msg_2",
      prompt: 500,
      input: 20,
      output: 10,
      reasoning: 5,
      cacheRead: 470,
      cacheWrite: 0,
      delta: 400,
      label: "Second",
      primary: "chat",
    },
    {
      seq: 1,
      messageID: "msg_1",
      prompt: 100,
      input: 10,
      output: 5,
      reasoning: 2,
      cacheRead: 90,
      cacheWrite: 0,
      delta: 100,
      label: "First",
    },
  ],
})

describe("composition", () => {
  test("按词元从大到小，占比以桶之和为准，零词元的桶不列", () => {
    const result = composition(base)
    expect(result.measured).toBe(1000)
    expect(result.total).toBe(1000)
    expect(result.unmeasured).toBe(0)
    expect(result.rows.map((row) => [row.id, row.tokens, row.share])).toEqual([
      ["baseline", 500, 0.5],
      ["shell", 300, 0.3],
      ["chat", 200, 0.2],
    ])
  })

  test("估算总量大于桶之和时，多出来的是未归类，占比总和不到 1", () => {
    const result = composition(info({ ...base, estimatedTotal: 1200 }))
    expect(result.total).toBe(1200)
    expect(result.unmeasured).toBe(200)
    expect(result.rows[0]?.share).toBe(500 / 1200)
  })

  test("没有词元时没有占比", () => {
    const result = composition(info({ ...base, estimatedTotal: 0, buckets: [] }))
    expect(result).toMatchObject({ measured: 0, total: 0, unmeasured: 0, rows: [] })
  })

  test("按词元相同时，顺序按固定的桶顺序，不随服务端给的顺序变", () => {
    const a = info({ ...base, buckets: [bucket("shell", 10), bucket("baseline", 10)] })
    const b = info({ ...base, buckets: [bucket("baseline", 10), bucket("shell", 10)] })
    expect(composition(a).rows.map((row) => row.id)).toEqual(["baseline", "shell"])
    expect(composition(b).rows.map((row) => row.id)).toEqual(["baseline", "shell"])
  })
})

describe("windowView", () => {
  test("用量、阈值、预留和模型都从窗口里取，比例不夹到 1", () => {
    expect(windowView(base)).toEqual({
      measured: 600,
      limit: 800,
      ratio: 0.75,
      percent: 75,
      trigger: 700,
      triggerRatio: 0.875,
      reserve: 100,
      estimatedTotal: 1000,
      lastOutput: 300,
      lastReasoning: 40,
      compacted: true,
      compactionCount: 2,
      model: { id: "glm-5.4", providerID: "zai", variant: "fast" },
    })
    const over = windowView(info({ ...base, window: { ...base.window, measured: 1200 } }))
    expect(over.ratio).toBe(1.5)
    expect(over.percent).toBe(150)
  })

  test("没有窗口上限时没有比例，阈值比例也没有", () => {
    const result = windowView(info({ ...base, window: { ...base.window, limit: 0 } }))
    expect(result.ratio).toBeUndefined()
    expect(result.percent).toBeUndefined()
    expect(result.triggerRatio).toBeUndefined()
  })
})

describe("cacheView", () => {
  test("命中率按会话合计的读缓存除以全部提示词元", () => {
    expect(cacheView(base.cache)).toEqual({
      input: 100,
      read: 300,
      write: 100,
      total: 500,
      hit: 0.6,
      misses: 4,
      last: { input: 10, read: 20, write: 30 },
    })
  })

  test("没有任何提示词元时命中率没有", () => {
    const empty = {
      last: { input: 0, cacheRead: 0, cacheWrite: 0 },
      session: { input: 0, cacheRead: 0, cacheWrite: 0 },
      misses: 0,
    }
    expect(cacheView(empty).hit).toBeUndefined()
  })
})

describe("steps", () => {
  test("按序号排好", () => {
    expect(stepRows(base.steps).map((step) => step.seq)).toEqual([1, 2])
  })

  test("合计行把每一步的数列相加，增量照原样累加", () => {
    expect(stepTotals(base.steps)).toEqual({
      count: 2,
      prompt: 600,
      input: 30,
      output: 15,
      reasoning: 7,
      cacheRead: 560,
      cacheWrite: 0,
      delta: 500,
    })
  })
})

describe("rawPartsFor", () => {
  const part = (value: Record<string, unknown>): SessionContextUsageRawPart =>
    value as unknown as SessionContextUsageRawPart
  const parts = [
    part({ index: 0, title: "Hello", ref: { kind: "message", messageID: "msg_1" }, text: "hello" }),
    part({ index: 1, title: "Hello", ref: { kind: "message", messageID: "msg_2" }, text: "hello again" }),
    part({ index: 2, title: "Base harness prompt", ref: { kind: "system", source: "core/system" }, text: "system" }),
    part({
      index: 3,
      title: "AGENTS.md",
      ref: { kind: "instruction", source: "core/instructions", name: "AGENTS.md" },
    }),
  ]

  test("按 ref 的每个给出的字段匹配，未给出的字段不管", () => {
    expect(rawPartsFor(parts, { kind: "message", messageID: "msg_2" }, "Hello").map((item) => item.index)).toEqual([1])
    expect(rawPartsFor(parts, { kind: "system", source: "core/system" }, "").map((item) => item.index)).toEqual([2])
    expect(rawPartsFor(parts, { kind: "instruction", name: "AGENTS.md" }, "").map((item) => item.index)).toEqual([3])
  })

  test("ref 对不上时退回同标题的段；没有 ref 也按标题找", () => {
    expect(rawPartsFor(parts, { kind: "part", messageID: "missing" }, "Hello").map((item) => item.index)).toEqual([
      0, 1,
    ])
    expect(rawPartsFor(parts, undefined, "Base harness prompt").map((item) => item.index)).toEqual([2])
  })
})

describe("bucket labels", () => {
  test("每个桶在三份词典里都有文案，且各自不同", () => {
    for (const catalog of [en, zh, zht]) {
      const values = new Set<string>()
      for (const id of BUCKET_IDS) {
        const value = (catalog as Record<string, string>)[bucketLabelKey(id)]
        expect(value).toBeString()
        values.add(value!)
      }
      expect(values.size).toBe(BUCKET_IDS.length)
    }
  })

  test("BUCKET_IDS 覆盖服务端的全部桶", () => {
    const served: SessionContextUsageBucketID[] = [
      "codemode",
      "files",
      "shell",
      "agents",
      "media",
      "compaction",
      "notices",
      "skills",
      "agents_global",
      "agents_local",
      "mcp",
      "cm_catalog",
      "baseline",
      "reasoning",
      "chat",
    ]
    expect([...BUCKET_IDS].sort()).toEqual([...served].sort())
  })
})
