/**
 * 洞察页的控制器：服务器与时间范围的选择、统计与会话全量的读取，以及各
 * 卡片的派生数据。数据全部来自官方公开接口，页面不写任何东西。
 */
import { displayName } from "@opt-harness/ui/project-avatar"
import { useQueries } from "@tanstack/solid-query"
import { createEffect, createMemo, startTransition } from "solid-js"
import { createStore } from "solid-js/store"
import { Schema } from "effect"
import type { SessionInfo, SessionStatsInfo } from "@opencode/client/promise"
import { useLanguage } from "@/runtime/i18n/language"
import { Persistence } from "@/runtime/persistence/schema"
import { persisted } from "@/runtime/persistence/storage"
import { ServerConnection, serverLabel, useServers } from "@/runtime/server/registry"
import { useGlobal } from "@/runtime/server/runtime"
import { useSettings } from "@/settings/model"
import { officialPriceMap, resolveActiveReferencePrice } from "@/settings/pricing/model"
import { useTabs } from "@/shell/tabs/tabs"
import {
  RANGES,
  childCount,
  dailyBuckets,
  fetchCore,
  fetchServerPlugins,
  fetchSkillTrail,
  fetchTokenMeter,
  modelRows,
  projectRows,
  rangeDays,
  rangeFrom,
  sessionResolvedCost,
  skillUsage,
  statsCostSummary,
  tokenSlices,
  toolRows,
  toolTotals,
  topLevel,
  totalTokens,
} from "./data"
import type { PriceLookup, RangeKey, SkillTrailSummary, TokenMeterSummary } from "./data"

const prefsSchema = Persistence.struct({ range: Schema.Literals(["today", "7d", "30d", "all"]) })

