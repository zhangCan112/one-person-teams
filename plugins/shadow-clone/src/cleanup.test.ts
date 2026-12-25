import { describe, expect, test } from "bun:test"
import { ShadowCloneCleanup } from "./cleanup"
import { createShadowCloneStack, FakeSessions, MemoryStorage, sessionActivity } from "./test-support"

async function setup() {
  const sessions = new FakeSessions()
  sessions.add("root")
  sessions.add("fork-1", {
    parentID: "root",
    fork: { sessionID: "root", boundary: { type: "before", messageID: "msg_1" } },
  })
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
  const cleanup = new ShadowCloneCleanup(stack.store, stack.members)
  return { ...stack, cleanup, sessions, storage }
}

describe("shadow clone storage cleanup", () => {
  test("deleting a fork member removes membership, fork index, and inbox", async () => {
    const { cleanup, store, storage } = await setup()
    await cleanup.handleDeleted("fork-1")
    expect(await store.getMembers("root")).toMatchObject({ members: {} })
    expect(storage.map.has("shadow-clone/root/fork/fork-1")).toBe(false)
    expect(storage.map.has("shadow-clone/root/inbox/fork-1")).toBe(false)
    expect(storage.map.has("shadow-clone/root/mode")).toBe(true)
    expect(storage.map.has("shadow-clone/root/members")).toBe(true)
  })

  test("deleting the root removes the whole shadow clone namespace", async () => {
    const { cleanup, storage } = await setup()
    await cleanup.handleDeleted("root")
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

  test("deleting a plain root without shadow clone keys is a no-op", async () => {
    const sessions = new FakeSessions()
    sessions.add("plain-root")
    const stack = createShadowCloneStack(sessions)
    const cleanup = new ShadowCloneCleanup(stack.store, stack.members)
    await expect(cleanup.handleDeleted("plain-root")).resolves.toBeUndefined()
  })
})
