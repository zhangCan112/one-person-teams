// token-meter 持久层 —— 会话记录滚动窗 + 累计层落账（skill-trail 的 TrailStore 同款语义的简化版）：
//   明细层 meter:<sessionID>（滚动窗，按 assistantMessageID 幂等）+ 累计层（终身计数，永不清算）。
//   增量落账闸：明细持久化成功才释放进累计层，防「明细丢、累计双计」；事件重放/钩子重入按
//   messageID 幂等，不双计。IO 注入（storage/now），bun test 直测。
// 多实例（2026-12-09 线上实证，洞察页会话环「消失」的根因）：官方托管服务按工作目录（location）
//   各建一套插件实例，所有实例共用同一份 storage。会话只由它所在 location 的实例计量，RPC 却可能
//   由任意一个实例应答。于是：
//   · 读（summary）一律走 storage：一次前缀扫描取回全部会话窗与全部累计桶，再叠本实例未落盘的。
//     读内存的旧实现里，应答的实例报不出别的 location 的新会话，会话环时有时无。
//   · 写按写者分区：每个键只有一个实例写，没有跨实例的竞态。会话窗只有会话所属 location 的实例
//     写；累计层每个 location 一个桶 meter:scope:<目录>，各写各的，汇总时相加。
//   · 冷会话（重载/逐出后第一次写）先取回 storage 里的旧窗口再续写，滚动窗不丢历史。
// storage 边界：set 的 value 只出现明细记录数组与累计计数两种形状，type alias 过 Json
//   （skill-trail 的 SkillRecord 同款纪律，见 meter.ts）。
import {
  applyTotals,
  diffTotals,
  PURPOSES,
  scaleMeasure,
  type MeterRecord,
  type MeterSummary,
  type PurposeTotal,
  type PurposeTokens,
  type SessionMeter,
  obj,
  str,
  summarizeTotals,
  type TotalsMap,
} from "./meter.ts"

/** 宿主 storage 面：get/set/remove 按键读写，scan 按前缀枚举（{ entries, next? } 分页）。
 *  scan 的返回值按不可信载荷收窄（动态形状曾偏离 .d.ts，skill-trail 实证）。 */
export interface TokenStoreIO {
  get(key: string): Promise<unknown>
  set(key: string, value: MeterRecord[] | TotalsMap): Promise<void>
  remove(key: string): Promise<void>
  scan(query: { prefix: string; limit: number; after?: string }): Promise<unknown>
  probe(entry: Record<string, unknown>): void
  now(): number
}

export interface TokenStoreLimits {
  recordsPerSession: number // 单会话保留步数上限
  sessionsInMemory: number // 内存 LRU 上限
  sessionsInStorage: number // 明细层保留会话数（启动清理）
}

const DEFAULT_LIMITS: TokenStoreLimits = {
  recordsPerSession: 128,
  sessionsInMemory: 64,
  sessionsInStorage: 64,
}

const RECORDS_PREFIX = "meter:"
/** 累计层按 location 分桶：桶键 = 前缀 + 实例的 location（目录，带 workspace 时再接 workspace）。 */
const SCOPE_PREFIX = "meter:scope:"
/** 旧版的全局累计：按实例内存态整份覆盖，多个实例互覆（实证：一个实例的落盘抹掉另一个记的步数）。只读，不再写。 */
const LEGACY_TOTALS_KEY = "meter:totals"
/** 旧版的会话单：按实例内存维护，同样互覆（实证：一个实例的会话单抹掉另一个的）。读已改扫前缀，启动清理时删。 */
const LEGACY_INDEX_KEY = "meter:index"
const SCAN_PAGE = 100

function storageKey(sid: string): string {
  return `${RECORDS_PREFIX}${sid}`
}

