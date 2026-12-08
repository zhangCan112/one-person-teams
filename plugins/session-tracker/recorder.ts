import type { Plugin, StorageEntry } from "@opencode/plugin"
import type { Capture, RequestRecord, StoredHead } from "./capture"
import { headKey, isHash, release, requestKey, seqKey, seqOf, requestPrefix, toPrune } from "./ledger"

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
 * 头部按内容哈希去重并带引用计数：记一条请求加一，删一条请求减一，减到 0 删掉头部。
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
    const entries = await this.#scanAll(requestPrefix(sessionID))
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

  /** 把一个前缀下的条目全部读完：官方 `scan` 每页最多 100 条，顺着 `next` 游标翻页拼起来；游标不动时停，避免死循环。 */
  async #scanAll(prefix: string): Promise<StorageEntry[]> {
    const entries: StorageEntry[] = []
    let after: string | undefined
    for (;;) {
      const page = await this.#deps.storage.scan({ prefix, after })
      entries.push(...page.entries)
      if (page.next === undefined || page.next === after) break
      after = page.next
    }
    return entries
  }

  async #write(capture: Capture): Promise<void> {
    const { storage } = this.#deps
    const seq = await this.#nextSeq()
    await this.#retain(capture.head)
    await storage.set(requestKey(capture.request.sessionID, seq), { ...capture.request, seq })
    await this.#prune(capture.request.sessionID)
  }

  /** 头部已经有一样的就引用加一，没有就存一份、引用记 1。 */
  async #retain(head: StoredHead): Promise<void> {
    const key = headKey(head.hash)
    const existing = (await this.#deps.storage.get(key)) as StoredHead | undefined
    const current = existing !== undefined && existing.refs > 0 ? existing : { ...head, refs: 0 }
    await this.#deps.storage.set(key, { ...current, refs: current.refs + 1 })
  }

  /** 删掉这个会话超出上限的最旧记录，并放掉它们对头部的引用。 */
  async #prune(sessionID: string): Promise<void> {
    const { storage } = this.#deps
    const entries = await this.#scanAll(requestPrefix(sessionID))
    const byKey = new Map(entries.map((entry) => [entry.key, entry.value]))
    const keys = [...byKey.keys()].sort()
    for (const key of toPrune(keys, this.#deps.keepPerSession)) {
      // SAFETY: every value under a request key was written by `#write` from a `RequestRecord`.
      const head = (byKey.get(key) as unknown as RequestRecord).head
      await storage.remove(key)
      await this.#release(head)
    }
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
