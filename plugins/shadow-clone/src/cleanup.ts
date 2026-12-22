// 生命周期清理：session.deleted 事件按 root 前缀删除整树元数据或移除成员；启动时 housekeeping 兜底。
// 公开事件无回放，所以不能假设 session.deleted 必达；真实 git worktree / 附件不在 ShadowClone store 内。

import type { ShadowCloneMembers } from "./members"
import { SHADOW_CLONE_PREFIX, rootPrefix, type ShadowCloneStore } from "./store"
import { describeError } from "./types"
import type { ShadowCloneForkWaiters } from "./waiters"

export class ShadowCloneCleanup {
  constructor(
    private readonly store: ShadowCloneStore,
    private readonly members: ShadowCloneMembers,
    private readonly waiters: ShadowCloneForkWaiters,
    private readonly log: (where: string, detail: string) => void = () => {},
  ) {}

  async handleDeleted(sessionID: string): Promise<void> {
    if (!sessionID) return
    this.waiters.cancelSession(sessionID, "SHADOW_CLONE_SESSION_DELETED", `session ${sessionID} was deleted`)

    // 若它本身是另一个 ShadowClone 的 fork 成员，先从父 ShadowClone 摘掉（保留父 ShadowClone 其余数据）。
    const parentRoot = await this.store.findForkRoot(sessionID)
    if (parentRoot) {
      await this.members.removeFork(parentRoot, sessionID)
    }

    // 删除其它 ShadowClone 根下以它为目标的 inbox 账本键。
    const entries = await this.store.scanAll(SHADOW_CLONE_PREFIX)
    const inboxSuffix = `/inbox/${sessionID}`
    for (const entry of entries) {
      if (entry.key.startsWith(SHADOW_CLONE_PREFIX) && entry.key.endsWith(inboxSuffix)) {
        await this.store.io.remove(entry.key).catch((error) => {
          this.log("remove inbox key", `${entry.key}: ${describeError(error)}`)
        })
      }
    }

    // 取消以它作为 ShadowClone root 的所有等待（即使还没写过任何 ShadowClone 键）。
    this.waiters.cancelRoot(sessionID, "SHADOW_CLONE_SESSION_DELETED", `shadow clone root ${sessionID} was deleted`)

    // 若它是某个 ShadowClone/控制数据的 root，整树删除。
    const owned = await this.store.scanAll(rootPrefix(sessionID))
    if (owned.length > 0) {
      const forks = await this.members.listForks(sessionID).catch(() => [])
      for (const fork of forks) {
        this.waiters.cancelSession(fork.childSessionID, "SHADOW_CLONE_SESSION_DELETED", `shadow clone root ${sessionID} was deleted`)
      }
      await this.store.serial(sessionID, () => this.store.removeRoot(sessionID))
    }
  }

  /** 兜底清理：root 或 fork 成员在官方会话里已不存在时，删除其 ShadowClone 元数据。 */
  async housekeep(): Promise<void> {
    const roots = await this.store.listRootIDs()
    for (const root of roots) {
      const exists = await this.members.exists(root)
      if (!exists) {
        this.waiters.cancelRoot(root, "SHADOW_CLONE_SESSION_DELETED", `shadow clone root ${root} was deleted`)
        await this.store.serial(root, () => this.store.removeRoot(root))
        continue
      }
      const forks = await this.store.listForkMembersByRoot(root).catch(() => [])
      for (const fork of forks) {
        if (await this.members.exists(fork.childSessionID)) continue
        this.waiters.cancelSession(fork.childSessionID, "SHADOW_CLONE_SESSION_DELETED", `session ${fork.childSessionID} was deleted`)
        await this.members.removeFork(root, fork.childSessionID)
      }

      const forkIDs = new Set(forks.map((fork) => fork.childSessionID))
      for (const pending of await this.store.listPending(root).catch(() => [])) {
        if (forkIDs.has(pending.childSessionID)) continue
        await this.store.serial(root, () => this.store.removePending(root, pending.childSessionID))
      }

      // 清理事件遗漏留下的孤儿 inbox 键（例如普通子会话离线删除）。
      const entries = await this.store.scanAll(`${rootPrefix(root)}inbox/`)
      for (const entry of entries) {
        const target = entry.key.slice(`${rootPrefix(root)}inbox/`.length)
        if (!target || target === root) continue
        if (await this.members.exists(target)) continue
        this.waiters.cancelSession(target, "SHADOW_CLONE_SESSION_DELETED", `session ${target} was deleted`)
        await this.store.serial(root, () => this.store.removeInbox(root, target))
      }
    }
  }
}
