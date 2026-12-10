/**
 * 统计页的数据访问与聚合。取数函数吃各服务器的 API 客户端与中断信号；
 * 聚合函数全是纯函数。数据全部来自官方公开接口，页面不写任何东西。
 */
import type { OpenCodeClient, SessionInfo, SessionStatsInfo } from "@opencode/client/promise"
import { SkillTrail } from "opencode-skill-trail/rpc"
import { TokenMeter } from "opencode-token-meter/rpc"
import { dayKey } from "./format"

/** 动态载荷防御视图：非对象一律空记录/缺值。 */
function box(v: unknown): Record<string, unknown> | undefined {
  return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined
}

function asNum(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined
}

export type RangeKey = "today" | "7d" | "30d" | "all"
export const RANGES: readonly RangeKey[] = ["today", "7d", "30d", "all"]

/** 时间范围的起点（Unix 毫秒，含）；全部时间为 undefined。 */
export function rangeFrom(range: RangeKey, now = Date.now()): number | undefined {
  if (range === "all") return undefined

  if (range === "today") {
    const d = new Date(now)
    d.setHours(0, 0, 0, 0)

    return d.getTime()
  }

  return now - (range === "7d" ? 7 : 30) * 86_400_000
}

/** 「每日用量」图对每个时间范围画几天。 */
export function rangeDays(range: RangeKey): number {
  if (range === "today") return 1
  if (range === "7d") return 7
  if (range === "30d") return 30

  return 14
}

export function totalTokens(t: SessionInfo["tokens"]): number {
  if (!t) return 0

  return (t.input ?? 0) + (t.output ?? 0) + (t.reasoning ?? 0) + (t.cache?.read ?? 0) + (t.cache?.write ?? 0)
}

/** 缓存读取占全部输入 token 的比例；没有输入时为 null。 */
export function cacheHit(t: SessionInfo["tokens"]): number | null {
  const read = t?.cache?.read ?? 0
  const whole = (t?.input ?? 0) + read + (t?.cache?.write ?? 0)

  if (whole <= 0) return null

  return read / whole
}

/** 统计聚合是唯一权威调用：失败就让整页显错重试。会话列表拉全量（含归档），个别失败软降级为空。 */
export async function fetchCore(
  client: OpenCodeClient,
  from: number | undefined,
  signal: AbortSignal,
): Promise<{ stats: SessionStatsInfo; sessions: SessionInfo[]; archivedIds: Set<string> }> {
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone
  const stats = await client.experimental.session.stats({ from, tools: "detail", timezone }, { signal })
  const [active, archived] = await Promise.all([
    listSessions(client, { from, signal }),
    listSessions(client, { from, archived: true, maxPages: 10, signal }).catch(() => [] as SessionInfo[]),
  ])

  return { stats, sessions: [...active, ...archived], archivedIds: new Set(archived.map((s) => s.id)) }
}

/** 按最后活动时间倒序分页拉会话列表，越过 `from` 就停；归档列表单独一页页拉。 */
export async function listSessions(
  client: OpenCodeClient,
  opts: { from?: number; archived?: boolean; maxPages?: number; signal: AbortSignal },
): Promise<SessionInfo[]> {
  const max = opts.maxPages ?? 40
  const out: SessionInfo[] = []
  let cursor: string | undefined

  for (let page = 0; page < max; page++) {
    const res = await client.session.list({ limit: 200, order: "desc", archived: opts.archived, cursor }, { signal: opts.signal })

    out.push(...res.data)

    const next = res.cursor?.next

    if (!next) break

    cursor = next

    const last = res.data[res.data.length - 1]

    if (opts.from !== undefined && last && last.time.updated < opts.from) break
  }

  return out
}

/** 范围内、不是子代理会话的顶层会话。 */
export function topLevel(sessions: readonly SessionInfo[], from: number | undefined): SessionInfo[] {
  return sessions.filter((s) => !s.parentID && (from === undefined || s.time.updated >= from))
}

/** 范围内的子代理会话个数。 */
export function childCount(sessions: readonly SessionInfo[], from: number | undefined): number {
  return sessions.filter((s) => s.parentID && (from === undefined || s.time.updated >= from)).length
}

export interface DayBucket {
  key: string
  tokens: number
  cost: number
}

/**
 * 给定会话的 token 与费用，按各自最后一次活动的那一天归集，铺出最近
 * `days` 个本地日。统计接口只给按天的步骤数，不给按天词元，所以按天用量
 * 在这里由会话列表推出来。
 */
