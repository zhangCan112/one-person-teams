import { isRpcError, type SessionMessageInfo } from "@opencode/client/promise"
import type { MountedSession } from "@opencode/plugin/gui"
import type { MessageSnapshot, RequestHead, RequestRecord } from "./rows"

/** 自定义插件 `plugins/session-tracker` 的 `rpcID`。 */
export const RPC_ID = "session-tracker"

/**
 * 和自定义插件 `session-tracker` 通信的唯一出口。返回值按插件写的形状逐项校验：
 * 形状不对的项丢掉，不让一条坏记录弄垮整张表。
 */
export function tracker(session: MountedSession) {
  const client = () => session.server.client
  const location = () => (session.directory ? { directory: session.directory } : undefined)

  return {
    async records(signal: AbortSignal): Promise<RequestRecord[]> {
      const result = await client().rpc.call(
        { rpcID: RPC_ID, method: "list", input: { sessionID: session.id }, location: location() },
        { signal },
      )
      return decodeRecords(result.output)
    },
    async head(hash: string, signal: AbortSignal): Promise<RequestHead | undefined> {
      const result = await client().rpc.call(
        { rpcID: RPC_ID, method: "head", input: { hash }, location: location() },
        { signal },
      )
      return decodeHead(result.output)
    },
    /** 一份消息快照，几百 KiB；一个会话通常只有两三份。 */
    async snapshot(seq: number, signal: AbortSignal): Promise<MessageSnapshot | undefined> {
      const result = await client().rpc.call(
        { rpcID: RPC_ID, method: "messages", input: { sessionID: session.id, seq }, location: location() },
        { signal },
      )
      return decodeSnapshot(result.output)
    },
  }
}

/** 这个错是不是"插件没装或没启用"，而不是网络或插件自己出错。 */
export function isTrackerMissing(error: unknown): boolean {
  return isRpcError(error) && (error.type === "rpc.unavailable" || error.type === "rpc.method_not_found")
}

const HASH = /^[0-9a-f]{64}$/
const isHash = (value: unknown): value is string => typeof value === "string" && HASH.test(value)
const isTime = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value)

export function decodeRecords(value: unknown): RequestRecord[] {
  if (!Array.isArray(value)) return []
  return value.flatMap(decodeRecord)
}

function decodeRecord(value: unknown): RequestRecord[] {
  if (!isRecord(value)) return []
  const { seq, sessionID, agent, model, created, head, messages } = value
  if (!isTime(seq) || typeof sessionID !== "string" || typeof agent !== "string") return []
  if (!isRecord(model) || typeof model.providerID !== "string" || typeof model.id !== "string") return []
  if (!isTime(created) || !isHash(head) || !isRecord(messages)) return []
  if (!isTime(messages.count) || !isHash(messages.hash) || !isTime(messages.bytes)) return []
  return [
    {
      seq,
      sessionID,
      agent,
      model: { providerID: model.providerID, id: model.id },
      created,
      head,
      messages: { count: messages.count, hash: messages.hash, bytes: messages.bytes },
      snapshot: isTime(value.snapshot) ? value.snapshot : undefined,
    },
  ]
}

/** 一份消息快照；形状不对返回 undefined，这一步就不出上下文行。 */
export function decodeSnapshot(value: unknown): MessageSnapshot | undefined {
  if (!isRecord(value) || !isTime(value.count) || !isHash(value.hash) || !Array.isArray(value.messages)) return undefined
  return { count: value.count, hash: value.hash, messages: value.messages }
}

export function decodeHead(value: unknown): RequestHead | undefined {
  if (!isRecord(value) || !isHash(value.hash)) return undefined
  if (!Array.isArray(value.system) || !isRecord(value.tools) || !isRecord(value.options)) return undefined
  if (!isTime(value.bytes) || !isTime(value.refs) || !isTime(value.firstSeen)) return undefined
  return {
    hash: value.hash,
    system: value.system,
    tools: value.tools,
    options: value.options,
    bytes: value.bytes,
    refs: value.refs,
    firstSeen: value.firstSeen,
  }
}

/** 表要显示的消息：已加载的会话消息。 */
export function loadedMessages(session: MountedSession): readonly SessionMessageInfo[] {
  return session.id ? session.server.data.session.message.list(session.id) : []
}
