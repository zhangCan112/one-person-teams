// token-meter 持久层 —— 每个会话一份用途累计、每个 location 一份终身累计，都是写入那一刻就加好的数；
//   读的时候只取现成的数，不扫原始记录、不做现算（洞察页要的是合计，合计就该在写时累加）。
// 多实例（2026-12-09/10 线上实证）：官方托管服务按工作目录（location）各建一套插件实例，按需启动、
//   闲置回收，所有实例共用同一份 storage 和同一个 JS realm。事件订阅会送到全部实例（同一个 step
//   事件 7 个实例同毫秒收到），钩子只在会话所属的实例里触发。读写纪律：
//   · 恰好入账一次：context 钩子记下的挂起计量放进进程级键值表（coord.shared），step 事件谁来都行，
//     取走即删（Map.delete 原子）——同一事件被几个实例收到、重载前后谁在岗，都只入账一次，重载也不丢步。
//   · 不丢更新：同一个存储键上的读-改-写经 coord.serial 串行，多个实例同时写不交错。
//   · 读走 storage：任何实例应答 RPC 都报得出全部会话。
// 存储（`ctx.storage`）：
//   meter:<sessionID>     该会话的用途累计——10 个数（七类 prompt + 思考回放摊分 + 思考/回复生成真值），约 160 字节，不随步数增长；
//                         会话被删除时由 session.deleted 清理，终身层不受影响
//   meter:scope:<目录>    每个 location 一份终身累计（含 steps、firstAt），只有该 location 的实例写
//   meter:totals          旧版的全局累计，只读保留、汇总时相加（已记的账不丢）
// 旧版的逐步记录数组（也是 meter:<sessionID>）读时按需折成累计，启动清理时改写掉。
// storage 边界：set 的 value 只有「数值映射」一种形状，type alias 过 Json（meter.ts 的 TotalsMap）。
import type { Coord } from "./coord.ts"
import {
  applyTotals,
  diffTotals,
  type MeterRecord,
  type MeterSummary,
  PURPOSES,
  type PurposeTokens,
  type PurposeTotal,
  scaleMeasure,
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
  set(key: string, value: TotalsMap): Promise<void>
  remove(key: string): Promise<void>
  scan(query: { prefix: string; limit: number; after?: string }): Promise<unknown>
  probe(entry: Record<string, unknown>): void
  now(): number
}

const RECORDS_PREFIX = "meter:"
/** 终身累计按 location 分桶：桶键 = 前缀 + 实例的 location（目录，带 workspace 时再接 workspace）。 */
const SCOPE_PREFIX = "meter:scope:"
/** 旧版的全局累计：按实例内存态整份覆盖，多个实例互覆。只读，不再写。 */
const LEGACY_TOTALS_KEY = "meter:totals"
const SCAN_PAGE = 100
const PENDING_PREFIX = "pending:"

/** 会话累计里记的十个数：七类 prompt + 思考回放摊分 + 思考/回复生成真值。
 *  `reasoning` 键在旧版数据里就是生成真值，语义不变；`reasoningReplay` 是 2026-12-10 新增的回放摊分。 */
const SESSION_KEYS = [...PURPOSES, "reasoningReplay", "reasoning", "output"]

interface Pending {
  chars: Record<string, number>
  model?: string
}

function storageKey(sid: string): string {
  return `${RECORDS_PREFIX}${sid}`
}

/** 旧版持久层里的逐步记录读回：逐行校验，畸形行丢弃；整体不是数组返回 undefined（宁缺毋错）。 */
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

    const reasoning = typeof r.reasoning === "number" && Number.isFinite(r.reasoning) ? r.reasoning : undefined
    const output = typeof r.output === "number" && Number.isFinite(r.output) ? r.output : undefined

    if (
      !promptOk ||
      reasoning === undefined ||
      output === undefined
    )
      continue

    // 旧版逐步记录没有思考回放摊分（2026-12-10 才有的形状），缺省记 0
    const reasoningReplay = typeof r.reasoningReplay === "number" && Number.isFinite(r.reasoningReplay) ? r.reasoningReplay : 0
    const record: MeterRecord = { messageID, ts, prompt, reasoningReplay, promptTotal, reasoning, output }

    if (typeof r.model === "string") record.model = r.model

    out.push(record)
  }

  return out
}

/** 数值映射读回：只留有限的正数（0 不必存）；给了 keys 就只认这几个。 */
function reviveNumbers(v: unknown, keys?: readonly string[]): TotalsMap {
  const raw = obj(v)
  const out: TotalsMap = {}

  for (const key of keys ?? Object.keys(raw)) {
    const n = raw[key]

    if (typeof n === "number" && Number.isFinite(n) && n > 0) out[key] = n
  }

  return out
}