export function dailyBuckets(sessions: readonly SessionInfo[], from: number | undefined, days: number, now = Date.now()): DayBucket[] {
  const keys: string[] = []
  for (let i = days - 1; i >= 0; i--) keys.push(dayKey(now - i * 86_400_000))
  const map = new Map(keys.map((k) => [k, { key: k, tokens: 0, cost: 0 }]))

  for (const s of sessions) {
    if (from !== undefined && s.time.updated < from) continue

    const b = map.get(dayKey(s.time.updated))

    if (!b) continue

    b.tokens += totalTokens(s.tokens)
    b.cost += s.cost ?? 0
  }

  return keys.map((k) => map.get(k)!)
}

export interface ProjectRow {
  id: string
  name: string
  sessions: number
  tokens: number
  cost: number
}

/** 会话按项目分组，token 总量大的在前。 */
export function projectRows(
  sessions: readonly SessionInfo[],
  from: number | undefined,
  projects: readonly { id: string; name: string }[],
): ProjectRow[] {
  const names = new Map(projects.map((p) => [p.id, p.name]))
  const map = new Map<string, ProjectRow>()

  for (const s of sessions) {
    if (from !== undefined && s.time.updated < from) continue

    const row = map.get(s.projectID) ?? {
      id: s.projectID,
      name: names.get(s.projectID) ?? s.projectID.slice(0, 12),
      sessions: 0,
      tokens: 0,
      cost: 0,
    }

    if (!s.parentID) row.sessions++
    row.tokens += totalTokens(s.tokens)
    row.cost += s.cost ?? 0
    map.set(s.projectID, row)
  }

  return [...map.values()].sort((a, b) => b.tokens - a.tokens || b.sessions - a.sessions)
}

export interface ToolRow {
  name: string
  calls: number
  failed: number
  /** 中位执行耗时（毫秒）；detail 模式才有，可能缺。 */
  durationP50?: number
}

/** 按工具的调用次数，最多的在前；只有 detail 模式才有明细。 */
export function toolRows(stats: SessionStatsInfo | undefined): ToolRow[] {
  const tools = stats?.tools

  if (!tools || tools.mode !== "detail") return []

  return tools.usage
    .map((u) => ({ name: u.name, calls: u.calls ?? 0, failed: u.failed ?? 0, durationP50: u.durationP50 }))
    .sort((a, b) => b.calls - a.calls || a.name.localeCompare(b.name))
}

export interface ToolTotals {
  calls: number
  failed: number
}

/** 统计聚合里的调用总数与失败数。 */
export function toolTotals(stats: SessionStatsInfo | undefined): ToolTotals | undefined {
  const tools = stats?.tools

  if (!tools || tools.mode === "none") return undefined

  return { calls: tools.totals?.calls ?? 0, failed: tools.totals?.failed ?? 0 }
}

/** 统计聚合里 skill 工具那一行。细分到每个技能名需要读全量助手消息，这里只有总调用数与成败。 */
export interface SkillUsage {
  calls: number
  failed: number
  succeeded: number
  durationP50?: number
}

export function skillUsage(stats: SessionStatsInfo | undefined): SkillUsage | undefined {
  const tools = stats?.tools

  if (!tools || tools.mode !== "detail") return undefined

  const row = tools.usage.find((u) => u.name === "skill")

  if (!row) return undefined

  return { calls: row.calls ?? 0, failed: row.failed ?? 0, succeeded: row.succeeded ?? 0, durationP50: row.durationP50 }
}

// ---------- skill-trail 插件的按技能细分 ----------

/**
 * skill-trail 插件（plugins/skill-trail，harness 自带）RPC summary 的载荷里
 * 页面用得着的字段。契约是 `opencode-skill-trail/rpc` 的 JSON Schema，两端都
 * 拿不到静态类型，取值一律过 sanitizeTrailSummary 收窄；改形状要两边一起改。 */
export interface SkillTrailRow {
  skillID: string
  name?: string
  /** 明细窗口内的调用次数（滚动窗口，最近若干会话）。 */
  total: number
  /** 终身累计（不受窗口裁剪），排行与横条用它。 */
  lifetimeTotal: number
  userTriggers: number
  modelTriggers: number
  errors: number
  sessions: number
  /** 明细窗口内出现过的会话；排行行点击筛会话卡片用。 */
  sessionIDs: string[]
}

