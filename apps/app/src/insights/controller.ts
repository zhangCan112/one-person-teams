/**
 * 洞察页的控制器：服务器与时间范围的选择、统计与会话全量的读取，以及各
 * 卡片的派生数据。数据全部来自官方公开接口，页面不写任何东西。
 */
import { displayName } from "@opt-harness/ui/project-avatar"
import { useQueries } from "@tanstack/solid-query"
import { createDeferred, createEffect, createMemo, createSignal, on, onCleanup, startTransition } from "solid-js"
import { createStore, reconcile } from "solid-js/store"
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
  fetchCore,
  fetchServerPlugins,
  fetchSkillTrail,
  fetchTokenMeter,
  modelRows,
  projectRows,
  rangeFrom,
  sessionResolvedCost,
  toolRows,
  topLevel,
  totalTokens,
} from "./data"
import type { PriceLookup, RangeKey, SkillTrailSummary, TokenMeterSummary } from "./data"
import { compact, duration, money } from "./format"
import {
  analysisPrompt,
  buildAnalysisSnapshot,
  fingerprintSnapshot,
  parseAnalysisResult,
  type AnalysisEvidence,
  type AnalysisModelChoice,
  type AnalysisModelOption,
  type AnalysisSnapshot,
} from "./analysis"
import {
  createAnalysisState,
  isAnalysisStale,
  transitionAnalysis,
  type AnalysisEvent,
  type AnalysisState,
} from "./analysis-machine"
import { meterLabel } from "./palette"
import {
  BoardPersistence,
  addBoardCard,
  cardParams,
  createDefaultBoard,
  parseBoardConfig,
  removeBoardCard,
  reorderBoardCard,
  resizeBoardCard,
  setBoardCardStyle,
  setBoardLayoutStyle,
  updateBoardCardParams,
  type BoardConfig,
  type CardDropPlacement,
} from "./board"
import type { CardId, CardSize, CardStyle } from "./cards"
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

const prefsSchema = Persistence.struct({ range: Schema.Literals(["today", "7d", "30d", "all"]) })

const aiChoiceSchema = Persistence.struct({
  providerID: Schema.String,
  id: Schema.String,
  variant: Persistence.optional(Schema.String),
})

const aiPrefsSchema = Persistence.struct({
  servers: Persistence.record(aiChoiceSchema),
})

const ANALYSIS_ATTEMPTS = 2
const ANALYSIS_TIMEOUT_MS = 60_000

const percentText = (part: number, whole: number): string => {
  if (whole <= 0 || part <= 0) return "0%"

  const pct = (part / whole) * 100
  if (pct < 1) return "<1%"

  return `${Math.round(pct)}%`
}

const safeId = (value: string): string => value.replace(/[^\w.-]+/g, "_")

