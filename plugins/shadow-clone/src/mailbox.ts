// 自有 inbox 账本 + 进程内 waiter 表。
// 插件 SDK 没有 inbox.list；pending 来源：
//   - 自己的 send_message / fork 完成通知：先写 shadow-clone/<root>/inbox/<target>，再投递；delivered/cancelled 事件清 pending。
//   - 用户 steer / 官方子 Agent 完成通知：session.inbox.enqueued 事件唤醒 waiter，并在进程内记 pending 到 delivered。
// 事件广播到全部 location 实例且无回放：调用方先按 location 过滤，本模块再用 (location,event.id) 去重。

import type { Coord } from "./coord"
import type { ShadowCloneMembers } from "./members"
import { pruneInbox, type ShadowCloneStore } from "./store"
import {
  ShadowCloneError,
  type InboxMessage,
  type InboxRecord,
  plain,
} from "./types"

type Waiter = {
  readonly sessionID: string
  readonly rootSessionID: string
  readonly resolve: () => void
  readonly reject: (error: ShadowCloneError) => void
}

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

export function newMessageID(): string {
  const random = globalThis.crypto?.randomUUID?.().replaceAll("-", "") ?? Math.random().toString(36).slice(2)
  return `msg_clone_${Date.now().toString(36)}_${random.slice(0, 16)}`
}

export class ShadowCloneMailbox {
  private readonly waiters: Map<string, Set<Waiter>>
  private readonly pendingInputs: Map<string, Set<string>>
  private readonly seenEvents: Set<string>