/** 一步对「用途累计」的增量：七类 prompt + 思考两键（回放摊分/生成真值）+ 模型回复（不含 steps）。 */
function usageOf(record: MeterRecord): TotalsMap {
  const out: TotalsMap = {}

  for (const p of PURPOSES) if (record.prompt[p] > 0) out[p] = record.prompt[p]
  if (record.reasoningReplay > 0) out.reasoningReplay = record.reasoningReplay
  if (record.reasoning > 0) out.reasoning = record.reasoning
  if (record.output > 0) out.output = record.output

  return out
}

/** 读一个会话键：新版是累计，旧版是逐步记录数组（当场折成累计）。 */
function readAgg(v: unknown): TotalsMap {
  if (!Array.isArray(v)) return reviveNumbers(v, SESSION_KEYS)

  const out: TotalsMap = {}

  for (const r of reviveRecords(v) ?? []) applyInto(out, usageOf(r))

  return out
}

/** 把 delta 叠进 acc（就地修改）。 */
function applyInto(acc: TotalsMap, delta: TotalsMap): void {
  for (const [key, n] of Object.entries(delta)) acc[key] = (acc[key] ?? 0) + n
}

/** 一个会话累计的用途构成（零值不列，tokens 降序）。思考合并两股账展示：
 *  存储的 reasoningReplay（回放摊分）与 reasoning（生成真值）并成一项 reasoning。 */
function purposesOf(agg: TotalsMap): PurposeTotal[] {
  const merged: TotalsMap = { ...agg }
  const replay = agg.reasoningReplay ?? 0

  if (replay > 0 || (agg.reasoning ?? 0) > 0) merged.reasoning = replay + (agg.reasoning ?? 0)
  delete merged.reasoningReplay

  return Object.entries(merged)
    .filter(([, tokens]) => tokens > 0)
    .map(([key, tokens]) => ({ key, tokens }))
    .sort((a, b) => b.tokens - a.tokens)
}

/** 终身桶相加：计数逐键相加，起点取最早。 */
function addBucket(acc: TotalsMap, bucket: TotalsMap): TotalsMap {
  const out = applyTotals(acc, bucket)

  if (acc.firstAt !== undefined && bucket.firstAt !== undefined) out.firstAt = Math.min(acc.firstAt, bucket.firstAt)

  return out
}

export class TokenStore {
  readonly #io: TokenStoreIO
  readonly #scopeKey: string
  readonly #coord: Coord
  #unflushed: TotalsMap[] = [] // 会话累计已 durable、还没叠进本 location 终身桶的增量
  #flushChain: Promise<void> = Promise.resolve()
  #firstAt?: number // 本实例记到的最早一步（终身桶还没有起点时补上）

  /** scope 是本实例的 location（目录）：决定它写哪个终身桶。coord 是进程级协调器（见 coord.ts）。 */
  constructor(io: TokenStoreIO, scope: string, coordinator: Coord) {
    this.#io = io
    this.#scopeKey = SCOPE_PREFIX + scope
    this.#coord = coordinator
  }

  /** 记下这次请求的计量（覆盖式：同会话的新请求顶掉旧的）。挂在进程级键值表上：重载后新实例接得上。 */
  holdMeasure(sessionID: string, chars: Record<string, number>, model?: string): void {
    if (!sessionID) return

    this.#coord.shared.set(PENDING_PREFIX + sessionID, { chars, model } satisfies Pending)
  }

  /** 步结束（真值到了）：取走挂起计量，配对缩放后入账。返回是否受理（探针/测试观测）。
   *  取走即删——同一个 step 事件被多个实例收到时，只有第一个取到的入账。 */
  commitStep(sessionID: string, messageID: string, usage: unknown): boolean {
    if (!sessionID || !messageID) return false

    const pendingKey = PENDING_PREFIX + sessionID
    const pending = this.#coord.shared.get(pendingKey) as Pending | undefined

    if (!pending) return false

    this.#coord.shared.delete(pendingKey)

    const record = scaleMeasure({ chars: pending.chars }, usage, {
      messageID,
      ts: this.#io.now(),
      model: pending.model,
    })

    if (!record) return false // 没有真值（空载荷的失败步等）：不入账，宁缺毋错

    this.#firstAt = this.#firstAt ?? record.ts

    const key = storageKey(sessionID)
    const delta = diffTotals(record)

    void this.#coord.serial(key, async () => {
      try {
        const next = readAgg(await this.#io.get(key))

        applyInto(next, usageOf(record))
        await this.#io.set(key, next)
        this.#release(delta)
      } catch {
        // 存储失败静默：这一步不入账（会话累计与终身账都不动，两侧不分叉）
        this.#safeProbe({ hook: "session.persist.failed", sessionID })
      }
    })

