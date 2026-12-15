/**
 * 洞察页的卡片注册表：每张内置卡片声明自己所属区域、默认尺寸/样式/统计参数，
 * 以及参数解析器。看板配置的校验以这里为唯一真相；新增卡片先在这里登记。
 */
export const CARD_IDS = [
  "kpi-sessions",
  "kpi-tokens",
  "kpi-cost",
  "kpi-interrupted",
  "kpi-tools",
  "kpi-active",
  "daily-usage",
  "activity-heatmap",
  "token-composition",
  "tool-ranking",
  "project-ranking",
  "model-ranking",
  "skill-ranking",
  "issue-sessions",
  "slow-tools",
  "unused-skills",
  "session-list",
] as const

export type CardId = (typeof CARD_IDS)[number]

/** 卡片在页面中的区域：KPI 条、主栅格、会话区。 */
export type CardZone = "kpi" | "main" | "sessions"

/** 卡片尺寸：w 为 12 栏栅格的列宽，h 为行高单位。 */
export interface CardSize {
  w: number
  h: number
}

export const BOARD_COLUMNS = 12
export const MAX_CARD_ROWS = 4

/** 内置可视化样式标识；每张卡片可用的子集由注册表声明。 */
export const CARD_STYLES = ["stat", "inline", "auto", "bars", "rows", "table", "donut", "heatmap", "list", "chips", "cards"] as const
export type CardStyle = (typeof CARD_STYLES)[number]

export interface EmptyParams {}

export interface DailyUsageParams {
  metric: "both" | "tokens" | "cost"
  /** 省略时按 day 计算（兼容旧持久化配置）。 */
  granularity?: "day" | "week"
}

export interface HeatmapParams {
  metric: "steps"
  /** 省略时按 16 周展示。 */
  weeks?: number
}

export interface TokenCompositionParams {
  source: "auto" | "meter" | "billing"
  topN: number
}

export type RankingSort = "desc" | "asc"

export interface ToolRankingParams {
  metric: "calls" | "failed" | "failureRate"
  topN: number
  /** 省略时降序（兼容旧持久化配置）。 */
  sort?: RankingSort
}

export interface ProjectRankingParams {
  metric: "tokens" | "sessions" | "cost"
  topN: number
  sort?: RankingSort
}

export type ModelGroupBy = "model" | "provider"

export interface ModelRankingParams {
  metric: "steps" | "cost"
  topN: number
  sort?: RankingSort
  /** 省略时按模型分组（兼容旧配置）。 */
  groupBy?: ModelGroupBy
}

export interface SkillRankingParams {
  metric: "loads" | "errors" | "failureRate"
  topN: number
  sort?: RankingSort
}

export interface IssueSessionsParams {
  outcomes: Array<"failed" | "interrupted">
  topN: number
  order: "recent" | "oldest"
}

export interface SlowToolsParams {
  metric: "durationP50" | "calls"
  topN: number
  sort?: RankingSort
}

export interface UnusedSkillsParams {
  /** null = 展示全部未触发技能（与现有页面一致）。 */
  topN: number | null
}

export interface SessionDisplay {
  title: boolean
  ring: boolean
  archived: boolean
  project: boolean
  time: boolean
  tokens: boolean
  cost: boolean
  outcome: boolean
}

export const SESSION_DISPLAY_KEYS: readonly (keyof SessionDisplay)[] = [
  "title",
  "ring",
  "archived",
  "project",
  "time",
  "tokens",
  "cost",
  "outcome",
]

export function defaultSessionDisplay(): SessionDisplay {
  return { title: true, ring: true, archived: true, project: true, time: true, tokens: true, cost: true, outcome: true }
}

export type SessionGroupBy = "none" | "project" | "model" | "outcome"

export interface SessionListParams {
  sort: "recent" | "tokens" | "cost"
  /** null = 不截断（与现有页面一致）。 */
  topN: number | null
  /** 省略时全部展示（与现有页面一致，兼容旧持久化配置）。 */
  display?: SessionDisplay
  /** 省略时不分组（与现有页面一致，兼容旧持久化配置）。 */
  groupBy?: SessionGroupBy
}

