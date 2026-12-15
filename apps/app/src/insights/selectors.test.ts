import { afterEach, describe, expect, setSystemTime, test } from "bun:test"
import type { SessionInfo, SessionStatsInfo } from "@opencode/client/promise"
import {
  dailyBuckets,
  modelRows,
  projectRows,
  rangeDays,
  tokenSlices,
  toolRows,
  toolTotals,
  topLevel,
  type PriceLookup,
  type SkillTrailSummary,
  type TokenMeterSummary,
} from "./data"
import {
  selectActiveKpis,
  selectActivityHeatmap,
  selectCostKpis,
  selectDailyUsage,
  selectIssueSessions,
  selectModelRanking,
  selectOutcomeKpis,
  selectProjectRanking,
  selectSessionCards,
  selectSessionGroups,
  selectSessionKpis,
  selectSkillKpis,
  selectSkillRanking,
  selectSlowTools,
  selectTokenComposition,
  selectTokenKpis,
  selectToolKpis,
  selectToolRanking,
  selectUnusedSkills,
} from "./selectors"

// SAFETY: 测试只供给选择器读取的字段。
const session = (value: Record<string, unknown>): SessionInfo => value as unknown as SessionInfo

const NOW = new Date("2026-12-09T15:00:00").getTime()
const DAY = 86_400_000

const base = {
  id: "s1",
  projectID: "p1",
  cost: 0,
  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  time: { created: 0, updated: NOW - 1000 },
  location: { directory: "/x" },
}

const sessions: SessionInfo[] = [
  session({
    ...base,
    id: "s1",
    projectID: "p1",
    title: "Alpha work",
    cost: 0.5,
    outcome: "failed",
    tokens: { input: 100, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: 0, updated: NOW - 1000 },
  }),
  session({
    ...base,
    id: "s2",
    projectID: "p1",
    title: "beta",
    cost: 0.1,
    outcome: "interrupted",
    tokens: { input: 50, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: 0, updated: NOW - 2000 },
  }),
  session({
    ...base,
    id: "s3",
    projectID: "p2",
    title: "Alpha old",
    cost: 0.2,
    tokens: { input: 500, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: 0, updated: NOW - 2 * DAY },
  }),
  session({
    ...base,
    id: "s4",
    projectID: "p1",
    parentID: "s1",
    title: "Alpha child",
    cost: 0,
    outcome: "failed",
    tokens: { input: 200, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: 0, updated: NOW },
  }),
  session({
    ...base,
    id: "s5",
    projectID: "p2",
    title: "Alpha old range",
    cost: 0.3,
    outcome: "failed",
    tokens: { input: 1000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: 0, updated: NOW - 10 * DAY },
  }),
]

const from = NOW - 7 * DAY
const projects = [
  { id: "p1", name: "One" },
  { id: "p2", name: "Two" },
]

const stats = {
  cost: 2,
  tokens: { input: 100, output: 20, reasoning: 30, cache: { read: 850, write: 50 } },
  activeDays: 4,
  streak: 2,
  prompts: 7,
  steps: 9,
  activity: [
    { date: "2026-12-08", steps: 12 },
    { date: "2026-12-09", steps: 30 },
  ],
  tools: {
    mode: "detail",
    totals: { calls: 10, failed: 3 },
    usage: [
      { name: "read", calls: 5, failed: 1, durationP50: 120 },
      { name: "bash", calls: 2, failed: 0, durationP50: 900 },
      { name: "edit", calls: 2, failed: 2, durationP50: 300 },
      { name: "write", calls: 1, failed: 0, durationP50: 2000 },
    ],
  },
  models: [
    {
      model: { providerID: "p", id: "m-b" },
      steps: 3,
      cost: 0,
      tokens: { input: 100, output: 10, reasoning: 0, cache: { read: 0, write: 0 } },
    },
    {
      model: { providerID: "p", id: "m-a" },
      steps: 5,
      cost: 1,
      tokens: { input: 100, output: 10, reasoning: 0, cache: { read: 0, write: 0 } },
    },
    {
      model: { providerID: "p", id: "m-c" },
      steps: 3,
      cost: 4,
      tokens: { input: 100, output: 10, reasoning: 0, cache: { read: 0, write: 0 } },
    },
  ],
} as unknown as SessionStatsInfo

const skillStats = {
  tools: {
    mode: "detail",
    usage: [{ name: "skill", calls: 5, failed: 1, succeeded: 4, durationP50: 120 }],
  },
} as unknown as SessionStatsInfo

