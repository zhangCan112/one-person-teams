// ShadowCloneStore：所有 shadow-clone 键统一落在 shadow-clone/<rootSessionID>/... 下。
// 插件 storage 全局共享、无 CAS；同根会话的读-改-写由协调器串行。
// 这里只存协调元数据，不存 transcript / 附件。

import { coord, type Coord } from "./coord"
import {
  plain,
  type ForkMemberRecord,
  type InboxMessage,
  type InboxRecord,
  type PendingForkRecord,
  type ShadowCloneMembersRecord,
  type ShadowCloneModeRecord,
  type ShadowCloneWorktreeRecord,
  type WorktreeAssignment,
} from "./types"

export const SHADOW_CLONE_PREFIX = "shadow-clone/"
export const DEFAULT_MAX_INBOX_MESSAGES = 64

export interface StoragePort {
  get(key: string): Promise<unknown>
  set(key: string, value: unknown): Promise<void>
  remove(key: string): Promise<void>
  scan(options: {
    prefix: string
    after?: string
    limit?: number
  }): Promise<{ entries: readonly { key: string; value: unknown }[]; next?: string }>
}

export const rootPrefix = (rootSessionID: string) => `${SHADOW_CLONE_PREFIX}${rootSessionID}/`
export const shadowCloneKey = (rootSessionID: string, suffix: string) => `${rootPrefix(rootSessionID)}${suffix}`

export const modeKey = (root: string) => shadowCloneKey(root, "mode")
export const membersKey = (root: string) => shadowCloneKey(root, "members")
export const forkKey = (root: string, child: string) => shadowCloneKey(root, `fork/${child}`)
export const pendingKey = (root: string, child: string) => shadowCloneKey(root, `pending/${child}`)
export const inboxKey = (root: string, target: string) => shadowCloneKey(root, `inbox/${target}`)
export const worktreeKey = (root: string) => shadowCloneKey(root, "worktree")

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
const isString = (value: unknown): value is string => typeof value === "string"
const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value)

export function readMode(value: unknown): ShadowCloneModeRecord | undefined {
  if (!isObject(value)) return undefined
  if (!isString(value.rootSessionID) || value.rootSessionID === "") return undefined
  if (typeof value.enabled !== "boolean" || !isNumber(value.revision) || !isNumber(value.chosenAt) || !isNumber(value.updatedAt))
    return undefined
  if (value.lockedAt !== undefined && !isNumber(value.lockedAt)) return undefined
  return {
    rootSessionID: value.rootSessionID,
    enabled: value.enabled,
    revision: value.revision,
    chosenAt: value.chosenAt,
    ...(typeof value.lockedAt === "number" ? { lockedAt: value.lockedAt } : {}),
    updatedAt: value.updatedAt,
  }
}

export function emptyMembers(): ShadowCloneMembersRecord {
  return { revision: 0, members: {}, updatedAt: 0 }
}

function readForkMember(value: unknown): ForkMemberRecord | undefined {
  if (!isObject(value)) return undefined
  if (!isString(value.childSessionID) || !isString(value.rootSessionID) || !isString(value.forkOfSessionID)) return undefined
  if (!isString(value.boundaryMessageID) || !isString(value.name) || !isNumber(value.executionGeneration)) return undefined
  if (!isNumber(value.createdAt) || value.depth !== 1) return undefined
  if (value.role !== undefined && !isString(value.role)) return undefined
  return {
    childSessionID: value.childSessionID,
    rootSessionID: value.rootSessionID,
    forkOfSessionID: value.forkOfSessionID,
    boundaryMessageID: value.boundaryMessageID,
    name: value.name,
    ...(typeof value.role === "string" ? { role: value.role } : {}),
    depth: 1,
    executionGeneration: value.executionGeneration,
    createdAt: value.createdAt,
  }
}

export function readMembers(value: unknown): ShadowCloneMembersRecord {
  if (!isObject(value) || !isNumber(value.revision) || !isObject(value.members)) return emptyMembers()
  const members: Record<string, ForkMemberRecord> = {}
  for (const [child, item] of Object.entries(value.members)) {
    const member = readForkMember(item)
    if (!member || member.childSessionID !== child) return emptyMembers()
    members[child] = member
  }
  return {
    revision: value.revision,
    members,
    updatedAt: isNumber(value.updatedAt) ? value.updatedAt : 0,
  }
}

export function readFork(value: unknown): ForkMemberRecord | undefined {
  return readForkMember(value)
}

export function readPendingFork(value: unknown): PendingForkRecord | undefined {
  const member = readForkMember(value)
  if (!member || !isObject(value)) return undefined
  const callMessageID =
    typeof value.callMessageID === "string" && value.callMessageID.trim()
      ? value.callMessageID.trim()
      : member.boundaryMessageID
  return { ...member, callMessageID }
}

export function emptyInbox(): InboxRecord {
  return { revision: 0, messages: [], updatedAt: 0 }
}

