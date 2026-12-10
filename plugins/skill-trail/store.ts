// skill-trail 持久层 —— 每个技能在每个 location 有一份累计，写入那一刻就加好；读的时候只取现成的数。
// 目标（洞察页「技能加载」卡）要的是：每个技能加载了多少次、失败几次、出现在哪些会话、从什么时候
//   开始统计。存的就是这几样；逐次调用的明细（时间、agent、触发情境摘录）没有谁读，不再存。
// 多实例（2026-12-10 线上实证）：官方托管服务按工作目录（location）各建一套插件实例，共用 storage
//   和 JS realm；事件订阅送到全部实例，钩子只在会话所属实例触发。所以：
//   · 每个键只有一个写者：累计按 (技能, location) 分键，只有该 location 的实例写它；
//   · 同键上的读-改-写经 coord.serial 串行，同一 location 里并行的几个会话不互相抹账；
//   · 「同一次加载只记一次」由 track.ts 的按身份去重保证，这里只管把数落对。
// 存储（`ctx.storage`）：
//   skill:<技能 id>@<目录>   该技能在该 location 的累计（次数、失败数、首末时间、最近 300 个会话）
//   stats:totals            旧版的终身账（按技能的计数）。新代码只读不写，汇总时相加——已记的账不丢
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
}

/** 旧版终身账里一个技能的那一项（字段名照旧版，读的时候才换算）。 */
export type LegacyTotal = {
  total: number
  errors: number
  firstUsedAt: number
  lastUsedAt: number
}

/** 洞察页一行技能的数据。 */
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
  since?: number // 统计起点（最早一次加载）
  availableCount: number // 可见技能总数（「从未触发」判定的分母）；0 = 清单不可用
  skills: TrailRow[] // 加载次数降序
  unused: Array<{ id: string; name?: string }> // 可见技能里从未加载过的
}

const SKILL_PREFIX = "skill:"
const LEGACY_TOTALS_KEY = "stats:totals"
const LEGACY_RECORDS_PREFIX = "trail:"
const SCAN_PAGE = 100

/** 「出现过的会话」每个技能（每个 location）留最近多少个：够洞察页点行筛会话用，体积可控。 */
export const SESSIONS_MAX = 300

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

function blank(): SkillEntry {
  return { n: 0, errors: 0, first: 0, last: 0, sessions: [] }
}

/** 累计读回：畸形字段当 0，畸形会话条目丢弃。 */
function reviveEntry(v: unknown): SkillEntry {
  const raw = obj(v)
  const sessions: Array<{ id: string; t: number }> = []

  for (const s of Array.isArray(raw.sessions) ? raw.sessions : []) {
    const id = str(obj(s).id)

    if (id) sessions.push({ id, t: positive(obj(s).t) })
  }

  return { n: positive(raw.n), errors: positive(raw.errors), first: positive(raw.first), last: positive(raw.last), sessions }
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

        await this.#io.set(key, next)
      } catch {
        this.#safeProbe({ hook: "fail.failed", skillID })
      }
    })
  }

  /** 洞察页取数：全部 location 的累计 + 旧版终身账，按技能合并；名称从可见技能清单现查。 */
  async summary(available: ReadonlyArray<{ id: string; name?: string }>): Promise<TrailSummary> {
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
      merged.set(skillID, acc)
    }

    const names = new Map(available.map((s) => [s.id, s.name]))
    const skills: TrailRow[] = [...new Set([...merged.keys(), ...Object.keys(legacy)])]
      .map((skillID): TrailRow => {
        const entry = merged.get(skillID)
        const old = legacy[skillID]

        return {
          skillID,
          ...(names.get(skillID) ? { name: names.get(skillID) } : {}),
          total: (entry?.n ?? 0) + (old?.total ?? 0),
          errors: (entry?.errors ?? 0) + (old?.errors ?? 0),
          sessionIDs: (entry?.sessions ?? []).map((s) => s.id),
          first: earliest(entry?.first ?? 0, old?.firstUsedAt ?? 0),
          last: Math.max(entry?.last ?? 0, old?.lastUsedAt ?? 0),
        }
      })
      .filter((row) => row.total > 0 || row.errors > 0)
      .sort((a, b) => b.total - a.total || b.last - a.last)

    const used = new Set(skills.map((row) => row.skillID))
    const starts = skills.map((row) => row.first).filter((t) => t > 0)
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
