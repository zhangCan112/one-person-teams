/**
 * 按看板配置参数取数的纯选择器。统计范围保持现有规则：服务器由调用方选定，
 * 时间范围由 from 统一裁剪，会话跨项目且含归档；选择器只做纯计算。
 */
import type { SessionInfo, SessionStatsInfo } from "@opencode/client/promise"
import {
  childCount,
  dailyBuckets,
  rangeDays,
  sessionResolvedCost,
  skillUsage,
  statsCostSummary,
  tokenSlices,
  toolTotals,
  topLevel,
  totalTokens,
  type CostSummary,
  type DayBucket,
  type ModelRow,
  type PriceLookup,
  type ProjectRow,
  type RangeKey,
  type SkillTrailRow,
  type SkillTrailSummary,
  type SkillUsage,
  type TokenMeterPurpose,
  type TokenMeterSummary,
  type TokenSlice,
  type ToolRow,
  type ToolTotals,
} from "./data"
import type {
  DailyUsageParams,
  HeatmapParams,
  IssueSessionsParams,
  ModelRankingParams,
  ProjectRankingParams,
  SessionGroupBy,
  SessionListParams,
  SkillRankingParams,
  SlowToolsParams,
  TokenCompositionParams,
  ToolRankingParams,
  UnusedSkillsParams,
} from "./cards"
import { dayKey } from "./format"

function top<T>(rows: readonly T[], topN: number): T[] {
  return rows.slice(0, topN)
}

// ---------- KPI 与概览 ----------

export interface SessionKpis {
  top: number
  subagents: number
}

export function selectSessionKpis(
  sessions: readonly SessionInfo[],
  from: number | undefined,
  archivedIds?: ReadonlySet<string>,
): SessionKpis & { archived: number } {
  const archived = archivedIds
    ? sessions.filter((s) => archivedIds.has(s.id) && !s.parentID && (from === undefined || s.time.updated >= from)).length
    : 0

  return {
    top: topLevel(sessions, from).length,
    subagents: childCount(sessions, from),
    archived,
  }
}

export interface OutcomeKpis {
  interrupted: number
  failed: number
}

/** 输入应为已按范围筛过的顶层会话（topLevel 的结果）。 */
export function selectOutcomeKpis(topSessions: readonly SessionInfo[]): OutcomeKpis {
  let interrupted = 0
  let failed = 0

  for (const session of topSessions) {
    if (session.outcome === "interrupted") interrupted++
    if (session.outcome === "failed") failed++
  }

  return { interrupted, failed }
}

export interface TokenKpis {
  slices: TokenSlice[]
  total: number
  cachePct: string | null
}

export function selectTokenKpis(stats: SessionStatsInfo | undefined): TokenKpis {
  const slices = tokenSlices(stats)
  const total = slices.reduce((acc, slice) => acc + slice.value, 0)
  const tokens = stats?.tokens

  if (!tokens) return { slices, total, cachePct: null }

  const read = tokens.cache?.read ?? 0
  const whole = (tokens.input ?? 0) + read + (tokens.cache?.write ?? 0)

  return { slices, total, cachePct: ((read / whole) * 100).toFixed(1) + "%" }
}

export function selectCostKpis(stats: SessionStatsInfo | undefined, priceOf?: PriceLookup): CostSummary {
  return statsCostSummary(stats, priceOf)
}

export function selectToolKpis(stats: SessionStatsInfo | undefined): ToolTotals | undefined {
  return toolTotals(stats)
}

export function selectSkillKpis(stats: SessionStatsInfo | undefined): SkillUsage | undefined {
  return skillUsage(stats)
}

export interface ActiveKpis {
  activeDays: number
  streak: number
}

export function selectActiveKpis(stats: SessionStatsInfo | undefined): ActiveKpis {
  return { activeDays: stats?.activeDays ?? 0, streak: stats?.streak ?? 0 }
}

// ---------- 每日用量、热力格 ----------

function weeklyBuckets(days: readonly DayBucket[]): DayBucket[] {
  const map = new Map<string, DayBucket>()

  for (const day of days) {
    const [year, month, date] = day.key.split("-").map(Number)
    const local = new Date(year!, (month ?? 1) - 1, date ?? 1)

    local.setDate(local.getDate() - ((local.getDay() + 6) % 7))
    const key = dayKey(local.getTime())
    const bucket = map.get(key) ?? { key, tokens: 0, cost: 0 }

    bucket.tokens += day.tokens
    bucket.cost += day.cost
    map.set(key, bucket)
  }

  return [...map.values()].sort((a, b) => a.key.localeCompare(b.key))
}