    return true
  }

  /** 测试/探针观测用：当前待配对计量数。 */
  pendingCount(): number {
    let n = 0

    for (const key of this.#coord.shared.keys()) if (key.startsWith(PENDING_PREFIX)) n++

    return n
  }

  /** 聚合（RPC summary）：storage 里全部会话累计与全部终身桶，叠本实例未落盘的增量。
   *  任何一个实例应答都报得出全部会话。扫描不可用/失败时只剩未落盘的增量。 */
  async summary(): Promise<MeterSummary> {
    const { totals: stored, sessions } = await this.scan()
    const totals = this.#unflushed.reduce((acc, delta) => applyTotals(acc, delta), stored)

    if (totals.firstAt === undefined && this.#firstAt !== undefined) totals.firstAt = this.#firstAt

    return summarizeTotals(totals, Math.round(totals.steps ?? 0), totals.firstAt, this.#io.now(), sessions)
  }

  /** 扫 storage：一次前缀扫描取回终身层（各 location 的桶 + 旧版全局桶）与全部会话累计。 */
  async scan(): Promise<{ totals: TotalsMap; sessions: SessionMeter[] }> {
    const sessions = new Map<string, TotalsMap>()
    let totals: TotalsMap = {}

    for await (const { key, value } of this.#entries()) {
      // 终身桶：旧版的全局桶 + 各 location 的桶
      if (key === LEGACY_TOTALS_KEY || key.startsWith(SCOPE_PREFIX)) {
        totals = addBucket(totals, reviveNumbers(value))
        continue
      }

      const sid = key.slice(RECORDS_PREFIX.length)

      if (!key.startsWith(RECORDS_PREFIX) || !sid) continue

      const agg = readAgg(value)

      if (Object.keys(agg).length > 0) sessions.set(sid, agg)
    }

    return { totals, sessions: [...sessions].map(([sessionID, agg]) => ({ sessionID, purposes: purposesOf(agg) })) }
  }

  /** 启动清理：把旧版的逐步记录数组改写成会话累计（同一个键）。折叠是确定的，多个实例各跑一遍
   *  结果一样；与正常入账撞上时经 serial 排队，不丢步。 */
  async prune(): Promise<void> {
    for await (const { key, value } of this.#entries()) {
      if (!Array.isArray(value)) continue

      await this.#coord.serial(key, async () => {
        try {
          const current = await this.#io.get(key)

          if (Array.isArray(current)) await this.#io.set(key, readAgg(current))
        } catch {
          // 清理失败静默：下次启动再试
        }
      })
    }
  }

  /** 会话被删除：清掉该会话的累计与挂起计量；终身桶（meter:scope:…）与其他会话不动。 */
  async forgetSession(sessionID: string): Promise<void> {
    if (!sessionID) return

    this.#coord.shared.delete(PENDING_PREFIX + sessionID)

    const key = storageKey(sessionID)

    await this.#coord.serial(key, async () => {
      try {
        await this.#io.remove(key)
      } catch {
        this.#safeProbe({ hook: "session.forget.failed", sessionID })
      }
    })
  }

  /** 按前缀枚举 storage 的键值；扫描不可用/中途失败就停在已得的部分（绝不抛）。 */
  async *#entries(): AsyncIterable<{ key: string; value: unknown }> {
    try {
      let after: string | undefined

      while (true) {
        const page = obj(await this.#io.scan({ prefix: RECORDS_PREFIX, limit: SCAN_PAGE, after }))
        const entries = page.entries

        if (!Array.isArray(entries) || entries.length === 0) return

        for (const raw of entries) {
          const entry = obj(raw)
          const key = str(entry.key)

          if (key.startsWith(RECORDS_PREFIX)) yield { key, value: entry.value }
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

  /** 会话累计已 durable：增量转入待落账队列，叠进本 location 的终身桶。 */
  #release(delta: TotalsMap): void {
    this.#unflushed.push(delta)
    this.#queueTotalsFlush()
  }

  /** 终身桶落账（串行）：读自己这个桶的最新态 → 只叠本实例的增量 → 写回 → 成功才出队。
   *  桶按 location 分，别的实例写别的桶；仍读-改-写而不拿内存态整份覆盖，是防同一 location 短暂
   *  并存两个实例时互相抹掉。读失败整批留队、下次落账再试，不盲写覆盖。 */
  #queueTotalsFlush(): void {
    this.#flushChain = this.#flushChain.catch(() => {}).then(() =>
      this.#coord.serial(this.#scopeKey, async () => {
        try {
          while (this.#unflushed.length > 0) {
            const len = this.#unflushed.length
            const folded: TotalsMap = {}

            for (const delta of this.#unflushed.slice(0, len)) applyInto(folded, delta)

            const next = applyTotals(reviveNumbers(await this.#io.get(this.#scopeKey)), folded)

            if (this.#firstAt !== undefined && !(next.firstAt! > 0)) next.firstAt = this.#firstAt
            await this.#io.set(this.#scopeKey, next)
            this.#unflushed.splice(0, len) // 成功才出队；写期间新入队的下一轮再叠
          }
        } catch {
          this.#safeProbe({ hook: "totals.flush.failed", pending: this.#unflushed.length })
        }
      }),
    )
  }

  #safeProbe(entry: Record<string, unknown>): void {
    try {
      this.#io.probe(entry)
    } catch {
      // 探针失败静默
    }
  }
}