const trail: SkillTrailSummary = {
  generatedAt: 5000,
  since: 1000,
  availableCount: 4,
  unused: [
    { id: "ghost", name: "Ghost" },
    { id: "idle", name: "Idle" },
    { id: "old" },
  ],
  skills: [
    { skillID: "a", name: "A", total: 5, errors: 1, sessionIDs: ["s1", "s2"] },
    { skillID: "c", name: "C", total: 4, errors: 0, sessionIDs: ["s3"] },
    { skillID: "b", name: "B", total: 2, errors: 2, sessionIDs: ["s2"] },
  ],
}

const meter: TokenMeterSummary = {
  generatedAt: 5000,
  firstAt: 1000,
  steps: 3,
  promptTotal: 300,
  reasoning: 50,
  output: 50,
  purposes: [
    { key: "tools", tokens: 120 },
    { key: "system", tokens: 80 },
    { key: "history", tokens: 50 },
    { key: "output", tokens: 30 },
    { key: "reasoning", tokens: 20 },
  ],
  sessions: [],
}

const priceOf: PriceLookup | undefined = undefined

afterEach(() => setSystemTime())

describe("KPI 与概览选择器", () => {
  test("会话 KPI、结局计数与现有口径一致（范围筛选、子会话、归档）", () => {
    expect(selectSessionKpis(sessions, from, new Set(["s3", "s4"]))).toEqual({
      top: 3,
      subagents: 1,
      archived: 1,
    })
    expect(selectSessionKpis(sessions, undefined)).toEqual({ top: 4, subagents: 1, archived: 0 })
    expect(selectOutcomeKpis(topLevel(sessions, from))).toEqual({ interrupted: 1, failed: 1 })
    expect(selectOutcomeKpis(topLevel(sessions, undefined))).toEqual({ interrupted: 1, failed: 2 })
  })

  test("词元、费用、工具、技能与活跃天数 KPI 与现有派生一致", () => {
    const tokens = selectTokenKpis(stats)

    expect(tokens.slices.map((s) => s.value)).toEqual([100, 20, 30, 850, 50])
    expect(tokens.total).toBe(1050)
    expect(tokens.cachePct).toBe("85.0%")
    expect(selectTokenKpis(undefined)).toEqual({ slices: tokenSlices(undefined), total: 0, cachePct: null })

    expect(selectCostKpis(stats, priceOf)).toEqual({ total: 2, actual: 2, reference: 0 })
    expect(selectToolKpis(stats)).toEqual(toolTotals(stats))
    expect(selectSkillKpis(skillStats)).toEqual({
      calls: 5,
      failed: 1,
      succeeded: 4,
      durationP50: 120,
    })
    expect(selectSkillKpis(stats)).toBeUndefined()
    expect(selectSkillKpis(undefined)).toBeUndefined()
    expect(selectActiveKpis(stats)).toEqual({ activeDays: 4, streak: 2 })
    expect(selectActiveKpis(undefined)).toEqual({ activeDays: 0, streak: 0 })
  })

  test("热力格选择器沿用统计聚合的按日步骤数", () => {
    expect(selectActivityHeatmap(stats, { metric: "steps" })).toEqual(stats.activity)
    expect(selectActivityHeatmap(undefined, { metric: "steps" })).toEqual([])
  })
})

describe("每日用量选择器", () => {
  test("默认 both 与现有每日归集完全一致", () => {
    setSystemTime(NOW)

    const expected = dailyBuckets(sessions, from, rangeDays("7d"), NOW, priceOf)
    const selected = selectDailyUsage(sessions, from, "7d", priceOf, { metric: "both" })

    expect(selected).toEqual(expected)
    expect(selected).toHaveLength(7)
    expect(selected[6]?.tokens).toBe(350)
    expect(selected[6]?.cost).toBeCloseTo(0.6)
  })

  test("tokens / cost 参数只保留对应序列", () => {
    setSystemTime(NOW)

    const both = selectDailyUsage(sessions, from, "7d", priceOf, { metric: "both" })
    const tokens = selectDailyUsage(sessions, from, "7d", priceOf, { metric: "tokens" })
    const cost = selectDailyUsage(sessions, from, "7d", priceOf, { metric: "cost" })

    expect(tokens.map((day) => day.tokens)).toEqual(both.map((day) => day.tokens))
    expect(tokens.every((day) => day.cost === 0)).toBe(true)
    expect(cost.map((day) => day.cost)).toEqual(both.map((day) => day.cost))
    expect(cost.every((day) => day.tokens === 0)).toBe(true)
  })

  test("week 时间粒度按周一对齐聚合，总量不变", () => {
    setSystemTime(NOW)

    const daily = selectDailyUsage(sessions, from, "30d", priceOf, { metric: "both", granularity: "day" })
    const weekly = selectDailyUsage(sessions, from, "30d", priceOf, { metric: "both", granularity: "week" })

    expect(weekly.length).toBeLessThan(daily.length)
    expect(weekly.reduce((acc, day) => acc + day.tokens, 0)).toBe(daily.reduce((acc, day) => acc + day.tokens, 0))
    expect(weekly.reduce((acc, day) => acc + day.cost, 0)).toBeCloseTo(
      daily.reduce((acc, day) => acc + day.cost, 0),
    )
    for (const bucket of weekly) {
      const [year, month, date] = bucket.key.split("-").map(Number)
      expect(new Date(year!, month! - 1, date!).getDay()).toBe(1)
    }
  })
})