export interface CardParamsMap {
  "kpi-sessions": EmptyParams
  "kpi-tokens": EmptyParams
  "kpi-cost": EmptyParams
  "kpi-interrupted": EmptyParams
  "kpi-tools": EmptyParams
  "kpi-active": EmptyParams
  "daily-usage": DailyUsageParams
  "activity-heatmap": HeatmapParams
  "token-composition": TokenCompositionParams
  "tool-ranking": ToolRankingParams
  "project-ranking": ProjectRankingParams
  "model-ranking": ModelRankingParams
  "skill-ranking": SkillRankingParams
  "issue-sessions": IssueSessionsParams
  "slow-tools": SlowToolsParams
  "unused-skills": UnusedSkillsParams
  "session-list": SessionListParams
}

export type CardParamsFor<K extends CardId> = CardParamsMap[K]

/** 一张卡片实例的配置；id 与注册表一一对应。 */
export type BoardCard = {
  [K in CardId]: {
    id: K
    order: number
    size: CardSize
    style: CardStyle
    params: CardParamsFor<K>
  }
}[CardId]

export type CardOf<K extends CardId> = Extract<BoardCard, { id: K }>

export type CardTitleKey =
  | "insights.kpi.sessions"
  | "insights.kpi.tokens"
  | "insights.kpi.cost"
  | "insights.kpi.interrupted"
  | "insights.kpi.tools"
  | "insights.kpi.active"
  | "insights.section.daily"
  | "insights.section.heatmap"
  | "insights.section.tokens"
  | "insights.section.tools"
  | "insights.section.projects"
  | "insights.section.models"
  | "insights.section.skills"
  | "insights.section.issues"
  | "insights.section.slow"
  | "insights.section.unused"
  | "insights.section.sessions"

export interface CardDefinition<K extends CardId> {
  readonly id: K
  readonly zone: CardZone
  readonly titleKey: CardTitleKey
  readonly defaultOrder: number
  readonly defaultSize: CardSize
  readonly styles: readonly CardStyle[]
  readonly defaultStyle: CardStyle
  readonly defaultParams: CardParamsFor<K>
  readonly parseParams: (value: unknown) => CardParamsFor<K> | undefined
}

const TOP_N_MIN = 1
const TOP_N_MAX = 100

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value)

  return actual.length === keys.length && keys.every((key) => Object.hasOwn(value, key))
}

function literalOf<T extends string>(value: unknown, options: readonly T[]): T | undefined {
  return typeof value === "string" && (options as readonly string[]).includes(value) ? (value as T) : undefined
}

function intIn(value: unknown, min: number, max: number): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max ? value : undefined
}

function nullableTopN(value: unknown): number | null | undefined {
  if (value === null) return null

  return intIn(value, TOP_N_MIN, TOP_N_MAX)
}

function parseEmptyParams(value: unknown): EmptyParams | undefined {
  return isRecord(value) && hasExactKeys(value, []) ? {} : undefined
}

function parseDailyUsageParams(value: unknown): DailyUsageParams | undefined {
  if (!isRecord(value)) return undefined

  const legacy = hasExactKeys(value, ["metric"])
  const full = hasExactKeys(value, ["metric", "granularity"])

  if (!legacy && !full) return undefined

  const metric = literalOf(value.metric, ["both", "tokens", "cost"] as const)
  const granularity = full ? literalOf(value.granularity, ["day", "week"] as const) : "day"

  return metric && granularity ? { metric, granularity } : undefined
}

function parseHeatmapParams(value: unknown): HeatmapParams | undefined {
  if (!isRecord(value)) return undefined

  const legacy = hasExactKeys(value, ["metric"])
  const full = hasExactKeys(value, ["metric", "weeks"])

  if (!legacy && !full) return undefined

  const metric = literalOf(value.metric, ["steps"] as const)
  const weeks = full ? intIn(value.weeks, 4, 52) : 16

  return metric && weeks !== undefined ? { metric, weeks } : undefined
}

