/**
 * 缁熻椤电殑鏁版嵁璁块棶涓庤仛鍚堛€傚彇鏁板嚱鏁板悆鍚勬湇鍔″櫒鐨?API 瀹㈡埛绔笌涓柇淇″彿锛? * 鑱氬悎鍑芥暟鍏ㄦ槸绾嚱鏁般€傛暟鎹叏閮ㄦ潵鑷畼鏂瑰叕寮€鎺ュ彛锛岄〉闈笉鍐欎换浣曚笢瑗裤€? */
import type { OpenCodeClient, SessionInfo, SessionStatsInfo } from "@opencode/client/promise"
import { SkillTrail } from "opencode-skill-trail/rpc"
import { TokenMeter } from "opencode-token-meter/rpc"
import { dayKey } from "./format"

/** 鍔ㄦ€佽浇鑽烽槻寰¤鍥撅細闈炲璞′竴寰嬬┖璁板綍/缂哄€笺€?*/
function box(v: unknown): Record<string, unknown> | undefined {
  return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined
}

function asNum(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined
}

export type RangeKey = "today" | "7d" | "30d" | "all"
export const RANGES: readonly RangeKey[] = ["today", "7d", "30d", "all"]

/** 鏃堕棿鑼冨洿鐨勮捣鐐癸紙Unix 姣锛屽惈锛夛紱鍏ㄩ儴鏃堕棿涓?undefined銆?*/
export function rangeFrom(range: RangeKey, now = Date.now()): number | undefined {
  if (range === "all") return undefined

  if (range === "today") {
    const d = new Date(now)
    d.setHours(0, 0, 0, 0)

    return d.getTime()
  }

  return now - (range === "7d" ? 7 : 30) * 86_400_000
}

/** 銆屾瘡鏃ョ敤閲忋€嶅浘瀵规瘡涓椂闂磋寖鍥寸敾鍑犲ぉ銆?*/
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

/** 缂撳瓨璇诲彇鍗犲叏閮ㄨ緭鍏?token 鐨勬瘮渚嬶紱娌℃湁杈撳叆鏃朵负 null銆?*/
export function cacheHit(t: SessionInfo["tokens"]): number | null {
  const read = t?.cache?.read ?? 0
  const whole = (t?.input ?? 0) + read + (t?.cache?.write ?? 0)

  if (whole <= 0) return null

  return read / whole
}

/** 缁熻鑱氬悎鏄敮涓€鏉冨▉璋冪敤锛氬け璐ュ氨璁╂暣椤垫樉閿欓噸璇曘€備細璇濆垪琛ㄦ媺鍏ㄩ噺锛堝惈褰掓。锛夛紝涓埆澶辫触杞檷绾т负绌恒€?*/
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

/** 鎸夋渶鍚庢椿鍔ㄦ椂闂村€掑簭鍒嗛〉鎷変細璇濆垪琛紝瓒婅繃 `from` 灏卞仠锛涘綊妗ｅ垪琛ㄥ崟鐙竴椤甸〉鎷夈€?*/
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

/** 鑼冨洿鍐呫€佷笉鏄瓙浠ｇ悊浼氳瘽鐨勯《灞備細璇濄€?*/
export function topLevel(sessions: readonly SessionInfo[], from: number | undefined): SessionInfo[] {
  return sessions.filter((s) => !s.parentID && (from === undefined || s.time.updated >= from))
}

/** 鑼冨洿鍐呯殑瀛愪唬鐞嗕細璇濅釜鏁般€?*/
export function childCount(sessions: readonly SessionInfo[], from: number | undefined): number {
  return sessions.filter((s) => s.parentID && (from === undefined || s.time.updated >= from)).length
}

export interface DayBucket {
  key: string
  tokens: number
  cost: number
}

/**
 * 缁欏畾浼氳瘽鐨?token 涓庤垂鐢紝鎸夊悇鑷渶鍚庝竴娆℃椿鍔ㄧ殑閭ｄ竴澶╁綊闆嗭紝閾哄嚭鏈€杩? * `days` 涓湰鍦版棩銆傜粺璁℃帴鍙ｅ彧缁欐寜澶╃殑姝ラ鏁帮紝涓嶇粰鎸夊ぉ璇嶅厓锛屾墍浠ユ寜澶╃敤閲? * 鍦ㄨ繖閲岀敱浼氳瘽鍒楄〃鎺ㄥ嚭鏉ャ€? */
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

/** 浼氳瘽鎸夐」鐩垎缁勶紝token 鎬婚噺澶х殑鍦ㄥ墠銆?*/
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
  /** 涓綅鎵ц鑰楁椂锛堟绉掞級锛沝etail 妯″紡鎵嶆湁锛屽彲鑳界己銆?*/
  durationP50?: number
}

/** 鎸夊伐鍏风殑璋冪敤娆℃暟锛屾渶澶氱殑鍦ㄥ墠锛涘彧鏈?detail 妯″紡鎵嶆湁鏄庣粏銆?*/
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

