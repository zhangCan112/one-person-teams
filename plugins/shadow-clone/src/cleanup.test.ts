import { describe, expect, test } from "bun:test"
import { ShadowCloneCleanup } from "./cleanup"
import { ShadowCloneMailbox } from "./mailbox"
import { createShadowCloneStack, FakeSessions, MemoryStorage, sessionActivity } from "./test-support"

async function setup() {
  const sessions = new FakeSessions()
  sessions.add("root")
  sessions.add("fork-1", { fork: { sessionID: "root", boundary: { type: "before", messageID: "msg_1" } } })
  const storage = new MemoryStorage()
  const stack = createShadowCloneStack(sessions, storage)
  await stack.gate.setStartMode({ rootSessionID: "root", enabled: true, session: sessionActivity(sessions) })
  await stack.members.registerFork("root", {
    childSessionID: "fork-1",
    forkOfSessionID: "root",
    boundaryMessageID: "msg_1",
    name: "worker",
  })
  await stack.store.saveInbox("root", "fork-1", {
    revision: 1,
    messages: [
      {
        id: "msg_a",
        rootSessionID: "root",
        targetSessionID: "fork-1",
        kind: "agent-message",
        content: "hello",
        createdAt: 1,
      },
    ],
    updatedAt: 1,
  })
  const mailbox = new ShadowCloneMailbox(stack.store, stack.members, stack.coordinator)
  const cleanup = new ShadowCloneCleanup(stack.store, stack.members, mailbox)
  return { ...stack, mailbox, cleanup, sessions, storage }
}

describe("shadow clone storage cleanup", () => {
  test("deleting a fork member removes membership, fork index and its inbox, keeping the root data", async () => {
    const { cleanup, store, storage } = await setup()
    await cleanup.handleDeleted("fork-1")
    expect(await store.getMembers("root")).toMatchObject({ members: {} })
    expect(storage.map.has("shadow-clone/root/fork/fork-1")).toBe(false)
    expect(storage.map.has("shadow-clone/root/inbox/fork-1")).toBe(false)
    expect(storage.map.has("shadow-clone/root/mode")).toBe(true)
    expect(storage.map.has("shadow-clone/root/members")).toBe(true)
  })

  test("deleting the root removes the whole shadow clone namespace and cancels waiters", async () => {
    const { cleanup, storage, mailbox } = await setup()
    const waiting = mailbox.wait("root", "root", 5_000, new AbortController().signal)
    await cleanup.handleDeleted("root")
    await expect(waiting).rejects.toMatchObject({ code: "SHADOW_CLONE_SESSION_DELETED" })
    expect([...storage.map.keys()].filter((key) => key.startsWith("shadow-clone/root/"))).toEqual([])
  })

  test("housekeeping drops roots/members whose official sessions are gone", async () => {
    const { cleanup, sessions, store, storage } = await setup()
    sessions.map.delete("fork-1")
    await cleanup.housekeep()
    expect(storage.map.has("shadow-clone/root/fork/fork-1")).toBe(false)
    expect(await store.getMembers("root")).toMatchObject({ members: {} })
    expect(storage.map.has("shadow-clone/root/mode")).toBe(true)

    sessions.map.delete("root")
    await cleanup.housekeep()
    expect([...storage.map.keys()].filter((key) => key.startsWith("shadow-clone/root/"))).toEqual([])
  })

  test("housekeeping removes orphan inbox keys and tolerates transient session errors", async () => {
    const { cleanup, sessions, storage } = await setup()
    await storage.set("shadow-clone/root/inbox/ghost", { revision: 1, messages: [], updatedAt: 1 })
    await cleanup.housekeep()
    expect(storage.map.has("shadow-clone/root/inbox/ghost")).toBe(false)
    expect(storage.map.has("shadow-clone/root/inbox/fork-1")).toBe(true)

    const original = sessions.get.bind(sessions)
    sessions.get = async () => {
      throw new Error("service temporarily unavailable")
    }
    await cleanup.housekeep()
    expect(storage.map.has("shadow-clone/root/mode")).toBe(true)
    expect(storage.map.has("shadow-clone/root/members")).toBe(true)
    sessions.get = original
  })

  test("deleting a root cancels waiters even when no shadow clone keys were written", async () => {
    const sessions = new FakeSessions()
    sessions.add("plain-root")
    const stack = createShadowCloneStack(sessions)
    const mailbox = new ShadowCloneMailbox(stack.store, stack.members, stack.coordinator)
    const cleanup = new ShadowCloneCleanup(stack.store, stack.members, mailbox)
    const waiting = mailbox.wait("plain-root", "plain-root", 5_000, new AbortController().signal)
    await cleanup.handleDeleted("plain-root")
    await expect(waiting).rejects.toMatchObject({ code: "SHADOW_CLONE_SESSION_DELETED" })
  })
})