describe("排行选择器", () => {
  test("工具排行默认按调用次数且与现状一致，可切失败数/失败率与 topN", () => {
    const rows = toolRows(stats)

    expect(selectToolRanking(rows, { metric: "calls", topN: 10 })).toEqual(rows.slice(0, 10))
    expect(selectToolRanking(rows, { metric: "calls", topN: 2 }).map((row) => row.name)).toEqual(["read", "bash"])
    expect(selectToolRanking(rows, { metric: "failed", topN: 10 }).map((row) => row.name)).toEqual([
      "edit",
      "read",
      "bash",
      "write",
    ])
    expect(selectToolRanking(rows, { metric: "failureRate", topN: 2 }).map((row) => row.name)).toEqual(["edit", "read"])
    expect(selectToolRanking(rows, { metric: "calls", topN: 10, sort: "asc" }).map((row) => row.name)).toEqual([
      "write",
      "bash",
      "edit",
      "read",
    ])
  })

  test("项目排行默认按词元且与现状一致，可切会话数/费用与 topN", () => {
    const rows = projectRows(sessions, from, projects, priceOf)

    expect(selectProjectRanking(rows, { metric: "tokens", topN: 10 })).toEqual(rows.slice(0, 10))
    expect(selectProjectRanking(rows, { metric: "tokens", topN: 10 }).map((row) => row.name)).toEqual(["Two", "One"])
    expect(selectProjectRanking(rows, { metric: "sessions", topN: 10 }).map((row) => row.name)).toEqual(["One", "Two"])
    expect(selectProjectRanking(rows, { metric: "cost", topN: 10 }).map((row) => row.name)).toEqual(["One", "Two"])
    expect(selectProjectRanking(rows, { metric: "tokens", topN: 1 }).map((row) => row.name)).toEqual(["Two"])
  })

  test("模型排行默认按步骤数且与现状一致，可切费用与 topN", () => {
    const rows = modelRows(stats, priceOf)

    expect(selectModelRanking(rows, { metric: "steps", topN: 10 })).toEqual(rows.slice(0, 10))
    expect(selectModelRanking(rows, { metric: "steps", topN: 10 }).map((row) => row.label)).toEqual([
      "p/m-a",
      "p/m-b",
      "p/m-c",
    ])
    expect(selectModelRanking(rows, { metric: "cost", topN: 10 }).map((row) => row.label)).toEqual([
      "p/m-c",
      "p/m-a",
      "p/m-b",
    ])
    expect(selectModelRanking(rows, { metric: "steps", topN: 2 })).toHaveLength(2)
    expect(selectModelRanking(rows, { metric: "steps", topN: 10, sort: "asc" }).map((row) => row.label)).toEqual([
      "p/m-b",
      "p/m-c",
      "p/m-a",
    ])
    expect(selectModelRanking(rows, { metric: "steps", topN: 10, groupBy: "model" })).toEqual(rows.slice(0, 10))

    const providerRows = [
      { label: "alpha/m1", steps: 2, cost: 1, costKind: "actual" as const },
      { label: "alpha/m2", steps: 3, cost: 0, costKind: "reference" as const },
      { label: "beta/m1", steps: 1, cost: 0, costKind: "plan" as const },
    ]

    expect(selectModelRanking(providerRows, { metric: "steps", topN: 10, groupBy: "provider" })).toEqual([
      { label: "alpha", steps: 5, cost: 1, costKind: "actual" },
      { label: "beta", steps: 1, cost: 0, costKind: "plan" },
    ])
    expect(selectModelRanking(providerRows, { metric: "steps", topN: 1, groupBy: "provider" })).toHaveLength(1)
  })

  test("技能排行默认按加载次数且保持插件顺序，可切失败数/失败率与 topN", () => {
    expect(selectSkillRanking(trail, { metric: "loads", topN: 10 }).map((row) => row.skillID)).toEqual(["a", "c", "b"])
    expect(selectSkillRanking(trail, { metric: "loads", topN: 2 }).map((row) => row.skillID)).toEqual(["a", "c"])
    expect(selectSkillRanking(trail, { metric: "errors", topN: 10 }).map((row) => row.skillID)).toEqual(["b", "a", "c"])
    expect(selectSkillRanking(trail, { metric: "failureRate", topN: 2 }).map((row) => row.skillID)).toEqual(["b", "a"])
    expect(selectSkillRanking(undefined, { metric: "loads", topN: 10 })).toEqual([])
    expect(selectSkillRanking(trail, { metric: "loads", topN: 10, sort: "asc" }).map((row) => row.skillID)).toEqual([
      "b",
      "c",
      "a",
    ])
  })
})