/** 缁熻鑱氬悎閲岀殑璋冪敤鎬绘暟涓庡け璐ユ暟銆?*/
export function toolTotals(stats: SessionStatsInfo | undefined): ToolTotals | undefined {
  const tools = stats?.tools

  if (!tools || tools.mode === "none") return undefined

  return { calls: tools.totals?.calls ?? 0, failed: tools.totals?.failed ?? 0 }
}

/** 缁熻鑱氬悎閲?skill 宸ュ叿閭ｄ竴琛屻€傜粏鍒嗗埌姣忎釜鎶€鑳藉悕闇€瑕佽鍏ㄩ噺鍔╂墜娑堟伅锛岃繖閲屽彧鏈夋€昏皟鐢ㄦ暟涓庢垚璐ャ€?*/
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

// ---------- skill-trail 鎻掍欢鐨勬寜鎶€鑳界粏鍒?----------

/**
 * skill-trail 鎻掍欢锛坧lugins/skill-trail锛宧arness 鑷甫锛塕PC summary 鐨勮浇鑽烽噷
 * 椤甸潰鐢ㄥ緱鐫€鐨勫瓧娈点€傚绾︽槸 `opencode-skill-trail/rpc` 鐨?JSON Schema锛屼袱绔兘
 * 鎷夸笉鍒伴潤鎬佺被鍨嬶紝鍙栧€间竴寰嬭繃 sanitizeTrailSummary 鏀剁獎锛涙敼褰㈢姸瑕佷袱杈逛竴璧锋敼銆? */
export interface SkillTrailRow {
  skillID: string
  name?: string
  /** 鏄庣粏绐楀彛鍐呯殑璋冪敤娆℃暟锛堟粴鍔ㄧ獥鍙ｏ紝鏈€杩戣嫢骞蹭細璇濓級銆?*/
  total: number
  /** 缁堣韩绱锛堜笉鍙楃獥鍙ｈ鍓級锛屾帓琛屼笌妯潯鐢ㄥ畠銆?*/
  lifetimeTotal: number
  userTriggers: number
  modelTriggers: number
  errors: number
  sessions: number
  /** 鏄庣粏绐楀彛鍐呭嚭鐜拌繃鐨勪細璇濓紱鎺掕琛岀偣鍑荤瓫浼氳瘽鍗＄墖鐢ㄣ€?*/
  sessionIDs: string[]
}

export interface SkillTrailSummary {
  generatedAt: number
  recordCount: number
  windowFrom?: number
  windowTo?: number
  lifetimeCoverage?: { from: number; to: number }
  /** 鍙鎶€鑳芥€绘暟锛坲nused 鍒ゅ畾鐨勫垎姣嶏紱0 = 娓呭崟涓嶅彲鐢級銆?*/
  availableCount: number
  /** agent 浠庢湭鑷瑙﹀彂杩囩殑鎶€鑳解€斺€旀弿杩板彲鑳芥病鍐欏ソ鐨勪俊鍙枫€?*/
  unused: Array<{ id: string; name?: string }>
  skills: SkillTrailRow[]
}

/**
 * 鏀剁獎 skill-trail RPC 鐨?unknown 杞借嵎锛氱粨鏋勪笉瀵瑰氨杩斿洖 undefined锛堥〉闈㈠洖钀藉埌
 * 缁熻鍙ｅ緞鐨勬妧鑳藉崱鐗囷級銆傜暩褰㈣鏁磋涓㈠純锛屽瓧娈电己澶辫ˉ榛樿鍊笺€? */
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
 * skill-trail 鎻掍欢鐨勬寜鎶€鑳界粏鍒嗐€傛彃浠舵病瑁呰浇锛圧PC 涓嶅瓨鍦級銆佽仛鍚堝け璐ユ垨杞借嵎鐣稿舰
 * 閮借繑鍥?undefined锛岄〉闈㈠洖钀藉埌缁熻鍙ｅ緞鐨勬妧鑳藉崱鐗囥€傛敞鎰忥細鍙湁鎻掍欢瑁呰浇涔嬪悗鐨? * 鎶€鑳借皟鐢ㄦ墠鏈夎褰曪紝缁堣韩璁℃暟浠庤鎻掍欢閭ｅぉ璧风畻銆? */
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

/** 鎸夋ā鍨嬬殑姝ラ鏁帮紝鏈€澶氱殑鍦ㄥ墠锛涘悓妯″瀷鐨勪笉鍚屽彉浣撳悇鑷竴琛屻€?*/
export function modelRows(stats: SessionStatsInfo | undefined): ModelRow[] {
  const models = stats?.models ?? []

  return models
    .map((m) => ({
      label: [m.model?.providerID, m.model?.id].filter(Boolean).join("/") + (m.model?.variant ? ` 路 ${m.model.variant}` : ""),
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

/** 璇嶅厓浜斾釜璁¤垂妗讹紙璇嶆潯褰㈢姸涓庣粺璁°€佷細璇濅袱澶勪竴鑷达級銆?*/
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

/** 缁熻鍚堣閲屼簲涓畼鏂硅璐规《銆?*/
export function tokenSlices(stats: SessionStatsInfo | undefined): TokenSlice[] {
  return tokenBuckets(stats?.tokens)
}