export function createInsightsController() {
  const language = useLanguage()
  const global = useGlobal()
  const servers = useServers()
  const settings = useSettings()
  const tabs = useTabs()

  const [prefs, setPrefs] = persisted("insights.prefs", prefsSchema, { range: "7d" })
  // 本机应用级看板配置：持久化层与界面读取前都按当前版本与注册表整体校验，非法即回退默认预设。
  const [board, setBoard] = persisted("insights.board", BoardPersistence, createDefaultBoard())
  const [aiPrefs, setAiPrefs] = persisted("insights.ai", aiPrefsSchema, { servers: {} })
  const boardConfig = createMemo((): BoardConfig => parseBoardConfig(board) ?? createDefaultBoard())
  const updateBoard = (mutate: (current: BoardConfig) => BoardConfig) => {
    const current = boardConfig()
    const next = mutate(current)

    if (next === current) return false
    setBoard(reconcile(parseBoardConfig(next) ?? createDefaultBoard()))

    return true
  }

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
  // 价格解析按模型缓存：同一批会话/排行会反复查同一模型，缓存随价格设置或目录刷新整体换新。
  const priceOf = createMemo<PriceLookup>(() => {
    const raw = settings.modelPricing.raw()
    const official = officialPrices()
    const cache = new Map<string, ReturnType<typeof resolveActiveReferencePrice>>()

    return (model) => {
      const key = `${model.providerID}\u0000${model.modelID}`

      if (cache.has(key)) return cache.get(key)

      const resolved = resolveActiveReferencePrice(raw, official, model)
      cache.set(key, resolved)

      return resolved
    }
  })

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
  // 换范围时新查询键会重新 pending；`useQueries` 的 placeholderData 在动态数组里不可靠，
  // 这里按服务器保留最近一份真实快照：换范围/重读期间继续显示上一份，只有首取（该服务器
  // 还没有快照）才进骨架。占位数据不会被写回缓存，避免跨范围/跨服务器污染。
  type CoreSnapshot = Awaited<ReturnType<typeof fetchCore>>
  const [coreCache, setCoreCache] = createSignal<Record<string, CoreSnapshot>>({})
  const [updatedAt, setUpdatedAt] = createSignal(Date.now())
  const realCore = () => {
    const query = coreQuery()

    return query?.isSuccess && !query.isPlaceholderData ? query.data : undefined
  }

  createEffect(() => {
    const key = serverKey()
    const data = realCore()

    if (!key || !data) return
    setCoreCache((previous) => {
      if (previous[key] === data) return previous
      setUpdatedAt(Date.now())

      return { ...previous, [key]: data }
    })
  })

  const core = () => realCore() ?? coreCache()[serverKey() ?? ""]
  const loading = () => core() === undefined && (!coreQuery() || coreQuery()?.isPending)
  const failed = () => coreQuery()?.isError
  const refreshing = () => {
    const query = coreQuery()

    return !!query && query.isFetching && !query.isError && core() !== undefined
  }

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

  // 所选服务器的默认模型（只用于给模型选择器标注“服务器默认”；取不到就回落到目录里的第一项）。
  const defaultModelQueries = useQueries(() => ({
    queries: connections().map((item) => ({
      queryKey: [item.ctx.sdk.scope, "insights.defaultModel"] as const,
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        const res = await item.ctx.sdk.api.model.default(undefined, { signal }).catch(() => undefined)
        const data = (res as { data?: unknown } | undefined)?.data

        return data && typeof data === "object" && "providerID" in data && "id" in data
          ? { providerID: String((data as { providerID: unknown }).providerID), id: String((data as { id: unknown }).id) }
          : null
      },
      retry: false,
      refetchOnMount: "always" as const,
      staleTime: Number.POSITIVE_INFINITY,
      gcTime: Number.POSITIVE_INFINITY,
    })),
  }))
  const defaultModelQuery = () => defaultModelQueries[connections().findIndex((item) => item.key === serverKey())]

  /** undefined = 清单未知（不提示）；false = 该服务器没有 token-meter（提示）。 */
  const hasTokenMeter = createMemo(() => {
    const plugins = pluginQuery()?.isSuccess ? pluginQuery()?.data : undefined

    return plugins !== undefined ? plugins.has("token-meter") : undefined
  })

  // 会话全量（含归档），来自分页拉取，与统计同源。
  const sessions = createMemo(() => core()?.sessions ?? [])

  const top = createMemo(() => topLevel(sessions(), from()))
  const sessionKpis = createMemo(() => selectSessionKpis(sessions(), from(), core()?.archivedIds))
  const children = createMemo(() => sessionKpis().subagents)
  const archivedCount = createMemo(() => sessionKpis().archived)

  const projectNames = createMemo(() => new Map((selected()?.ctx.projects.list() ?? []).map((p) => [p.id, displayName(p)])))
  const projectOf = (id: string) => projectNames().get(id) ?? id.slice(0, 12)

  const projectList = createMemo(() => [...projectNames()].map(([id, name]) => ({ id, name })))
  const allProjects = createMemo(() => projectRows(sessions(), from(), projectList(), priceOf()))
  const projects = createMemo(() => selectProjectRanking(allProjects(), cardParams(boardConfig(), "project-ranking")))

  const days = createMemo(() => selectDailyUsage(sessions(), from(), range(), priceOf(), cardParams(boardConfig(), "daily-usage")))

  const allTools = createMemo(() => toolRows(stats()))
  const tools = createMemo(() => selectToolRanking(allTools(), cardParams(boardConfig(), "tool-ranking")))
  const totals = createMemo(() => selectToolKpis(stats()))
  const skill = createMemo(() => selectSkillKpis(stats()))
  const allModels = createMemo(() => modelRows(stats(), priceOf()))
  const models = createMemo(() => selectModelRanking(allModels(), cardParams(boardConfig(), "model-ranking")))
  const costSummary = createMemo(() => selectCostKpis(stats(), priceOf()))
  // 单会话费用按需解析并按 sessionID 缓存，避免搜索/排序/重绘时逐卡重复归一化价格。
  const sessionCostOf = createMemo(() => {
    const resolve = priceOf()
    const cache = new Map<string, ReturnType<typeof sessionResolvedCost>>()

    return (s: SessionInfo) => {
      const hit = cache.get(s.id)

      if (hit) return hit

      const resolved = sessionResolvedCost(s, resolve)
      cache.set(s.id, resolved)

      return resolved
    }
  })
  const tokenKpis = createMemo(() => selectTokenKpis(stats()))
  const active = createMemo(() => selectActiveKpis(stats()))
  const slices = createMemo(() => tokenKpis().slices)
  const tokensTotal = createMemo(() => tokenKpis().total)
  const cachePct = createMemo(() => tokenKpis().cachePct)
  const heat = () => selectActivityHeatmap(stats(), cardParams(boardConfig(), "activity-heatmap"))
  const tokenComposition = createMemo(() =>
    selectTokenComposition(stats(), meter(), cardParams(boardConfig(), "token-composition")),
  )
  const skillRanking = createMemo(() => selectSkillRanking(trail(), cardParams(boardConfig(), "skill-ranking")))

  // —— 体检信号（目标：从统计里发现 Agent 可能的问题） ——

  const outcomes = createMemo(() => selectOutcomeKpis(top()))

  /** 范围内中断的顶层会话数。 */
  const interrupted = createMemo(() => outcomes().interrupted)

  /** 范围内失败的顶层会话数。 */
  const failedSessions = createMemo(() => outcomes().failed)

  /** 异常会话（中断/失败），排序与条数按卡片配置。 */
  const issues = createMemo(() => selectIssueSessions(sessions(), from(), cardParams(boardConfig(), "issue-sessions")))

  /** 慢工具：按配置的指标排序取前 N；默认按中位执行耗时。 */
  const slowTools = createMemo(() => selectSlowTools(allTools(), cardParams(boardConfig(), "slow-tools")))

  /** 从未触发的技能（agent 从不自行选用——描述可能没写好）；技能清单不可用时为空。 */
  const unusedSkills = createMemo(() => selectUnusedSkills(trail(), cardParams(boardConfig(), "unused-skills")))

  const sessionListParams = () => cardParams(boardConfig(), "session-list")

  const [ui, setUi] = createStore<{ search: string; sort: "recent" | "tokens" | "cost"; skill?: string }>({
    search: "",
    sort: sessionListParams().sort,
  })

  /** 排行里被点中的技能行（undefined = 没在筛会话）。 */
  const activeSkill = createMemo(() => {
    const t = trail()
    const id = ui.skill

    if (!t || !id) return undefined

    return t.skills.find((s) => s.skillID === id)
  })

  const setSkillFilter = (id: string | undefined) => setUi("skill", id)

  // 搜索输入保持即时，过滤/排序走延迟值：连续键入不阻塞按键帧，列表在下一拍安静收敛。
  const deferredSearch = createDeferred(() => ui.search)

  const cards = createMemo(() =>
    selectSessionCards(sessions(), from(), sessionListParams(), {
      search: deferredSearch(),
      sort: ui.sort,
      // 技能行点选筛选：会话卡片只留该技能出现过的那些（插件为每个技能留的最近若干会话）。
      skillSessionIDs: ui.skill ? (activeSkill()?.sessionIDs ?? []) : undefined,
      priceOf: priceOf(),
    }),
  )
  const sessionGroups = createMemo(() => selectSessionGroups(cards(), sessionListParams().groupBy))

  // —— 体检视图的固定取数（不随可配置看板的单卡参数变化） ——

  const checkupDays = createMemo(() =>
    selectDailyUsage(sessions(), from(), range(), priceOf(), { metric: "both", granularity: "day" }),
  )
  const checkupComposition = createMemo(() =>
    selectTokenComposition(stats(), meter(), { source: "auto", topN: 100 }),
  )
  const checkupIssues = createMemo(() =>
    selectIssueSessions(sessions(), from(), { outcomes: ["failed", "interrupted"], topN: 500, order: "recent" }),
  )
  const checkupUnusedSkills = createMemo(() => selectUnusedSkills(trail(), { topN: null }))
  const checkupSessions = createMemo(() =>
    selectSessionCards(
      sessions(),
      from(),
      { sort: "recent", topN: null },
      {
        search: deferredSearch(),
        sort: ui.sort,
        skillSessionIDs: ui.skill ? (activeSkill()?.sessionIDs ?? []) : undefined,
        priceOf: priceOf(),
      },
    ),
  )
  const checkupProjects = createMemo(() => allProjects().slice(0, 8))
  const checkupModels = createMemo(() => allModels().slice(0, 8))

  // —— AI 解读：模型与思考强度选择、快照、单次模型调用 ——

  const aiModels = createMemo<AnalysisModelOption[]>(() => {
    const list = selected()?.ctx.data.location.model.list() ?? []
    const defaults = defaultModelQuery()?.data
    const keyOf = (model: { providerID: string; id: string }) => `${model.providerID}/${model.id}`
    const defaultKey = defaults ? keyOf(defaults) : undefined

    return list
      .filter((model) => model.enabled !== false)
      .map((model) => {
        const rawVariants = (model as { variants?: ReadonlyArray<string | { id?: unknown }> }).variants ?? []
        const variants = rawVariants
          .map((variant) => (typeof variant === "string" ? variant : typeof variant?.id === "string" ? variant.id : ""))
          .filter(Boolean)

        return {
          providerID: model.providerID,
          id: model.id,
          name: model.name || model.id,
          variants,
          isDefault: defaultKey !== undefined && keyOf(model) === defaultKey,
        }
      })
      .sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || a.id.localeCompare(b.id))
  })

  const savedChoice = () => {
    const key = serverKey()

    return key ? aiPrefs.servers[key] : undefined
  }

  const effectiveChoice = createMemo<AnalysisModelChoice | undefined>(() => {
    const models = aiModels()

    if (models.length === 0) return undefined

    const saved = savedChoice()
    const hit = saved ? models.find((model) => model.providerID === saved.providerID && model.id === saved.id) : undefined

    if (saved && hit) {
      const variant = saved.variant && hit.variants.includes(saved.variant) ? saved.variant : undefined

      return { providerID: hit.providerID, id: hit.id, ...(variant ? { variant } : {}) }
    }

    const fallback = models.find((model) => model.isDefault) ?? models[0]!

    return { providerID: fallback.providerID, id: fallback.id }
  })

  const saveChoice = (choice: AnalysisModelChoice) => {
    const key = serverKey()

    if (!key) return
    setAiPrefs("servers", key, {
      providerID: choice.providerID,
      id: choice.id,
      ...(choice.variant ? { variant: choice.variant } : {}),
    })
  }

  const selectAnalysisModel = (providerID: string, id: string) => {
    const model = aiModels().find((item) => item.providerID === providerID && item.id === id)

    if (!model) return

    const current = effectiveChoice()
    const variant = current?.variant && model.variants.includes(current.variant) ? current.variant : undefined

    saveChoice({ providerID, id, ...(variant ? { variant } : {}) })
  }

  const selectAnalysisVariant = (variant: string | undefined) => {
    const current = effectiveChoice()

    if (!current) return

    const model = aiModels().find((item) => item.providerID === current.providerID && item.id === current.id)
    const next = variant && model?.variants.includes(variant) ? variant : undefined

    saveChoice({ providerID: current.providerID, id: current.id, ...(next ? { variant: next } : {}) })
  }

  const checkupSnapshot = createMemo<AnalysisSnapshot>(() => {
    const evidence: AnalysisEvidence[] = []
    const seen = new Set<string>()
    const addEvidence = (id: string, text: string) => {
      if (!text || seen.has(id)) return
      seen.add(id)
      evidence.push({ id, text })
    }

    const toolTotals = totals()
    const calls = toolTotals?.calls ?? 0
    const failed = toolTotals?.failed ?? 0

    if (calls > 0) {
      addEvidence(
        "overview.toolFailureRate",
        language.t("insights.checkup.evidence.toolFailureRate", {
          calls: compact(calls),
          failed: compact(failed),
          rate: percentText(failed, calls),
        }),
      )
    }

    const outcomeTotal = interrupted() + failedSessions()

    if (outcomeTotal > 0) {
      addEvidence(
        "outcomes",
        language.t("insights.checkup.evidence.outcomes", {
          total: String(outcomeTotal),
          interrupted: String(interrupted()),
          failed: String(failedSessions()),
        }),
      )
    }

    addEvidence("overview.tokens", language.t("insights.checkup.evidence.tokens", { tokens: compact(tokensTotal()) }))

    const cost = costSummary()

    if (cost.total > 0) {
      addEvidence(
        "overview.cost",
        language.t("insights.checkup.evidence.cost", { total: money(cost.total), actual: money(cost.actual) }),
      )
    }

    const tools = [...allTools()].filter((row) => row.calls > 0)
    const failureRows = tools
      .filter((row) => row.failed > 0)
      .sort((a, b) => b.failed / b.calls - a.failed / a.calls || b.failed - a.failed)
      .slice(0, 6)

    for (const row of failureRows) {
      addEvidence(
        `tool:${safeId(row.name)}:failures`,
        language.t("insights.checkup.evidence.toolFailures", {
          name: row.name,
          rate: percentText(row.failed, row.calls),
          failed: compact(row.failed),
          calls: compact(row.calls),
        }),
      )
    }

    const slowRows = tools
      .filter((row) => row.durationP50 !== undefined)
      .sort((a, b) => (b.durationP50 ?? 0) - (a.durationP50 ?? 0))
      .slice(0, 4)

    for (const row of slowRows) {
      addEvidence(
        `tool:${safeId(row.name)}:p50`,
        language.t("insights.checkup.evidence.toolSlow", {
          name: row.name,
          duration: duration(row.durationP50 ?? 0),
        }),
      )
    }

    const composition = checkupComposition()

    if (composition.mode === "meter") {
      const rows = [...composition.allPurposes].sort((a, b) => b.tokens - a.tokens).slice(0, 8)

      for (const purpose of rows) {
        addEvidence(
          `purpose:${safeId(purpose.key)}`,
          language.t("insights.checkup.evidence.purpose", {
            name: meterLabel(purpose.key, language.t),
            pct: percentText(purpose.tokens, composition.purposesTotal),
            tokens: compact(purpose.tokens),
          }),
        )
      }
    } else {
      const rows = composition.slices.filter((slice) => slice.value > 0).sort((a, b) => b.value - a.value).slice(0, 6)

      for (const slice of rows) {
        addEvidence(
          `billing:${slice.key}`,
          language.t("insights.checkup.evidence.purpose", {
            name: language.t(`insights.token.${slice.key}`),
            pct: percentText(slice.value, composition.total),
            tokens: compact(slice.value),
          }),
        )
      }
    }

    const trailSummary = trail()

    if (trailSummary && trailSummary.availableCount > 0) {
      addEvidence(
        "skills.unused",
        language.t("insights.checkup.evidence.unusedSkills", {
          unused: String(trailSummary.unused.length),
          available: String(trailSummary.availableCount),
        }),
      )
    }

    return buildAnalysisSnapshot({
      locale: language.intl(),
      range: range(),
      rangeLabel: language.t(`insights.range.${range()}`),
      fromMs: from(),
      now: Date.now(),
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
      stats: stats(),
      sessionKpis: { top: top().length, subagents: children(), archived: archivedCount() },
      outcomes: { interrupted: interrupted(), failed: failedSessions() },
      prompts: stats()?.prompts ?? 0,
      steps: stats()?.steps ?? 0,
      tokensTotal: tokensTotal(),
      tokensDisplay: compact(tokensTotal()),
      costSummary: costSummary(),
      toolTotals,
      toolRows: allTools(),
      days: checkupDays(),
      composition,
      projects: checkupProjects(),
      models: checkupModels(),
      trail: trailSummary,
      evidence,
    })
  })

  const checkupKey = createMemo(() => fingerprintSnapshot(checkupSnapshot()))
  const [analysisState, setAnalysisState] = createSignal<AnalysisState>(createAnalysisState())
  const dispatchAnalysis = (event: AnalysisEvent) =>
    setAnalysisState((previous) => transitionAnalysis(previous, event))

  let analysisAttempt = 0
  let analysisAbort: AbortController | undefined

  const abortAnalysis = () => {
    analysisAbort?.abort()
    analysisAbort = undefined
  }

  const startAnalysis = () => {
    const choice = effectiveChoice()
    const api = selected()?.ctx.sdk.api

    if (!choice || !api) return

    abortAnalysis()
    analysisAttempt += 1
    const attempt = analysisAttempt
    const snapshot = checkupSnapshot()
    const key = checkupKey()
    const controller = new AbortController()
    analysisAbort = controller

    dispatchAnalysis({
      type: "start",
      attempt,
      snapshotKey: key,
      model: choice,
      rangeLabel: snapshot.window.label,
    })

    void (async () => {
      let prompt = analysisPrompt(snapshot, false)
      let lastReason = "analysis failed"

      for (let round = 0; round < ANALYSIS_ATTEMPTS; round++) {
        let timedOut = false
        const timeout = setTimeout(() => {
          timedOut = true
          controller.abort()
        }, ANALYSIS_TIMEOUT_MS)

        try {
          const response = await api.experimental.generate.text(
            {
              prompt,
              model: {
                id: choice.id,
                providerID: choice.providerID,
                ...(choice.variant ? { variant: choice.variant } : {}),
              },
            },
            { signal: controller.signal },
          )

          if (controller.signal.aborted || attempt !== analysisAttempt) return

          const parsed = parseAnalysisResult(String(response.text ?? ""), snapshot)

          if (parsed.ok) {
            if (checkupKey() !== key) return
            analysisAbort = undefined
            dispatchAnalysis({ type: "succeed", attempt, result: parsed.result, analyzedAt: Date.now() })
            return
          }

          lastReason = parsed.reason
          prompt = analysisPrompt(snapshot, true)
        } catch (error) {
          if (attempt !== analysisAttempt) return
          if (timedOut) {
            analysisAbort = undefined
            analysisAttempt += 1
            dispatchAnalysis({ type: "fail", attempt, reason: "timeout" })
            return
          }
          if (controller.signal.aborted) return
          analysisAbort = undefined
          dispatchAnalysis({
            type: "fail",
            attempt,
            reason: error instanceof Error ? error.message : String(error),
          })
          return
        } finally {
          clearTimeout(timeout)
        }
      }

      if (attempt === analysisAttempt && !controller.signal.aborted) {
        analysisAbort = undefined
        dispatchAnalysis({ type: "fail", attempt, reason: lastReason })
      }
    })()
  }

  const cancelAnalysis = () => {
    abortAnalysis()
    analysisAttempt += 1
    dispatchAnalysis({ type: "cancel" })
  }

  const collapseAnalysis = () => {
    abortAnalysis()
    analysisAttempt += 1
    dispatchAnalysis({ type: "reset" })
  }

  createEffect(
    on(
      serverKey,
      (key, previous) => {
        if (previous === undefined || key === previous) return
        abortAnalysis()
        analysisAttempt += 1
        dispatchAnalysis({ type: "reset" })
      },
      { defer: true },
    ),
  )

  createEffect(
    on(
      checkupKey,
      (key, previous) => {
        if (previous === undefined || key === previous) return
        const current = analysisState()

        if (current.status === "analyzing") cancelAnalysis()
        else if (current.status === "error") dispatchAnalysis({ type: "reset" })
      },
      { defer: true },
    ),
  )

  onCleanup(() => {
    abortAnalysis()
    analysisAttempt += 1
  })

  return {
    language,
    prefs: { range, setRange, ranges: RANGES },
    board: {
      config: boardConfig,
      set: (next: unknown) => setBoard(reconcile(parseBoardConfig(next) ?? createDefaultBoard())),
      reset: () => setBoard(reconcile(createDefaultBoard())),
      setLayoutStyle: (style: BoardConfig["layoutStyle"]) => updateBoard((current) => setBoardLayoutStyle(current, style)),
      addCard: (id: CardId) => updateBoard((current) => addBoardCard(current, id)),
      removeCard: (id: CardId) => updateBoard((current) => removeBoardCard(current, id)),
      resizeCard: (id: CardId, patch: Partial<CardSize>) =>
        updateBoard((current) => resizeBoardCard(current, id, patch)),
      moveCard: (id: CardId, targetId: CardId, placement: CardDropPlacement) =>
        updateBoard((current) => reorderBoardCard(current, id, targetId, placement)),
      setCardStyle: (id: CardId, style: CardStyle) =>
        updateBoard((current) => setBoardCardStyle(current, id, style)),
      setCardParams: (id: CardId, patch: Record<string, unknown>) => {
        const changed = updateBoard((current) => updateBoardCardParams(current, id, patch))

        if (changed && id === "session-list" && (patch.sort === "recent" || patch.sort === "tokens" || patch.sort === "cost")) {
          setUi("sort", patch.sort)
        }
      },
    },
    servers: { options: serverOptions, key: serverKey, set: setServer },
    state: { ui, set: setUi },
    stats: { data: stats, loading, failed, refreshing, retry, updatedAt },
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
      skillRanking,
      activeSkill,
      meter,
      tokenComposition,
      meterBySession,
      hasTokenMeter,
      interrupted,
      failedSessions,
      issues,
      slowTools,
      unusedSkills,
      models,
      costSummary,
      sessionCostOf: (session: SessionInfo) => sessionCostOf()(session),
      projects,
      slices,
      tokensTotal,
      cachePct,
      active,
      heat,
      cards,
      sessionGroups,
      projectOf,
      totalTokensOf: totalTokens,
      checkupDays,
      checkupComposition,
      checkupIssues,
      checkupUnusedSkills,
      checkupSessions,
      checkupProjects,
      checkupModels,
      allTools,
    },
    analysis: {
      state: analysisState,
      snapshotKey: checkupKey,
      stale: () => isAnalysisStale(analysisState(), checkupKey()),
      models: aiModels,
      choice: effectiveChoice,
      setModel: selectAnalysisModel,
      setVariant: selectAnalysisVariant,
      start: startAnalysis,
      cancel: cancelAnalysis,
      collapse: collapseAnalysis,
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