function readInboxMessage(value: unknown): InboxMessage | undefined {
  if (!isObject(value)) return undefined
  if (!isString(value.id) || !isString(value.rootSessionID) || !isString(value.targetSessionID)) return undefined
  if (!isString(value.content) || !isNumber(value.createdAt)) return undefined
  if (value.kind !== "agent-message" && value.kind !== "completion" && value.kind !== "user") return undefined
  if (value.senderSessionID !== undefined && !isString(value.senderSessionID)) return undefined
  if (value.senderName !== undefined && !isString(value.senderName)) return undefined
  if (value.deliveredAt !== undefined && !isNumber(value.deliveredAt)) return undefined
  return {
    id: value.id,
    rootSessionID: value.rootSessionID,
    targetSessionID: value.targetSessionID,
    ...(typeof value.senderSessionID === "string" ? { senderSessionID: value.senderSessionID } : {}),
    ...(typeof value.senderName === "string" ? { senderName: value.senderName } : {}),
    kind: value.kind,
    content: value.content,
    createdAt: value.createdAt,
    ...(typeof value.deliveredAt === "number" ? { deliveredAt: value.deliveredAt } : {}),
  }
}

export function readInbox(value: unknown): InboxRecord {
  if (!isObject(value) || !isNumber(value.revision) || !Array.isArray(value.messages)) return emptyInbox()
  const messages: InboxMessage[] = []
  for (const item of value.messages) {
    const message = readInboxMessage(item)
    if (!message) return emptyInbox()
    messages.push(message)
  }
  return {
    revision: value.revision,
    messages,
    updatedAt: isNumber(value.updatedAt) ? value.updatedAt : 0,
  }
}

export function emptyWorktrees(): ShadowCloneWorktreeRecord {
  return { revision: 0, assignments: {}, updatedAt: 0 }
}

function readWorktreeAssignment(value: unknown): WorktreeAssignment | undefined {
  if (!isObject(value)) return undefined
  if (!isString(value.memberSessionID) || !isString(value.path) || !isString(value.branch)) return undefined
  if (!isString(value.repositoryRoot) || !isNumber(value.assignedAt)) return undefined
  if (value.baseCommit !== undefined && !isString(value.baseCommit)) return undefined
  return {
    memberSessionID: value.memberSessionID,
    path: value.path,
    branch: value.branch,
    ...(typeof value.baseCommit === "string" ? { baseCommit: value.baseCommit } : {}),
    repositoryRoot: value.repositoryRoot,
    assignedAt: value.assignedAt,
  }
}

export function readWorktrees(value: unknown): ShadowCloneWorktreeRecord {
  if (!isObject(value) || !isNumber(value.revision) || !isObject(value.assignments)) return emptyWorktrees()
  const assignments: Record<string, WorktreeAssignment> = {}
  for (const [member, item] of Object.entries(value.assignments)) {
    const assignment = readWorktreeAssignment(item)
    if (!assignment || assignment.memberSessionID !== member) return emptyWorktrees()
    assignments[member] = assignment
  }
  return {
    revision: value.revision,
    assignments,
    updatedAt: isNumber(value.updatedAt) ? value.updatedAt : 0,
  }
}

export class ShadowCloneStore {
  private readonly coordinator: Coord
  private readonly forkRoots = new Map<string, string>()
  private readonly notForkRoots = new Set<string>()

  constructor(
    readonly io: StoragePort,
    coordinator?: Coord,
  ) {
    this.coordinator = coordinator ?? coord("shadow-clone")
  }

  serial<T>(rootSessionID: string, work: () => Promise<T>): Promise<T> {
    return this.coordinator.serial(`root:${rootSessionID}`, work)
  }

  async getMode(root: string): Promise<ShadowCloneModeRecord | undefined> {
    return readMode(await this.io.get(modeKey(root)))
  }

  async saveMode(mode: ShadowCloneModeRecord): Promise<void> {
    await this.io.set(modeKey(mode.rootSessionID), plain(mode))
  }

  async getMembers(root: string): Promise<ShadowCloneMembersRecord> {
    return readMembers(await this.io.get(membersKey(root)))
  }

  async saveMembers(root: string, members: ShadowCloneMembersRecord): Promise<void> {
    await this.io.set(membersKey(root), plain(members))
  }

  async getFork(root: string, child: string): Promise<ForkMemberRecord | undefined> {
    return readFork(await this.io.get(forkKey(root, child)))
  }

  async saveFork(root: string, member: ForkMemberRecord): Promise<void> {
    await this.io.set(forkKey(root, member.childSessionID), plain(member))
    this.forkRoots.set(member.childSessionID, root)
    this.notForkRoots.delete(member.childSessionID)
  }

  async removeForkKey(root: string, child: string): Promise<void> {
    await this.io.remove(forkKey(root, child))
    if (this.forkRoots.get(child) === root) this.forkRoots.delete(child)
  }

  async getPending(root: string, child: string): Promise<PendingForkRecord | undefined> {
    return readPendingFork(await this.io.get(pendingKey(root, child)))
  }

  async savePending(root: string, record: PendingForkRecord): Promise<void> {
    await this.io.set(pendingKey(root, record.childSessionID), plain(record))
  }

