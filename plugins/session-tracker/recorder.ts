import type { Plugin } from "@opencode/plugin"
import { isExtension, type Capture, type MessageSnapshot, type RequestRecord, type StoredHead } from "./capture"
import {
  headKey,
  isHash,
  release,
  requestKey,
  requestPrefix,
  seqKey,
  seqOf,
  snapshotKey,
  snapshotPrefix,
  snapshotSeqOf,
  toPrune,
} from "./ledger"

/** 存储里的一条请求记录：`RequestRecord` 加上它的序号。 */
export type Stored = RequestRecord & { readonly seq: number }

type Storage = Plugin.Context["storage"]

export interface Deps {
  readonly storage: Storage
  readonly keepPerSession: number
  readonly log: {
    warn(message: string): void
  }
}

/**
 * 请求记录的唯一入口：钩子把记录交进来，RPC 从这里读。写入排成一条队，序号分配和裁剪不会交错。
 *
 * - 头部按内容哈希去重并带引用计数：记一条请求加一，删一条请求减一，减到 0 删掉头部。
 * - 消息每个会话留快照：消息只增不减时覆盖同一份，压缩重写后另存一份；没有记录引用的快照删掉。
 *
 * 这样每次写入只碰这个会话自己的记录，不用扫全部会话。
 */
export class Recorder {
  readonly #deps: Deps
  #queue: Promise<void> = Promise.resolve()

  constructor(deps: Deps) {
    this.#deps = deps
  }

