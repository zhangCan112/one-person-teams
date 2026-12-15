import type { ModelInfo, SessionInfo, SessionMessageInfo } from "@opencode/client/promise"
import type { Data } from "@opencode/client/solid"
import { discoverMentionedChildIDs, discoverMentionedPeerIDs, MAX_PEER_MAINS } from "./topology"

/** How far the family sync walks upward through `parentID` before it stops, guarding against parent cycles. */
const MAX_ANCESTOR_HOPS = 32
/** How many sessions one family sync may cover, so an unexpectedly huge tree cannot stall the tab. */
const MAX_TREE_SYNC_NODES = 200

/**
 * What syncing needs from a server data store, read through a narrow seam so production (`serverData` from a
 * session's live `ServerRef`) and an in-memory test fake are two adapters of the same shape.
 */
export interface SessionSyncClient {
  /** The sessions the store holds now. */
  listSessions(): readonly SessionInfo[]
  /** Pull a session into the store, together with its direct children when `children` is set. */
  syncSession(sessionID: string, options?: { readonly children?: boolean }): Promise<void>
  /** The messages the store holds for a session. */
  listMessages(sessionID: string): readonly SessionMessageInfo[]
  /** Pull a session's messages into the store. */
  syncMessages(sessionID: string): Promise<void>
  /** Whether a session has messages older than the loaded window. */
  hasMoreMessages(sessionID: string): boolean
  /** Pull the next older page of a session's messages into the store. */
  loadMoreMessages(sessionID: string, options?: { readonly signal?: AbortSignal }): Promise<void>
  /** Whether the store holds a synced project list. */
  hasProjects(): boolean
  /** Pull the project list into the store. */
  syncProjects(): Promise<void>
  /** Whether the store holds a synced model catalog for a location; `undefined` means it has none yet. */
  listModels(location?: { readonly directory: string }): readonly ModelInfo[] | undefined
  /** Pull a location's model catalog into the store. */
  syncModels(location?: { readonly directory: string }): Promise<void>
}

/** A session family syncer: what sessions and messages are already pulled, and what to pull next. */
export type SessionSync = {
  /**
   * Synchronize the full session family around `startID`:
   * 1. Walk upward via `parentID` to locate the true root session.
   * 2. BFS downward to cover every nested subagent (child -> grandchild -> …).
   * 3. Sync messages on root and parent sessions so native `subagent` delegations and `<background-result>`
   *    reports appear.
   * 4. Follow spawn/message tool calls in a main session's messages to peer top-level main sessions and repeat
   *    the subtree pass for each peer, transitively and bounded by `MAX_PEER_MAINS`.
   * With `force`, re-syncs everything it covers even when cached. Sessions already synced stay untouched; a
   * session whose sync fails or whose signal aborts stays unsynced, so a later sync retries it.
   */
  syncFamily(
    startID: string,
    options: {
      /** The location whose model catalog is primed when the store has none; usually the routed session's directory. */
      readonly location?: { readonly directory: string }
      readonly force?: boolean
      readonly signal: AbortSignal
    },
  ): Promise<void>
  /**
   * Pull what live SSE events may have created since the last sync: each of `nodeIDs` without a synced child
   * list, and each of `parentIDs` without synced messages. Marks a session only after its sync succeeds and the
   * signal has not aborted, so the same call never re-syncs a session twice.
   */
  catchUp(
    targets: { readonly nodeIDs: readonly string[]; readonly parentIDs: readonly string[] },
    signal: AbortSignal,
  ): Promise<void>
  /**
   * Load one older page of a parent session's messages, then sync any child sessions those older messages
   * mention that the store has not synced yet. Never marks a child whose sync fails or whose signal aborts.
   */
  loadOlderParentMessages(parentID: string, signal: AbortSignal): Promise<void>
  /** Forget every cached sync marker, so the next sync pulls the family again. */
  reset(): void
}

/**
 * Build a session family syncer over `client`. `keyOf` scopes the cache markers — key them by server and session
 * (`${serverID()}\n${sessionID()}`) so a restarted server under the same id re-syncs from scratch.
 */
