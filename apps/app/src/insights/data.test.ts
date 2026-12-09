import { describe, expect, test } from "bun:test"
import type { SessionInfo } from "@opencode/client/promise"
import {
  cacheHit,
  childCount,
  dailyBuckets,
  modelRows,
  projectRows,
  rangeDays,
  rangeFrom,
  sanitizePluginIds,
  sanitizeTrailSummary,
  tokenSlices,
  toolRows,
  toolTotals,
  topLevel,
  totalTokens,
} from "./data"
// SAFETY: 测试只供给聚合函数读取的字段。
const session = (value: Record<string, unknown>): SessionInfo => value as unknown as SessionInfo

const base = {
  id: "ses_1",
  projectID: "p1",
  cost: 0,
  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  time: { created: 0, updated: 0 },
  location: { directory: "/x" },
}

describe("rangeFrom 与 rangeDays", () => {
  test("all 没有起点；today 从本地零点起", () => {
    const noon = new Date("2026-12-09T12:30:00").getTime()

    expect(rangeFrom("all")).toBeUndefined()
    expect(rangeFrom("today", noon)).toBe(new Date("2026-12-09T00:00:00").getTime())
  })

  test("7 天和 30 天从当前时刻往回推，天数各有图表列数", () => {
    const now = 1_000_000_000_000

    expect(rangeFrom("7d", now)).toBe(now - 7 * 86_400_000)
    expect(rangeFrom("30d", now)).toBe(now - 30 * 86_400_000)
    expect(rangeDays("today")).toBe(1)
    expect(rangeDays("7d")).toBe(7)
    expect(rangeDays("30d")).toBe(30)
    expect(rangeDays("all")).toBe(14)
  })
})

describe("词元合计与缓存命中", () => {
  test("五个桶相加；缓存命中是读取占全部输入", () => {
    const t = { input: 100, output: 20, reasoning: 30, cache: { read: 850, write: 50 } }

    expect(totalTokens(t)).toBe(1050)
    expect(cacheHit(t)).toBeCloseTo(850 / 1000)
  })

  test("没有输入时缓存命中为 null", () => {
    expect(cacheHit({ input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } })).toBeNull()
  })

  test("统计聚合的五个计费桶原样给出", () => {
    const stats = { tokens: { input: 1, output: 2, reasoning: 3, cache: { read: 4, write: 5 } } } as Parameters<
      typeof tokenSlices
    >[0]

    expect(tokenSlices(stats).map((s) => s.value)).toEqual([1, 2, 3, 4, 5])
  })
})

describe("范围内的会话筛选", () => {
  const now = 100_000
  const inRange = session({ ...base, id: "a", time: { created: 0, updated: now } })
  const older = session({ ...base, id: "b", time: { created: 0, updated: now - 1000 } })
  const child = session({ ...base, id: "c", parentID: "a", time: { created: 0, updated: now } })

  test("topLevel 只要顶层且在范围内", () => {
    expect(topLevel([inRange, older, child], now - 500).map((s) => s.id)).toEqual(["a"])
  })

  test("childCount 只数范围内的子会话", () => {
    expect(childCount([inRange, older, child], now - 500)).toBe(1)
    expect(childCount([older], now - 500)).toBe(0)
  })
})

describe("每日归集", () => {
  test("按会话最后活动日归集 token 与费用，缺的日子是零", () => {
    const now = new Date("2026-12-09T15:00:00").getTime()
    const sessions = [
      session({ ...base, tokens: { input: 10, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }, cost: 0.5, time: { created: 0, updated: now } }),
      session({ ...base, tokens: { input: 5, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }, cost: 0.25, time: { created: 0, updated: now } }),
    ]
    const days = dailyBuckets(sessions, undefined, 3, now)

    expect(days.map((d) => d.key)).toEqual(["2026-12-07", "2026-12-08", "2026-12-09"])
    expect(days[2]).toEqual({ key: "2026-12-09", tokens: 15, cost: 0.75 })
    expect(days[0]).toEqual({ key: "2026-12-07", tokens: 0, cost: 0 })
  })

  test("范围外的会话不进任何一天", () => {
    const now = new Date("2026-12-09T15:00:00").getTime()
    const sessions = [session({ ...base, time: { created: 0, updated: now - 10 * 86_400_000 } })]

    expect(dailyBuckets(sessions, now - 86_400_000, 3, now).reduce((acc, d) => acc + d.tokens, 0)).toBe(0)
  })
})

