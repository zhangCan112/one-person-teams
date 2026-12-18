// ShadowCloneMembers：解析会话所属根会话（沿 parentID，再查显式 fork 成员表），派生展示名与成员目录。
// fork 产物 parentID 为 null，普通用户 fork 也不能归入 ShadowClone；只有 shadow-clone/<root>/fork/<child> 索引里的才算。

import { ShadowCloneError, type ForkMemberRecord, type ShadowCloneMembersRecord } from "./types"
import type { ShadowCloneStore } from "./store"

export type SessionInfoLike = {
  readonly id?: string
  readonly parentID?: string | null
  readonly fork?: { readonly sessionID?: string; readonly boundary?: unknown } | null
  readonly title?: string | null
  readonly agent?: string | null
  readonly model?: { readonly id?: string; readonly providerID?: string; readonly variant?: string } | null
  readonly tokens?: {
    readonly input?: number
    readonly output?: number
    readonly reasoning?: number
    readonly cache?: { readonly read?: number; readonly write?: number }
  } | null
  readonly cost?: number
  readonly location?: { readonly directory?: string } | null
  readonly time?: { readonly created?: number; readonly updated?: number; readonly busy?: number; readonly idle?: number }
  readonly outcome?: string
}

export type SessionPort = {
  readonly get: (
    input: { readonly sessionID: string },
    options?: { readonly signal?: AbortSignal },
  ) => Promise<SessionInfoLike>
}

export type ResolvedSession = {
  readonly sessionID: string
  readonly rootSessionID: string
  readonly topSessionID: string
  readonly depth: number
  readonly session: SessionInfoLike
  readonly fork?: ForkMemberRecord
}

export const MAX_SHADOW_CLONE_FORKS = 8
const MAX_NAME_LENGTH = 64

function isSessionMissingError(error: unknown): boolean {
  if (typeof error === "string") return /session.*not found|SessionNotFound/i.test(error)
  if (typeof error !== "object" || error === null) return false
  const record = error as Record<string, unknown>
  const tag = record._tag ?? record.name ?? record.type
  if (typeof tag === "string" && /SessionNotFound/i.test(tag)) return true
  if (record.status === 404 || record.statusCode === 404) return true
  const message = typeof record.message === "string" ? record.message : ""
  return /session.*not found|not found.*session|SessionNotFound/i.test(message)
}

export class ShadowCloneMembers {
  constructor(
    private readonly store: ShadowCloneStore,
    private readonly session: SessionPort,
  ) {}

  /** 沿 parentID 走到顶层；顶层若是显式 ShadowClone fork 成员，再归到原 ShadowClone root。 */
  async resolve(sessionID: string, signal?: AbortSignal): Promise<ResolvedSession> {
    if (!sessionID) throw new ShadowCloneError("SHADOW_CLONE_SESSION_NOT_FOUND", "sessionID is required")
    const chain: SessionInfoLike[] = []
    const seen = new Set<string>()
    let current = sessionID
    for (;;) {
      if (seen.has(current)) {
        throw new ShadowCloneError("SHADOW_CLONE_MEMBERS_CORRUPT", `session parent cycle includes ${current}`)
      }
      seen.add(current)
      const info = await this.session.get({ sessionID: current }, signal ? { signal } : undefined).catch((error) => {
        throw new ShadowCloneError(
          "SHADOW_CLONE_SESSION_NOT_FOUND",
          `session ${current} could not be read (${error instanceof Error ? error.message : String(error)})`,
        )
      })
      chain.push(info ?? {})
      if (info?.parentID) {
        current = info.parentID
        continue
      }
      // 只有顶层会话本身带官方 fork 信息时才可能是 ShadowClone fork 成员；普通根会话不必扫描 storage。
      if (info?.fork && typeof info.fork.sessionID === "string") {
        const forkRoot = await this.store.findForkRoot(current)
        if (forkRoot) {
          const fork = await this.store.getFork(forkRoot, current)
          if (fork) {
            return {
              sessionID,
              rootSessionID: forkRoot,
              topSessionID: current,
              depth: chain.length,
              session: chain[0] ?? {},
              fork,
            }
          }
        }
      }
      return {
        sessionID,
        rootSessionID: current,
        topSessionID: current,
        depth: chain.length - 1,
        session: chain[0] ?? {},
      }
    }
  }