describe("体检信号选择器", () => {
  test("异常会话默认筛失败/中断、最近在前、取前 10，与现状一致", () => {
    const current = topLevel(sessions, from)
      .filter((s) => s.outcome === "failed" || s.outcome === "interrupted")
      .sort((a, b) => b.time.updated - a.time.updated)
      .slice(0, 10)

    expect(selectIssueSessions(sessions, from, { outcomes: ["failed", "interrupted"], topN: 10, order: "recent" })).toEqual(
      current,
    )
    expect(
      selectIssueSessions(sessions, from, { outcomes: ["failed"], topN: 10, order: "recent" }).map((s) => s.id),
    ).toEqual(["s1"])
    expect(
      selectIssueSessions(sessions, from, { outcomes: ["failed", "interrupted"], topN: 10, order: "oldest" }).map(
        (s) => s.id,
      ),
    ).toEqual(["s2", "s1"])
    expect(
      selectIssueSessions(sessions, from, { outcomes: ["failed", "interrupted"], topN: 1, order: "recent" }).map(
        (s) => s.id,
      ),
    ).toEqual(["s1"])
  })

  test("慢工具默认按中位耗时筛选并排序，可改按调用次数与 topN", () => {
    const rows = toolRows(stats)
    const current = rows
      .filter((t) => t.durationP50 !== undefined && t.calls > 0)
      .sort((a, b) => (b.durationP50 ?? 0) - (a.durationP50 ?? 0))
      .slice(0, 10)

    expect(selectSlowTools(rows, { metric: "durationP50", topN: 10 })).toEqual(current)
    expect(selectSlowTools(rows, { metric: "durationP50", topN: 10 }).map((t) => t.name)).toEqual([
      "write",
      "bash",
      "edit",
      "read",
    ])
    expect(selectSlowTools(rows, { metric: "calls", topN: 2 }).map((t) => t.name)).toEqual(["read", "bash"])
    expect(selectSlowTools(rows, { metric: "durationP50", topN: 10, sort: "asc" }).map((t) => t.name)).toEqual([
      "read",
      "edit",
      "bash",
      "write",
    ])
  })

  test("未触发技能默认全部展示，可截断；技能清单不可用时为空", () => {
    expect(selectUnusedSkills(trail, { topN: null })).toEqual(trail.unused)
    expect(selectUnusedSkills(trail, { topN: null })).not.toBe(trail.unused)
    expect(selectUnusedSkills(trail, { topN: 2 })).toEqual(trail.unused.slice(0, 2))
    expect(selectUnusedSkills({ ...trail, availableCount: 0 }, { topN: null })).toEqual([])
    expect(selectUnusedSkills(undefined, { topN: null })).toEqual([])
  })
})

describe("词元构成选择器", () => {
  test("默认 auto 在有用途归因时走 meter，汇总与截断与现状一致", () => {
    const result = selectTokenComposition(stats, meter, { source: "auto", topN: 10 })

    expect(result.mode).toBe("meter")
    expect(result.purposes).toEqual(meter.purposes)
    expect(result.purposesTotal).toBe(300)
    expect(result.maxPurposeTokens).toBe(120)
    expect(result.firstAt).toBe(1000)
    expect(result.generatedAt).toBe(5000)
    expect(result.slices).toEqual(tokenSlices(stats))
    expect(result.total).toBe(1050)
  })

  test("topN 只截断展示行，占比分母与横条最大值仍按全部用途计算", () => {
    const result = selectTokenComposition(stats, meter, { source: "auto", topN: 2 })

    expect(result.mode).toBe("meter")
    expect(result.purposes.map((p) => p.key)).toEqual(["tools", "system"])
    expect(result.allPurposes).toEqual(meter.purposes)
    expect(result.purposesTotal).toBe(300)
    expect(result.maxPurposeTokens).toBe(120)
  })

  test("无归因数据或显式 billing 时回落计费桶，显式 meter 缺数据也回落", () => {
    const expectedSlices = tokenSlices(stats)

    const noMeter = selectTokenComposition(stats, undefined, { source: "auto", topN: 10 })

    expect(noMeter.mode).toBe("billing")
    expect(noMeter.purposes).toEqual([])
    expect(noMeter.allPurposes).toEqual([])
    expect(noMeter.slices).toEqual(expectedSlices)
    expect(noMeter.total).toBe(1050)

    const billing = selectTokenComposition(stats, meter, { source: "billing", topN: 10 })

    expect(billing.mode).toBe("billing")
    expect(billing.slices).toEqual(expectedSlices)

    const forcedMeter = selectTokenComposition(stats, undefined, { source: "meter", topN: 10 })

    expect(forcedMeter.mode).toBe("billing")
  })
})