describe("项目与工具、模型排行", () => {
  test("项目行聚合会话数与词元，token 多的在前", () => {
    const rows = projectRows(
      [
        session({ ...base, projectID: "big", tokens: { input: 200, output: 0, reasoning: 0, cache: { read: 0, write: 0 } } }),
        session({ ...base, projectID: "big", parentID: "x", tokens: { input: 50, output: 0, reasoning: 0, cache: { read: 0, write: 0 } } }),
        session({ ...base, projectID: "small", tokens: { input: 90, output: 0, reasoning: 0, cache: { read: 0, write: 0 } } }),
      ],
      undefined,
      [{ id: "big", name: "Big" }],
    )

    expect(rows.map((r) => [r.name, r.sessions, r.tokens])).toEqual([
      ["Big", 1, 250],
      ["small", 1, 90],
    ])
  })

  test("统计只有 detail 模式才给工具明细，失败数照带", () => {
    const detail = { tools: { mode: "detail", totals: { calls: 5, failed: 1 }, usage: [{ name: "read", calls: 3, failed: 1, durationP50: 250 }, { name: "bash", calls: 2, failed: 0 }] } } as Parameters<typeof toolRows>[0]

    expect(toolRows(detail).map((t) => t.name)).toEqual(["read", "bash"])
    expect(toolRows(detail)[0]?.durationP50).toBe(250)
    expect(toolRows(detail)[1]?.durationP50).toBeUndefined()
    expect(toolTotals(detail)).toEqual({ calls: 5, failed: 1 })

    const summary = { tools: { mode: "summary", totals: { calls: 5, failed: 1 } } } as Parameters<typeof toolRows>[0]

    expect(toolRows(summary)).toEqual([])
    expect(toolTotals(summary)).toEqual({ calls: 5, failed: 1 })
  })

  test("模型行拼 provider/model，按步骤数排序", () => {
    const stats = { models: [{ model: { providerID: "p", id: "b" }, steps: 2, cost: 0 }, { model: { providerID: "p", id: "a" }, steps: 9, cost: 1.5 }] } as Parameters<typeof modelRows>[0]

    expect(modelRows(stats).map((m) => [m.label, m.steps])).toEqual([["p/a", 9], ["p/b", 2]])
  })
})

describe("插件清单收窄", () => {
  const payload = {
    data: [
      { id: "token-meter", source: { type: "file" } },
      { id: "skill-trail" },
      { id: "" },
      null,
      { nope: 1 },
      "junk",
    ],
  }

  test("合法清单取字符串 id 集合，空/畸形行丢弃", () => {
    expect(sanitizePluginIds(payload)).toEqual(new Set(["token-meter", "skill-trail"]))
  })

  test("结构不对整体 undefined，提示宁缺毋错", () => {
    expect(sanitizePluginIds(undefined)).toBeUndefined()
    expect(sanitizePluginIds("nope")).toBeUndefined()
    expect(sanitizePluginIds({})).toBeUndefined()
    expect(sanitizePluginIds({ data: "x" })).toBeUndefined()
  })
})

describe("skill-trail RPC 载荷收窄", () => {
  const payload = {
    generatedAt: 1000,
    sessionCount: 2,
    recordCount: 3,
    windowFrom: 10,
    windowTo: 30,
    availableCount: 5,
    unusedBasis: "totals",
    lifetimeCoverage: { from: 10, to: 30 },
    unused: [{ id: "ghost-skill", name: "Ghost" }, null, { id: "" }, { id: "ok" }],
    skills: [
      {
        skillID: "code-review",
        name: "Code Review",
        total: 2,
        userTriggers: 1,
        modelTriggers: 1,
        errors: 0,
        sessions: 2,
        sessionIDs: ["s1", "s2"],
        lastUsedAt: 30,
        firstUsedAt: 10,
        agents: [{ agent: "build", count: 2 }],
        contexts: ["review this"],
        lifetime: { total: 7, userTriggers: 3, modelTriggers: 4, errors: 1, firstUsedAt: 10, lastUsedAt: 30 },
      },
    ],
  }

  test("合法载荷保留排行字段，终身计数从嵌套的 lifetime 取", () => {
    const t = sanitizeTrailSummary(payload)

    expect(t?.skills).toHaveLength(1)
    expect(t?.skills[0]).toEqual({
      skillID: "code-review",
      name: "Code Review",
      total: 2,
      lifetimeTotal: 7,
      userTriggers: 1,
      modelTriggers: 1,
      errors: 0,
      sessions: 2,
      sessionIDs: ["s1", "s2"],
    })
    expect(t?.windowFrom).toBe(10)
    expect(t?.lifetimeCoverage).toEqual({ from: 10, to: 30 })
    expect(t?.availableCount).toBe(5)
    expect(t?.unused).toEqual([{ id: "ghost-skill", name: "Ghost" }, { id: "ok", name: undefined }])
  })

  test("畸形载荷与畸形行整体丢弃，缺字段补默认值", () => {
    expect(sanitizeTrailSummary(undefined)).toBeUndefined()
    expect(sanitizeTrailSummary("nope")).toBeUndefined()
    expect(sanitizeTrailSummary({})).toBeUndefined()
    expect(sanitizeTrailSummary({ generatedAt: "x" })).toBeUndefined()

    const t = sanitizeTrailSummary({
      ...payload,
      skills: [payload.skills[0], null, "junk", { skillID: "" }, { skillID: "ok", total: 1 }],
    })

    expect(t?.skills.map((s) => s.skillID)).toEqual(["code-review", "ok"])
    // 行里没有 lifetime 时终身计数回落到窗口计数（未知终身 ≥ 已知窗口）
    expect(t?.skills[1]?.lifetimeTotal).toBe(1)
    expect(t?.skills[1]?.sessionIDs).toEqual([])
  })

  test("终身覆盖域起点非法时不给统计起点", () => {
    expect(sanitizeTrailSummary({ ...payload, lifetimeCoverage: { from: 0, to: 0 } })?.lifetimeCoverage).toBeUndefined()
    expect(sanitizeTrailSummary({ ...payload, lifetimeCoverage: { from: 30, to: 10 } })?.lifetimeCoverage).toBeUndefined()
  })
})
