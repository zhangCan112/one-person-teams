import { describe, expect, test } from "bun:test"
import type { SessionInfo, SessionMessageInfo } from "@opencode/client/promise"
import { MAX_PEER_MAINS } from "./topology"
import { createSessionSync, type SessionSyncClient } from "./session-sync"

type SyncKind = "session" | "messages" | "loadMore"
type SyncCall = { readonly kind: SyncKind; readonly id: string }

function makeSession(id: string, parentID?: string): SessionInfo {
  return {
    id,
    parentID,
    projectID: "proj_1",
    cost: 0,
    tokens: { input: 10, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: 1_000, updated: 2_000 },
    location: { directory: "/repo" } as SessionInfo["location"],
  }
}

/** An assistant message with one `subagent` tool call, as the family sync reads it for mentioned child IDs. */
function subagentMessage(
  msgID: string,
  created: number,
  input: Record<string, unknown>,
  metadata?: Record<string, unknown>,
): SessionMessageInfo {
  return {
    id: msgID,
    type: "assistant",
    time: { created },
    content: [
      {
        type: "tool",
        id: `${msgID}-tool`,
        name: "subagent",
        state: {
          status: "completed",
          input,
          content: [{ type: "text", text: "Started." }],
          metadata,
        },
        time: { created, ran: created, completed: created },
      },
    ],
  } as unknown as SessionMessageInfo
}

/** An assistant message with one peer spawn/message tool call naming a top-level session. */
function peerMessage(
  msgID: string,
  created: number,
  toolName: string,
  targetID: string,
): SessionMessageInfo {
  return {
    id: msgID,
    type: "assistant",
    time: { created },
    content: [
      {
        type: "tool",
        id: `${msgID}-tool`,
        name: toolName,
        state: {
          status: "completed",
          input: { sessionID: targetID },
          content: [{ type: "text", text: "Done." }],
        },
        time: { created, ran: created, completed: created },
      },
    ],
  } as unknown as SessionMessageInfo
}

/** A `<background-result kind="subagent">` synthetic report naming its child session. */
function reportMessage(msgID: string, created: number, childID: string): SessionMessageInfo {
  return {
    id: msgID,
    type: "synthetic",
    text: `<background-result kind="subagent" sessionID="${childID}" state="completed">done</background-result>`,
    metadata: { source: "subagent", childID },
    time: { created },
  } as unknown as SessionMessageInfo
}

/**
 * An in-memory `SessionSyncClient` standing in for the server store: sessions and messages the store already
 * holds, older message pages it can still pull, per-id failures, and every sync call it saw.
 */
function createFakeClient(
  seed: {
    readonly sessions?: readonly SessionInfo[]
    readonly messages?: Readonly<Record<string, readonly SessionMessageInfo[]>>
    /** Oldest page first: each `loadMoreMessages` prepends one page to the session's messages. */
    readonly olderPages?: Readonly<Record<string, readonly (readonly SessionMessageInfo[])[]>>
  } = {},
) {
  const sessions = new Map<string, SessionInfo>((seed.sessions ?? []).map((s) => [s.id, s]))
  const messages = new Map<string, SessionMessageInfo[]>(
    Object.entries(seed.messages ?? {}).map(([id, list]) => [id, [...list]]),
  )
  const olderPages = new Map<string, SessionMessageInfo[][]>(
    Object.entries(seed.olderPages ?? {}).map(([id, pages]) => [id, pages.map((page) => [...page])]),
  )
  const calls: SyncCall[] = []
  const failSessionSync = new Set<string>()
  const failMessageSync = new Set<string>()
  const counters = { projects: 0, models: 0 }
  const hooks: { onSyncSession?: (sessionID: string) => void } = {}

  const client: SessionSyncClient = {
    listSessions: () => [...sessions.values()],
    syncSession: (sessionID) => {
      calls.push({ kind: "session", id: sessionID })
      hooks.onSyncSession?.(sessionID)
      if (failSessionSync.has(sessionID)) return Promise.reject(new Error(`sync ${sessionID} failed`))
      return Promise.resolve()
    },
    listMessages: (sessionID) => messages.get(sessionID) ?? [],
    syncMessages: (sessionID) => {
      calls.push({ kind: "messages", id: sessionID })
      if (failMessageSync.has(sessionID)) return Promise.reject(new Error(`sync messages ${sessionID} failed`))
      return Promise.resolve()
    },
    hasMoreMessages: (sessionID) => (olderPages.get(sessionID)?.length ?? 0) > 0,
    loadMoreMessages: (sessionID) => {
      calls.push({ kind: "loadMore", id: sessionID })
      const page = olderPages.get(sessionID)?.shift()
      if (page) messages.set(sessionID, [...page, ...(messages.get(sessionID) ?? [])])
      return Promise.resolve()
    },
    hasProjects: () => counters.projects > 0,
    syncProjects: () => {
      counters.projects += 1
      return Promise.resolve()
    },
    listModels: () => (counters.models > 0 ? [] : undefined),
    syncModels: () => {
      counters.models += 1
      return Promise.resolve()
    },
  }

  return { client, sessions, messages, calls, failSessionSync, failMessageSync, hooks, counters }
}