export function createSessionSync(input: {
  readonly client: SessionSyncClient
  readonly keyOf: (sessionID: string) => string
}): SessionSync {
  const { client, keyOf } = input

  /** Sessions whose direct children were pulled, and sessions whose messages were pulled, with the last message count. */
  const syncedChildren = new Set<string>()
  const syncedMessages = new Map<string, number>()

  const aborted = (signal: AbortSignal): boolean => signal.aborted

  /**
   * Sync one session's children, marking it only once the pull resolved and the signal still lives. With
   * `overwrite`, re-pulls it even when its marker is cached (a forced refresh).
   */
  const syncChildrenOnce = async (sessionID: string, signal: AbortSignal, overwrite = false): Promise<void> => {
    const key = keyOf(sessionID)
    if (!overwrite && syncedChildren.has(key)) return
    const ok = await client.syncSession(sessionID, { children: true }).then(
      () => true,
      () => false,
    )
    if (aborted(signal)) return
    if (ok) syncedChildren.add(key)
  }

  /**
   * Sync one session's messages, marking it only once the pull resolved and the signal still lives. With
   * `overwrite`, re-pulls it even when its marker is cached (a forced refresh).
   */
  const syncMessagesOnce = async (sessionID: string, signal: AbortSignal, overwrite = false): Promise<void> => {
    const key = keyOf(sessionID)
    if (!overwrite && syncedMessages.has(key)) {
      const recorded = syncedMessages.get(key) ?? 0
      // The window retains only open tabs and a few recent roots, so another session's transcript can be evicted
      // after we synced it. A recorded non-empty transcript that is now empty is pulled again.
      if (recorded === 0 || client.listMessages(sessionID).length > 0) return
    }
    const ok = await client.syncMessages(sessionID).then(
      () => true,
      () => false,
    )
    if (aborted(signal)) return
    if (ok) syncedMessages.set(key, client.listMessages(sessionID).length)
  }

  const lookup = (id: string): SessionInfo | undefined => client.listSessions().find((item) => item.id === id)

  const syncFamily = async (
    startID: string,
    options: {
      readonly location?: { readonly directory: string }
      readonly force?: boolean
      readonly signal: AbortSignal
    },
  ): Promise<void> => {
    const { location, force = false, signal } = options
    if (!startID || aborted(signal)) return

    if (force || !client.hasProjects()) {
      await client.syncProjects().catch(() => undefined)
      if (aborted(signal)) return
    }
    if (client.listModels(location) === undefined) void client.syncModels(location).catch(() => undefined)

    let rootID = startID
    const seenAncestors = new Set<string>([rootID])
    for (let hop = 0; hop < MAX_ANCESTOR_HOPS; hop++) {
      if (aborted(signal)) return
      let info = lookup(rootID)
      if (!info || force) {
        await client.syncSession(rootID).catch(() => undefined)
        if (aborted(signal)) return
        info = lookup(rootID)
      }
      const parent = info?.parentID
      if (!parent || seenAncestors.has(parent)) break
      seenAncestors.add(parent)
      rootID = parent
    }

    const visited = new Set<string>()
    const messageTargets = new Set<string>()
    const mainQueue: string[] = [rootID]
    const seenMains = new Set<string>([rootID])

    while (mainQueue.length > 0) {
      if (aborted(signal)) return
      const mainRoot = mainQueue.shift()!
      const queue: string[] = [mainRoot]

      while (queue.length > 0 && visited.size < MAX_TREE_SYNC_NODES) {
        if (aborted(signal)) return
        const current = queue.shift()!
        if (!current || visited.has(current)) continue
        visited.add(current)

        await syncChildrenOnce(current, signal, force)
        if (aborted(signal)) return

        // A peer ID pulled from a message can turn out to be a hierarchy child; keep it in its parent's tree.
        if (current !== rootID && current === mainRoot) {
          const info = lookup(mainRoot)
          if (info?.parentID) continue
        }

        const directChildren = client.listSessions().filter((item) => item.id && item.parentID === current)

        if (directChildren.length > 0 || current === mainRoot || current === startID) {
          messageTargets.add(current)
          await syncMessagesOnce(current, signal, force)
          if (aborted(signal)) return
        }

        for (const child of directChildren) {
          if (!visited.has(child.id)) queue.push(child.id)
        }

        const mentioned = discoverMentionedChildIDs(client.listMessages(current))
        for (const mentionedID of mentioned) {
          if (!visited.has(mentionedID)) queue.push(mentionedID)
        }

        if (current === mainRoot) {
          const peerIDs = discoverMentionedPeerIDs(client.listMessages(current), current)
          for (const peerID of peerIDs) {
            if (!peerID || seenMains.has(peerID)) continue
            if (seenMains.size >= MAX_PEER_MAINS) break
            const known = lookup(peerID)
            if (known?.parentID) continue
            seenMains.add(peerID)
            mainQueue.push(peerID)
          }
        }
      }
    }

    // Adding peer sessions changes the session list, which lets the window's transcript retention evict
    // non-current roots mid-sync. Re-check every message target once the list has settled.
    for (const id of messageTargets) {
      if (aborted(signal)) return
      // Only a target that succeeded earlier in this pass can have been evicted; failed pulls stay for a later sync.
      if (!syncedMessages.has(keyOf(id))) continue
      await syncMessagesOnce(id, signal)
    }
  }

  const catchUp = async (
    targets: { readonly nodeIDs: readonly string[]; readonly parentIDs: readonly string[] },
    signal: AbortSignal,
  ): Promise<void> => {
    for (const id of targets.nodeIDs) {
      if (aborted(signal)) return
      await syncChildrenOnce(id, signal)
    }
    for (const id of targets.parentIDs) {
      if (aborted(signal)) return
      await syncMessagesOnce(id, signal)
    }
  }

  const loadOlderParentMessages = async (parentID: string, signal: AbortSignal): Promise<void> => {
    if (!parentID || aborted(signal)) return
    if (!client.hasMoreMessages(parentID)) return
    try {
      await client.loadMoreMessages(parentID, { signal })
      if (aborted(signal)) return
      const messages = client.listMessages(parentID)
      const mentioned = discoverMentionedChildIDs(messages)
      for (const id of mentioned) {
        if (aborted(signal)) return
        await syncChildrenOnce(id, signal)
      }
      const parentInfo = lookup(parentID)
      if (!parentInfo?.parentID) {
        const peerIDs = discoverMentionedPeerIDs(messages, parentID).slice(0, MAX_PEER_MAINS)
        for (const peerID of peerIDs) {
          if (aborted(signal)) return
          const known = lookup(peerID)
          if (known?.parentID) continue
          await syncChildrenOnce(peerID, signal)
          if (aborted(signal)) return
          if (lookup(peerID)?.parentID) continue
          await syncMessagesOnce(peerID, signal)
        }
      }
    } catch {
      // Ignore cancellation or transient network errors: an unloaded page stays loadable.
    }
  }

  const reset = (): void => {
    syncedChildren.clear()
    syncedMessages.clear()
  }

  return { syncFamily, catchUp, loadOlderParentMessages, reset }
}

/**
 * Adapt a server data store (`session.server.data`, read live from its `ServerRef`) to the sync seam.
 * `data` is read on every call, so a restarted or re-authenticated server under the same id is followed.
 */
export function createServerDataSync(data: () => Data): SessionSyncClient {
  return {
    listSessions: () => data().session.list(),
    syncSession: (sessionID, options) => data().session.sync(sessionID, options),
    listMessages: (sessionID) => data().session.message.list(sessionID),
    syncMessages: (sessionID) => data().session.message.sync(sessionID),
    hasMoreMessages: (sessionID) => data().session.message.more(sessionID),
    loadMoreMessages: (sessionID, options) => data().session.message.loadMore(sessionID, options),
    hasProjects: () => data().project.list().length > 0,
    syncProjects: () => data().project.sync(),
    listModels: (location) => data().location.model.list(location),
    syncModels: (location) => data().location.model.sync(location),
  }
}