function parseTokenCompositionParams(value: unknown): TokenCompositionParams | undefined {
  if (!isRecord(value) || !hasExactKeys(value, ["source", "topN"])) return undefined

  const source = literalOf(value.source, ["auto", "meter", "billing"] as const)
  const topN = intIn(value.topN, TOP_N_MIN, TOP_N_MAX)

  return source && topN !== undefined ? { source, topN } : undefined
}

function parseRankingKeys(
  value: Record<string, unknown>,
  extra: readonly string[] = [],
): { topN: number; sort: RankingSort } | undefined {
  const allowed = ["metric", "topN", "sort", ...extra]
  const keys = Object.keys(value)

  if (!keys.includes("metric") || !keys.includes("topN") || !keys.every((key) => allowed.includes(key))) return undefined

  const topN = intIn(value.topN, TOP_N_MIN, TOP_N_MAX)
  const sort = "sort" in value ? literalOf(value.sort, ["desc", "asc"] as const) : "desc"

  return topN !== undefined && sort ? { topN, sort } : undefined
}

function parseToolRankingParams(value: unknown): ToolRankingParams | undefined {
  if (!isRecord(value)) return undefined

  const metric = literalOf(value.metric, ["calls", "failed", "failureRate"] as const)
  const rest = parseRankingKeys(value)

  return metric && rest ? { metric, ...rest } : undefined
}

function parseProjectRankingParams(value: unknown): ProjectRankingParams | undefined {
  if (!isRecord(value)) return undefined

  const metric = literalOf(value.metric, ["tokens", "sessions", "cost"] as const)
  const rest = parseRankingKeys(value)

  return metric && rest ? { metric, ...rest } : undefined
}

function parseModelRankingParams(value: unknown): ModelRankingParams | undefined {
  if (!isRecord(value)) return undefined

  const metric = literalOf(value.metric, ["steps", "cost"] as const)
  const rest = parseRankingKeys(value, ["groupBy"])

  if (!metric || !rest) return undefined

  const groupBy = "groupBy" in value ? literalOf(value.groupBy, ["model", "provider"] as const) : "model"

  return groupBy ? { metric, ...rest, groupBy } : undefined
}

function parseSkillRankingParams(value: unknown): SkillRankingParams | undefined {
  if (!isRecord(value)) return undefined

  const metric = literalOf(value.metric, ["loads", "errors", "failureRate"] as const)
  const rest = parseRankingKeys(value)

  return metric && rest ? { metric, ...rest } : undefined
}

function parseIssueSessionsParams(value: unknown): IssueSessionsParams | undefined {
  if (!isRecord(value) || !hasExactKeys(value, ["outcomes", "topN", "order"])) return undefined
  if (!Array.isArray(value.outcomes) || value.outcomes.length === 0) return undefined

  const outcomes: Array<"failed" | "interrupted"> = []

  for (const raw of value.outcomes) {
    const outcome = literalOf(raw, ["failed", "interrupted"] as const)

    if (!outcome || outcomes.includes(outcome)) return undefined
    outcomes.push(outcome)
  }

  const topN = intIn(value.topN, TOP_N_MIN, TOP_N_MAX)
  const order = literalOf(value.order, ["recent", "oldest"] as const)

  return topN !== undefined && order ? { outcomes, topN, order } : undefined
}

function parseSlowToolsParams(value: unknown): SlowToolsParams | undefined {
  if (!isRecord(value)) return undefined

  const metric = literalOf(value.metric, ["durationP50", "calls"] as const)
  const rest = parseRankingKeys(value)

  return metric && rest ? { metric, ...rest } : undefined
}

function parseUnusedSkillsParams(value: unknown): UnusedSkillsParams | undefined {
  if (!isRecord(value) || !hasExactKeys(value, ["topN"])) return undefined

  const topN = nullableTopN(value.topN)

  return topN === undefined ? undefined : { topN }
}

function parseSessionDisplay(value: unknown): SessionDisplay | undefined {
  if (!isRecord(value) || !hasExactKeys(value, SESSION_DISPLAY_KEYS)) return undefined

  const display = defaultSessionDisplay()

  for (const key of SESSION_DISPLAY_KEYS) {
    if (typeof value[key] !== "boolean") return undefined
    display[key] = value[key] as boolean
  }

  return display
}

