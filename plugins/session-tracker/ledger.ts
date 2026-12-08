/**
 * 记录在插件存储里的位置。键按字典序排就是按写入先后排，所以裁剪和列表都不需要另外的索引。
 *
 * - `request/<会话 id>/<序号>`：一次请求的小记录。
 * - `head/<内容哈希>`：一份头部，所有会话共用，按哈希去重。
 * - `messages/<会话 id>/<序号>`：一份消息快照，序号是它第一次写入时的流水号。
 * - `seq`：全局流水号，插件重启后接着用。
 */
const REQUEST_PREFIX = "request/"
const HEAD_PREFIX = "head/"
const MESSAGES_PREFIX = "messages/"
const SEQ_KEY = "seq"
const SEQ_WIDTH = 12
const HASH = /^[0-9a-f]{64}$/

export const SEQ_WIDTH_DIGITS = SEQ_WIDTH

function sessionKey(sessionID: string): string {
  if (sessionID.includes("/")) throw new Error(`会话 id 里不能有斜杠：${sessionID}`)
  return `${REQUEST_PREFIX}${sessionID}/`
}

/** 一条请求记录的存储键。 */
export function requestKey(sessionID: string, seq: number): string {
  return `${sessionKey(sessionID)}${String(seq).padStart(SEQ_WIDTH, "0")}`
}

/** 某个会话全部请求记录的扫描前缀。 */
export function requestPrefix(sessionID: string): string {
  return `${sessionKey(sessionID)}`
}

/** 一份消息快照的存储键。`seq` 是这份快照第一次写入时的流水号。 */
export function snapshotKey(sessionID: string, seq: number): string {
  return `${snapshotPrefix(sessionID)}${String(seq).padStart(SEQ_WIDTH, "0")}`
}

/** 某个会话全部消息快照的扫描前缀。 */
export function snapshotPrefix(sessionID: string): string {
  return `${MESSAGES_PREFIX}${sessionID}/`
}

/** 从存储键里取回快照的序号；不是这个会话的快照键返回 undefined。 */
export function snapshotSeqOf(key: string, sessionID: string): number | undefined {
  const prefix = snapshotPrefix(sessionID)
  if (!key.startsWith(prefix)) return undefined
  const seq = Number(key.slice(prefix.length))
  return Number.isSafeInteger(seq) ? seq : undefined
}

/** 一份头部的存储键。`hash` 来自界面时先过 `isHash`。 */
export function headKey(hash: string): string {
  return `${HEAD_PREFIX}${hash}`
}

/** 是不是一个内容哈希（sha256 的十六进制）。 */
export function isHash(value: unknown): value is string {
  return typeof value === "string" && HASH.test(value)
}

/** 流水号的存储键。 */
export function seqKey(): string {
  return SEQ_KEY
}

/** 从存储键里取回序号；不是请求记录的键返回 undefined。 */
export function seqOf(key: string, sessionID: string): number | undefined {
  const prefix = requestPrefix(sessionID)
  if (!key.startsWith(prefix)) return undefined
  const seq = Number(key.slice(prefix.length))
  return Number.isSafeInteger(seq) ? seq : undefined
}

/**
 * 记录数超过保留上限时，要删掉的那些键。输入是排好序的全部键，返回最旧的多出部分。
 */
export function toPrune(keys: readonly string[], keep: number): string[] {
  return keys.length > keep ? keys.slice(0, keys.length - keep) : []
}

/** 一条请求记录被删后，头部还剩几个引用；减到 0 返回 undefined，表示该删了。 */
export function release(head: { readonly refs: number }): number | undefined {
  return head.refs > 1 ? head.refs - 1 : undefined
}
