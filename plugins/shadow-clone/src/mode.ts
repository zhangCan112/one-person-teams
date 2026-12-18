// ShadowCloneModeGate：影分身模式是会话开始前的启动选项，默认关闭；开始后完全冻结。
// 判定“已开始”同时看官方 session 记录（时间戳/已有消息）与进程内已见活动，避免首条请求与写模式竞争。
// 首次请求时若 mode 尚未写入，视为关闭并锁定：之后 setStartMode 一律 SHADOW_CLONE_MODE_LOCKED。

import type { Coord } from "./coord"
import type { SessionPort } from "./members"
import { ShadowCloneError, type ShadowCloneModeRecord, type ShadowCloneModeView } from "./types"
import type { ShadowCloneStore } from "./store"

export type SessionActivityPort = SessionPort & {
  readonly context: (
    input: { readonly sessionID: string },
    options?: { readonly signal?: AbortSignal },
  ) => Promise<readonly unknown[]>
}

export class ShadowCloneModeGate {
  private readonly started: Set<string>
  private readonly locked: Set<string>

  constructor(
    private readonly store: ShadowCloneStore,
    coordinator: Coord,
  ) {
    this.started = getOrCreateSet(coordinator.shared, "startedRoots")
    this.locked = getOrCreateSet(coordinator.shared, "lockedRoots")
  }

  markStarted(rootSessionID: string): void {
    if (rootSessionID) this.started.add(rootSessionID)
  }

  startedInProcess(rootSessionID: string): boolean {
    return this.started.has(rootSessionID)
  }

  /** 进程内缓存 + 官方 session 记录 + 已有上下文消息；任一表明已开始就锁定。 */
  async detectStarted(rootSessionID: string, session: SessionActivityPort, signal?: AbortSignal): Promise<boolean> {
    if (this.started.has(rootSessionID)) return true
    let info
    try {
      info = await session.get({ sessionID: rootSessionID }, signal ? { signal } : undefined)
    } catch {
      return false
    }
    const busy = info.time?.busy
    const idle = info.time?.idle
    if (busy !== undefined || idle !== undefined || typeof info.outcome === "string") return true
    try {
      const messages = await session.context({ sessionID: rootSessionID }, signal ? { signal } : undefined)
      if (Array.isArray(messages) && messages.length > 0) return true
    } catch {
      // context 读不到不当作已开始
    }
    return false
  }

  async getMode(rootSessionID: string): Promise<ShadowCloneModeRecord | undefined> {
    return this.store.getMode(rootSessionID)
  }

  /**
   * 开始前由用户选择；返回写入后的模式。写操作在同一 root 的串行链中检查锁。
   * 已经开始时：若已有 mode 记录则补写 lockedAt，然后拒绝；未写入记录时直接拒绝。
   */
  async setStartMode(input: {
    readonly rootSessionID: string
    readonly enabled: boolean
    readonly session: SessionActivityPort
    readonly signal?: AbortSignal
  }): Promise<ShadowCloneModeRecord> {
    const { rootSessionID, enabled, session, signal } = input
    if (signal?.aborted) throw new ShadowCloneError("SHADOW_CLONE_ABORTED", "operation was cancelled")
    return this.store.serial(rootSessionID, async () => {
      if (signal?.aborted) throw new ShadowCloneError("SHADOW_CLONE_ABORTED", "operation was cancelled")
      const existing = await this.store.getMode(rootSessionID)
      const started = (await this.detectStarted(rootSessionID, session, signal)) || this.started.has(rootSessionID)
      if (started) {
        this.started.add(rootSessionID)
        if (existing && existing.lockedAt === undefined) {
          await this.store.saveMode({ ...existing, lockedAt: Date.now(), updatedAt: Date.now() })
          this.locked.add(rootSessionID)
        }
        throw new ShadowCloneError("SHADOW_CLONE_MODE_LOCKED", "Shadow clone mode is locked after the session starts")
      }
      if (existing?.lockedAt !== undefined || this.locked.has(rootSessionID)) {
        throw new ShadowCloneError("SHADOW_CLONE_MODE_LOCKED", "Shadow clone mode is locked after the session starts")
      }
      if (existing && existing.enabled === enabled) return existing
      const now = Date.now()
      const next: ShadowCloneModeRecord = {
        rootSessionID,
        enabled,
        revision: (existing?.revision ?? 0) + 1,
        chosenAt: now,
        updatedAt: now,
      }
      await this.store.saveMode(next)
      return next
    })
  }

  /** 会话开始后把已写入的 mode 记录钉成只读；没有 mode 记录时不创建键。 */
  async lockIfNeeded(rootSessionID: string): Promise<ShadowCloneModeRecord | undefined> {
    this.started.add(rootSessionID)
    if (this.locked.has(rootSessionID)) return this.store.getMode(rootSessionID)
    return this.store.serial(rootSessionID, async () => {
      const existing = await this.store.getMode(rootSessionID)
      if (!existing) return undefined
      if (existing.lockedAt !== undefined) {
        this.locked.add(rootSessionID)
        return existing
      }
      const now = Date.now()
      const next: ShadowCloneModeRecord = { ...existing, revision: existing.revision + 1, lockedAt: now, updatedAt: now }
      await this.store.saveMode(next)
      this.locked.add(rootSessionID)
      return next
    })
  }

  async isEnabled(rootSessionID: string): Promise<boolean> {
    return (await this.store.getMode(rootSessionID))?.enabled === true
  }

  modeView(mode: ShadowCloneModeRecord | undefined, started: boolean): ShadowCloneModeView {
    return {
      enabled: mode?.enabled === true,
      locked: mode?.lockedAt !== undefined || started,
      ...(mode?.chosenAt !== undefined ? { chosenAt: mode.chosenAt } : {}),
      ...(mode?.lockedAt !== undefined ? { lockedAt: mode.lockedAt } : {}),
    }
  }
}

function getOrCreateSet(shared: Map<string, unknown>, key: string): Set<string> {
  const existing = shared.get(key)
  if (existing instanceof Set) return existing as Set<string>
  const created = new Set<string>()
  shared.set(key, created)
  return created
}
