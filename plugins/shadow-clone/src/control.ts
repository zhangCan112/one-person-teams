// ShadowCloneControl：处理 fork 的执行收尾事件。
// 阻塞式 fork-and-return 由 fork 完成事件（或状态轮询）唤醒主线的 subagent_fork 调用；
// 这里同时把完成事实写入 inbox 账本供影分身工作台投影，但不再向主会话注入后台通知。

import type { ShadowCloneMailbox, SessionEventLike } from "./mailbox"
import { messageIDForEvent } from "./mailbox"
import type { ShadowCloneMembers } from "./members"
import { forkFallbackText, lastAssistantText, MAX_FORK_TEXT_CHARS, truncateChars } from "./text"
import type { ForkExecutionOutcome } from "./types"
import type { ShadowCloneForkWaiters } from "./waiters"

const MAX_PREVIEW_CHARS = 400

export type ShadowCloneControlSessionPort = {
  readonly get: (
    input: { readonly sessionID: string },
    options?: { readonly signal?: AbortSignal },
  ) => Promise<unknown>
  readonly context: (
    input: { readonly sessionID: string },
    options?: { readonly signal?: AbortSignal },
  ) => Promise<readonly unknown[]>
}

export class ShadowCloneControl {
  constructor(
    private readonly members: ShadowCloneMembers,
    private readonly mailbox: ShadowCloneMailbox,
    private readonly session: ShadowCloneControlSessionPort,
    private readonly waiters: ShadowCloneForkWaiters,
    private readonly onChanged?: (rootSessionID: string) => Promise<void> | void,
  ) {}

  private changed(rootSessionID: string): void {
    void Promise.resolve(this.onChanged?.(rootSessionID)).catch(() => undefined)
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
      event.type !== "session.execution.succeeded" &&
      event.type !== "session.execution.failed" &&
      event.type !== "session.execution.interrupted"
    ) {
      return false
    }
    const childSessionID = typeof event.data?.sessionID === "string" ? event.data.sessionID : ""
    if (!childSessionID) return false
    const fork = await this.members.getFork(childSessionID)
    if (!fork) return false
    await this.deliverForkCompletion(fork, childSessionID, event)
    return true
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
    const outcome: ForkExecutionOutcome =
      event.type === "session.execution.succeeded"
        ? "completed"
        : event.type === "session.execution.failed"
          ? "failed"
          : "interrupted"
    const reason = typeof event.data?.reason === "string" ? event.data.reason : undefined
    const resumableInterruption = outcome === "interrupted" && reason !== undefined && reason !== "user"
    try {
      if (resumableInterruption) return
      if (await this.mailbox.hasMessage(fork.rootSessionID, fork.forkOfSessionID, notificationID)) return
      const parent = await this.session.get({ sessionID: fork.forkOfSessionID }).catch(() => undefined)
      if (!parent) return

      let finalText = ""
      try {
        const messages = await this.session.context({ sessionID: childSessionID })
        finalText = lastAssistantText(messages) ?? ""
      } catch {
        finalText = ""
      }
      const body = truncateChars(finalText || forkFallbackText(outcome), MAX_FORK_TEXT_CHARS)
      const preview = truncateChars(body.replace(/\s+/g, " ").trim(), MAX_PREVIEW_CHARS)
      const createdAt = Date.now()
      const added = await this.mailbox.recordCompletion(fork.rootSessionID, fork.forkOfSessionID, {
        id: notificationID,
        rootSessionID: fork.rootSessionID,
        targetSessionID: fork.forkOfSessionID,
        senderSessionID: childSessionID,
        senderName: fork.name,
        kind: "completion",
        content: preview,
        createdAt,
      })
      if (added === "exists") return
      this.changed(fork.rootSessionID)
    } finally {
      this.waiters.resolve(childSessionID, outcome, reason)
    }
  }
}