/** 持久层里的明细读回：逐行校验，畸形行丢弃；整体不是数组返回 undefined（宁缺毋错）。 */
function reviveRecords(v: unknown): MeterRecord[] | undefined {
  if (!Array.isArray(v)) return undefined

  const out: MeterRecord[] = []

  for (const raw of v) {
    const r = obj(raw)
    const messageID = typeof r.messageID === "string" ? r.messageID : ""
    const ts = typeof r.ts === "number" && Number.isFinite(r.ts) ? r.ts : undefined
    const promptTotal = typeof r.promptTotal === "number" && Number.isFinite(r.promptTotal) ? r.promptTotal : undefined

    if (!messageID || ts === undefined || promptTotal === undefined) continue

    const source = obj(r.prompt)
    const prompt = {} as PurposeTokens
    let promptOk = true

    for (const p of PURPOSES) {
      const n = source[p]

      if (typeof n !== "number" || !Number.isFinite(n)) {
        promptOk = false
        break
      }

      prompt[p] = n
    }

    const reasoning = r.reasoning
    const output = r.output

    if (
      !promptOk ||
      typeof reasoning !== "number" ||
      !Number.isFinite(reasoning) ||
      typeof output !== "number" ||
      !Number.isFinite(output)
    )
      continue

    const record: MeterRecord = { messageID, ts, prompt, promptTotal, reasoning, output }

    if (typeof r.model === "string") record.model = r.model

    out.push(record)
  }

  return out
}

/** 累计层读回：数值字段收窄，非正数与畸形值不记（firstAt 是终身计数起点，同样 >0 才算）。 */
function reviveTotals(v: unknown): TotalsMap {
  const out: TotalsMap = {}

  for (const [key, n] of Object.entries(obj(v))) {
    if (typeof n === "number" && Number.isFinite(n) && n > 0) out[key] = n
  }

  return out
}

/** 累计桶相加：计数逐键相加，终身起点取最早的。 */
function addBucket(acc: TotalsMap, bucket: TotalsMap): TotalsMap {
  const out = applyTotals(acc, bucket)

  if (acc.firstAt !== undefined && bucket.firstAt !== undefined) out.firstAt = Math.min(acc.firstAt, bucket.firstAt)

  return out
}

/** 两个窗口按 messageID 合并（先出现的留下），接续即时间序，截到窗口上限。 */
function mergeRecords(first: MeterRecord[], second: MeterRecord[], cap: number): MeterRecord[] {
  const seen = new Set<string>()
  const out: MeterRecord[] = []

  for (const r of [...first, ...second]) {
    if (seen.has(r.messageID)) continue

    seen.add(r.messageID)
    out.push(r)
  }

  return out.slice(-cap)
}

/** 一个窗口的用途构成（零值不列，tokens 降序）。 */
function purposeTotals(records: MeterRecord[]): PurposeTotal[] {
  const totals: Record<string, number> = {}

  for (const r of records) {
    for (const p of PURPOSES) totals[p] = (totals[p] ?? 0) + (r.prompt[p] ?? 0)
    totals.reasoning = (totals.reasoning ?? 0) + r.reasoning
    totals.output = (totals.output ?? 0) + r.output
  }

  return Object.entries(totals)
    .filter(([, tokens]) => tokens > 0)
    .map(([key, tokens]) => ({ key, tokens }))
    .sort((a, b) => b.tokens - a.tokens)
}

function latest(records: MeterRecord[]): number {
  let out = 0

  for (const r of records) if (r.ts > out) out = r.ts

  return out
}

/** 待缩放的计量（context 钩子记下，step 结束事件来真值时消费）。 */
interface Pending {
  chars: Record<string, number>
  ts: number
  model?: string
}

/** storage 里的一个会话窗口。 */
export interface TokenWindow {
  sid: string
  records: MeterRecord[]
  latest: number
}

