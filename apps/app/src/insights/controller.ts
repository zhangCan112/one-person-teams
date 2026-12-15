/**
 * 洞察页的控制器：服务器与时间范围的选择、统计与会话全量的读取，以及各
 * 卡片的派生数据。数据全部来自官方公开接口，页面不写任何东西。
 */
import { displayName } from "@opt-harness/ui/project-avatar"
import { useQueries } from "@tanstack/solid-query"
import { createDeferred, createEffect, createMemo, createSignal, startTransition } from "solid-js"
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

export function createInsightsController() {
  const language = useLanguage()
  const global = useGlobal()
  const servers = useServers()
  const settings = useSettings()
  const tabs = useTabs()

  const [prefs, setPrefs] = persisted("insights.prefs", prefsSchema, { range: "7d" })
  // 本机应用级看板配置：持久化层与界面读取前都按当前版本与注册表整体校验，非法即回退默认预设。
  const [board, setBoard] = persisted("insights.board", BoardPersistence, createDefaultBoard())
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
  const realCore = () => {
    const query = coreQuery()

    return query?.isSuccess && !query.isPlaceholderData ? query.data : undefined
  }

  createEffect(() => {
    const key = serverKey()
    const data = realCore()

    if (!key || !data) return
    setCoreCache((previous) => (previous[key] === data ? previous : { ...previous, [key]: data }))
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
    stats: { data: stats, loading, failed, refreshing, retry },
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
