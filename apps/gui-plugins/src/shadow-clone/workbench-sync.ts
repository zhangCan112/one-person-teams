// Pulls the official session data the ShadowClone workbench reads: every explicit ShadowClone member session plus its direct
// children, and messages on demand. Membership is supplied by ShadowCloneRpc; this module never guesses peers.

import type { ModelInfo, SessionInfo, SessionMessageInfo } from "@opencode/client/promise"
import type { Data } from "@opencode/client/solid"

const MAX_SYNC_NODES = 300

export interface WorkbenchSyncClient {
  listSessions(): readonly SessionInfo[]
  syncSession(sessionID: string, options?: { readonly children?: boolean }): Promise<void>
  listMessages(sessionID: string): readonly SessionMessageInfo[]
  syncMessages(sessionID: string): Promise<void>
  hasProjects(): boolean
  syncProjects(): Promise<void>
  listModels(location?: { readonly directory: string }): readonly ModelInfo[] | undefined
  syncModels(location?: { readonly directory: string }): Promise<void>
}

export type WorkbenchSync = {
  syncShadowClone(
    rootSessionID: string,
    memberIDs: readonly string[],
    options: { readonly location?: { readonly directory: string }; readonly force?: boolean; readonly signal: AbortSignal },
  ): Promise<void>
  syncMessages(sessionID: string, signal: AbortSignal): Promise<boolean>
  reset(): void
}

export function createWorkbenchSync(input: {
  readonly client: WorkbenchSyncClient
  readonly keyOf: (sessionID: string) => string
}): WorkbenchSync {
  const { client, keyOf } = input
  const syncedChildren = new Set<string>()
  const syncedMessages = new Set<string>()

  const syncChildren = async (sessionID: string, signal: AbortSignal, force: boolean): Promise<void> => {
    const key = keyOf(sessionID)
    if (signal.aborted || (!force && syncedChildren.has(key))) return
    const ok = await client.syncSession(sessionID, { children: true }).then(
      () => true,
      () => false,
    )
    if (!signal.aborted && ok) syncedChildren.add(key)
  }

  const syncMessages = async (sessionID: string, signal: AbortSignal, force = false): Promise<boolean> => {
    if (!sessionID || signal.aborted) return false
    const key = keyOf(sessionID)
    if (!force && syncedMessages.has(key)) {
      if (client.listMessages(sessionID).length > 0) return true
    }
    const ok = await client.syncMessages(sessionID).then(
      () => true,
      () => false,
    )
    if (signal.aborted) return false
    if (ok) syncedMessages.add(key)
    return ok
  }

  const syncShadowClone: WorkbenchSync["syncShadowClone"] = async (rootSessionID, memberIDs, options) => {
    const { location, force = false, signal } = options
    if (!rootSessionID || signal.aborted) return
    if (force || !client.hasProjects()) {
      await client.syncProjects().catch(() => undefined)
      if (signal.aborted) return
    }
    if (client.listModels(location) === undefined) void client.syncModels(location).catch(() => undefined)
    if (force) {
      syncedChildren.clear()
      syncedMessages.clear()
    }

    const visited = new Set<string>()
    const queue: string[] = []
    for (const id of [rootSessionID, ...memberIDs]) {
      if (id && !queue.includes(id)) queue.push(id)
    }
    while (queue.length > 0 && visited.size < MAX_SYNC_NODES) {
      if (signal.aborted) return
      const current = queue.shift()!
      if (!current || visited.has(current)) continue
      visited.add(current)
      await syncChildren(current, signal, force)
      if (signal.aborted) return
      for (const child of client.listSessions()) {
        if (child.id && child.parentID === current && !visited.has(child.id) && !queue.includes(child.id)) {
          queue.push(child.id)
        }
      }
    }
    // Root messages feed the round milestones on the main track; sync them once from the same pass.
    if (signal.aborted) return
    await syncMessages(rootSessionID, signal, force)
  }

  return {
    syncShadowClone,
    syncMessages: (sessionID, signal) => syncMessages(sessionID, signal),
    reset: () => {
      syncedChildren.clear()
      syncedMessages.clear()
    },
  }
}

export function createWorkbenchDataSync(data: () => Data): WorkbenchSyncClient {
  return {
    listSessions: () => data().session.list(),
    syncSession: (sessionID, options) => data().session.sync(sessionID, options),
    listMessages: (sessionID) => data().session.message.list(sessionID),
    syncMessages: (sessionID) => data().session.message.sync(sessionID),
    hasProjects: () => data().project.list().length > 0,
    syncProjects: () => data().project.sync(),
    listModels: (location) => data().location.model.list(location),
    syncModels: (location) => data().location.model.sync(location),
  }
}
