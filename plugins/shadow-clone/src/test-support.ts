// 仅测试使用：内存 storage 与假会话端口，驱动真实模块（非生产入口）。

import { createCoord } from "./coord"
import { ShadowCloneMembers, type SessionInfoLike } from "./members"
import { ShadowCloneModeGate } from "./mode"
import { ShadowCloneStore, type StoragePort } from "./store"

export class MemoryStorage implements StoragePort {
  readonly map = new Map<string, unknown>()
  failOnSet?: (key: string) => boolean
  failOnRemove?: (key: string) => boolean

  async get(key: string): Promise<unknown> {
    const value = this.map.get(key)
    return value === undefined ? undefined : JSON.parse(JSON.stringify(value))
  }

  async set(key: string, value: unknown): Promise<void> {
    if (this.failOnSet?.(key)) throw new Error(`set failed for ${key}`)
    this.map.set(key, JSON.parse(JSON.stringify(value)))
  }

  async remove(key: string): Promise<void> {
    if (this.failOnRemove?.(key)) throw new Error(`remove failed for ${key}`)
    this.map.delete(key)
  }

  async scan(options: { prefix: string; after?: string; limit?: number }): Promise<{
    entries: readonly { key: string; value: unknown }[]
    next?: string
  }> {
    const keys = [...this.map.keys()]
      .filter((key) => key.startsWith(options.prefix) && (options.after === undefined || key > options.after))
      .sort()
    const limit = options.limit ?? 100
    const page = keys.slice(0, limit)
    const entries = page.map((key) => ({ key, value: JSON.parse(JSON.stringify(this.map.get(key))) }))
    return page.length < keys.length ? { entries, next: page[page.length - 1] } : { entries }
  }
}

export class FakeSessions {
  readonly map = new Map<string, SessionInfoLike & { messages?: unknown[] }>()

  add(sessionID: string, info: Partial<SessionInfoLike & { messages?: unknown[] }> = {}): void {
    this.map.set(sessionID, {
      id: sessionID,
      location: { directory: "/repo" },
      ...info,
    })
  }

  async get(input: { readonly sessionID: string }): Promise<SessionInfoLike> {
    const info = this.map.get(input.sessionID)
    if (!info) throw new Error(`session not found: ${input.sessionID}`)
    return info
  }

  async context(input: { readonly sessionID: string }): Promise<readonly unknown[]> {
    const info = this.map.get(input.sessionID)
    if (!info) throw new Error(`session not found: ${input.sessionID}`)
    return info.messages ?? []
  }

  async remove(input: { readonly sessionID: string }): Promise<void> {
    this.map.delete(input.sessionID)
  }
}

export function createShadowCloneStack(sessions = new FakeSessions(), storage = new MemoryStorage()) {
  const coordinator = createCoord()
  const store = new ShadowCloneStore(storage, coordinator)
  const members = new ShadowCloneMembers(store, sessions)
  const gate = new ShadowCloneModeGate(store, coordinator)
  return { coordinator, storage, store, members, gate, sessions }
}

export function sessionActivity(sessions: FakeSessions) {
  return {
    get: (input: { readonly sessionID: string }, options?: { readonly signal?: AbortSignal }) =>
      sessions.get(input).then((value) => ({
        ...value,
        time: value.time,
        outcome: value.outcome,
      })),
    context: async (input: { readonly sessionID: string }, options?: { readonly signal?: AbortSignal }) => {
      const info = sessions.map.get(input.sessionID)
      if (!info) throw new Error(`session not found: ${input.sessionID}`)
      return info.messages ?? []
    },
  }
}