  async removePending(root: string, child: string): Promise<void> {
    await this.io.remove(pendingKey(root, child))
  }

  async listPending(root: string): Promise<readonly PendingForkRecord[]> {
    const prefix = `${rootPrefix(root)}pending/`
    const records: PendingForkRecord[] = []
    for (const entry of await this.scanAll(prefix)) {
      if (!entry.key.startsWith(prefix)) continue
      const child = entry.key.slice(prefix.length)
      if (!child || child.includes("/")) continue
      const record = readPendingFork(entry.value)
      if (!record || record.rootSessionID !== root || record.childSessionID !== child) continue
      records.push(record)
    }
    return records
  }

  async getInbox(root: string, target: string): Promise<InboxRecord> {
    return readInbox(await this.io.get(inboxKey(root, target)))
  }

  async saveInbox(root: string, target: string, inbox: InboxRecord): Promise<void> {
    await this.io.set(inboxKey(root, target), plain(inbox))
  }

  async removeInbox(root: string, target: string): Promise<void> {
    await this.io.remove(inboxKey(root, target))
  }

  async getWorktrees(root: string): Promise<ShadowCloneWorktreeRecord> {
    return readWorktrees(await this.io.get(worktreeKey(root)))
  }

  async saveWorktrees(root: string, record: ShadowCloneWorktreeRecord): Promise<void> {
    await this.io.set(worktreeKey(root), plain(record))
  }

  /** 扫完一个前缀的所有页。 */
  async scanAll(prefix: string): Promise<readonly { key: string; value: unknown }[]> {
    const entries: { key: string; value: unknown }[] = []
    let after: string | undefined
    for (;;) {
      const page = await this.io.scan(after === undefined ? { prefix } : { prefix, after })
      const batch = Array.isArray(page?.entries) ? page.entries : []
      entries.push(...batch)
      if (typeof page?.next !== "string" || page.next === "" || batch.length === 0 || page.next === after) return entries
      after = page.next
    }
  }

  async removeRoot(root: string): Promise<void> {
    const entries = await this.scanAll(rootPrefix(root))
    for (const entry of entries) {
      if (entry.key.startsWith(rootPrefix(root))) await this.io.remove(entry.key)
      if (entry.key.startsWith(rootPrefix(root) + "fork/")) this.forkRoots.delete(entry.key.slice((rootPrefix(root) + "fork/").length))
    }
  }

  /** 找出 Shadow clone fork 成员所属 root；普通用户 fork 没有这个反向索引。 */
  async findForkRoot(childSessionID: string): Promise<string | undefined> {
    const cached = this.forkRoots.get(childSessionID)
    if (cached) return cached
    if (this.notForkRoots.has(childSessionID)) return undefined
    const entries = await this.scanAll(SHADOW_CLONE_PREFIX)
    for (const entry of entries) {
      const key = entry.key
      if (!key.startsWith(SHADOW_CLONE_PREFIX)) continue
      const rest = key.slice(SHADOW_CLONE_PREFIX.length)
      const slash = rest.indexOf("/fork/")
      if (slash <= 0) continue
      const root = rest.slice(0, slash)
      const child = rest.slice(slash + "/fork/".length)
      if (child === childSessionID) {
        this.forkRoots.set(child, root)
        this.notForkRoots.delete(child)
        return root
      }
    }
    // 同 location 内新 fork 的写入会清掉负缓存；普通用户 fork 不会被登记成 shadow clone 成员。
    this.notForkRoots.add(childSessionID)
    return undefined
  }

  async listRootIDs(): Promise<string[]> {
    const entries = await this.scanAll(SHADOW_CLONE_PREFIX)
    const roots = new Set<string>()
    for (const entry of entries) {
      if (!entry.key.startsWith(SHADOW_CLONE_PREFIX)) continue
      const rest = entry.key.slice(SHADOW_CLONE_PREFIX.length)
      const slash = rest.indexOf("/")
      if (slash > 0) roots.add(rest.slice(0, slash))
    }
    return [...roots]
  }

  async listForkMembersByRoot(root: string): Promise<readonly ForkMemberRecord[]> {
    const members = await this.getMembers(root)
    return Object.values(members.members)
  }

  inboxPending(inbox: InboxRecord): InboxMessage[] {
    return inbox.messages.filter((message) => message.deliveredAt === undefined)
  }
}

export function pruneInbox(messages: readonly InboxMessage[], max = DEFAULT_MAX_INBOX_MESSAGES): InboxMessage[] {
  if (messages.length <= max) return [...messages]
  const delivered = messages.filter((message) => message.deliveredAt !== undefined)
  const pending = messages.filter((message) => message.deliveredAt === undefined)
  const room = Math.max(0, max - pending.length)
  const keptDelivered = delivered.slice(Math.max(0, delivered.length - room))
  if (keptDelivered.length + pending.length <= max) return [...keptDelivered, ...pending].sort((a, b) => a.createdAt - b.createdAt)
  // 极端情况下 pending 本身超过上限：保留最新的 max 条，避免 storage 无界增长。
  return [...messages].slice(Math.max(0, messages.length - max))
}