export interface SkillTrailSummary {
  generatedAt: number
  recordCount: number
  windowFrom?: number
  windowTo?: number
  lifetimeCoverage?: { from: number; to: number }
  /** 可见技能总数（unused 判定的分母；0 = 清单不可用）。 */
  availableCount: number
  /** agent 从未自行触发过的技能——描述可能没写好的信号。 */
  unused: Array<{ id: string; name?: string }>
  skills: SkillTrailRow[]
}

/**
 * 收窄 skill-trail RPC 的 unknown 载荷：结构不对就返回 undefined（页面回落到
 * 统计口径的技能卡片）。畸形行整行丢弃，字段缺失补默认值。 */
export function sanitizeTrailSummary(v: unknown): SkillTrailSummary | undefined {
  const outer = box(v)
  const generatedAt = asNum(outer?.generatedAt)
  if (!outer || generatedAt === undefined) return undefined

  const skills: SkillTrailRow[] = []
  for (const raw of Array.isArray(outer.skills) ? outer.skills : []) {
    const s = box(raw)
    const skillID = typeof s?.skillID === "string" ? s.skillID : ""
    const total = asNum(s?.total)
    if (!skillID || total === undefined) continue
    const lifetime = box(s?.lifetime)
    skills.push({
      skillID,
      name: typeof s?.name === "string" && s.name ? s.name : undefined,
      total,
      lifetimeTotal: asNum(lifetime?.total) ?? total,
      userTriggers: asNum(s?.userTriggers) ?? 0,
      modelTriggers: asNum(s?.modelTriggers) ?? 0,
      errors: asNum(s?.errors) ?? 0,
      sessions: asNum(s?.sessions) ?? 0,
      sessionIDs: (Array.isArray(s?.sessionIDs) ? s.sessionIDs : []).filter((id): id is string => typeof id === "string"),
    })
  }

  const coverage = box(outer.lifetimeCoverage)
  const coverageFrom = asNum(coverage?.from) ?? 0
  const coverageTo = asNum(coverage?.to) ?? 0
  const unused = (Array.isArray(outer.unused) ? outer.unused : []).flatMap((raw) => {
    const u = box(raw)
    const id = typeof u?.id === "string" && u.id ? u.id : ""

    return id ? [{ id, name: typeof u?.name === "string" && u.name ? u.name : undefined }] : []
  })

  return {
    generatedAt,
    recordCount: asNum(outer.recordCount) ?? 0,
    windowFrom: asNum(outer.windowFrom),
    windowTo: asNum(outer.windowTo),
    lifetimeCoverage: coverageFrom > 0 && coverageTo >= coverageFrom ? { from: coverageFrom, to: coverageTo } : undefined,
    availableCount: asNum(outer.availableCount) ?? 0,
    unused,
    skills,
  }
}

/**
 * skill-trail 插件的按技能细分。插件没装载（RPC 不存在）、聚合失败或载荷畸形
 * 都返回 undefined，页面回落到统计口径的技能卡片。注意：只有插件装载之后的
 * 技能调用才有记录，终身计数从装插件那天起算。
 */
export async function fetchSkillTrail(client: OpenCodeClient, signal: AbortSignal): Promise<SkillTrailSummary | undefined> {
  const res: unknown = await client.rpc(SkillTrail).summary({}, { signal })
  return sanitizeTrailSummary(res)
}

// ---------- token-meter 插件的按用途归因 ----------

/** token-meter RPC summary 载荷里页面用得着的字段（契约 `opencode-token-meter/rpc`）。 */
export interface TokenMeterPurpose {
  key: string
  tokens: number
}

export interface TokenMeterSummary {
  generatedAt: number
  steps: number
  promptTotal: number
  reasoning: number
  output: number
  firstAt?: number
  purposes: TokenMeterPurpose[]
  /** 单会话用途构成（会话卡迷你环按 sessionID 取用；插件明细窗内的会话才有）。 */
  sessions: Array<{ sessionID: string; purposes: TokenMeterPurpose[] }>
}