function callsOf(calls: readonly SyncCall[], kind: SyncKind, id?: string): SyncCall[] {
  return calls.filter((call) => call.kind === kind && (id === undefined || call.id === id))
}

function idsOf(calls: readonly SyncCall[], kind: SyncKind): string[] {
  return callsOf(calls, kind).map((call) => call.id)
}

describe("agent-team session sync", () => {
  test("full family discovery walks ancestors, BFSes children, pulls mentioned child IDs and syncs messages", async () => {
    const fake = createFakeClient({
      sessions: [
        makeSession("ses_root"),
        makeSession("ses_a", "ses_root"),
        makeSession("ses_g", "ses_a"),
        makeSession("ses_h", "ses_a"),
      ],
      messages: {
        ses_root: [reportMessage("m1", 1_100, "ses_a")],
        ses_a: [subagentMessage("m2", 1_200, { agent: "explore" }, { sessionID: "ses_h" })],
      },
    })
    const sync = createSessionSync({ client: fake.client, keyOf: (id) => id })

    // Entered from the grandchild: the ancestor walk finds the root, then BFS covers every descendant,
    // including `ses_h` which only a `subagent` tool payload mentions.
    await sync.syncFamily("ses_g", { signal: new AbortController().signal })

    expect(idsOf(fake.calls, "session")).toEqual(["ses_root", "ses_a", "ses_g", "ses_h"])
    // Messages sync for the root, every parent with children, and the session the family was entered from;
    // the leaves `ses_h` needs none.
    expect(idsOf(fake.calls, "messages")).toEqual(["ses_root", "ses_a", "ses_g"])

    // Baseline data is primed once: the project list and the location's model catalog.
    expect(fake.counters.projects).toBe(1)
    expect(fake.counters.models).toBe(1)

    // A second family sync over the same family re-syncs nothing: every session and message pull is cached.
    await sync.syncFamily("ses_g", { signal: new AbortController().signal })
    expect(idsOf(fake.calls, "session")).toEqual(["ses_root", "ses_a", "ses_g", "ses_h"])
    expect(idsOf(fake.calls, "messages")).toEqual(["ses_root", "ses_a", "ses_g"])
    expect(fake.counters.projects).toBe(1)
    expect(fake.counters.models).toBe(1)

    // A forced sync re-pulls the whole family and the project list even though everything is cached: the
    // ancestor walk re-pulls each ancestor (without children), then BFS re-pulls every session with children.
    await sync.syncFamily("ses_g", { force: true, signal: new AbortController().signal })
    expect(idsOf(fake.calls, "session")).toEqual([
      "ses_root",
      "ses_a",
      "ses_g",
      "ses_h",
      "ses_g",
      "ses_a",
      "ses_root",
      "ses_root",
      "ses_a",
      "ses_g",
      "ses_h",
    ])
    expect(idsOf(fake.calls, "messages")).toEqual([
      "ses_root",
      "ses_a",
      "ses_g",
      "ses_root",
      "ses_a",
      "ses_g",
    ])
    expect(fake.counters.projects).toBe(2)
  })

  test("the ancestor walk survives a parent cycle and the BFS stays bounded", async () => {
    const fake = createFakeClient({
      sessions: [
        makeSession("ses_a", "ses_b"),
        makeSession("ses_b", "ses_a"),
        makeSession("ses_c", "ses_b"),
      ],
    })
    const sync = createSessionSync({ client: fake.client, keyOf: (id) => id })

    // a -> b -> a: the walk must terminate at the cycle, then sync the reachable family from the cycle entry
    // (b's children are a and c).
    await sync.syncFamily("ses_a", { signal: new AbortController().signal })

    expect(idsOf(fake.calls, "session")).toEqual(["ses_b", "ses_a", "ses_c"])
    expect(idsOf(fake.calls, "messages")).toEqual(["ses_b", "ses_a"])
  })

  test("an aborted sync leaves the cache untouched, so a retry pulls the family again", async () => {
    const fake = createFakeClient({
      sessions: [makeSession("ses_root"), makeSession("ses_a", "ses_root")],
    })
    const sync = createSessionSync({ client: fake.client, keyOf: (id) => id })

    // An already-aborted signal never syncs anything.
    const stopped = new AbortController()
    stopped.abort()
    await sync.syncFamily("ses_root", { signal: stopped.signal })
    expect(fake.calls).toEqual([])

    // Aborting mid-sync marks nothing: the run returns after the in-flight pull resolves.
    const mid = new AbortController()
    fake.hooks.onSyncSession = (id) => {
      if (id === "ses_root") mid.abort()
    }
    await sync.syncFamily("ses_root", { signal: mid.signal })
    expect(idsOf(fake.calls, "session")).toEqual(["ses_root"])

    // The retry starts from scratch: `ses_root` is synced a second time because the aborted run never marked it,
    // and the rest of the family is pulled as usual.
    fake.hooks.onSyncSession = undefined
    await sync.syncFamily("ses_root", { signal: new AbortController().signal })
    expect(idsOf(fake.calls, "session")).toEqual(["ses_root", "ses_root", "ses_a"])
    expect(idsOf(fake.calls, "messages")).toEqual(["ses_root"])
  })

  test("a failed sync does not mark the session, so a later sync retries it", async () => {
    const fake = createFakeClient({
      sessions: [makeSession("ses_root"), makeSession("ses_a", "ses_root"), makeSession("ses_g", "ses_a")],
    })
    const sync = createSessionSync({ client: fake.client, keyOf: (id) => id })

    fake.failSessionSync.add("ses_a")
    fake.failMessageSync.add("ses_a")
    await sync.syncFamily("ses_root", { signal: new AbortController().signal })

    // The root succeeded and is cached; `ses_a` failed and must stay unmarked; the grandchild still synced.
    expect(callsOf(fake.calls, "session", "ses_root").length).toBe(1)
    expect(callsOf(fake.calls, "session", "ses_a").length).toBe(1)
    expect(callsOf(fake.calls, "messages", "ses_a").length).toBe(1)
    expect(callsOf(fake.calls, "session", "ses_g").length).toBe(1)

    fake.failSessionSync.delete("ses_a")
    fake.failMessageSync.delete("ses_a")
    await sync.syncFamily("ses_root", { signal: new AbortController().signal })

    // Only the failed pulls run again; the cached root and grandchild are not re-synced.
    expect(callsOf(fake.calls, "session", "ses_root").length).toBe(1)
    expect(callsOf(fake.calls, "session", "ses_a").length).toBe(2)
    expect(callsOf(fake.calls, "messages", "ses_a").length).toBe(2)
    expect(callsOf(fake.calls, "session", "ses_g").length).toBe(1)
  })

  test("a transcript evicted from the window is pulled again by the next family sync or catchUp", async () => {
    const fake = createFakeClient({
      sessions: [makeSession("ses_root"), makeSession("ses_peer")],
      messages: {
        ses_root: [peerMessage("m1", 1_100, "session_create", "ses_peer")],
        ses_peer: [peerMessage("m2", 1_200, "send_message", "ses_root")],
      },
    })
    const sync = createSessionSync({ client: fake.client, keyOf: (id) => id })

    await sync.syncFamily("ses_root", { signal: new AbortController().signal })
    expect(idsOf(fake.calls, "messages")).toEqual(["ses_root", "ses_peer"])

    // The window's transcript retention keeps only open/recent roots, so a peer main transcript can disappear
    // from the store after it was synced. Reading messages no longer sees the recorded non-empty transcript.
    fake.messages.delete("ses_peer")
    await sync.syncFamily("ses_root", { signal: new AbortController().signal })
    expect(idsOf(fake.calls, "messages")).toEqual(["ses_root", "ses_peer", "ses_peer"])

    // catchUp also repairs an evicted transcript without re-pulling intact ones.
    fake.messages.delete("ses_root")
    fake.messages.set("ses_peer", [peerMessage("m2", 1_200, "send_message", "ses_root")])
    await sync.catchUp({ nodeIDs: [], parentIDs: ["ses_root", "ses_peer"] }, new AbortController().signal)
    expect(idsOf(fake.calls, "messages")).toEqual(["ses_root", "ses_peer", "ses_peer", "ses_root"])
  })

  test("catchUp syncs only sessions not seen yet and marks each only after its sync succeeds", async () => {
    const fake = createFakeClient({
      sessions: [makeSession("ses_root"), makeSession("ses_a", "ses_root")],
    })
    const sync = createSessionSync({ client: fake.client, keyOf: (id) => id })

    // The family as first discovered: root with child a.
    await sync.syncFamily("ses_root", { signal: new AbortController().signal })
    expect(idsOf(fake.calls, "session")).toEqual(["ses_root", "ses_a"])

    // Live events reveal child b. catchUp covers the whole tree but only b has never been synced.
    fake.sessions.set("ses_b", makeSession("ses_b", "ses_root"))
    await sync.catchUp(
      { nodeIDs: ["ses_root", "ses_a", "ses_b"], parentIDs: ["ses_root"] },
      new AbortController().signal,
    )
    expect(idsOf(fake.calls, "session")).toEqual(["ses_root", "ses_a", "ses_b"])
    // The root's messages were already synced by the family pass, so nothing new for them either.
    expect(idsOf(fake.calls, "messages")).toEqual(["ses_root"])

    // A failing pull stays unmarked: fixing the server and running catchUp again pulls exactly that session.
    const fakeFailing = createFakeClient({
      sessions: [makeSession("ses_root"), makeSession("ses_b", "ses_root")],
    })
    const failingSync = createSessionSync({ client: fakeFailing.client, keyOf: (id) => id })
    fakeFailing.failSessionSync.add("ses_b")
    await failingSync.catchUp({ nodeIDs: ["ses_root", "ses_b"], parentIDs: [] }, new AbortController().signal)
    fakeFailing.failSessionSync.delete("ses_b")
    await failingSync.catchUp({ nodeIDs: ["ses_root", "ses_b"], parentIDs: [] }, new AbortController().signal)
    expect(idsOf(fakeFailing.calls, "session")).toEqual(["ses_root", "ses_b", "ses_b"])
  })

  test("follows spawn/message peer references transitively and syncs each peer main session with its subtree", async () => {
    const fake = createFakeClient({
      sessions: [
        makeSession("ses_root"),
        makeSession("ses_root_child", "ses_root"),
        makeSession("ses_peer_a"),
        makeSession("ses_peer_a_child", "ses_peer_a"),
        makeSession("ses_peer_b"),
      ],
      messages: {
        ses_root: [
          peerMessage("m1", 1_100, "session_create", "ses_peer_a"),
          // A peer tool pointing at a hierarchy child must not pull it as an extra main.
          peerMessage("m2", 1_200, "send_message", "ses_root_child"),
        ],
        ses_peer_a: [
          peerMessage("m3", 1_300, "send_message", "ses_peer_b"),
          subagentMessage("m4", 1_400, { agent: "explore" }, { sessionID: "ses_peer_a_child" }),
        ],
        ses_peer_b: [peerMessage("m5", 1_500, "send_message", "ses_root")],
      },
    })
    const sync = createSessionSync({ client: fake.client, keyOf: (id) => id })

    await sync.syncFamily("ses_root", { signal: new AbortController().signal })

    expect(idsOf(fake.calls, "session")).toEqual([
      "ses_root",
      "ses_root_child",
      "ses_peer_a",
      "ses_peer_a_child",
      "ses_peer_b",
    ])
    // Messages sync on every main root (for peer discovery) and on parent sessions with children.
    expect(idsOf(fake.calls, "messages")).toEqual(["ses_root", "ses_peer_a", "ses_peer_b"])

    // A repeated family sync is fully cached, including the peer main sessions.
    await sync.syncFamily("ses_root", { signal: new AbortController().signal })
    expect(idsOf(fake.calls, "session")).toEqual([
      "ses_root",
      "ses_root_child",
      "ses_peer_a",
      "ses_peer_a_child",
      "ses_peer_b",
    ])
    expect(idsOf(fake.calls, "messages")).toEqual(["ses_root", "ses_peer_a", "ses_peer_b"])
  })

  test("bounds transitive peer main syncing to MAX_PEER_MAINS", async () => {
    const peers = Array.from({ length: MAX_PEER_MAINS + 6 }, (_, index) => makeSession(`ses_peer_${index}`))
    const rootMessages = peers.map((peer, index) =>
      peerMessage(`m${index}`, 1_100 + index, "session_create", peer.id),
    )
    const fake = createFakeClient({
      sessions: [makeSession("ses_root"), ...peers],
      messages: { ses_root: rootMessages },
    })
    const sync = createSessionSync({ client: fake.client, keyOf: (id) => id })

    await sync.syncFamily("ses_root", { signal: new AbortController().signal })

    expect(idsOf(fake.calls, "session").length).toBe(MAX_PEER_MAINS)
    expect(idsOf(fake.calls, "messages").length).toBe(MAX_PEER_MAINS)
    expect(idsOf(fake.calls, "session")[0]).toBe("ses_root")
    expect(idsOf(fake.calls, "session").includes(peers[MAX_PEER_MAINS]!.id)).toBe(false)
  })

  test("loadOlderParentMessages also pulls peer main sessions mentioned in older main messages", async () => {
    const fake = createFakeClient({
      sessions: [makeSession("ses_parent"), makeSession("ses_peer")],
      olderPages: {
        ses_parent: [[peerMessage("old-peer", 500, "session_create", "ses_peer")]],
      },
    })
    const sync = createSessionSync({ client: fake.client, keyOf: (id) => id })

    await sync.loadOlderParentMessages("ses_parent", new AbortController().signal)

    expect(idsOf(fake.calls, "loadMore")).toEqual(["ses_parent"])
    expect(idsOf(fake.calls, "session")).toEqual(["ses_peer"])
    expect(idsOf(fake.calls, "messages")).toEqual(["ses_peer"])

    // A hierarchy parent's older messages never create main-agent peer sessions.
    const childFake = createFakeClient({
      sessions: [makeSession("ses_parent"), makeSession("ses_child", "ses_parent"), makeSession("ses_peer")],
      olderPages: {
        ses_child: [[peerMessage("old-child", 500, "session_create", "ses_peer")]],
      },
    })
    const childSync = createSessionSync({ client: childFake.client, keyOf: (id) => id })
    await childSync.loadOlderParentMessages("ses_child", new AbortController().signal)
    expect(idsOf(childFake.calls, "session")).toEqual([])
    expect(idsOf(childFake.calls, "messages")).toEqual([])
  })

  test("loadOlderParentMessages paginates and syncs children the older pages mention", async () => {
    const fake = createFakeClient({
      sessions: [makeSession("ses_parent")],
      olderPages: {
        ses_parent: [
          [reportMessage("old1", 500, "ses_x")],
          [reportMessage("old2", 400, "ses_y")],
        ],
      },
    })
    const sync = createSessionSync({ client: fake.client, keyOf: (id) => id })

    // Page 1 mentions ses_x, whose sync fails: the page loads but the child stays unmarked.
    fake.failSessionSync.add("ses_x")
    await sync.loadOlderParentMessages("ses_parent", new AbortController().signal)
    expect(idsOf(fake.calls, "loadMore")).toEqual(["ses_parent"])
    expect(idsOf(fake.calls, "session")).toEqual(["ses_x"])

    // Page 2 mentions ses_y; page 1's ses_x is retried from the loaded messages and now succeeds.
    fake.failSessionSync.delete("ses_x")
    await sync.loadOlderParentMessages("ses_parent", new AbortController().signal)
    expect(idsOf(fake.calls, "loadMore")).toEqual(["ses_parent", "ses_parent"])
    expect(idsOf(fake.calls, "session")).toEqual(["ses_x", "ses_y", "ses_x"])

    // Both pages are consumed, so nothing older remains and no pull runs again.
    await sync.loadOlderParentMessages("ses_parent", new AbortController().signal)
    expect(idsOf(fake.calls, "loadMore")).toEqual(["ses_parent", "ses_parent"])
    expect(idsOf(fake.calls, "session")).toEqual(["ses_x", "ses_y", "ses_x"])
  })
})