describe("会话列表选择器", () => {
  test("默认 recent、无搜索/技能筛选、不截断，与现有会话卡片逻辑一致", () => {
    const cards = selectSessionCards(sessions, from, { sort: "recent", topN: null })

    expect(cards.map((s) => s.id)).toEqual(["s1", "s2", "s3"])
    expect(cards.map((s) => s.id)).toEqual(
      topLevel(sessions, from)
        .sort((a, b) => b.time.updated - a.time.updated)
        .map((s) => s.id),
    )
  })

  test("搜索不分大小写只匹配标题，技能筛选按会话集合交集", () => {
    const params = { sort: "recent" as const, topN: null }

    expect(selectSessionCards(sessions, from, params, { search: "  alpha " }).map((s) => s.id)).toEqual(["s1", "s3"])
    expect(selectSessionCards(sessions, from, params, { skillSessionIDs: ["s2", "s3"] }).map((s) => s.id)).toEqual([
      "s2",
      "s3",
    ])
    expect(
      selectSessionCards(sessions, from, params, { search: "alpha", skillSessionIDs: ["s3"] }).map((s) => s.id),
    ).toEqual(["s3"])
    expect(selectSessionCards(sessions, from, params, { skillSessionIDs: [] })).toEqual([])
  })

  test("按词元/费用排序、UI 覆盖排序与配置 topN 截断", () => {
    expect(selectSessionCards(sessions, from, { sort: "tokens", topN: null }).map((s) => s.id)).toEqual([
      "s3",
      "s1",
      "s2",
    ])
    expect(selectSessionCards(sessions, from, { sort: "cost", topN: null }).map((s) => s.id)).toEqual([
      "s1",
      "s3",
      "s2",
    ])
    expect(
      selectSessionCards(sessions, from, { sort: "recent", topN: null }, { sort: "cost" }).map((s) => s.id),
    ).toEqual(["s1", "s3", "s2"])
    expect(selectSessionCards(sessions, from, { sort: "recent", topN: 2 }).map((s) => s.id)).toEqual(["s1", "s2"])
  })

  test("会话分组维度：none 单组，project/model/outcome 按维度拆组且组内顺序不变", () => {
    const cards = selectSessionCards(sessions, from, { sort: "recent", topN: null })

    expect(selectSessionGroups(cards, undefined)).toEqual([{ key: "all", sessions: cards }])
    expect(selectSessionGroups(cards, "none")).toEqual([{ key: "all", sessions: cards }])
    expect(
      selectSessionGroups(cards, "project").map((group) => [group.key, group.sessions.map((s) => s.id)]),
    ).toEqual([
      ["p1", ["s1", "s2"]],
      ["p2", ["s3"]],
    ])
    expect(
      selectSessionGroups(cards, "outcome").map((group) => [group.key, group.sessions.map((s) => s.id)]),
    ).toEqual([
      ["failed", ["s1"]],
      ["interrupted", ["s2"]],
      ["", ["s3"]],
    ])

    const modeled = [
      session({ ...base, id: "m1", model: { providerID: "p1", id: "a" } }),
      session({ ...base, id: "m2", model: { providerID: "p1", id: "a" } }),
      session({ ...base, id: "m3", model: { providerID: "p2", id: "b" } }),
      session({ ...base, id: "m4" }),
    ]

    expect(
      selectSessionGroups(modeled, "model").map((group) => [group.key, group.sessions.map((s) => s.id)]),
    ).toEqual([
      ["p1/a", ["m1", "m2"]],
      ["p2/b", ["m3"]],
      ["", ["m4"]],
    ])
    expect(selectSessionGroups([], "project")).toEqual([])
  })
})