/** 收窄 token-meter RPC 的 unknown 载荷：结构不对返回 undefined（页面回落到计费桶卡）。 */
export function sanitizeTokenMeter(v: unknown): TokenMeterSummary | undefined {
  const outer = box(v)
  const generatedAt = asNum(outer?.generatedAt)

  if (!outer || generatedAt === undefined) return undefined

  const purposes: TokenMeterPurpose[] = []

  for (const raw of Array.isArray(outer.purposes) ? outer.purposes : []) {
    const p = box(raw)
    const key = typeof p?.key === "string" && p.key ? p.key : ""
    const tokens = asNum(p?.tokens)

    if (key && tokens !== undefined && tokens > 0) purposes.push({ key, tokens })
  }

  const firstAt = asNum(outer.firstAt)

  const sessions: Array<{ sessionID: string; purposes: TokenMeterPurpose[] }> = []

  for (const raw of Array.isArray(outer.sessions) ? outer.sessions : []) {
    const s = box(raw)
    const sessionID = typeof s?.sessionID === "string" && s.sessionID ? s.sessionID : ""

    if (!sessionID) continue

    const purposes: TokenMeterPurpose[] = []

    for (const rawP of Array.isArray(s?.purposes) ? s.purposes : []) {
      const p = box(rawP)
      const key = typeof p?.key === "string" && p.key ? p.key : ""
      const tokens = asNum(p?.tokens)

      if (key && tokens !== undefined && tokens > 0) purposes.push({ key, tokens })
    }

    if (purposes.length > 0) sessions.push({ sessionID, purposes })
  }

  return {
    generatedAt,
    steps: asNum(outer.steps) ?? 0,
    promptTotal: asNum(outer.promptTotal) ?? 0,
    reasoning: asNum(outer.reasoning) ?? 0,
    output: asNum(outer.output) ?? 0,
    firstAt: firstAt !== undefined && firstAt > 0 ? firstAt : undefined,
    purposes,
    sessions,
  }
}

/**
 * token-meter 插件（plugins/token-meter，harness 自带）的按用途词元归因。prompt 各
 * 类别 = 真值总量 × 字符占比估算，思考/回复是真值；只有插件装载之后才有记录。
 * 插件没装载/失败/畸形/还没记到数据（steps 为 0）都返回 undefined，页面回落到计费桶卡。
 */
export async function fetchTokenMeter(client: OpenCodeClient, signal: AbortSignal): Promise<TokenMeterSummary | undefined> {
  const res: unknown = await client.rpc(TokenMeter).summary({}, { signal })
  const summary = sanitizeTokenMeter(res)

  return summary !== undefined && summary.steps > 0 ? summary : undefined
}

// ---------- 托管服务的插件清单（「无归因」提示用） ----------

/** 收窄插件清单载荷：取字符串 id 集合；结构不对返回 undefined（提示宁缺毋错）。 */
export function sanitizePluginIds(v: unknown): Set<string> | undefined {
  const data = box(v)?.data

  if (!Array.isArray(data)) return undefined

  const ids = new Set<string>()

  for (const raw of data) {
    const id = box(raw)?.id

    if (typeof id === "string" && id) ids.add(id)
  }

  return ids
}

/** 官方公开接口 GET /api/plugin 的插件清单：所选服务器有没有 token-meter，会话工具栏的「无归因」提示用它。 */
export async function fetchServerPlugins(client: OpenCodeClient, signal: AbortSignal): Promise<Set<string> | undefined> {
  const res: unknown = await client.plugin.list(undefined, { signal })

  return sanitizePluginIds(res)
}

export interface ModelRow {
  label: string
  steps: number
  cost: number
}

/** 按模型的步骤数，最多的在前；同模型的不同变体各自一行。 */
export function modelRows(stats: SessionStatsInfo | undefined): ModelRow[] {
  const models = stats?.models ?? []

  return models
    .map((m) => ({
      label: [m.model?.providerID, m.model?.id].filter(Boolean).join("/") + (m.model?.variant ? ` · ${m.model.variant}` : ""),
      steps: m.steps ?? 0,
      cost: m.cost ?? 0,
    }))
    .filter((m) => m.label)
    .sort((a, b) => b.steps - a.steps)
}

export interface TokenSlice {
  key: "input" | "output" | "reasoning" | "cacheRead" | "cacheWrite"
  value: number
}

/** 词元五个计费桶（词条形状与统计、会话两处一致）。 */
export function tokenBuckets(t:
  | { input?: number; output?: number; reasoning?: number; cache?: { read?: number; write?: number } }
  | undefined): TokenSlice[] {
  return [
    { key: "input", value: t?.input ?? 0 },
    { key: "output", value: t?.output ?? 0 },
    { key: "reasoning", value: t?.reasoning ?? 0 },
    { key: "cacheRead", value: t?.cache?.read ?? 0 },
    { key: "cacheWrite", value: t?.cache?.write ?? 0 },
  ]
}

/** 统计合计里五个官方计费桶。 */
export function tokenSlices(stats: SessionStatsInfo | undefined): TokenSlice[] {
  return tokenBuckets(stats?.tokens)
}