function parseSessionListParams(value: unknown): SessionListParams | undefined {
  if (!isRecord(value)) return undefined

  const allowed = ["sort", "topN", "display", "groupBy"] as const
  const keys = Object.keys(value)
  const baseline = keys.includes("sort") && keys.includes("topN") && keys.every((key) => (allowed as readonly string[]).includes(key))

  if (!baseline) return undefined

  const sort = literalOf(value.sort, ["recent", "tokens", "cost"] as const)
  const topN = nullableTopN(value.topN)
  const display = "display" in value ? parseSessionDisplay(value.display) : defaultSessionDisplay()
  const groupBy = "groupBy" in value ? literalOf(value.groupBy, ["none", "project", "model", "outcome"] as const) : "none"

  return sort && topN !== undefined && display && groupBy ? { sort, topN, display, groupBy } : undefined
}

export type CardIncompatibility =
  | "insights.config.incompatible.dailyRows"
  | "insights.config.incompatible.sessionDisplay"
  | "insights.config.incompatible.issueOutcomes"

/** 单卡样式与统计参数的组合是否不兼容；不兼容选项在配置面板禁用并说明，配置解析也会拒绝。 */
export function incompatibilityOf<K extends CardId>(
  id: K,
  style: CardStyle,
  params: CardParamsFor<K>,
): CardIncompatibility | undefined {
  if (id === "daily-usage") {
    const p = params as DailyUsageParams

    if (style === "rows" && p.metric === "both") return "insights.config.incompatible.dailyRows"
  }

  if (id === "session-list") {
    const p = params as SessionListParams
    const display = p.display ?? defaultSessionDisplay()

    if (!SESSION_DISPLAY_KEYS.some((key) => display[key])) return "insights.config.incompatible.sessionDisplay"
  }

  if (id === "issue-sessions") {
    const p = params as IssueSessionsParams

    if (p.outcomes.length === 0) return "insights.config.incompatible.issueOutcomes"
  }

  return undefined
}

type KpiCardId =
  | "kpi-sessions"
  | "kpi-tokens"
  | "kpi-cost"
  | "kpi-interrupted"
  | "kpi-tools"
  | "kpi-active"

function kpi<K extends KpiCardId>(id: K, order: number, titleKey: CardTitleKey): CardDefinition<K> {
  return {
    id,
    zone: "kpi",
    titleKey,
    defaultOrder: order,
    defaultSize: { w: 2, h: 1 },
    styles: ["stat", "inline"],
    defaultStyle: "stat",
    defaultParams: {},
    parseParams: parseEmptyParams,
  }
}

function main<K extends CardId>(
  def: Omit<CardDefinition<K>, "zone" | "parseParams"> & { parseParams: (value: unknown) => CardParamsFor<K> | undefined },
): CardDefinition<K> {
  return { ...def, zone: "main" }
}