  async rootOf(sessionID: string, signal?: AbortSignal): Promise<string> {
    return (await this.resolve(sessionID, signal)).rootSessionID
  }

  async isMember(rootSessionID: string, sessionID: string, signal?: AbortSignal): Promise<boolean> {
    try {
      return (await this.resolve(sessionID, signal)).rootSessionID === rootSessionID
    } catch {
      return false
    }
  }

  async isContinuableDescendant(rootSessionID: string, targetSessionID: string, signal?: AbortSignal): Promise<boolean> {
    return this.isMember(rootSessionID, targetSessionID, signal)
  }

  async nameOf(rootSessionID: string, sessionID: string, signal?: AbortSignal): Promise<string> {
    if (sessionID === rootSessionID) return "lead"
    const members = await this.store.getMembers(rootSessionID)
    const member = members.members[sessionID]
    if (member) return member.name
    try {
      const info = await this.session.get({ sessionID }, signal ? { signal } : undefined)
      const title = typeof info.title === "string" ? info.title.trim() : ""
      return title || sessionID
    } catch {
      return sessionID
    }
  }

  /** send_message / reassign / list owner 过滤：接受 Session ID、root 别名 lead、或显式 fork 名。 */
  async resolveAgent(rootSessionID: string, query: string, signal?: AbortSignal): Promise<string> {
    const value = query.trim()
    if (!value) throw new ShadowCloneError("SHADOW_CLONE_MEMBER_NOT_FOUND", "agent identifier is empty")
    if (value === "lead" || value === rootSessionID) return rootSessionID
    const members = await this.store.getMembers(rootSessionID)
    for (const member of Object.values(members.members)) {
      if (member.name === value) return member.childSessionID
    }
    if (members.members[value]) return value
    try {
      const resolved = await this.resolve(value, signal)
      if (resolved.rootSessionID === rootSessionID) return value
    } catch {
      // fall through to the stable error
    }
    throw new ShadowCloneError(
      "SHADOW_CLONE_MEMBER_NOT_FOUND",
      `"${value}" is not a continuable member of the shadow clone rooted at ${rootSessionID}`,
    )
  }

  /**
   * 只有官方明确返回会话不存在时才认为不存在；网络/服务错误按“仍存在”处理，
   * 避免 housekeeping 因瞬时故障误删 ShadowClone 元数据。
   */
  async exists(sessionID: string, signal?: AbortSignal): Promise<boolean> {
    try {
      await this.session.get({ sessionID }, signal ? { signal } : undefined)
      return true
    } catch (error) {
      return !isSessionMissingError(error)
    }
  }

  async locationOf(sessionID: string, signal?: AbortSignal): Promise<string | undefined> {
    try {
      const info = await this.session.get({ sessionID }, signal ? { signal } : undefined)
      const directory = info?.location?.directory
      return typeof directory === "string" ? directory : undefined
    } catch {
      return undefined
    }
  }

  async getFork(childSessionID: string): Promise<ForkMemberRecord | undefined> {
    try {
      const info = await this.session.get({ sessionID: childSessionID })
      // ShadowClone fork 成员是平级 fork：没有 parentID，顶层带官方 fork 指针。官方 fresh 子会话不是 ShadowClone fork。
      if (info?.parentID || !info?.fork) return undefined
    } catch {
      return undefined
    }
    const root = await this.store.findForkRoot(childSessionID)
    if (!root) return undefined
    return this.store.getFork(root, childSessionID)
  }

  async listForks(rootSessionID: string): Promise<readonly ForkMemberRecord[]> {
    const members = await this.store.getMembers(rootSessionID)
    return Object.values(members.members)
  }

