import { describe, expect, test } from "bun:test"
import type { ShadowCloneControlSessionPort } from "./control"
import { ShadowCloneControl } from "./control"
import { ShadowCloneMailbox } from "./mailbox"
import { createShadowCloneStack, FakeSessions, sessionActivity } from "./test-support"
import { ShadowCloneForkWaiters } from "./waiters"

class FakeControlSession implements ShadowCloneControlSessionPort {
  readonly contextMessages = new Map<string, unknown[]>()
  readonly getCalls: string[] = []

  constructor(private readonly sessions: FakeSessions) {}

  async get(input: { readonly sessionID: string }): Promise<unknown> {
    this.getCalls.push(input.sessionID)
    return this.sessions.get(input)
  }

  async context(input: { readonly sessionID: string }): Promise<readonly unknown[]> {
    return this.contextMessages.get(input.sessionID) ?? this.sessions.context(input)
  }
}

async function setup() {
  const sessions = new FakeSessions()
  sessions.add("root")
  sessions.add("child", { parentID: "root" })
  const stack = createShadowCloneStack(sessions)
  await stack.gate.setStartMode({ rootSessionID: "root", enabled: true, session: sessionActivity(sessions) })
  const mailbox = new ShadowCloneMailbox(stack.store, stack.members, stack.coordinator)
  const waiters = new ShadowCloneForkWaiters({ pollIntervalMs: 10 })
  const fake = new FakeControlSession(sessions)
  const control = new ShadowCloneControl(stack.members, mailbox, fake, waiters)
  return { ...stack, mailbox, waiters, fake, control }
}

async function registerFork(sessions: FakeSessions, members: Awaited<ReturnType<typeof setup>>["members"]) {
  await members.registerFork("root", {
    childSessionID: "fork-1",
    forkOfSessionID: "root",
    boundaryMessageID: "msg_b",
    name: "worker",
  })
  sessions.add("fork-1", { fork: { sessionID: "root", boundary: { type: "before", messageID: "msg_b" } } })
}

describe("shadow clone event routing", () => {
  test("ignores other locations and duplicate event ids", async () => {
    const { mailbox } = await setup()
    const event = {
      id: "evt_dup",
      type: "session.execution.succeeded",
      location: { directory: "/other" },
      data: { sessionID: "root" },
    }
    expect(await mailbox.claimEvent("/repo", event)).toBe(false)
    const own = { ...event, location: { directory: "/repo" } }
    expect(await mailbox.claimEvent("/repo", own)).toBe(true)
    expect(await mailbox.claimEvent("/repo", own)).toBe(false)

    // location 缺失时按 session 记录兜底；会话已删除时放行，交给幂等清理。
    const noLocation = { id: "evt_no_loc", type: "session.deleted", data: { sessionID: "root" } }
    expect(await mailbox.claimEvent("/repo", noLocation)).toBe(true)
    const gone = { id: "evt_gone", type: "session.deleted", data: { sessionID: "missing" } }
    expect(await mailbox.claimEvent("/repo", gone)).toBe(true)
  })
})

describe("fork completion handoff", () => {
  test("records a delivered completion and resolves the blocking fork waiter", async () => {
    const { control, waiters, sessions, store, fake, members } = await setup()
    await registerFork(sessions, members)
    fake.contextMessages.set("fork-1", [
      { type: "assistant", content: [{ type: "text", text: "final result text" }] },
    ])
    const waiting = waiters.wait({
      childSessionID: "fork-1",
      rootSessionID: "root",
      signal: new AbortController().signal,
    })

    const event = {
      id: "evt_exec_1",
      type: "session.execution.succeeded",
      location: { directory: "/repo" },
      data: { sessionID: "fork-1" },
    }
    expect(await control.handleEvent("/repo", event)).toBe(true)
    expect(await waiting).toEqual({ outcome: "completed" })

    const inbox = await store.getInbox("root", "root")
    expect(inbox.messages).toHaveLength(1)
    expect(inbox.messages[0]).toMatchObject({
      id: "msg_exec_1",
      kind: "completion",
      targetSessionID: "root",
      senderSessionID: "fork-1",
      senderName: "worker",
      content: "final result text",
    })
    expect(inbox.messages[0]?.deliveredAt).toBeNumber()
    expect(fake.getCalls).toContain("root")

    // 同一事件 id 再次到达（例如另一实例/重放）不重复记录。
    expect(await control.handleEvent("/repo", event)).toBe(false)
    expect((await store.getInbox("root", "root")).messages).toHaveLength(1)
  })

  test("failed and interrupted forks resolve the waiter with their state and fallback text", async () => {
    const { control, waiters, sessions, store, members } = await setup()
    await registerFork(sessions, members)

    const failedWaiting = waiters.wait({
      childSessionID: "fork-1",
      rootSessionID: "root",
      signal: new AbortController().signal,
    })
    expect(
      await control.handleEvent("/repo", {
        id: "evt_failed_1",
        type: "session.execution.failed",
        location: { directory: "/repo" },
        data: { sessionID: "fork-1" },
      }),
    ).toBe(true)
    expect(await failedWaiting).toEqual({ outcome: "failed" })
    expect((await store.getInbox("root", "root")).messages[0]?.content).toContain("failed")

    const interruptedWaiting = waiters.wait({
      childSessionID: "fork-1",
      rootSessionID: "root",
      signal: new AbortController().signal,
    })
    expect(
      await control.handleEvent("/repo", {
        id: "evt_interrupted_1",
        type: "session.execution.interrupted",
        location: { directory: "/repo" },
        data: { sessionID: "fork-1" },
      }),
    ).toBe(true)
    expect(await interruptedWaiting).toEqual({ outcome: "interrupted" })
    expect((await store.getInbox("root", "root")).messages[1]?.content).toContain("interrupted")
  })

  test("resumable interruptions pass their reason to the waiter without writing a final completion", async () => {
    const { control, waiters, sessions, store, members } = await setup()
    await registerFork(sessions, members)
    const waiting = waiters.wait({
      childSessionID: "fork-1",
      rootSessionID: "root",
      signal: new AbortController().signal,
    })
    expect(
      await control.handleEvent("/repo", {
        id: "evt_interrupted_inactivity",
        type: "session.execution.interrupted",
        location: { directory: "/repo" },
        data: { sessionID: "fork-1", reason: "inactivity" },
      }),
    ).toBe(true)
    expect(await waiting).toEqual({ outcome: "interrupted", reason: "inactivity" })
    expect((await store.getInbox("root", "root")).messages).toHaveLength(0)
  })

  test("fresh official child execution is not treated as a fork completion", async () => {
    const { control, fake } = await setup()
    const event = {
      id: "evt_fresh_1",
      type: "session.execution.succeeded",
      location: { directory: "/repo" },
      data: { sessionID: "child" },
    }
    expect(await control.handleEvent("/repo", event)).toBe(false)
    expect(fake.getCalls).toEqual([])
  })
})