/** 全部内置卡片定义。顺序即默认布局顺序；尺寸按 12 栏栅格映射现有版式。 */
export const CARD_REGISTRY: { [K in CardId]: CardDefinition<K> } = {
  "kpi-sessions": kpi("kpi-sessions", 0, "insights.kpi.sessions"),
  "kpi-tokens": kpi("kpi-tokens", 1, "insights.kpi.tokens"),
  "kpi-cost": kpi("kpi-cost", 2, "insights.kpi.cost"),
  "kpi-interrupted": kpi("kpi-interrupted", 3, "insights.kpi.interrupted"),
  "kpi-tools": kpi("kpi-tools", 4, "insights.kpi.tools"),
  "kpi-active": kpi("kpi-active", 5, "insights.kpi.active"),
  "daily-usage": main({
    id: "daily-usage",
    titleKey: "insights.section.daily",
    defaultOrder: 6,
    defaultSize: { w: 6, h: 1 },
    styles: ["bars", "rows", "table"],
    defaultStyle: "bars",
    defaultParams: { metric: "both", granularity: "day" },
    parseParams: parseDailyUsageParams,
  }),
  "activity-heatmap": main({
    id: "activity-heatmap",
    titleKey: "insights.section.heatmap",
    defaultOrder: 7,
    defaultSize: { w: 3, h: 1 },
    styles: ["heatmap", "bars"],
    defaultStyle: "heatmap",
    defaultParams: { metric: "steps", weeks: 16 },
    parseParams: parseHeatmapParams,
  }),
  "token-composition": main({
    id: "token-composition",
    titleKey: "insights.section.tokens",
    defaultOrder: 8,
    defaultSize: { w: 3, h: 1 },
    styles: ["auto", "rows", "donut"],
    defaultStyle: "auto",
    defaultParams: { source: "auto", topN: 10 },
    parseParams: parseTokenCompositionParams,
  }),
  "tool-ranking": main({
    id: "tool-ranking",
    titleKey: "insights.section.tools",
    defaultOrder: 9,
    defaultSize: { w: 3, h: 1 },
    styles: ["rows", "bars", "table"],
    defaultStyle: "rows",
    defaultParams: { metric: "calls", topN: 10, sort: "desc" },
    parseParams: parseToolRankingParams,
  }),
  "project-ranking": main({
    id: "project-ranking",
    titleKey: "insights.section.projects",
    defaultOrder: 10,
    defaultSize: { w: 3, h: 1 },
    styles: ["rows", "bars", "table"],
    defaultStyle: "rows",
    defaultParams: { metric: "tokens", topN: 10, sort: "desc" },
    parseParams: parseProjectRankingParams,
  }),
  "model-ranking": main({
    id: "model-ranking",
    titleKey: "insights.section.models",
    defaultOrder: 11,
    defaultSize: { w: 3, h: 1 },
    styles: ["rows", "bars", "table"],
    defaultStyle: "rows",
    defaultParams: { metric: "steps", topN: 10, sort: "desc", groupBy: "model" },
    parseParams: parseModelRankingParams,
  }),
  "skill-ranking": main({
    id: "skill-ranking",
    titleKey: "insights.section.skills",
    defaultOrder: 12,
    defaultSize: { w: 3, h: 1 },
    styles: ["rows", "bars", "table"],
    defaultStyle: "rows",
    defaultParams: { metric: "loads", topN: 10, sort: "desc" },
    parseParams: parseSkillRankingParams,
  }),
  "issue-sessions": main({
    id: "issue-sessions",
    titleKey: "insights.section.issues",
    defaultOrder: 13,
    defaultSize: { w: 6, h: 1 },
    styles: ["list", "table"],
    defaultStyle: "list",
    defaultParams: { outcomes: ["failed", "interrupted"], topN: 10, order: "recent" },
    parseParams: parseIssueSessionsParams,
  }),
  "slow-tools": main({
    id: "slow-tools",
    titleKey: "insights.section.slow",
    defaultOrder: 14,
    defaultSize: { w: 3, h: 1 },
    styles: ["rows", "table"],
    defaultStyle: "rows",
    defaultParams: { metric: "durationP50", topN: 10, sort: "desc" },
    parseParams: parseSlowToolsParams,
  }),
  "unused-skills": main({
    id: "unused-skills",
    titleKey: "insights.section.unused",
    defaultOrder: 15,
    defaultSize: { w: 3, h: 1 },
    styles: ["chips", "list", "table"],
    defaultStyle: "chips",
    defaultParams: { topN: null },
    parseParams: parseUnusedSkillsParams,
  }),
  "session-list": {
    id: "session-list",
    zone: "sessions",
    titleKey: "insights.section.sessions",
    defaultOrder: 16,
    defaultSize: { w: 12, h: 1 },
    styles: ["cards", "list"],
    defaultStyle: "cards",
    defaultParams: { sort: "recent", topN: null, display: defaultSessionDisplay(), groupBy: "none" },
    parseParams: parseSessionListParams,
  },
}

export function isCardId(value: unknown): value is CardId {
  return typeof value === "string" && Object.hasOwn(CARD_REGISTRY, value)
}

export function isCardStyle(value: unknown): value is CardStyle {
  return typeof value === "string" && (CARD_STYLES as readonly string[]).includes(value)
}
