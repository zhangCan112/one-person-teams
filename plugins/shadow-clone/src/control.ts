// ShadowCloneControl：send_message（同树点对点消息）与 wait_agent（等调用者自己的下一步 inbox），
// 以及 fork 成员的完成通知。任务板变化不在这里触发任何消息或唤醒。

import type { ShadowCloneMailbox, SessionEventLike } from "./mailbox"
import { messageIDForEvent, newMessageID } from "./mailbox"
import type { ShadowCloneMembers } from "./members"
import {
  ShadowCloneError,
  describeError,
  type InboxMessage,
} from "./types"

export const MAX_MESSAGE_CHARS = 16_384
export const DEFAULT_WAIT_MS = 30_000
export const MIN_WAIT_MS = 10_000
export const MAX_WAIT_MS = 3_600_000
export const MAX_FORK_NOTIFICATION_CHARS = 16_384

export type ShadowCloneControlSessionPort = {
  readonly prompt: (
    input: {
      readonly sessionID: string
      readonly id?: string
      readonly text: string
      readonly delivery?: "steer" | "queue"
      readonly resume?: boolean
      readonly metadata?: Record<string, unknown>
    },
    options?: { readonly signal?: AbortSignal },
  ) => Promise<{ readonly id?: string } | undefined>
  readonly synthetic: (
    input: {
      readonly sessionID: string
      readonly id?: string
      readonly text: string
      readonly description?: string
      readonly delivery?: "steer" | "queue"
      readonly resume?: boolean
      readonly metadata?: Record<string, unknown>
    },
    options?: { readonly signal?: AbortSignal },
  ) => Promise<{ readonly id?: string } | undefined>
  readonly context: (
    input: { readonly sessionID: string },
    options?: { readonly signal?: AbortSignal },
  ) => Promise<readonly unknown[]>
  readonly get: (
    input: { readonly sessionID: string },
    options?: { readonly signal?: AbortSignal },
  ) => Promise<unknown>
}

export type SendMessageResult = {
  readonly messageId: string
  readonly targetSessionID: string
  readonly targetName: string
}

export class ShadowCloneControl {
  constructor(
    private readonly members: ShadowCloneMembers,
    private readonly mailbox: ShadowCloneMailbox,
    private readonly session: ShadowCloneControlSessionPort,
    private readonly onChanged?: (rootSessionID: string) => Promise<void> | void,
  ) {}

  private changed(rootSessionID: string): void {
    void Promise.resolve(this.onChanged?.(rootSessionID)).catch(() => undefined)
  }

  async sendMessage(
    rootSessionID: string,
    callerSessionID: string,
    input: { readonly agent: string; readonly message: string },
    signal?: AbortSignal,
  ): Promise<SendMessageResult> {
    const message = input.message.trim()
    if (!message) throw new ShadowCloneError("SHADOW_CLONE_INVALID_ARGUMENT", "message must be non-empty")
    if (message.length > MAX_MESSAGE_CHARS) {
      throw new ShadowCloneError("SHADOW_CLONE_INVALID_ARGUMENT", `message exceeds ${MAX_MESSAGE_CHARS} characters`)
    }
    if (!input.agent.trim()) throw new ShadowCloneError("SHADOW_CLONE_INVALID_ARGUMENT", "agent is required")
    const targetSessionID = await this.members.resolveAgent(rootSessionID, input.agent, signal)
    if (targetSessionID === callerSessionID) {
      throw new ShadowCloneError("SHADOW_CLONE_INVALID_ARGUMENT", "cannot send a message to yourself")
    }
    const senderName = await this.members.nameOf(rootSessionID, callerSessionID, signal)
    const targetName = await this.members.nameOf(rootSessionID, targetSessionID, signal)
    const messageID = newMessageID()
    const createdAt = Date.now()
    const record: InboxMessage = {
      id: messageID,
      rootSessionID,
      targetSessionID,
      senderSessionID: callerSessionID,
      senderName,
      kind: "agent-message",
      content: message,
      createdAt,
    }
    await this.mailbox.addPending(rootSessionID, targetSessionID, record, { rejectIfFull: true })
    const text = `Message from ${senderName} (${callerSessionID}):\n${message}`
    try {
      await this.session.prompt(
        {
          sessionID: targetSessionID,
          id: messageID,
          text,
          delivery: "steer",
          resume: true,
          metadata: {
            source: "shadow-clone-message",
            rootSessionID,
            senderSessionID: callerSessionID,
            senderName,
            messageID,
          },
        },
        signal ? { signal } : undefined,
      )
    } catch (error) {
      await this.mailbox.removeMessage(rootSessionID, targetSessionID, messageID).catch(() => undefined)
      throw new ShadowCloneError("SHADOW_CLONE_DELIVERY_FAILED", `message was not delivered: ${describeError(error)}`)
    }
    const fork = await this.members.getFork(targetSessionID)
    if (fork) {
      await this.members.updateForkExecution(rootSessionID, targetSessionID).catch(() => undefined)
    }
    await this.mailbox.notify(targetSessionID)
    this.changed(rootSessionID)
    return { messageId: messageID, targetSessionID, targetName }
  }