  /**
   * 发送首条 prompt 之前登记 fork 成员。写 fork 反向索引 + members 两个键；后者失败时回滚前者。
   * 名称在同 root 下唯一；未给时生成 fork-1 / fork-2 ...
   */
  async registerFork(
    rootSessionID: string,
    input: {
      readonly childSessionID: string
      readonly forkOfSessionID: string
      readonly boundaryMessageID: string
      readonly name?: string
      readonly role?: string
    },
  ): Promise<ForkMemberRecord> {
    return this.store.serial(rootSessionID, async () => {
      const members = await this.store.getMembers(rootSessionID)
      const list = Object.values(members.members)
      if (list.length >= MAX_SHADOW_CLONE_FORKS) {
        throw new ShadowCloneError("SHADOW_CLONE_FORK_LIMIT", `Shadow clone fork limit ${MAX_SHADOW_CLONE_FORKS} reached for ${rootSessionID}`)
      }
      if (members.members[input.childSessionID]) {
        throw new ShadowCloneError("SHADOW_CLONE_FORK_EXISTS", `fork member ${input.childSessionID} is already registered`)
      }
      const requested = typeof input.name === "string" ? input.name.trim() : ""
      if (requested.length > MAX_NAME_LENGTH) {
        throw new ShadowCloneError("SHADOW_CLONE_INVALID_MEMBER_NAME", `member name exceeds ${MAX_NAME_LENGTH} characters`)
      }
      if (/[\u0000-\u001f\u007f]/u.test(requested)) {
        throw new ShadowCloneError("SHADOW_CLONE_INVALID_MEMBER_NAME", "member name contains control characters")
      }
      let name = requested
      if (name) {
        if (name === "lead" || name === rootSessionID) {
          throw new ShadowCloneError("SHADOW_CLONE_FORK_NAME_TAKEN", `member name "${name}" is reserved`)
        }
        if (list.some((member) => member.name === name)) {
          throw new ShadowCloneError("SHADOW_CLONE_FORK_NAME_TAKEN", `member name "${name}" is already in use`)
        }
      } else {
        let candidate = 1
        while (list.some((member) => member.name === `fork-${candidate}`)) candidate++
        name = `fork-${candidate}`
      }
      const record: ForkMemberRecord = {
        childSessionID: input.childSessionID,
        rootSessionID,
        forkOfSessionID: input.forkOfSessionID,
        boundaryMessageID: input.boundaryMessageID,
        name,
        ...(typeof input.role === "string" && input.role.trim() ? { role: input.role.trim() } : {}),
        depth: 1,
        executionGeneration: 1,
        createdAt: Date.now(),
      }
      await this.store.saveFork(rootSessionID, record)
      const next: ShadowCloneMembersRecord = {
        revision: members.revision + 1,
        members: { ...members.members, [record.childSessionID]: record },
        updatedAt: record.createdAt,
      }
      try {
        await this.store.saveMembers(rootSessionID, next)
      } catch (error) {
        await this.store.removeForkKey(rootSessionID, record.childSessionID).catch(() => undefined)
        throw error
      }
      return record
    })
  }

  async updateForkExecution(rootSessionID: string, childSessionID: string): Promise<ForkMemberRecord | undefined> {
    return this.store.serial(rootSessionID, async () => {
      const members = await this.store.getMembers(rootSessionID)
      const current = members.members[childSessionID]
      if (!current) return undefined
      const nextRecord: ForkMemberRecord = {
        ...current,
        executionGeneration: current.executionGeneration + 1,
      }
      await this.store.saveFork(rootSessionID, nextRecord)
      const next: ShadowCloneMembersRecord = {
        revision: members.revision + 1,
        members: { ...members.members, [childSessionID]: nextRecord },
        updatedAt: Date.now(),
      }
      await this.store.saveMembers(rootSessionID, next)
      return nextRecord
    })
  }

  /** 删除成员记录、fork 索引与它自己的 inbox。 */
  async removeFork(rootSessionID: string, childSessionID: string): Promise<void> {
    await this.store.serial(rootSessionID, async () => {
      const members = await this.store.getMembers(rootSessionID)
      const current = members.members[childSessionID]
      if (current) {
        const remaining = { ...members.members }
        delete remaining[childSessionID]
        await this.store.saveMembers(rootSessionID, {
          revision: members.revision + 1,
          members: remaining,
          updatedAt: Date.now(),
        })
      }
      await this.store.removeForkKey(rootSessionID, childSessionID)
      await this.store.removeInbox(rootSessionID, childSessionID)
    })
  }
}
