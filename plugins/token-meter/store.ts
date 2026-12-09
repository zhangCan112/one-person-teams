// token-meter 持久层 —— 会话记录滚动窗 + 累计层落账（skill-trail 的 TrailStore 同款语义的简化版）：
//   明细层 meter:<sessionID>（滚动窗，按 assistantMessageID 幂等）+ 累计层 meter:totals
//   （终身计数，永不清算）。增量落账闸：明细持久化成功才释放进累计层，防「明细丢、累计双计」；
//   事件重放/钩子重入按 messageID 幂等，不双计。IO 注入（storage/now），bun test 直测。
// 计量配对：context 钩子把一次请求的字符计量按会话挂起（覆盖式），step 结束事件的真值
//   tokens 到达后配对缩放入账——一步一请求，串行会话天然对齐。
// storage 边界：set 的 value 只出现明细记录数组、累计计数与会话单索引三种形状，type
//   alias 过 Json（skill-trail 的 SkillRecord 同款纪律，见 meter.ts）。
import { applyTotals, diffTotals, scaleMeasure, PURPOSES, type MeterRecord, type MeterSummary, type PurposeTokens, obj, summarizeTotals } from "./meter.ts"

export interface TokenStoreIO {
  get(key: string): Promise<unknown>
  set(key: string, value: MeterRecord[] | Record<string, number> | string[]): Promise<void>
  remove(key: string): Promise<void>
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
const TOTALS_KEY = "meter:totals"
const INDEX_KEY = "meter:index"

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

/** 待缩放的计量（context 钩子记下，step 结束事件来真值时消费）。 */
interface Pending {
  chars: Record<string, number>
  ts: number
  model?: string
}

export class TokenStore {
  readonly #io: TokenStoreIO
  readonly #limits: TokenStoreLimits
  #pending = new Map<string, Pending>() // sessionID → 最新一次请求的计量（覆盖式）
  #bySession = new Map<string, MeterRecord[]>() // 插入序即 LRU 序
  #totals: Record<string, number> = {}
  #firstAt?: number
  #persistChain = new Map<string, Promise<void>>()
  #flushing = false
  #flushPending = false
  #persistedIndex = ""
  #ledger = createLedger()

  constructor(io: TokenStoreIO, limits?: Partial<TokenStoreLimits>) {
    this.#io = io
    this.#limits = { ...DEFAULT_LIMITS, ...limits }
  }