export function selectDailyUsage(
  sessions: readonly SessionInfo[],
  from: number | undefined,
  range: RangeKey,
  priceOf: PriceLookup | undefined,
  params: DailyUsageParams,
): DayBucket[] {
  const raw = dailyBuckets(sessions, from, rangeDays(range), undefined, priceOf)
  const days = params.granularity === "week" ? weeklyBuckets(raw) : raw

  if (params.metric === "both") return days
  if (params.metric === "tokens") return days.map((day) => ({ ...day, cost: 0 }))

  return days.map((day) => ({ ...day, tokens: 0 }))
}

export function selectActivityHeatmap(
  stats: SessionStatsInfo | undefined,
  _params: HeatmapParams,
): SessionStatsInfo["activity"] {
  return stats?.activity ?? []
}

// ---------- 词元构成（用途归因 / 计费桶回落） ----------

export interface TokenComposition {
  mode: "meter" | "billing"
  /** 当前展示的用途行（meter 模式按 topN 截断）；billing 模式为空。 */
  purposes: TokenMeterPurpose[]
  /** 全部用途（环图等不截断的视图使用）；billing 模式为空。 */
  allPurposes: TokenMeterPurpose[]
  /** 全部用途之和（占比分母，不受 topN 影响）。 */
  purposesTotal: number
  /** 用途最大值（横条缩放分母，按全部用途计算）。 */
  maxPurposeTokens: number
  firstAt?: number
  generatedAt: number
  slices: TokenSlice[]
  total: number
}

export function selectTokenComposition(
  stats: SessionStatsInfo | undefined,
  meter: TokenMeterSummary | undefined,
  params: TokenCompositionParams,
): TokenComposition {
  const slices = tokenSlices(stats)
  const total = slices.reduce((acc, slice) => acc + slice.value, 0)
  const useMeter = params.source !== "billing" && meter !== undefined

  if (useMeter && meter) {
    const purposesTotal = meter.purposes.reduce((acc, purpose) => acc + purpose.tokens, 0)
    const maxPurposeTokens = Math.max(1, ...meter.purposes.map((purpose) => purpose.tokens))

    return {
      mode: "meter",
      purposes: top(meter.purposes, params.topN),
      allPurposes: meter.purposes,
      purposesTotal,
      maxPurposeTokens,
      firstAt: meter.firstAt,
      generatedAt: meter.generatedAt,
      slices,
      total,
    }
  }

  return {
    mode: "billing",
    purposes: [],
    allPurposes: [],
    purposesTotal: 0,
    maxPurposeTokens: 1,
    generatedAt: meter?.generatedAt ?? 0,
    slices,
    total,
  }
}

// ---------- 排行与列表 ----------

export function selectToolRanking(rows: readonly ToolRow[], params: ToolRankingParams): ToolRow[] {
  const value = (row: ToolRow): number => {
    if (params.metric === "calls") return row.calls
    if (params.metric === "failed") return row.failed

    return row.calls > 0 ? row.failed / row.calls : 0
  }

  return top(
    [...rows].sort((a, b) => {
      const diff = params.sort === "asc" ? value(a) - value(b) : value(b) - value(a)

      return diff || a.name.localeCompare(b.name)
    }),
    params.topN,
  )
}

export function selectProjectRanking(rows: readonly ProjectRow[], params: ProjectRankingParams): ProjectRow[] {
  const primary = (row: ProjectRow): number => {
    if (params.metric === "sessions") return row.sessions
    if (params.metric === "cost") return row.cost

    return row.tokens
  }

  return top(
    [...rows].sort((a, b) => {
      const primaryDiff = params.sort === "asc" ? primary(a) - primary(b) : primary(b) - primary(a)

      if (primaryDiff !== 0) return primaryDiff
      if (params.metric === "tokens") return b.sessions - a.sessions

      return b.tokens - a.tokens || b.sessions - a.sessions
    }),
    params.topN,
  )
}

function groupModelRowsByProvider(rows: readonly ModelRow[]): ModelRow[] {
  const map = new Map<string, { steps: number; cost: number; kinds: Set<ModelRow["costKind"]> }>()

  for (const row of rows) {
    const slash = row.label.indexOf("/")
    const provider = slash >= 0 ? row.label.slice(0, slash) : row.label
    const entry = map.get(provider) ?? { steps: 0, cost: 0, kinds: new Set<ModelRow["costKind"]>() }

    entry.steps += row.steps
    entry.cost += row.cost
    entry.kinds.add(row.costKind)
    map.set(provider, entry)
  }

  return [...map].map(([label, entry]) => {
    const costKind: ModelRow["costKind"] = entry.kinds.has("actual")
      ? "actual"
      : entry.kinds.has("reference")
        ? "reference"
        : "plan"

    return { label, steps: entry.steps, cost: entry.cost, costKind }
  })
}

