// skill-trail 持久层 —— 每个技能在每个 location 有一份累计，写入那一刻就加好；读的时候只取现成的数。
// 目标（洞察页「技能加载」卡）要的是：每个技能加载了多少次、失败几次、出现在哪些会话、从什么时候
//   开始统计，以及换时间范围（今天/近 7 天/近 30 天）后范围内是多少。逐次调用的明细（时间、agent、
//   触发情境摘录）没有谁整份要，不存；范围口径靠按日分桶在写入时累加出来（见 SkillEntry.days）。
// 多实例（2026-12-10 线上实证）：官方托管服务按工作目录（location）各建一套插件实例，共用 storage
//   和 JS realm；事件订阅送到全部实例，钩子只在会话所属实例触发。所以：
//   · 累计按 (技能, location) 分键，record/fail 只由该 location 的实例写；
//   · 会话删除时任一实例都会按会话 id 扫全部技能累计，经 coord.serial 去掉该 id；
//   · 同键上的读-改-写经 coord.serial 串行，同一进程内并行的几个实例不互相抹账；
//   · 「同一次加载只记一次」由 track.ts 的按身份去重保证，这里只管把数落对。
// 存储（`ctx.storage`）：
//   skill:<技能 id>@<目录>   该技能在该 location 的累计（次数、失败数、首末时间、最近 300 个会话、
//                            最近 40 个本地日的按日分桶）
//   stats:totals            旧版的终身账（按技能的计数）。新代码只读不写，汇总时相加——已记的账不丢。
//                           它没有按天数据，范围口径（summary 给了 from）不计入它，终身口径照常计入
//   trail:<会话 id>         旧版的逐次调用明细。没有谁读了，启动清理时删
import type { Coord } from "./coord.ts"
import { obj, str } from "./trail.ts"

/** 宿主 storage 面：get/set/remove 按键读写，scan 按前缀枚举（{ entries, next? } 分页）。
 *  scan 的返回值按不可信载荷收窄（动态形状曾偏离 .d.ts，实证）。 */
export interface TrailStoreIO {
  get(key: string): Promise<unknown>
  set(key: string, value: SkillEntry | Record<string, LegacyTotal>): Promise<void>
  remove(key: string): Promise<void>
  scan(query: { prefix: string; limit: number; after?: string }): Promise<unknown>
  probe(entry: Record<string, unknown>): void
  now(): number
}

/** 一个技能在一个 location 的累计。 */
export type SkillEntry = {
  n: number // 加载次数
  errors: number // 加载失败次数
  first: number // 最早一次加载（0 = 还没有）
  last: number // 最近一次加载
  sessions: Array<{ id: string; t: number }> // 出现过的会话，最近在前
  /** 按本地日的分桶（"YYYY-MM-DD" → 次数与失败数）：洞察页的范围口径在写入时累加出来。
   *  旧版终身账没有按天数据，范围口径不计入它。只在窗口内保留（DAY_WINDOW，写入时清旧的）。 */
  days: Record<string, { n: number; errors: number }>
}

/** 旧版终身账里一个技能的那一项（字段名照旧版，读的时候才换算）。 */
export type LegacyTotal = {
  total: number
  errors: number
  firstUsedAt: number
  lastUsedAt: number
}

/** 洞察页一行技能的数据。total/errors 是 summary 被叫时的口径（不给 from = 终身，给了 = 范围内）；
 *  first/last 始终终身口径（供统计起点与排序），不随范围变。 */
export type TrailRow = {
  skillID: string
  name?: string
  total: number
  errors: number
  sessionIDs: string[]
  first: number
  last: number
}

export interface TrailSummary {
  generatedAt: number
  since?: number // 统计起点（最早一次加载，终身口径）：页面用它判断插件起点是否落在所选范围内
  availableCount: number // 可见技能总数（「从未触发」判定的分母）；0 = 清单不可用
  skills: TrailRow[] // 加载次数降序
  unused: Array<{ id: string; name?: string }> // 可见技能里从未加载过的（终身口径）
}

const SKILL_PREFIX = "skill:"
const LEGACY_TOTALS_KEY = "stats:totals"
const LEGACY_RECORDS_PREFIX = "trail:"
const SCAN_PAGE = 100

/** 「出现过的会话」每个技能（每个 location）留最近多少个：够洞察页点行筛会话用，体积可控。 */
export const SESSIONS_MAX = 300

/** 按日分桶保留多少个本地日：页面最大的有限范围是近 30 天，留出时区余量；窗口外的桶写入时清掉。 */
export const DAY_WINDOW = 40