  /** 恢复：累计层 + 按会话明细窗（索引键给出窗口会话单，逐个读回明细）。
   *  此前只恢复累计层——重启/热装载后 sessions[] 一直为空、会话环全部消失
   *  （2026-12-09 线上实证），明细在持久层里却不读回。任一段失败静默跳过
   *  （明细层只少不少，后续 commit 会重建），不挡插件装载。 */
  async init(): Promise<void> {
    try {
      const raw = obj(await this.#io.get(TOTALS_KEY))
      const restored: Record<string, number> = {}

      for (const [key, v] of Object.entries(raw)) {
        if (key === "firstAt") continue

        const n = typeof v === "number" && Number.isFinite(v) ? v : 0

        if (n !== 0) restored[key] = n
      }

      this.#totals = restored
      this.#firstAt = typeof raw.firstAt === "number" && raw.firstAt > 0 ? raw.firstAt : undefined
    } catch {
      // 恢复失败静默
    }

    try {
      const index = await this.#io.get(INDEX_KEY)

      if (!Array.isArray(index)) return

      for (const raw of index) {
        if (typeof raw !== "string" || !raw || this.#bySession.has(raw)) continue

        const records = reviveRecords(await this.#io.get(storageKey(raw)))

        if (records && records.length > 0) this.#bySession.set(raw, records)
      }
    } catch {
      // 恢复失败静默
    }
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

  /** 累计层聚合（RPC summary）：终身用途 + 各会话构成（会话环按 sessionID 取用）。 */
  summary(): MeterSummary {
    const steps = Math.round(this.#totals.steps ?? 0)

    return summarizeTotals(this.#totals, steps, this.#firstAt, this.#io.now(), this.sessionMeters())
  }

  /** 明细层 → 单会话用途构成（零值不列，tokens 降序）。 */
  sessionMeters(): Array<{ sessionID: string; purposes: Array<{ key: string; tokens: number }> }> {
    const out: Array<{ sessionID: string; purposes: Array<{ key: string; tokens: number }> }> = []

    for (const [sid, records] of this.#bySession) {
      const totals: Record<string, number> = {}

      for (const r of records) {
        for (const p of PURPOSES) totals[p] = (totals[p] ?? 0) + (r.prompt[p] ?? 0)
        totals.reasoning = (totals.reasoning ?? 0) + r.reasoning
        totals.output = (totals.output ?? 0) + r.output
      }

      const purposes = Object.entries(totals)
        .filter(([, tokens]) => tokens > 0)
        .map(([key, tokens]) => ({ key, tokens }))
        .sort((a, b) => b.tokens - a.tokens)

      if (purposes.length > 0) out.push({ sessionID: sid, purposes })
    }

    return out
  }

  /** 入账：messageID 幂等 → 明细截尾 + LRU → 差分扣留 → 串行落盘，成功才落账。 */
  commit(sessionID: string, record: MeterRecord): void {
    const records = this.#bySession.get(sessionID) ?? []

    if (records.some((r) => r.messageID === record.messageID)) return // 幂等：事件重放不双计

    // 明细层是滚动窗口，累计层是终身计数——窗口截尾不减累计（明细丢、累计不丢）。
    // 落账闸：delta 先扣留，明细持久化成功才释放——明细写失败时计数随内存消失，
    // 事件重放重新入账，两侧不分叉（skill-trail 的 createDeltaLedger 语义）。
    const delta = diffTotals(record)
    const settle = this.#ledger.hold(sessionID, delta)

    this.#touch(sessionID, [...records, record].slice(-this.#limits.recordsPerSession))
    this.#firstAt = this.#firstAt ?? record.ts
    this.#queuePersist(sessionID, settle)
    void this.#probeFirst(sessionID)
  }

  #touch(sid: string, records: MeterRecord[]): void {
    this.#bySession.delete(sid)
    this.#bySession.set(sid, records)

    while (this.#bySession.size > this.#limits.sessionsInMemory) {
      const oldest = this.#bySession.keys().next().value

      if (oldest === undefined || oldest === sid) break

      this.#bySession.delete(oldest)
    }
  }

  /** 串行化落盘；成功即释放落账闸。索引随明细一起收敛（失败不挡落账）。 */
  #queuePersist(sid: string, settle: () => Record<string, number> | undefined): void {
    const prev = this.#persistChain.get(sid) ?? Promise.resolve()
    const next = prev.then(async () => {
      try {
        await this.#io.set(storageKey(sid), this.#bySession.get(sid) ?? [])
        await this.#persistIndex()
        this.#release(settle())
      } catch {
        // 存储失败静默：扣留的增量随内存消失，事件重放会重新入账
      }
    })
    this.#persistChain.set(sid, next)

    void next.then(() => {
      if (this.#persistChain.get(sid) === next) this.#persistChain.delete(sid)
    })
  }

  /** 会话单（LRU 序）落盘：内容没变就不写；失败静默，下次 commit 重写。 */
  async #persistIndex(): Promise<void> {
    const ids = [...this.#bySession.keys()]
    const json = JSON.stringify(ids)

    if (json === this.#persistedIndex) return

    try {
      await this.#io.set(INDEX_KEY, ids)
      this.#persistedIndex = json
    } catch {
      // 索引写失败静默：明细键仍在，下次 commit 重写
    }
  }

  #release(delta: Record<string, number> | undefined): void {
    if (!delta) return

    this.#totals = applyTotals(this.#totals, delta)
    this.#firstAt = this.#firstAt ?? this.#io.now()

    void this.#flushTotals()
  }

  /** 累计层写回：写进行中再触发只做标记，当前写完补一轮，磁盘最终收敛到内存
   *  （否则最后一次增量会一直留在内存里，重启恢复就丢账）；失败留内存态。 */
  async #flushTotals(): Promise<void> {
    if (this.#flushing) {
      this.#flushPending = true
      return
    }

    this.#flushing = true

    try {
      while (true) {
        this.#flushPending = false
        const payload: Record<string, number> = { ...this.#totals }

        if (this.#firstAt !== undefined) payload.firstAt = this.#firstAt

        await this.#io.set(TOTALS_KEY, payload)

        if (!this.#flushPending) break
      }
    } catch {
      // 写失败静默
    } finally {
      this.#flushing = false
    }
  }

  /** 启动清理：内存会话数超限时整删最旧（明细与 storage 同键）。 */
  async prune(): Promise<void> {
    try {
      const entries = [...this.#bySession.entries()]

      if (entries.length <= this.#limits.sessionsInStorage) return

      entries.sort((a, b) => latest(b[1]) - latest(a[1]))

      for (const [sid] of entries.slice(this.#limits.sessionsInStorage)) {
        try {
          await this.#io.remove(storageKey(sid))
          this.#bySession.delete(sid)
        } catch {
          // 删除失败跳过
        }
      }

      await this.#persistIndex()
    } catch {
      // 清理失败静默
    }
  }

  async #probeFirst(sid: string): Promise<void> {
    try {
      this.#io.probe({ hook: "first-commit", sessionID: sid, sessions: this.#bySession.size })
    } catch {
      // 探针失败静默
    }
  }
}

function latest(records: MeterRecord[]): number {
  let out = 0

  for (const r of records) if (r.ts > out) out = r.ts

  return out
}

/** 落账闸：扣留会话增量，明细持久化成功后全量释放（skill-trail 的 createDeltaLedger 语义）。 */
function createLedger(): {
  hold(sid: string, delta: Record<string, number>): () => Record<string, number> | undefined
  held(): number
} {
  const bySid = new Map<string, Record<string, number>>()

  return {
    hold(sid, delta) {
      const prev = bySid.get(sid) ?? {}
      const merged: Record<string, number> = { ...prev }

      for (const [key, v] of Object.entries(delta)) merged[key] = (merged[key] ?? 0) + (v ?? 0)

      bySid.set(sid, merged)

      return () => {
        const d = bySid.get(sid)
        bySid.delete(sid)

        return d
      }
    },
    held: () => bySid.size,
  }
}

export type { PurposeTokens }