export function createInsightsController() {
  const language = useLanguage()
  const global = useGlobal()
  const servers = useServers()
  const settings = useSettings()
  const tabs = useTabs()

  const [prefs, setPrefs] = persisted("insights.prefs", prefsSchema, { range: "7d" })

  const range = () => prefs.range
  const setRange = (r: RangeKey) => setPrefs("range", r)

  // 已连上的服务器；每台的连接断了就先不列。
  const connections = createMemo(() =>
    servers.visible.flatMap((conn) => {
      const key = ServerConnection.key(conn)
      const ctx = global.serverCtx(key)

      if (!ctx || ctx.sdk.connection.status() !== "connected") return []

      return [{ key, label: serverLabel(conn), ctx }]
    }),
  )

  const [local, setLocal] = createStore<{ server?: ServerConnection.Key }>({})

  const serverKey = (): ServerConnection.Key | undefined => {
    const chosen = local.server
    const list = connections()

    if (chosen && list.some((item) => item.key === chosen)) return chosen

    return list[0]?.key
  }

  const serverOptions = () => connections().map((item) => ({ key: item.key, label: item.label }))

  const setServer = (key: string) => {
    const hit = connections().find((item) => item.key === key)

    if (hit) setLocal("server", hit.key)
  }

  const selected = createMemo(() => connections().find((item) => item.key === serverKey()))

  // Ensure the selected server's model catalog is loaded so official catalog unit prices both supersede stale user
  // reference entries and provide fallback reference estimation for zero-cost subscription models (e.g. `opencode-go`).
  createEffect(() => {
    const data = selected()?.ctx.data

    if (!data || data.location.model.list() !== undefined) return
    void data.location
      .syncInfo()
      .then(() => data.location.model.sync(data.location.default()))
      .catch(() => undefined)
  })

  const officialPrices = createMemo(() => officialPriceMap(selected()?.ctx.data.location.model.list()))
  const priceOf: PriceLookup = (model) =>
    resolveActiveReferencePrice(settings.modelPricing.raw(), officialPrices(), model)

  const from = () => rangeFrom(range())

  // 四组查询同一份读取策略。每次进入洞察页都重读（refetchOnMount: "always"）：页面是「进来这一刻」
  // 的数据，新聊的会话和它的环回来就看得到，不用刷新整个页面；整页数据一次约 170ms。重读期间
  // 保留上一份（gcTime 无限），不闪加载态；窗口聚焦不重读（staleTime 无限）；换范围走新键。
  const readPolicy = {
    retry: false,
    refetchOnMount: "always",
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: Number.POSITIVE_INFINITY,
  } as const

  // 每台已连的服务器一份核心数据（统计聚合 + 全量会话）；换范围就换键重读。
  const queries = useQueries(() => ({
    queries: connections().map((item) => ({
      queryKey: [item.ctx.sdk.scope, "insights.core", from()] as const,
      queryFn: ({ signal }: { signal: AbortSignal }) => fetchCore(item.ctx.sdk.api, from(), signal),
      ...readPolicy,
      // 换范围的瞬间保留上一份，新数据到了再换，页面不闪空。
      placeholderData: (previous: { stats: SessionStatsInfo; sessions: unknown[]; archivedIds: Set<string> } | undefined) => previous,
    })),
  }))

  const coreQuery = () => queries[connections().findIndex((item) => item.key === serverKey())]

  const core = () => (coreQuery()?.isSuccess ? coreQuery()?.data : undefined)
  const loading = () => !coreQuery() || coreQuery()?.isPending
  const failed = () => coreQuery()?.isError

  const retry = () => void coreQuery()?.refetch()

  const stats = () => core()?.stats

  // skill-trail 插件的按技能细分（每台服务器一份）。插件没装载/失败/畸形都是
  // undefined，技能卡回落到统计口径；与核心数据同一份读取策略，失败不显错。
  // 范围进查询键与取数：换范围走新键重读，技能排行跟着所选范围变。
  const trailQueries = useQueries(() => ({
    queries: connections().map((item) => ({
      queryKey: [item.ctx.sdk.scope, "insights.skillTrail", from() ?? "all"] as const,
      queryFn: ({ signal }: { signal: AbortSignal }) => fetchSkillTrail(item.ctx.sdk.api, from(), signal),
      ...readPolicy,
      placeholderData: (previous: SkillTrailSummary | undefined) => previous,
    })),
  }))

  const trailQuery = () => trailQueries[connections().findIndex((item) => item.key === serverKey())]
  const trail = createMemo(() => (trailQuery()?.isSuccess ? trailQuery()?.data : undefined))

  // token-meter 插件的按用途归因（每台服务器一份）。插件没装载/失败/还没记到数据都是
  // undefined，词元卡回落到计费桶口径；与核心数据同一份读取策略，失败不显错。
  const meterQueries = useQueries(() => ({
    queries: connections().map((item) => ({
      queryKey: [item.ctx.sdk.scope, "insights.tokenMeter"] as const,
      queryFn: ({ signal }: { signal: AbortSignal }) => fetchTokenMeter(item.ctx.sdk.api, signal),
      ...readPolicy,
      placeholderData: (previous: TokenMeterSummary | undefined) => previous,
    })),
  }))

  const meterQuery = () => meterQueries[connections().findIndex((item) => item.key === serverKey())]
  const meter = createMemo(() => (meterQuery()?.isSuccess ? meterQuery()?.data : undefined))

  /** 会话卡迷你环用：sessionID → 用途构成（插件明细窗内的会话才有）。 */
  const meterBySession = createMemo(() => {
    const m = meter()

    return m !== undefined ? new Map(m.sessions.map((s) => [s.sessionID, s.purposes])) : undefined
  })

  // 托管服务的插件清单（每台一份）：所选服务器有没有 token-meter，会话工具栏的「无归因」
  // 提示用它。清单取不到就是 undefined，提示不显示；与核心数据同一份读取策略。
  const pluginQueries = useQueries(() => ({
    queries: connections().map((item) => ({
      queryKey: [item.ctx.sdk.scope, "insights.serverPlugins"] as const,
      queryFn: ({ signal }: { signal: AbortSignal }) => fetchServerPlugins(item.ctx.sdk.api, signal),
      ...readPolicy,
      placeholderData: (previous: Set<string> | undefined) => previous,
    })),
  }))

  const pluginQuery = () => pluginQueries[connections().findIndex((item) => item.key === serverKey())]

  /** undefined = 清单未知（不提示）；false = 该服务器没有 token-meter（提示）。 */
  const hasTokenMeter = createMemo(() => {
    const plugins = pluginQuery()?.isSuccess ? pluginQuery()?.data : undefined

    return plugins !== undefined ? plugins.has("token-meter") : undefined
  })

  // 会话全量（含归档），来自分页拉取，与统计同源。
  const sessions = createMemo(() => core()?.sessions ?? [])

  // 声明序要在 archivedCount 之前：createMemo 创建时同步执行回调，核心数据有缓存时
  // 回调首跑就走进 filter，晚声明的 const 会 TDZ（「Cannot access before initialization」）。
  const inRange = (s: { time: { updated: number } }) => {
    const f = from()

    return f === undefined || s.time.updated >= f
  }

  const archivedCount = createMemo(() => {
    const ids = core()?.archivedIds

    if (!ids) return 0

    return sessions().filter((s) => ids.has(s.id) && !s.parentID && inRange(s)).length
  })

  const top = createMemo(() => topLevel(sessions(), from()))
  const children = createMemo(() => childCount(sessions(), from()))

  const projectNames = createMemo(() => new Map((selected()?.ctx.projects.list() ?? []).map((p) => [p.id, displayName(p)])))
  const projectOf = (id: string) => projectNames().get(id) ?? id.slice(0, 12)

  const projectList = createMemo(() => [...projectNames()].map(([id, name]) => ({ id, name })))
  const projects = createMemo(() => projectRows(sessions(), from(), projectList(), priceOf))

  const days = createMemo(() => dailyBuckets(sessions(), from(), rangeDays(range()), undefined, priceOf))

  const tools = createMemo(() => toolRows(stats()))
  const totals = createMemo(() => toolTotals(stats()))
  const skill = createMemo(() => skillUsage(stats()))
  const models = createMemo(() => modelRows(stats(), priceOf))
  const costSummary = createMemo(() => statsCostSummary(stats(), priceOf))
  const sessionCostOf = (s: SessionInfo) => sessionResolvedCost(s, priceOf)
  const slices = createMemo(() => tokenSlices(stats()))
  const heat = () => stats()?.activity ?? []

  // —— 体检信号（目标：从统计里发现 Agent 可能的问题） ——

  /** 范围内中断的顶层会话数。 */
  const interrupted = createMemo(() => top().filter((s) => s.outcome === "interrupted").length)

  /** 范围内失败的顶层会话数。 */
  const failedSessions = createMemo(() => top().filter((s) => s.outcome === "failed").length)

  /** 异常会话（中断/失败），最近的在前；点击直达会话。 */
  const issues = createMemo(() =>
    top()
      .filter((s) => s.outcome === "failed" || s.outcome === "interrupted")
      .sort((a, b) => b.time.updated - a.time.updated)
      .slice(0, 10),
  )

  /** 慢工具：按中位执行耗时，最慢的在前。 */
  const slowTools = createMemo(() =>
    tools()
      .filter((t) => t.durationP50 !== undefined && t.calls > 0)
      .sort((a, b) => (b.durationP50 ?? 0) - (a.durationP50 ?? 0))
      .slice(0, 10),
  )

  /** 从未触发的技能（agent 从不自行选用——描述可能没写好）；技能清单不可用时为空。 */
  const unusedSkills = createMemo(() => {
    const t = trail()

    return t !== undefined && t.availableCount > 0 ? t.unused : []
  })

  const tokensTotal = createMemo(() => slices().reduce((acc, s) => acc + s.value, 0))

  const cachePct = createMemo(() => {
    const t = stats()?.tokens

    if (!t) return null

    const read = t.cache?.read ?? 0

    return ((read / ((t.input ?? 0) + read + (t.cache?.write ?? 0))) * 100).toFixed(1) + "%"
  })

  const [ui, setUi] = createStore<{ search: string; sort: "recent" | "tokens" | "cost"; skill?: string }>({
    search: "",
    sort: "recent",
  })

  /** 排行里被点中的技能行（undefined = 没在筛会话）。 */
  const activeSkill = createMemo(() => {
    const t = trail()
    const id = ui.skill

    if (!t || !id) return undefined

    return t.skills.find((s) => s.skillID === id)
  })

  const setSkillFilter = (id: string | undefined) => setUi("skill", id)

  const cards = createMemo(() => {
    let list = top()
    const q = ui.search.trim().toLowerCase()

    if (q) list = list.filter((s) => (s.title ?? "").toLowerCase().includes(q))

    // 技能行点选筛选：会话卡片只留该技能出现过的那些（插件为每个技能留的最近若干会话）。
    if (ui.skill) {
      const ids = new Set(activeSkill()?.sessionIDs ?? [])
      list = list.filter((s) => ids.has(s.id))
    }

    const mode = ui.sort

    return [...list].sort((a, b) =>
      mode === "recent"
        ? b.time.updated - a.time.updated
        : mode === "tokens"
          ? totalTokens(b.tokens) - totalTokens(a.tokens)
          : sessionCostOf(b).amount - sessionCostOf(a).amount,
    )
  })

  return {
    language,
    prefs: { range, setRange, ranges: RANGES },
    servers: { options: serverOptions, key: serverKey, set: setServer },
    state: { ui, set: setUi },
    stats: { data: stats, loading, failed, retry },
    view: {
      from,
      top,
      children,
      archived: archivedCount,
      days,
      tools,
      totals,
      skill,
      trail,
      activeSkill,
      meter,
      meterBySession,
      hasTokenMeter,
      interrupted,
      failedSessions,
      issues,
      slowTools,
      unusedSkills,
      models,
      costSummary,
      sessionCostOf,
      projects,
      slices,
      tokensTotal,
      cachePct,
      heat,
      cards,
      projectOf,
      totalTokensOf: totalTokens,
    },
    setSkillFilter,
    openSession(sessionId: string) {
      const key = serverKey()

      if (!key) return

      const tab = tabs.addSessionTab({ server: key, sessionId })
      tabs.rememberSessionRoute(tab, sessionId)
      void startTransition(() => tabs.select(tab))
    },
  }
}

export type InsightsController = ReturnType<typeof createInsightsController>
