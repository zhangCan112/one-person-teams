// Shadow clone mode 的持久化数据结构、视图与稳定错误码。全部是可 JSON 序列化的元数据，不存 transcript。

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue }

export type ShadowCloneModeRecord = {
  readonly rootSessionID: string
  readonly enabled: boolean
  readonly revision: number
  readonly chosenAt: number
  readonly lockedAt?: number
  readonly updatedAt: number
}

export type ShadowCloneModeView = {
  readonly enabled: boolean
  readonly locked: boolean
  readonly chosenAt?: number
  readonly lockedAt?: number
}

export type ForkMemberRecord = {
  readonly childSessionID: string
  readonly rootSessionID: string
  readonly forkOfSessionID: string
  readonly boundaryMessageID: string
  readonly name: string
  readonly role?: string
  readonly depth: 1
  readonly executionGeneration: number
  readonly createdAt: number
}

export type ShadowCloneMembersRecord = {
  readonly revision: number
  readonly members: Readonly<Record<string, ForkMemberRecord>>
  readonly updatedAt: number
}

/** subagent_fork 调用尚未把最终结果交回主线时记录的持久化 pending 账本。 */
export type PendingForkRecord = ForkMemberRecord & {
  /** 最近一次等待这个 fork 结果的根会话工具调用消息 ID（跨多次重启会更新）。 */
  readonly callMessageID: string
}

export type InboxKind = "agent-message" | "completion" | "user"

export type InboxMessage = {
  readonly id: string
  readonly rootSessionID: string
  readonly targetSessionID: string
  readonly senderSessionID?: string
  readonly senderName?: string
  readonly kind: InboxKind
  readonly content: string
  readonly createdAt: number
  readonly deliveredAt?: number
}

export type InboxRecord = {
  readonly revision: number
  readonly messages: readonly InboxMessage[]
  readonly updatedAt: number
}

export type WorktreeAssignment = {
  readonly memberSessionID: string
  readonly path: string
  readonly branch: string
  readonly baseCommit?: string
  readonly repositoryRoot: string
  readonly assignedAt: number
}

export type ShadowCloneWorktreeRecord = {
  readonly revision: number
  readonly assignments: Readonly<Record<string, WorktreeAssignment>>
  readonly updatedAt: number
}

export type ShadowCloneMemberKind = "lead" | "fork" | "subagent"

export type ShadowCloneMemberStatus = "running" | "idle" | "inactive"

export type ShadowCloneMemberOutcome = "succeeded" | "failed" | "interrupted"

export type ForkExecutionOutcome = "completed" | "failed" | "interrupted"

export type ShadowCloneMemberModel = {
  readonly providerID: string
  readonly id: string
  readonly variant?: string
}

export type ShadowCloneMemberView = {
  readonly sessionID: string
  readonly name: string
  readonly kind: ShadowCloneMemberKind
  readonly parentSessionID?: string
  readonly forkOfSessionID?: string
  readonly boundaryMessageID?: string
  readonly executionGeneration?: number
  readonly role?: string
  readonly status: ShadowCloneMemberStatus
  readonly outcome?: ShadowCloneMemberOutcome
  readonly title?: string
  readonly agent?: string
  readonly model?: ShadowCloneMemberModel
  readonly tokens?: number
  readonly cost?: number
  readonly directory?: string
  readonly createdAt?: number
  readonly updatedAt?: number
}

export type ShadowCloneActivityKind = "message" | "completion" | "fork"

export type ShadowCloneActivityItem = {
  readonly id: string
  readonly at: number
  readonly kind: ShadowCloneActivityKind
  readonly actorSessionID?: string
  readonly actorName?: string
  readonly targetSessionID?: string
  readonly targetName?: string
  readonly content?: string
  readonly deliveredAt?: number
}

export type ShadowCloneSnapshot = {
  readonly sessionID: string
  readonly rootSessionID: string
  readonly mode: ShadowCloneModeView
  readonly worktrees: readonly WorktreeAssignment[]
  readonly members: readonly ShadowCloneMemberView[]
  readonly activity: readonly ShadowCloneActivityItem[]
  readonly policyRevision: number
  readonly changedAt: number
}

export type ShadowCloneModeAnswer = {
  readonly ok: boolean
  readonly code?: string
  readonly detail?: string
  readonly snapshot?: ShadowCloneSnapshot
}

export class ShadowCloneError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = "ShadowCloneError"
  }
}

export function describeError(error: unknown): string {
  if (error instanceof ShadowCloneError) return error.message
  if (error instanceof Error) return error.message.slice(0, 300) || "unknown error"
  if (typeof error === "string") return error.slice(0, 300) || "unknown error"
  return "unknown error"
}

export function shadowCloneErrorCode(error: unknown): string {
  return error instanceof ShadowCloneError ? error.code : "SHADOW_CLONE_INTERNAL"
}

export function plain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}
