import { createHash } from "node:crypto"
import type { Plugin } from "@opencode/plugin"

/** 插件存储能接受的值。 */
export type Json = Parameters<Plugin.Context["storage"]["set"]>[1]

/**
 * 请求的头部：每次请求里除消息以外的全部内容。托管服务不保存它，所以自己记。
 * 相邻两次请求之间头部通常不变，按内容哈希去重后一个会话往往只有一两份。
 */
export interface Head {
  /** 系统提示词，按来源分开，全文。 */
  readonly system: Json
  /** 工具定义：每个工具的描述和参数 schema。 */
  readonly tools: Json
  /** 请求选项。 */
  readonly options: Json
  /** 序列化后的字节数。 */
  readonly bytes: number
}

/** 存储里的头部：`Head` 加上它的哈希和引用计数。 */
export type StoredHead = Head & {
  readonly hash: string
  /** 还有多少条请求记录引用它，减到 0 就删。 */
  readonly refs: number
  readonly firstSeen: number
}

/**
 * 一次请求的小记录（不到 1 KiB）。消息正文不在这里，在每个会话的消息快照里
 * （`messages/<会话 id>/<序号>`），记录用 `snapshot` 指向它所属的那份。
 */
export interface RequestRecord {
  readonly sessionID: string
  readonly agent: string
  readonly model: { readonly providerID: string; readonly id: string }
  readonly created: number
  /** 用的哪个头部版本，`head/<hash>` 的键。 */
  readonly head: string
  readonly messages: { readonly count: number; readonly hash: string; readonly bytes: number }
  /** 这次的全部消息在哪份快照里，`messages/<会话 id>/<snapshot>` 的键。 */
  readonly snapshot: number
}

/**
 * 一份消息快照：某个会话某一刻发出的全部消息。消息只增不减时后来的请求覆盖同一份；
 * 压缩把消息列表重写后就另存一份，旧的原样留着，压缩前每一步发过的消息才还原得出来。
 */
export type MessageSnapshot = {
  readonly count: number
  /** 前 `count` 条消息稳定序列化后的哈希，和引用它的记录的 `messages.hash` 相同。 */
  readonly hash: string
  readonly messages: Json
}

/** 钩子交来的一次请求：一份头部（可能已有同样的）、一条小记录和这次的消息正文。 */
export interface Capture {
  /** 新算出的头部，还没有并进存储里已有的同一份。 */
  readonly head: StoredHead
  readonly request: Omit<RequestRecord, "snapshot">
  readonly messages: Json
}

/** 钩子事件里本模块用到的字段。只声明用到的，官方事件类型是它的超集。 */
export interface ContextEvent {
  readonly sessionID: string
  readonly agent: string
  readonly model: { readonly providerID: string; readonly id: string }
  readonly system: unknown
  readonly messages: unknown
  readonly tools: unknown
  readonly options: unknown
}

/**
 * 把任意值转成可存储的 JSON：二进制、循环引用、bigint 这些 JSON 放不下的东西换成占位，而不是让整条记录失败。
 * 只有真正的环才算循环：同一个对象在两处各出现一次是正常的，照常输出。
 */
export function toJson(value: unknown): Json {
  // SAFETY: `convert` removed every value JSON cannot hold, so the round trip yields JSON.
  return JSON.parse(JSON.stringify(convert(value, new Set(), new WeakMap())) ?? "null") as Json
}

/** 递归转换。`path` 是当前祖先链，`done` 记下已经转过的对象，同一个对象第二次遇到直接复用。 */
function convert(value: unknown, path: Set<object>, done: WeakMap<object, unknown>): unknown {
  if (value instanceof Uint8Array) return "[binary]"
  if (typeof value === "bigint") return value.toString()
  if (typeof value !== "object" || value === null) return value
  const cached = done.get(value)
  if (cached !== undefined) return cached
  if (path.has(value)) return "[circular]"
  path.add(value)
  const out: unknown = Array.isArray(value)
    ? value.map((item: unknown) => convert(item, path, done))
    : Object.fromEntries(Object.entries(value).map(([key, item]) => [key, convert(item, path, done)]))
  path.delete(value)
  done.set(value, out)
  return out
}

/** 稳定序列化后的文本：对象键按字典序，同样的内容总是同样的文本。 */
export function stable(value: Json): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    item !== null && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : item,
  )
}

export function digest(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex")
}

export function messageHash(messages: Json): string {
  return digest(stable(messages))
}

/**
 * 新的一次请求是不是上一次的延续：条数不少于上一次，而且上一次的那几条原样排在开头。
 * 压缩会把消息列表重写，那就不是延续。上一次的快照和它自己记的哈希对不上时也不认，宁可另存一份。
 */
export function isExtension(previous: MessageSnapshot, messages: Json): boolean {
  if (!Array.isArray(previous.messages) || !Array.isArray(messages) || messages.length < previous.count) return false
  // 快照自己的内容要和它记的哈希一致，否则前 count 条的比对没有意义。
  if (messageHash(previous.messages) !== previous.hash) return false
  return messageHash(messages.slice(0, previous.count)) === previous.hash
}

/** `session.hook("context")` 的事件 → 头部、小记录和消息正文。 */
export function fromContext(event: ContextEvent, created: number): Capture {
  const parts = { system: toJson(event.system), tools: toJson(event.tools), options: toJson(event.options) }
  const headText = stable(parts)
  const messages = toJson(event.messages)
  const messagesText = stable(messages)
  const hash = digest(headText)
  return {
    head: { ...parts, hash, refs: 0, firstSeen: created, bytes: Buffer.byteLength(headText, "utf8") },
    messages,
    request: {
      sessionID: event.sessionID,
      agent: event.agent,
      model: { providerID: event.model.providerID, id: event.model.id },
      created,
      head: hash,
      messages: {
        count: Array.isArray(event.messages) ? event.messages.length : 0,
        hash: digest(messagesText),
        bytes: Buffer.byteLength(messagesText, "utf8"),
      },
    },
  }
}