/** 累计键：技能 id 做了编码，读的时候按第一个 @ 切开就能还原。 */
function skillKey(skillID: string, scope: string): string {
  return `${SKILL_PREFIX}${encodeURIComponent(skillID)}@${scope}`
}

function skillIDOf(key: string): string | undefined {
  if (!key.startsWith(SKILL_PREFIX)) return undefined

  const encoded = key.slice(SKILL_PREFIX.length).split("@")[0] ?? ""

  try {
    return decodeURIComponent(encoded) || undefined
  } catch {
    return undefined
  }
}

function positive(x: unknown): number {
  return typeof x === "number" && Number.isFinite(x) && x > 0 ? x : 0
}

function earliest(a: number, b: number): number {
  return a > 0 && b > 0 ? Math.min(a, b) : Math.max(a, b)
}

/** 本地日键（服务器时区）。洞察页的范围边界按查看者的本地日算，服务器与查看者同机（本 harness 的
 *  常态）时与页面口径对齐；远程服务器上可能有 ≤1 天的偏差，与页面「按天归集是近似」同级。 */
export function dayKeyOf(t: number): string {
  const d = new Date(t)

  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
}

/** 记一笔进按日分桶：写入时累加（桶不存在就建，次数或失败数 +1）。 */
function bumpDay(days: SkillEntry["days"], day: string, field: "n" | "errors"): void {
  const bucket = days[day] ?? (days[day] = { n: 0, errors: 0 })

  bucket[field] += 1
}

/** 清掉窗口外的旧桶（页面最大的有限范围是近 30 天，窗口外没有谁读）。 */
function pruneDays(days: SkillEntry["days"], cutoff: string): void {
  for (const key of Object.keys(days)) if (key < cutoff) delete days[key]
}

function blank(): SkillEntry {
  return { n: 0, errors: 0, first: 0, last: 0, sessions: [], days: {} }
}

/** 累计读回：畸形字段当 0，畸形会话条目丢弃，畸形分桶丢弃（旧数据没有 days 就从空桶起步）。 */
function reviveEntry(v: unknown): SkillEntry {
  const raw = obj(v)
  const sessions: Array<{ id: string; t: number }> = []

  for (const s of Array.isArray(raw.sessions) ? raw.sessions : []) {
    const id = str(obj(s).id)

    if (id) sessions.push({ id, t: positive(obj(s).t) })
  }

  const days: SkillEntry["days"] = {}
  const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/

  for (const [key, value] of Object.entries(obj(raw.days))) {
    const n = positive(obj(value).n)
    const errors = positive(obj(value).errors)

    if (DAY_KEY.test(key) && (n > 0 || errors > 0)) days[key] = { n, errors }
  }

  return { n: positive(raw.n), errors: positive(raw.errors), first: positive(raw.first), last: positive(raw.last), sessions, days }
}

/** 旧版终身账读回：非对象的条目、缺计数的技能丢弃。 */
export function reviveLegacy(v: unknown): Record<string, LegacyTotal> {
  const out: Record<string, LegacyTotal> = {}

  for (const [skillID, t] of Object.entries(obj(v))) {
    const raw = obj(t)
    const total = positive(raw.total)

    if (!skillID || total === 0) continue

    const firstUsedAt = positive(raw.firstUsedAt)
    const lastUsedAt = Math.max(firstUsedAt, positive(raw.lastUsedAt))

    out[skillID] = { total, errors: positive(raw.errors), firstUsedAt: firstUsedAt || lastUsedAt, lastUsedAt }
  }

  return out
}

/** 把几处会话列表并成一份：按会话去重、最近在前、截到上限。 */
function mergeSessions(...lists: Array<ReadonlyArray<{ id: string; t: number }>>): Array<{ id: string; t: number }> {
  const byID = new Map<string, number>()

  for (const list of lists) {
    for (const s of list) if (s.id && !byID.has(s.id)) byID.set(s.id, s.t)
  }

  return [...byID].map(([id, t]) => ({ id, t })).sort((a, b) => b.t - a.t).slice(0, SESSIONS_MAX)
}

export class TrailStore {
  readonly #io: TrailStoreIO
  readonly #scope: string
  readonly #coord: Coord

  /** scope 是本实例的 location（目录）：决定它写哪些键。coord 是进程级协调器（见 coord.ts）。 */
  constructor(io: TrailStoreIO, scope: string, coordinator: Coord) {
    this.#io = io
    this.#scope = scope
    this.#coord = coordinator
  }

  /** 记一次技能加载。 */
  record(skillID: string, sessionID: string, at: number): Promise<void> {
    if (!skillID) return Promise.resolve()

