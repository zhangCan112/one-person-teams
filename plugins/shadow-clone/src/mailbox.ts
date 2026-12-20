// 事件去重/位置过滤 + fork 完成交接的 inbox 账本记录（供影分身工作台投影）。
// 公开事件广播到全部 location 实例且无回放：调用方先按 location 过滤，本模块再用 (location,event.id) 去重。

import type { Coord } from "./coord"
import type { ShadowCloneMembers } from "./members"
import { pruneInbox, type ShadowCloneStore } from "./store"
import { type InboxMessage, type InboxRecord, plain } from "./types"

export type EventEnvelope = {
  readonly id?: unknown
  readonly type?: unknown
  readonly location?: { readonly directory?: unknown } | null
  readonly data?: unknown
  readonly created?: unknown
}

export type SessionEventLike = EventEnvelope & {
  readonly type: string
  readonly id?: string
  readonly data?: Record<string, unknown>
}

const MAX_SEEN_EVENTS = 2048
const DEFAULT_MAX_INBOX_MESSAGES = 64

export function sameDirectory(left: string, right: string): boolean {
  const a = left.replace(/[\\/]+$/, "")
  const b = right.replace(/[\\/]+$/, "")
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b
}

/** 与官方 SessionMessage.ID.fromEvent 相同的去重思路：事件 id 唯一，映射成稳定的 message id。 */
export function messageIDForEvent(eventID: string): string {
  if (eventID.startsWith("evt_")) return `msg_${eventID.slice(4)}`
  let hash = 2166136261
  for (let index = 0; index < eventID.length; index++) {
    hash ^= eventID.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return `msg_clone_${(hash >>> 0).toString(36)}_${eventID.length.toString(36)}`
}

export class ShadowCloneMailbox {
  private readonly seenEvents: Set<string>

  constructor(
    private readonly store: ShadowCloneStore,
    private readonly members: ShadowCloneMembers,
    coordinator: Coord,
  ) {
    this.seenEvents = getOrCreateSet(coordinator.shared, "mailboxSeenEvents")
  }

  /** 领取事件处理权：location 匹配并首次见到该事件 id。 */
  async claimEvent(directory: string, event: EventEnvelope): Promise<boolean> {
    if (!(await this.matchesLocation(event, directory))) return false
    const id = typeof event.id === "string" && event.id ? event.id : undefined
    if (!id) return true
    const key = `${process.platform === "win32" ? directory.toLowerCase() : directory}|${id}`
    if (this.seenEvents.has(key)) return false
    this.seenEvents.add(key)
    if (this.seenEvents.size > MAX_SEEN_EVENTS) {
      const first = this.seenEvents.values().next().value
      if (typeof first === "string") this.seenEvents.delete(first)
    }
    return true
  }

  hasMessage(rootSessionID: string, targetSessionID: string, messageID: string): Promise<boolean> {
    return this.store
      .getInbox(rootSessionID, targetSessionID)
      .then((inbox) => inbox.messages.some((message) => message.id === messageID))
  }

  /** 记录一条已经通过阻塞工具结果交回主会话的完成事实（deliveredAt 直接落账）。 */
  async recordCompletion(
    rootSessionID: string,
    targetSessionID: string,
    message: InboxMessage,
  ): Promise<"added" | "exists"> {
    return this.store.serial(rootSessionID, async () => {
      const inbox = await this.store.getInbox(rootSessionID, targetSessionID)
      if (inbox.messages.some((item) => item.id === message.id)) return "exists"
      const now = Date.now()
      const delivered: InboxMessage = { ...plain(message), deliveredAt: message.deliveredAt ?? now }
      const next: InboxRecord = {
        revision: inbox.revision + 1,
        messages: pruneInbox([...inbox.messages, delivered], DEFAULT_MAX_INBOX_MESSAGES),
        updatedAt: now,
      }
      await this.store.saveInbox(rootSessionID, targetSessionID, next)
      return "added"
    })
  }

  private async matchesLocation(event: EventEnvelope, directory: string): Promise<boolean> {
    const locationDirectory = event.location?.directory
    if (typeof locationDirectory === "string") return sameDirectory(locationDirectory, directory)
    // 事件未带 location 时，用会话记录兜底判断；会话已被删除/读不到（尤其 session.deleted）
    // 或查不到时放行：本模块的副作用均有事件 id/消息 id/pending 幂等保护。
    const data = isRecord(event.data) ? event.data : {}
    const sessionID = typeof data.sessionID === "string" ? data.sessionID : ""
    if (!sessionID) return false
    const found = await this.members.locationOf(sessionID)
    if (found === undefined) return true
    return sameDirectory(found, directory)
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function getOrCreateSet(shared: Map<string, unknown>, key: string): Set<string> {
  const existing = shared.get(key)
  if (existing instanceof Set) return existing as Set<string>
  const created = new Set<string>()
  shared.set(key, created)
  return created
}
