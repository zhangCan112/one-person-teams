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
  /** 每个会话最新一份快照的键；undefined 表示还没从存储里找过。 */
  readonly #latest = new Map<string, string | undefined>()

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

  /** 消息是上一份快照的延续就覆盖它，否则（压缩后第一次）另存一份。返回这份快照的序号。 */
  async #writeSnapshot(capture: Capture, seq: number): Promise<number> {
    const { storage } = this.#deps
    const sessionID = capture.request.sessionID
    const latestKey = await this.#latestSnapshotKey(sessionID)
    if (latestKey !== undefined) {
      // SAFETY: `#latestSnapshotKey` only returns keys under the session's snapshot prefix.
      const latest = (await storage.get(latestKey)) as MessageSnapshot | undefined
      if (latest !== undefined && isExtension(latest, capture.messages)) {
        await storage.set(latestKey, this.#snapshotOf(capture))
        return snapshotSeqOf(latestKey, sessionID) ?? seq
      }
    }
    const key = snapshotKey(sessionID, seq)
    await storage.set(key, this.#snapshotOf(capture))
    this.#latest.set(sessionID, key)
    return seq
  }

  #snapshotOf(capture: Capture): MessageSnapshot {
    return {
      count: capture.request.messages.count,
      hash: capture.request.messages.hash,
      messages: capture.messages,
    }
  }

  /** 这个会话最新一份快照的键。第一次问时从存储里找（键排好序，最后一个最新），之后记在内存里。 */
  async #latestSnapshotKey(sessionID: string): Promise<string | undefined> {
    if (this.#latest.has(sessionID)) return this.#latest.get(sessionID)
    const { entries } = await this.#deps.storage.scan({ prefix: snapshotPrefix(sessionID) })
    const key = entries.at(-1)?.key
    this.#latest.set(sessionID, key)
    return key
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
      if (this.#latest.get(sessionID) === entry.key) this.#latest.delete(sessionID)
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
