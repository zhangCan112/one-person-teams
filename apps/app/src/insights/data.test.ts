import { describe, expect, test } from "bun:test"
import type { SessionInfo } from "@opencode/client/promise"
import { officialPriceMap, resolveActiveReferencePrice } from "@/settings/pricing/model"
import {
  cacheHit,
  childCount,
  dailyBuckets,
  fetchCore,
  mergeSessions,
  modelRows,
  projectRows,
  rangeDays,
  rangeFrom,
  sanitizePluginIds,
  sanitizeTrailSummary,
  sessionResolvedCost,
  statsCostSummary,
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

describe("会话列表合并与首取", () => {
  test("活动列表与归档列表重叠时按 id 去重，并保留活动项", () => {
    const activeOnly = session({ ...base, id: "a" })
    const archivedInActive = session({ ...base, id: "b", title: "active copy" })
    const archivedFromArchive = session({ ...base, id: "b", title: "archived copy" })
    const archivedOnly = session({ ...base, id: "c" })
    const merged = mergeSessions([activeOnly, archivedInActive], [archivedFromArchive, archivedOnly])

    expect(merged.map((item) => item.id)).toEqual(["a", "b", "c"])
    expect(merged[1]?.title).toBe("active copy")
  })

  test("fetchCore 同时发出统计与两路会话请求，活动列表明确排除归档，结果按 id 去重", async () => {
    let listCalls = 0
    let releaseStats!: () => void
    const statsGate = new Promise<void>((resolve) => {
      releaseStats = resolve
    })
    const active = session({ ...base, id: "a" })
    const archivedInArchive = session({ ...base, id: "b", title: "archived copy" })
    const archivedAlsoActive = session({ ...base, id: "b", title: "active copy" })
    const calls: Array<{ archived?: boolean }> = []
    const client = {
      experimental: {
        session: {
          stats: async () => {
            await statsGate
            return { prompts: 1, steps: 2 } as never
          },
        },
      },
      session: {
        list: async (query: { archived?: boolean }) => {
          calls.push({ archived: query.archived })
          listCalls++
          if (listCalls === 2) releaseStats()
          return {
            data: query.archived ? [archivedInArchive] : [active, archivedAlsoActive],
            cursor: {},
          } as never
        },
      },
    }

    const result = await fetchCore(client as never, undefined, new AbortController().signal)

    expect(calls.sort((a, b) => Number(a.archived) - Number(b.archived))).toEqual([
      { archived: false },
      { archived: true },
    ])
    expect(result.sessions.map((item) => [item.id, item.title])).toEqual([
      ["a", undefined],
      ["b", "active copy"],
    ])
    expect([...result.archivedIds]).toEqual(["b"])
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

  test("模型行拼 provider/model，按步骤数排序，并按分模型 Token 精确折算参考价（含目录有价但服务端记零的套餐模型）", () => {
    const stats = {
      cost: 1.5,
      models: [
        {
          model: { providerID: "zhipuai-coding-plan", id: "glm-5.4" },
          steps: 2,
          cost: 0,
          tokens: { input: 1_000_000, output: 200_000, reasoning: 300_000, cache: { read: 500_000, write: 0 } },
        },
        {
          model: { providerID: "anthropic", id: "claude-sonnet-4" },
          steps: 9,
          cost: 1.5,
          tokens: { input: 100_000, output: 50_000, reasoning: 0, cache: { read: 0, write: 0 } },
        },
        {
          model: { providerID: "opencode-go", id: "glm-5.3-flash" },
          steps: 4,
          cost: 0,
          tokens: { input: 2_000_000, output: 400_000, reasoning: 600_000, cache: { read: 10_000_000, write: 0 } },
        },
        {
          model: { providerID: "opencode", id: "free" },
          steps: 1,
          cost: 0,
          tokens: { input: 50_000, output: 10_000, reasoning: 0, cache: { read: 0, write: 0 } },
        },
      ],
    } as Parameters<typeof modelRows>[0]

    const officialPrices = officialPriceMap([
      {
        providerID: "anthropic",
        id: "claude-sonnet-4",
        status: "active",
        cost: [{ input: 3, output: 15, cache: { read: 0.3, write: 3.75 } }],
      },
      {
        providerID: "opencode-go",
        id: "glm-5.3-flash",
        status: "active",
        cost: [{ input: 0.15, output: 0.5, cache: { read: 0.03, write: 0 } }],
      },
      {
        providerID: "zhipuai-coding-plan",
        id: "glm-5.4",
        status: "active",
        cost: [{ input: 0, output: 0, cache: { read: 0, write: 0 } }],
      },
    ])
    const stored = {
      "zhipuai-coding-plan/glm-5.4": { input: 1, output: 4, cacheRead: 0.2 },
      // Stale user entry for a model that now carries official pricing; ignored in favor of official cost / catalog.
      "anthropic/claude-sonnet-4": { input: 99, output: 99, cacheRead: 99, cacheWrite: 99 },
    }
    const priceOf = (ref: { providerID: string; modelID: string }) =>
      resolveActiveReferencePrice(stored, officialPrices, ref)

    const rows = modelRows(stats, priceOf)
    expect(rows.map((m) => [m.label, m.steps, m.costKind])).toEqual([
      ["anthropic/claude-sonnet-4", 9, "actual"],
      ["opencode-go/glm-5.3-flash", 4, "reference"],
      ["zhipuai-coding-plan/glm-5.4", 2, "reference"],
      ["opencode/free", 1, "plan"],
    ])
    expect(rows[0]?.cost).toBeCloseTo(1.5, 6)
    // opencode-go/glm-5.3-flash: 2M*$0.15 + (0.4M+0.6M)*$0.5 + 10M*$0.03 = 0.3 + 0.5 + 0.3 = 1.1
    expect(rows[1]?.cost).toBeCloseTo(1.1, 6)
    // zhipuai-coding-plan/glm-5.4: 1M*$1 + (0.2M+0.3M)*$4 + 0.5M*$0.2 = 3.1
    expect(rows[2]?.cost).toBeCloseTo(3.1, 6)
    expect(rows[3]?.cost).toBe(0)

    const summary = statsCostSummary(stats, priceOf)
    expect(summary.actual).toBeCloseTo(1.5, 6)
    expect(summary.reference).toBeCloseTo(4.2, 6)
    expect(summary.total).toBeCloseTo(5.7, 6)

    const refSession = session({
      ...base,
      cost: 0,
      model: { providerID: "zhipuai-coding-plan", id: "glm-5.4" },
      tokens: { input: 1_000_000, output: 200_000, reasoning: 300_000, cache: { read: 500_000, write: 0 } },
    })
    expect(sessionResolvedCost(refSession, priceOf)).toEqual({ kind: "reference", amount: 3.1 })

    const goSession = session({
      ...base,
      cost: 0,
      model: { providerID: "opencode-go", id: "glm-5.3-flash" },
      tokens: { input: 2_000_000, output: 400_000, reasoning: 600_000, cache: { read: 10_000_000, write: 0 } },
    })
    expect(sessionResolvedCost(goSession, priceOf)).toEqual({ kind: "reference", amount: 1.1 })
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
    since: 10,
    availableCount: 5,
    unused: [{ id: "ghost-skill", name: "Ghost" }, null, { id: "" }, { id: "ok" }],
    skills: [
      {
        skillID: "code-review",
        name: "Code Review",
        total: 7,
        errors: 1,
        sessionIDs: ["s1", "s2"],
      },
    ],
  }

  test("合法载荷保留排行字段", () => {
    const t = sanitizeTrailSummary(payload)

    expect(t?.skills).toEqual([{ skillID: "code-review", name: "Code Review", total: 7, errors: 1, sessionIDs: ["s1", "s2"] }])
    expect(t?.since).toBe(10)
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
      skills: [payload.skills[0], null, "junk", { skillID: "" }, { skillID: "no-total" }, { skillID: "ok", total: 1 }],
    })

    // 没有加载次数的行留不得（排行与横条都靠它）
    expect(t?.skills.map((s) => s.skillID)).toEqual(["code-review", "ok"])
    expect(t?.skills[1]).toEqual({ skillID: "ok", total: 1, errors: 0, sessionIDs: [] })
  })

  test("统计起点非法时不给", () => {
    expect(sanitizeTrailSummary({ ...payload, since: 0 })?.since).toBeUndefined()
    expect(sanitizeTrailSummary({ ...payload, since: "x" })?.since).toBeUndefined()
    expect(sanitizeTrailSummary({ ...payload, since: undefined })?.since).toBeUndefined()
  })
})