  async waitAgent(
    callerSessionID: string,
    timeoutMs: number,
    signal: AbortSignal,
  ): Promise<{ readonly timedOut: boolean }> {
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < MIN_WAIT_MS || timeoutMs > MAX_WAIT_MS) {
      throw new ShadowCloneError(
        "SHADOW_CLONE_INVALID_ARGUMENT",
        `timeout_ms must be an integer from ${MIN_WAIT_MS} through ${MAX_WAIT_MS}`,
      )
    }
    const rootSessionID = await this.members.rootOf(callerSessionID, signal)
    return this.mailbox.wait(rootSessionID, callerSessionID, timeoutMs, signal)
  }

  /**
   * 处理一条已按 location 过滤的公开事件。返回是否被本模块消费。
   * 调用方负责事件流；这里再用 mailbox.claimEvent 去重。
   */
  async handleEvent(directory: string, event: SessionEventLike): Promise<boolean> {
    if (!(await this.mailbox.claimEvent(directory, event))) return false
    return this.handleClaimedEvent(event)
  }

  /** 调用方已用 mailbox.claimEvent 按 location 去重后的事件入口。 */
  async handleClaimedEvent(event: SessionEventLike): Promise<boolean> {
    if (
      event.type === "session.inbox.enqueued" ||
      event.type === "session.inbox.delivered" ||
      event.type === "session.inbox.cancelled"
    ) {
      await this.mailbox.handleInboxEvent(event)
      const sessionID = typeof event.data?.sessionID === "string" ? event.data.sessionID : ""
      if (sessionID) {
        const root = await this.members.rootOf(sessionID).catch(() => undefined)
        if (root) this.changed(root)
      }
      return true
    }
    if (
      event.type === "session.execution.succeeded" ||
      event.type === "session.execution.failed" ||
      event.type === "session.execution.interrupted"
    ) {
      const childSessionID = typeof event.data?.sessionID === "string" ? event.data.sessionID : ""
      if (!childSessionID) return false
      const fork = await this.members.getFork(childSessionID)
      if (!fork) return false
      await this.deliverForkCompletion(fork, childSessionID, event)
      return true
    }
    return false
  }

  private async deliverForkCompletion(
    fork: {
      readonly childSessionID: string
      readonly rootSessionID: string
      readonly forkOfSessionID: string
      readonly name: string
    },
    childSessionID: string,
    event: SessionEventLike,
  ): Promise<void> {
    const eventID = typeof event.id === "string" && event.id ? event.id : `${childSessionID}:${String(event.created ?? "")}`
    const notificationID = messageIDForEvent(eventID)
    if (await this.mailbox.hasMessage(fork.rootSessionID, fork.forkOfSessionID, notificationID)) return
    const state =
      event.type === "session.execution.succeeded"
        ? "completed"
        : event.type === "session.execution.failed"
          ? "failed"
          : "interrupted"
    // 父会话不存在时安全丢弃。
    const parent = await this.session.get({ sessionID: fork.forkOfSessionID }).catch(() => undefined)
    if (!parent) return

    let finalText = ""
    try {
      const messages = await this.session.context({ sessionID: childSessionID })
      finalText = lastAssistantText(messages) ?? ""
    } catch {
      finalText = ""
    }
    const fallback =
      state === "failed"
        ? "Shadow clone fork failed before producing a text result."
        : state === "interrupted"
          ? "Shadow clone fork was interrupted before producing a text result."
          : "Shadow clone fork completed without a text response."
    const body = truncate(finalText || fallback, MAX_FORK_NOTIFICATION_CHARS)
    const preview = truncate(body.replace(/\s+/g, " ").trim(), 400)
    const createdAt = Date.now()
    const added = await this.mailbox.addPending(
      fork.rootSessionID,
      fork.forkOfSessionID,
      {
        id: notificationID,
        rootSessionID: fork.rootSessionID,
        targetSessionID: fork.forkOfSessionID,
        senderSessionID: childSessionID,
        senderName: fork.name,
        kind: "completion",
        content: preview,
        createdAt,
      },
      { rejectIfFull: false },
    )
    if (added === "exists") return
    this.changed(fork.rootSessionID)
    const text = `<background-result kind="fork" sessionID="${escapeAttribute(childSessionID)}" state="${state}" description="${escapeAttribute(fork.name)}">\n${body}\n</background-result>`
    try {
      await this.session.synthetic({
        sessionID: fork.forkOfSessionID,
        id: notificationID,
        text,
        description: `Shadow clone fork ${fork.name} ${state}`,
        delivery: "steer",
        resume: true,
        metadata: {
          source: "shadow-clone-fork",
          childID: childSessionID,
          state,
        },
      })
    } catch (error) {
      await this.mailbox.removeMessage(fork.rootSessionID, fork.forkOfSessionID, notificationID).catch(() => undefined)
      throw error
    }
    await this.mailbox.notify(fork.forkOfSessionID)
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function lastAssistantText(messages: readonly unknown[]): string | undefined {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]
    if (!isRecord(message) || message.type !== "assistant" || !Array.isArray(message.content)) continue
    const texts = message.content.flatMap((part) => {
      if (!isRecord(part) || part.type !== "text" || typeof part.text !== "string" || part.text.length === 0) return []
      return [part.text]
    })
    const joined = texts.join("\n\n").trim()
    if (joined) return joined
  }
  return undefined
}

function truncate(value: string, max: number): string {
  const chars = Array.from(value)
  return chars.length <= max ? value : `${chars.slice(0, max - 1).join("")}…`
}

function escapeAttribute(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
}