  constructor(
    private readonly store: ShadowCloneStore,
    private readonly members: ShadowCloneMembers,
    coordinator: Coord,
  ) {
    this.waiters = getOrCreateMap<string, Set<Waiter>>(coordinator.shared, "mailboxWaiters")
    this.pendingInputs = getOrCreateMap<string, Set<string>>(coordinator.shared, "mailboxPendingInputs")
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

  async addPending(
    rootSessionID: string,
    targetSessionID: string,
    message: InboxMessage,
    options: { readonly rejectIfFull?: boolean; readonly max?: number } = {},
  ): Promise<"added" | "exists"> {
    return this.store.serial(rootSessionID, async () => {
      const inbox = await this.store.getInbox(rootSessionID, targetSessionID)
      if (inbox.messages.some((item) => item.id === message.id)) return "exists"
      const max = options.max ?? 64
      if (options.rejectIfFull && this.store.inboxPending(inbox).length >= max) {
        throw new ShadowCloneError("SHADOW_CLONE_INBOX_FULL", `inbox for ${targetSessionID} has ${max} pending messages`)
      }
      const now = Date.now()
      const next: InboxRecord = {
        revision: inbox.revision + 1,
        messages: pruneInbox([...inbox.messages, plain(message)], max),
        updatedAt: now,
      }
      await this.store.saveInbox(rootSessionID, targetSessionID, next)
      return "added"
    })
  }

  async removeMessage(rootSessionID: string, targetSessionID: string, messageID: string): Promise<void> {
    this.removeFromMemory(targetSessionID, messageID)
    await this.store.serial(rootSessionID, async () => {
      const inbox = await this.store.getInbox(rootSessionID, targetSessionID)
      if (!inbox.messages.some((message) => message.id === messageID)) return
      const next: InboxRecord = {
        revision: inbox.revision + 1,
        messages: inbox.messages.filter((message) => message.id !== messageID),
        updatedAt: Date.now(),
      }
      await this.store.saveInbox(rootSessionID, targetSessionID, next)
    })
  }

  async pendingMessage(rootSessionID: string, targetSessionID: string): Promise<InboxMessage | undefined> {
    const inbox = await this.store.getInbox(rootSessionID, targetSessionID)
    return this.store.inboxPending(inbox)[0]
  }

  private addToMemory(sessionID: string, inboxID: string): void {
    let set = this.pendingInputs.get(sessionID)
    if (!set) {
      set = new Set()
      this.pendingInputs.set(sessionID, set)
    }
    set.add(inboxID)
  }

  private removeFromMemory(sessionID: string, inboxID: string): void {
    const set = this.pendingInputs.get(sessionID)
    if (!set) return
    set.delete(inboxID)
    if (set.size === 0) this.pendingInputs.delete(sessionID)
  }

  private notifyWaiters(sessionID: string): void {
    const set = this.waiters.get(sessionID)
    if (!set || set.size === 0) return
    this.waiters.delete(sessionID)
    for (const waiter of set) waiter.resolve()
  }

  async notify(sessionID: string): Promise<void> {
    this.notifyWaiters(sessionID)
  }

  /** 处理 session.inbox.enqueued / delivered / cancelled。调用前 claimEvent 已按 location 去重。 */
  async handleInboxEvent(event: SessionEventLike): Promise<void> {
    const data = isRecord(event.data) ? event.data : {}
    const sessionID = typeof data.sessionID === "string" ? data.sessionID : ""
    const inboxID = typeof data.inboxID === "string" ? data.inboxID : ""
    if (!sessionID || !inboxID) return

    if (event.type === "session.inbox.enqueued") {
      const item = isRecord(data.item) ? data.item : {}
      const kind = item.type
      if (kind !== "user" && kind !== "synthetic") return
      this.addToMemory(sessionID, inboxID)
      this.notifyWaiters(sessionID)
      return
    }

    if (event.type === "session.inbox.delivered") {
      this.removeFromMemory(sessionID, inboxID)
      await this.markDeliveredInLedger(sessionID, inboxID)
      return
    }

    if (event.type === "session.inbox.cancelled") {
      this.removeFromMemory(sessionID, inboxID)
      await this.removeFromLedger(sessionID, inboxID)
    }
  }

  private async markDeliveredInLedger(sessionID: string, inboxID: string): Promise<void> {
    let root: string
    try {
      root = await this.members.rootOf(sessionID)
    } catch {
      return
    }
    await this.store.serial(root, async () => {
      const inbox = await this.store.getInbox(root, sessionID)
      const index = inbox.messages.findIndex((message) => message.id === inboxID)
      if (index < 0 || inbox.messages[index]?.deliveredAt !== undefined) return
      const now = Date.now()
      const messages = inbox.messages.map((message, at) =>
        at === index ? { ...message, deliveredAt: now } : message,
      )
      await this.store.saveInbox(root, sessionID, {
        revision: inbox.revision + 1,
        messages,
        updatedAt: now,
      })
    })
  }

  private async removeFromLedger(sessionID: string, inboxID: string): Promise<void> {
    let root: string
    try {
      root = await this.members.rootOf(sessionID)
    } catch {
      return
    }
    await this.store.serial(root, async () => {
      const inbox = await this.store.getInbox(root, sessionID)
      if (!inbox.messages.some((message) => message.id === inboxID)) return
      await this.store.saveInbox(root, sessionID, {
        revision: inbox.revision + 1,
        messages: inbox.messages.filter((message) => message.id !== inboxID),
        updatedAt: Date.now(),
      })
    })
  }

  /** 等待调用者自己的下一步 inbox 是否出现新输入；不消费、不启动 Agent。 */
  wait(
    rootSessionID: string,
    sessionID: string,
    timeoutMs: number,
    signal: AbortSignal,
  ): Promise<{ timedOut: boolean }> {
    if (signal.aborted) return Promise.reject(new ShadowCloneError("SHADOW_CLONE_WAIT_ABORTED", "wait_agent was cancelled"))
    if (this.hasMemoryPending(sessionID)) return Promise.resolve({ timedOut: false })

    return new Promise((resolve, reject) => {
      const waiter: Waiter = {
        sessionID,
        rootSessionID,
        resolve: () => finish(() => resolve({ timedOut: false })),
        reject: (error) => finish(() => reject(error)),
      }
      let settled = false
      const cleanup = () => {
        clearTimeout(timer)
        signal.removeEventListener("abort", onAbort)
        const set = this.waiters.get(sessionID)
        if (!set) return
        set.delete(waiter)
        if (set.size === 0) this.waiters.delete(sessionID)
      }
      const finish = (settle: () => void) => {
        if (settled) return
        settled = true
        cleanup()
        settle()
      }
      const onAbort = () => finish(() => reject(new ShadowCloneError("SHADOW_CLONE_WAIT_ABORTED", "wait_agent was cancelled")))
      const timer = setTimeout(() => finish(() => resolve({ timedOut: true })), timeoutMs)
      let set = this.waiters.get(sessionID)
      if (!set) {
        set = new Set()
        this.waiters.set(sessionID, set)
      }
      set.add(waiter)
      signal.addEventListener("abort", onAbort, { once: true })
      // 同步登记 waiter 后异步复查账本；取消/删除/输入在任意 await 窗口都不会漏。
      void this.pendingMessage(rootSessionID, sessionID).then(
        (pending) => {
          if (!pending || settled) return
          waiter.resolve()
        },
        () => undefined,
      )
      if (signal.aborted) onAbort()
    })
  }

  private hasMemoryPending(sessionID: string): boolean {
    const set = this.pendingInputs.get(sessionID)
    return Boolean(set && set.size > 0)
  }

  cancelSession(sessionID: string, code: string, message: string): void {
    const set = this.waiters.get(sessionID)
    if (!set) return
    this.waiters.delete(sessionID)
    for (const waiter of set) waiter.reject(new ShadowCloneError(code, message))
  }

  cancelRoot(rootSessionID: string, code: string, message: string): void {
    for (const [sessionID, set] of [...this.waiters.entries()]) {
      const remaining = new Set<Waiter>()
      for (const waiter of set) {
        if (waiter.rootSessionID === rootSessionID) waiter.reject(new ShadowCloneError(code, message))
        else remaining.add(waiter)
      }
      if (remaining.size === 0) this.waiters.delete(sessionID)
      else this.waiters.set(sessionID, remaining)
    }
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

function getOrCreateMap<K, V>(shared: Map<string, unknown>, key: string): Map<K, V> {
  const existing = shared.get(key)
  if (existing instanceof Map) return existing as Map<K, V>
  const created = new Map<K, V>()
  shared.set(key, created)
  return created
}

function getOrCreateSet(shared: Map<string, unknown>, key: string): Set<string> {
  const existing = shared.get(key)
  if (existing instanceof Set) return existing as Set<string>
  const created = new Set<string>()
  shared.set(key, created)
  return created
}