  /** 存一条请求记录，然后把这个会话超出保留上限的旧记录删掉。失败只记日志：记录请求不能拖垮请求本身。 */
  record(capture: Capture): Promise<void> {
    const run = this.#queue.then(
      () => this.#write(capture),
      () => this.#write(capture),
    )
    this.#queue = run.catch((error: unknown) => this.#deps.log.warn(error instanceof Error ? error.message : String(error)))
    return this.#queue
  }

  /** 某个会话的全部请求记录，按写入先后排。 */
  async list(sessionID: string): Promise<Stored[]> {
    const { entries } = await this.#deps.storage.scan({ prefix: requestPrefix(sessionID) })
    return entries.flatMap((entry) => {
      const seq = seqOf(entry.key, sessionID)
      if (seq === undefined) return []
      // SAFETY: every value under a request key was written by `#write` from a `RequestRecord`.
      return [{ ...(entry.value as unknown as RequestRecord), seq }]
    })
  }

  /** 一份头部的全文；哈希不是哈希、或没有这份头部，返回 undefined。 */
  async head(hash: string): Promise<StoredHead | undefined> {
    if (!isHash(hash)) return undefined
    // SAFETY: every value under a head key was written by `#write` from a `StoredHead`.
    return (await this.#deps.storage.get(headKey(hash))) as StoredHead | undefined
  }

  /** 一份消息快照的全文；序号不是正整数、或没有这份快照，返回 undefined。 */
  async messages(sessionID: string, seq: number): Promise<MessageSnapshot | undefined> {
    if (!Number.isSafeInteger(seq) || seq < 1) return undefined
    // SAFETY: every value under a snapshot key was written by `#writeSnapshot` from a `MessageSnapshot`.
    return (await this.#deps.storage.get(snapshotKey(sessionID, seq))) as MessageSnapshot | undefined
  }

  async #write(capture: Capture): Promise<void> {
    const seq = await this.#nextSeq()
    await this.#retain(capture.head)
    const snapshot = await this.#writeSnapshot(capture, seq)
    await this.#deps.storage.set(requestKey(capture.request.sessionID, seq), { ...capture.request, snapshot, seq })
    await this.#prune(capture.request.sessionID)
  }

  /**
   * 消息接着这个会话某一份快照就覆盖那一份；都不是（压缩后第一次，或起标题这类小请求第一次来）就另存一份，
   * 但条数和已有的一份相同时覆盖那一份，小请求不会一次一份地攒。返回这份快照的序号。
   */
  async #writeSnapshot(capture: Capture, seq: number): Promise<number> {
    const { storage } = this.#deps
    const sessionID = capture.request.sessionID
    const snapshot = this.#snapshotOf(capture)
    const { entries } = await storage.scan({ prefix: snapshotPrefix(sessionID) })
    // 新的在前：主请求的消息接着最近的那份，插在中间的小请求各自一份。
    const keys = entries.map((entry) => entry.key).sort().reverse()
    let sameCount: string | undefined
    for (const key of keys) {
      // SAFETY: every value under a snapshot key was written here from a `MessageSnapshot`.
      const existing = (await storage.get(key)) as MessageSnapshot | undefined
      if (existing === undefined) continue
      if (isExtension(existing, capture.messages)) {
        await storage.set(key, snapshot)
        return snapshotSeqOf(key, sessionID) ?? seq
      }
      if (existing.count === snapshot.count) sameCount ??= key
    }
    const key = sameCount ?? snapshotKey(sessionID, seq)
    await storage.set(key, snapshot)
    return snapshotSeqOf(key, sessionID) ?? seq
  }

  #snapshotOf(capture: Capture): MessageSnapshot {
    return {
      count: capture.request.messages.count,
      hash: capture.request.messages.hash,
      messages: capture.messages,
    }
  }

  /** 头部已经有一样的就引用加一，没有就存一份、引用记 1。 */
  async #retain(head: StoredHead): Promise<void> {
    const key = headKey(head.hash)
    const existing = (await this.#deps.storage.get(key)) as StoredHead | undefined
    const current = existing !== undefined && existing.refs > 0 ? existing : { ...head, refs: 0 }
    await this.#deps.storage.set(key, { ...current, refs: current.refs + 1 })
  }

  /** 删掉这个会话超出上限的最旧记录，放掉它们对头部的引用，再删掉没人引用的快照。 */
  async #prune(sessionID: string): Promise<void> {
    const { storage } = this.#deps
    const { entries } = await storage.scan({ prefix: requestPrefix(sessionID) })
    const byKey = new Map(entries.map((entry) => [entry.key, entry.value]))
    const keys = [...byKey.keys()].sort()
    for (const key of toPrune(keys, this.#deps.keepPerSession)) {
      // SAFETY: every value under a request key was written by `#write` from a `RequestRecord`.
      const head = (byKey.get(key) as unknown as RequestRecord).head
      await storage.remove(key)
      await this.#release(head)
    }

    const referenced = new Set(
      keys
        .slice(Math.max(0, keys.length - this.#deps.keepPerSession))
        .flatMap((key) => this.#snapshotOfRecord(byKey.get(key))),
    )
    const { entries: snapshots } = await storage.scan({ prefix: snapshotPrefix(sessionID) })
    for (const entry of snapshots) {
      if (referenced.has(entry.key)) continue
      await storage.remove(entry.key)
    }
  }

  #snapshotOfRecord(value: unknown): string[] {
    // SAFETY: every value under a request key was written by `#write` from a `RequestRecord`.
    const record = value as unknown as RequestRecord
    const seq = record.snapshot
    return Number.isSafeInteger(seq) ? [snapshotKey(record.sessionID, seq)] : []
  }

  async #release(hash: string): Promise<void> {
    const { storage } = this.#deps
    const key = headKey(hash)
    const head = (await storage.get(key)) as StoredHead | undefined
    if (head === undefined) return
    const refs = release(head)
    if (refs === undefined) await storage.remove(key)
    else await storage.set(key, { ...head, refs })
  }

  /** 取下一个全局流水号。第一次读到没有值时从 1 开始。 */
  async #nextSeq(): Promise<number> {
    const current = await this.#deps.storage.get(seqKey())
    const next = typeof current === "number" && Number.isSafeInteger(current) ? current + 1 : 1
    await this.#deps.storage.set(seqKey(), next)
    return next
  }
}