    const key = skillKey(skillID, this.#scope)

    return this.#coord.serial(key, async () => {
      try {
        const next = reviveEntry(await this.#io.get(key))

        next.n += 1
        next.first = earliest(next.first, at)
        next.last = Math.max(next.last, at)
        if (sessionID) next.sessions = [{ id: sessionID, t: at }, ...next.sessions.filter((s) => s.id !== sessionID)].slice(0, SESSIONS_MAX)
        bumpDay(next.days, dayKeyOf(at), "n")
        pruneDays(next.days, dayKeyOf(this.#io.now() - DAY_WINDOW * 86_400_000))

        await this.#io.set(key, next)
      } catch {
        this.#safeProbe({ hook: "record.failed", skillID })
      }
    })
  }

  /** 记一次加载失败。 */
  fail(skillID: string): Promise<void> {
    if (!skillID) return Promise.resolve()

    const key = skillKey(skillID, this.#scope)

    return this.#coord.serial(key, async () => {
      try {
        const next = reviveEntry(await this.#io.get(key))

        next.errors += 1
        bumpDay(next.days, dayKeyOf(this.#io.now()), "errors")
        pruneDays(next.days, dayKeyOf(this.#io.now() - DAY_WINDOW * 86_400_000))

        await this.#io.set(key, next)
      } catch {
        this.#safeProbe({ hook: "fail.failed", skillID })
      }
    })
  }

  /** 会话被删除：扫所有技能累计，把该会话从 sessions 里剔掉；计数、首末时间与按日分桶不动。 */
  async forgetSessionReferences(sessionID: string): Promise<void> {
    if (!sessionID) return

    for await (const { key, value } of this.#entries(SKILL_PREFIX)) {
      if (!reviveEntry(value).sessions.some((s) => s.id === sessionID)) continue

      await this.#coord.serial(key, async () => {
        try {
          const next = reviveEntry(await this.#io.get(key))
          const sessions = next.sessions.filter((s) => s.id !== sessionID)

          if (sessions.length === next.sessions.length) return

          next.sessions = sessions
          await this.#io.set(key, next)
        } catch {
          this.#safeProbe({ hook: "forgetSessionReferences.failed", skillID: skillIDOf(key) ?? "", sessionID })
        }
      })
    }
  }

  /** 洞察页取数：全部 location 的累计 + 旧版终身账，按技能合并；名称从可见技能清单现查。
   *  `from`（Unix 毫秒，含）是洞察页选的时间范围起点：给了就只数按日分桶里的桶（范围内口径，
   *  旧版终身账没有按天数据，不计入）；缺省报终身口径（现成合计 + 旧账）。`since`（统计起点）、
   *  `unused` 与 sessionIDs 始终终身口径。 */
  async summary(available: ReadonlyArray<{ id: string; name?: string }>, from?: number): Promise<TrailSummary> {
    const legacy = await this.#legacy()
    const merged = new Map<string, SkillEntry>()

    for await (const { key, value } of this.#entries(SKILL_PREFIX)) {
      const skillID = skillIDOf(key)

      if (!skillID) continue

      const entry = reviveEntry(value)
      const acc = merged.get(skillID) ?? blank()

      acc.n += entry.n
      acc.errors += entry.errors
      acc.first = earliest(acc.first, entry.first)
      acc.last = Math.max(acc.last, entry.last)
      acc.sessions = mergeSessions(acc.sessions, entry.sessions)
      for (const [day, bucket] of Object.entries(entry.days)) {
        const accBucket = acc.days[day] ?? (acc.days[day] = { n: 0, errors: 0 })

        accBucket.n += bucket.n
        accBucket.errors += bucket.errors
      }
      merged.set(skillID, acc)
    }

    // 范围起点换算成本地日键：与分桶同把日尺子，键序比较即范围内判定。
    const floor = from !== undefined && from > 0 ? dayKeyOf(from) : undefined

    const names = new Map(available.map((s) => [s.id, s.name]))
    const skills: TrailRow[] = [...new Set([...merged.keys(), ...Object.keys(legacy)])]
      .map((skillID): TrailRow => {
        const entry = merged.get(skillID)
        const old = legacy[skillID]
        const base = {
          skillID,
          ...(names.get(skillID) ? { name: names.get(skillID) } : {}),
          sessionIDs: (entry?.sessions ?? []).map((s) => s.id),
          first: earliest(entry?.first ?? 0, old?.firstUsedAt ?? 0),
          last: Math.max(entry?.last ?? 0, old?.lastUsedAt ?? 0),
        }

        if (floor !== undefined) {
          // 范围口径：只数按日分桶里的桶。窗口外的旧桶、旧版终身账都不在此列。
          let total = 0
          let errors = 0

          for (const [day, bucket] of Object.entries(entry?.days ?? {})) {
            if (day >= floor) {
              total += bucket.n
              errors += bucket.errors
            }
          }

          return { ...base, total, errors }
        }

        return { ...base, total: (entry?.n ?? 0) + (old?.total ?? 0), errors: (entry?.errors ?? 0) + (old?.errors ?? 0) }
      })
      .filter((row) => row.total > 0 || row.errors > 0)
      .sort((a, b) => b.total - a.total || b.last - a.last)

    // 「从未加载」的判定与统计起点保持终身口径：从全部有账的技能算，不随范围筛选漂移
    // （范围口径下某个技能范围内没账，不等于它从未被加载过）。
    const used = new Set([...merged.keys(), ...Object.keys(legacy)])
    const starts = [...[...merged.values()].map((e) => e.first), ...Object.values(legacy).map((l) => l.firstUsedAt)].filter((t) => t > 0)
    const summary: TrailSummary = {
      generatedAt: this.#io.now(),
      availableCount: available.length,
      skills,
      unused: available.filter((s) => s.id && !used.has(s.id)).map((s) => ({ id: s.id, ...(s.name ? { name: s.name } : {}) })),
    }

    if (starts.length > 0) summary.since = Math.min(...starts)

    return summary
  }

  /** 启动清理（幂等，多个实例各跑一遍结果一样）：
   *  ① 旧账定型——旧版靠读时对账保证「终身 ≥ 明细窗」；明细要删了，把对账结果写回终身账；
   *  ② 删掉旧版的逐次明细，没有谁再读它。 */
  async prune(): Promise<void> {
    try {
      const fromRecords: Record<string, LegacyTotal> = {}

      for await (const { key, value } of this.#entries(LEGACY_RECORDS_PREFIX)) {
        if (!Array.isArray(value)) continue

        for (const raw of value) {
          const record = obj(raw)
          const skillID = str(record.skillID)
          const at = positive(record.ts)

          if (!skillID) continue

          const acc = (fromRecords[skillID] ??= { total: 0, errors: 0, firstUsedAt: at, lastUsedAt: at })

          acc.total += 1
          if (record.status === "error") acc.errors += 1
          acc.firstUsedAt = earliest(acc.firstUsedAt, at)
          acc.lastUsedAt = Math.max(acc.lastUsedAt, at)
        }
      }

      const legacy = await this.#legacy()
      let changed = false

      for (const [skillID, w] of Object.entries(fromRecords)) {
        const old = legacy[skillID]
        const healed: LegacyTotal = {
          total: Math.max(w.total, old?.total ?? 0),
          errors: Math.max(w.errors, old?.errors ?? 0),
          firstUsedAt: earliest(w.firstUsedAt, old?.firstUsedAt ?? 0),
          lastUsedAt: Math.max(w.lastUsedAt, old?.lastUsedAt ?? 0),
        }

        if (JSON.stringify(healed) !== JSON.stringify(old)) {
          legacy[skillID] = healed
          changed = true
        }
      }

      if (changed) await this.#io.set(LEGACY_TOTALS_KEY, legacy)
    } catch {
      // 清理失败静默：下次启动再试
    }

    for await (const { key } of this.#entries(LEGACY_RECORDS_PREFIX)) {
      try {
        await this.#io.remove(key)
      } catch {
        // 删除失败跳过：下次启动再试
      }
    }
  }

  async #legacy(): Promise<Record<string, LegacyTotal>> {
    try {
      return reviveLegacy(await this.#io.get(LEGACY_TOTALS_KEY))
    } catch {
      return {}
    }
  }

  /** 按前缀枚举 storage 的键值；扫描不可用/中途失败就停在已得的部分（绝不抛）。 */
  async *#entries(prefix: string): AsyncIterable<{ key: string; value: unknown }> {
    try {
      let after: string | undefined

      while (true) {
        const page = obj(await this.#io.scan({ prefix, limit: SCAN_PAGE, after }))
        const entries = page.entries

        if (!Array.isArray(entries) || entries.length === 0) return

        for (const raw of entries) {
          const entry = obj(raw)
          const key = str(entry.key)

          if (key.startsWith(prefix)) yield { key, value: entry.value }
        }

        const next = str(page.next)

        // 没有下一页，或游标不动（宿主形状漂移）就停：绝不当成还有下一页
        if (!next || next === after) return
        after = next
      }
    } catch {
      // 扫描失败静默
    }
  }

  #safeProbe(entry: Record<string, unknown>): void {
    try {
      this.#io.probe(entry)
    } catch {
      // 探针失败静默
    }
  }
}