export function selectModelRanking(rows: readonly ModelRow[], params: ModelRankingParams): ModelRow[] {
  const value = (row: ModelRow): number => (params.metric === "cost" ? row.cost : row.steps)
  const base = params.groupBy === "provider" ? groupModelRowsByProvider(rows) : rows

  return top(
    [...base].sort((a, b) => {
      const diff = params.sort === "asc" ? value(a) - value(b) : value(b) - value(a)

      return diff || b.steps - a.steps
    }),
    params.topN,
  )
}

export function selectSkillRanking(trail: SkillTrailSummary | undefined, params: SkillRankingParams): SkillTrailRow[] {
  const rows = trail?.skills ?? []
  const value = (row: SkillTrailRow): number => {
    if (params.metric === "errors") return row.errors
    if (params.metric === "failureRate") return row.total > 0 ? row.errors / row.total : 0

    return row.total
  }

  return top(
    [...rows].sort((a, b) => {
      const diff = params.sort === "asc" ? value(a) - value(b) : value(b) - value(a)

      if (diff !== 0) return diff
      if (params.metric === "loads") return 0

      return b.total - a.total
    }),
    params.topN,
  )
}

export function selectIssueSessions(
  sessions: readonly SessionInfo[],
  from: number | undefined,
  params: IssueSessionsParams,
): SessionInfo[] {
  const outcomes = new Set<string>(params.outcomes)
  const rows = topLevel(sessions, from).filter((session) => session.outcome && outcomes.has(session.outcome))

  rows.sort((a, b) => (params.order === "oldest" ? a.time.updated - b.time.updated : b.time.updated - a.time.updated))

  return top(rows, params.topN)
}

export function selectSlowTools(rows: readonly ToolRow[], params: SlowToolsParams): ToolRow[] {
  const eligible = rows.filter((row) => row.durationP50 !== undefined && row.calls > 0)
  const value = (row: ToolRow): number => (params.metric === "calls" ? row.calls : (row.durationP50 ?? 0))

  return top(
    [...eligible].sort((a, b) =>
      params.sort === "asc" ? value(a) - value(b) : value(b) - value(a),
    ),
    params.topN,
  )
}

export function selectUnusedSkills(
  trail: SkillTrailSummary | undefined,
  params: UnusedSkillsParams,
): SkillTrailSummary["unused"] {
  if (!trail || trail.availableCount <= 0) return []

  return params.topN === null ? [...trail.unused] : top(trail.unused, params.topN)
}

export interface SessionListQuery {
  search?: string
  /** UI 上用户点的排序；省略时用卡片配置的默认排序。 */
  sort?: SessionListParams["sort"]
  /** 技能行筛选：只留该技能出现过的会话；undefined = 未筛。 */
  skillSessionIDs?: readonly string[]
  priceOf?: PriceLookup
}

export function selectSessionCards(
  sessions: readonly SessionInfo[],
  from: number | undefined,
  params: SessionListParams,
  query: SessionListQuery = {},
): SessionInfo[] {
  let list = topLevel(sessions, from)
  const search = query.search?.trim().toLowerCase() ?? ""

  if (search) list = list.filter((session) => (session.title ?? "").toLowerCase().includes(search))
  if (query.skillSessionIDs) {
    const ids = new Set(query.skillSessionIDs)

    list = list.filter((session) => ids.has(session.id))
  }

  const sort = query.sort ?? params.sort
  const resolved = query.priceOf

  list = [...list].sort((a, b) =>
    sort === "recent"
      ? b.time.updated - a.time.updated
      : sort === "tokens"
        ? totalTokens(b.tokens) - totalTokens(a.tokens)
        : sessionCost(b, resolved) - sessionCost(a, resolved),
  )

  return params.topN === null ? list : top(list, params.topN)
}

function sessionCost(session: SessionInfo, priceOf?: PriceLookup): number {
  return sessionResolvedCost(session, priceOf).amount
}

export interface SessionGroup {
  key: string
  sessions: SessionInfo[]
}

/** 把已排序/筛选的会话卡按分组维度拆组；none 返回单一组（键 all），组内保持原顺序。 */
export function selectSessionGroups(
  sessions: readonly SessionInfo[],
  groupBy: SessionGroupBy | undefined,
): SessionGroup[] {
  const mode = groupBy ?? "none"

  if (sessions.length === 0) return []
  if (mode === "none") return [{ key: "all", sessions: [...sessions] }]

  const map = new Map<string, SessionInfo[]>()

  for (const session of sessions) {
    const key =
      mode === "project"
        ? session.projectID
        : mode === "model"
          ? session.model
            ? `${session.model.providerID}/${session.model.id}`
            : ""
          : (session.outcome ?? "")
    const list = map.get(key)

    if (list) list.push(session)
    else map.set(key, [session])
  }

  return [...map].map(([key, grouped]) => ({ key, sessions: grouped }))
}