export class TokenStore {
  readonly #io: TokenStoreIO
  readonly #scopeKey: string
  readonly #limits: TokenStoreLimits
  #pending = new Map<string, Pending>() // sessionID → 最新一次请求的计量（覆盖式）
  #bySession = new Map<string, MeterRecord[]>() // 本实例在写的会话窗口（storage 的写穿缓存；插入序即 LRU 序）
  #cold = new Set<string>() // 窗口还没并上 storage 旧记录的会话（冷会话第一次写之后、水合之前）
  #persistChain = new Map<string, Promise<void>>()
  #held = new Map<string, TotalsMap>() // 落账闸：扣住等明细持久化成功的会话增量
  #unflushed: TotalsMap[] = [] // 明细已 durable、还没叠进本 location 累计桶的增量
  #flushChain: Promise<void> = Promise.resolve()
  #firstAt?: number // 本实例记到的最早一步（累计桶还没有起点时补上）

  /** scope 是本实例的 location（目录）：决定它写哪个累计桶。 */
  constructor(io: TokenStoreIO, scope: string, limits?: Partial<TokenStoreLimits>) {
    this.#io = io
    this.#scopeKey = SCOPE_PREFIX + scope
    this.#limits = { ...DEFAULT_LIMITS, ...limits }
  }

  /** 记下这次请求的计量（覆盖式：同会话的新请求顶掉旧的）。 */
  holdMeasure(sessionID: string, chars: Record<string, number>, model?: string): void {
    if (!sessionID) return

    this.#pending.set(sessionID, { chars, ts: this.#io.now(), model })
  }

  /** 步结束（真值到了）：与最新计量配对缩放 → 入账。返回是否入账（探针/测试观测）。 */
  commitStep(sessionID: string, messageID: string, usage: unknown): boolean {
    const pending = this.#pending.get(sessionID)

    if (!pending || !messageID) return false

    this.#pending.delete(sessionID)

    const record = scaleMeasure({ chars: pending.chars }, usage, {
      messageID,
      ts: this.#io.now(),
      model: pending.model,
    })

    if (!record) return false

    this.commit(sessionID, record)

    return true
  }

  /** 测试/探针观测用：当前待配对计量数。 */
  pendingCount(): number {
    return this.#pending.size
  }

  /** 聚合（RPC summary）：storage 里全部 location 的会话窗与累计桶，叠本实例未落盘的部分。
   *  任何一个实例应答都报得出全部会话——读内存的旧实现在这里报不出别的 location 的新会话，
   *  会话环时有时无（2026-12-09 线上实证）。扫描不可用/失败时只剩本实例内存里的部分。 */
  async summary(): Promise<MeterSummary> {
    const { totals: stored, windows } = await this.scan()
    const totals = this.#unflushed.reduce((acc, delta) => applyTotals(acc, delta), stored)
    const sessions: SessionMeter[] = windows.map(({ sid, records }) => ({ sessionID: sid, purposes: purposeTotals(records) }))

    if (totals.firstAt === undefined && this.#firstAt !== undefined) totals.firstAt = this.#firstAt

    return summarizeTotals(totals, Math.round(totals.steps ?? 0), totals.firstAt, this.#io.now(), sessions)
  }

  /** 扫 storage：一次前缀扫描取回累计层（各 location 的累计桶 + 旧版全局桶）与全部会话窗口。
   *  窗口最近活动在前，并叠上本实例内存里的：热会话的内存是 storage 的超集（还没落盘的新记录
   *  也在），冷会话取两边的并集。 */
  async scan(): Promise<{ totals: TotalsMap; windows: TokenWindow[] }> {
    const stored = new Map<string, MeterRecord[]>()
    const cap = this.#limits.recordsPerSession
    let totals: TotalsMap = {}

    try {
      let after: string | undefined

      while (true) {
        const page = obj(await this.#io.scan({ prefix: RECORDS_PREFIX, limit: SCAN_PAGE, after }))
        const entries = page.entries

        if (!Array.isArray(entries) || entries.length === 0) break

        for (const raw of entries) {
          const entry = obj(raw)
          const key = str(entry.key)

          // 累计桶：旧版的全局桶 + 各 location 的桶
          if (key === LEGACY_TOTALS_KEY || key.startsWith(SCOPE_PREFIX)) {
            totals = addBucket(totals, reviveTotals(entry.value))
            continue
          }

          const sid = key.slice(RECORDS_PREFIX.length)

          // 旧版会话单不是会话键
          if (!key.startsWith(RECORDS_PREFIX) || !sid || key === LEGACY_INDEX_KEY) continue

          const records = reviveRecords(entry.value)

          if (records && records.length > 0) stored.set(sid, records)
        }

        const next = str(page.next)

        // 没有下一页，或游标不动（宿主形状漂移）就停：绝不当成还有下一页
        if (!next || next === after) break
        after = next
      }
    } catch {
      // 扫描失败静默：已扫到的照用，其余只剩内存里的
    }

    const windows = new Map<string, MeterRecord[]>()

    for (const [sid, records] of stored) windows.set(sid, records)
    for (const [sid, records] of this.#bySession) windows.set(sid, mergeRecords(windows.get(sid) ?? [], records, cap))

    return {
      totals,
      windows: [...windows]
        .map(([sid, records]) => ({ sid, records, latest: latest(records) }))
        .sort((a, b) => b.latest - a.latest),
    }
  }

  /** 入账：messageID 幂等 → 明细截尾 + LRU → 差分扣留 → 串行落盘，成功才落账。 */
  commit(sessionID: string, record: MeterRecord): void {
    const records = this.#bySession.get(sessionID)

    if (records?.some((r) => r.messageID === record.messageID)) return // 幂等：事件重放不双计

    // 明细层是滚动窗口，累计层是终身计数——窗口截尾不减累计（明细丢、累计不丢）。
    // 落账闸：delta 先扣留，明细持久化成功才释放——明细写失败时计数随内存消失，
    // 同会话下一次落盘成功时一并释放，两侧不分叉（skill-trail 的 createDeltaLedger 语义）。
    const settle = this.#hold(sessionID, diffTotals(record))

    // 冷会话（本实例第一次写它）：窗口先只放新记录，落盘前由落盘任务并上 storage 里的旧记录
    if (!records) this.#cold.add(sessionID)
    this.#touch(sessionID, [...(records ?? []), record])
    this.#firstAt = this.#firstAt ?? record.ts
    this.#queuePersist(sessionID, record, settle)
    void this.#probeFirst(sessionID)
  }

  /** 启动清理：删旧版留下的会话单；明细层会话数超限时整删最旧（storage 与内存同删）。
   *  多个实例启动时各跑一遍，删的是同一批键，重复删无害。 */
  async prune(): Promise<void> {
    try {
      await this.#io.remove(LEGACY_INDEX_KEY)
    } catch {
      // 删除失败跳过（下次启动再试）
    }

    try {
      const { windows } = await this.scan()

      for (const { sid } of windows.slice(this.#limits.sessionsInStorage)) {
        try {
          await this.#io.remove(storageKey(sid))
          this.#bySession.delete(sid)
          this.#cold.delete(sid)
        } catch {
          // 删除失败跳过
        }
      }
    } catch {
      // 清理失败静默
    }
  }

  #touch(sid: string, records: MeterRecord[]): void {
    this.#bySession.delete(sid)
    this.#bySession.set(sid, records.slice(-this.#limits.recordsPerSession))

    while (this.#bySession.size > this.#limits.sessionsInMemory) {
      const oldest = this.#bySession.keys().next().value

      if (oldest === undefined || oldest === sid) break

      this.#bySession.delete(oldest)
      this.#cold.delete(oldest)
    }
  }

  /** 落账闸：扣住这条记录的增量，返回「明细持久化成功后取出」的凭证。同会话的增量累在一起，
   *  而每次落盘写的都是内存里的最新窗口（已含它们全部），所以一次成功就全部释放。 */
  #hold(sid: string, delta: TotalsMap): () => TotalsMap | undefined {
    this.#held.set(sid, applyTotals(this.#held.get(sid) ?? {}, delta))

    return () => {
      const held = this.#held.get(sid)
      this.#held.delete(sid)

      return held
    }
  }

  /** 从闸里扣掉一条增量（这条记录其实已经在窗口里，不该再计数）；扣空的会话整条出闸。 */
  #drop(sid: string, delta: TotalsMap): void {
    const held = this.#held.get(sid)

    if (!held) return

    for (const [key, v] of Object.entries(delta)) {
      const left = (held[key] ?? 0) - v

      if (left > 0) held[key] = left
      else delete held[key]
    }

    if (Object.keys(held).length === 0) this.#held.delete(sid)
  }

  /** 按会话串行落盘；成功即释放落账闸。 */
  #queuePersist(sid: string, record: MeterRecord, settle: () => TotalsMap | undefined): void {
    const prev = this.#persistChain.get(sid) ?? Promise.resolve()
    const next = prev.then(async () => {
      try {
        // 冷会话先取回 storage 里的窗口再续写：重载/逐出后窗口接着旧记录，不从头截断
        if (!this.#bySession.has(sid) || this.#cold.has(sid)) {
          const stored = reviveRecords(await this.#io.get(storageKey(sid))) ?? []

          this.#touch(sid, mergeRecords(stored, this.#bySession.get(sid) ?? [], this.#limits.recordsPerSession))
          this.#cold.delete(sid)

          // 已经在窗口里（重载前的旧实例记过同一步）：窗口只留一份，增量也扣掉
          if (stored.some((r) => r.messageID === record.messageID)) this.#drop(sid, diffTotals(record))
        }

        await this.#io.set(storageKey(sid), this.#bySession.get(sid) ?? [])
        this.#release(settle())
      } catch {
        // 存储失败静默：扣留的增量留在闸里，同会话下一次落盘成功时一并释放
      }
    })
    this.#persistChain.set(sid, next)

    void next.then(() => {
      if (this.#persistChain.get(sid) === next) this.#persistChain.delete(sid)
    })
  }

  /** 明细已 durable：增量转入待落账队列，叠进本 location 的累计桶。 */
  #release(delta: TotalsMap | undefined): void {
    if (!delta) return

    this.#unflushed.push(delta)
    this.#queueTotalsFlush()
  }

  /** 累计桶落账（串行）：读自己这个桶的最新态 → 只叠本实例的增量 → 写回 → 成功才出队。
   *  桶按 location 分，别的实例写别的桶，这里没有跨实例的竞态；仍读-改-写而不拿内存态整份
   *  覆盖，是防同一 location 并存两个实例（重载交接）时互相抹掉。读失败整批留队、下次落账
   *  再试，不盲写覆盖。 */
  #queueTotalsFlush(): void {
    this.#flushChain = this.#flushChain.catch(() => {}).then(async () => {
      try {
        while (this.#unflushed.length > 0) {
          const len = this.#unflushed.length
          const folded = this.#unflushed.slice(0, len).reduce((acc, delta) => applyTotals(acc, delta), {} as TotalsMap)
          const next = applyTotals(reviveTotals(await this.#io.get(this.#scopeKey)), folded)

          if (this.#firstAt !== undefined && !(next.firstAt! > 0)) next.firstAt = this.#firstAt
          await this.#io.set(this.#scopeKey, next)
          this.#unflushed.splice(0, len) // 成功才出队；写期间新入队的下一轮再叠
        }
      } catch {
        this.#safeProbe({ hook: "totals.flush.failed", pending: this.#unflushed.length })
      }
    })
  }

  async #probeFirst(sid: string): Promise<void> {
    try {
      this.#io.probe({ hook: "first-commit", sessionID: sid, sessions: this.#bySession.size })
    } catch {
      // 探针失败静默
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

export type { PurposeTokens }
