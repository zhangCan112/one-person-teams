import { describe, expect, test } from "bun:test"
import type { ShadowCloneControlSessionPort } from "./control"
import { ShadowCloneControl } from "./control"
import { ShadowCloneMailbox } from "./mailbox"
import { createShadowCloneStack, FakeSessions, sessionActivity } from "./test-support"
import { ShadowCloneError } from "./types"

class FakeControlSession implements ShadowCloneControlSessionPort {
  readonly calls: Array<{ readonly kind: "prompt" | "synthetic"; readonly input: Record<string, unknown> }> = []
  readonly contextMessages = new Map<string, unknown[]>()
  failPrompt = false
  failSynthetic = false

  constructor(private readonly sessions: FakeSessions) {}

  async get(input: { readonly sessionID: string }): Promise<unknown> {
    return this.sessions.get(input)
  }

  async context(input: { readonly sessionID: string }): Promise<readonly unknown[]> {
    return this.contextMessages.get(input.sessionID) ?? this.sessions.context(input)
  }

  async prompt(
    input: Parameters<ShadowCloneControlSessionPort["prompt"]>[0],
  ): Promise<{ readonly id?: string } | undefined> {
    const record = { ...input } as Record<string, unknown>
    this.calls.push({ kind: "prompt", input: record })
    if (this.failPrompt) throw new Error("prompt boom")
    return { id: input.id }
  }

  async synthetic(
    input: Parameters<ShadowCloneControlSessionPort["synthetic"]>[0],
  ): Promise<{ readonly id?: string } | undefined> {
    const record = { ...input } as Record<string, unknown>
    this.calls.push({ kind: "synthetic", input: record })
    if (this.failSynthetic) throw new Error("synthetic boom")
    return { id: input.id }
  }
}

async function setup() {
  const sessions = new FakeSessions()
  sessions.add("root")
  sessions.add("child", { parentID: "root" })
  const stack = createShadowCloneStack(sessions)
  await stack.gate.setStartMode({ rootSessionID: "root", enabled: true, session: sessionActivity(sessions) })
  const mailbox = new ShadowCloneMailbox(stack.store, stack.members, stack.coordinator)
  const fake = new FakeControlSession(sessions)
  const control = new ShadowCloneControl(stack.members, mailbox, fake)
  return { ...stack, mailbox, fake, control }
}

async function expectCode(promise: Promise<unknown>, code: string) {
  try {
    await promise
    throw new Error(`expected ${code}`)
  } catch (error) {
    expect(error).toBeInstanceOf(ShadowCloneError)
    expect((error as ShadowCloneError).code).toBe(code)
  }
}

describe("send_message and inbox ledger", () => {
  test("writes sender into the message body, records pending, and supports wait immediate/delivery", async () => {
    const { control, mailbox, store, fake } = await setup()
    const sent = await control.sendMessage("root", "root", { agent: "child", message: "  please check X  " })
    expect(sent.messageId).toStartWith("msg_")
    expect(sent.targetSessionID).toBe("child")
    expect(fake.calls).toHaveLength(1)
    const call = fake.calls[0]!
    expect(call.kind).toBe("prompt")
    expect(call.input.sessionID).toBe("child")
    expect(call.input.delivery).toBe("steer")
    expect(call.input.resume).toBe(true)
    expect(call.input.id).toBe(sent.messageId)
    expect(String(call.input.text)).toContain("Message from lead (root):")
    expect(String(call.input.text)).toContain("please check X")

    const inbox = await store.getInbox("root", "child")
    expect(inbox.messages).toHaveLength(1)
    expect(inbox.messages[0]?.id).toBe(sent.messageId)
    expect(inbox.messages[0]?.deliveredAt).toBeUndefined()

    const immediate = await mailbox.wait("root", "child", 20, new AbortController().signal)
    expect(immediate).toEqual({ timedOut: false })

    await mailbox.handleInboxEvent({
      id: "evt_delivered_1",
      type: "session.inbox.delivered",
      location: { directory: "/repo" },
      data: { sessionID: "child", inboxID: sent.messageId },
    })
    expect((await mailbox.pendingMessage("root", "child"))).toBeUndefined()
  })

  test("failed delivery removes the pending ledger entry", async () => {
    const { control, fake, store } = await setup()
    fake.failPrompt = true
    await expectCode(control.sendMessage("root", "root", { agent: "child", message: "hi" }), "SHADOW_CLONE_DELIVERY_FAILED")
    expect((await store.getInbox("root", "child")).messages).toHaveLength(0)
  })

  test("only same-tree targets are routed", async () => {
    const { control, sessions } = await setup()
    sessions.add("outsider")
    await expectCode(control.sendMessage("root", "root", { agent: "outsider", message: "hi" }), "SHADOW_CLONE_MEMBER_NOT_FOUND")
    await expectCode(control.sendMessage("root", "root", { agent: "root", message: "hi" }), "SHADOW_CLONE_INVALID_ARGUMENT")
  })
})

describe("wait_agent", () => {
  test("validates timeout bounds", async () => {
    const { control } = await setup()
    await expectCode(control.waitAgent("root", 9_999, new AbortController().signal), "SHADOW_CLONE_INVALID_ARGUMENT")
    await expectCode(control.waitAgent("root", 3_600_001, new AbortController().signal), "SHADOW_CLONE_INVALID_ARGUMENT")
  })

  test("wakes on user input event and cleans up on timeout/abort/delete", async () => {
    const { control, mailbox, store, sessions } = await setup()
    const wait = mailbox.wait("root", "root", 5_000, new AbortController().signal)
    await mailbox.handleInboxEvent({
      id: "evt_user_1",
      type: "session.inbox.enqueued",
      location: { directory: "/repo" },
      data: {
        sessionID: "root",
        inboxID: "msg_user_1",
        item: { type: "user", payload: { text: "steer" } },
      },
    })
    expect(await wait).toEqual({ timedOut: false })

    const timedOut = await mailbox.wait("root", "root", 15, new AbortController().signal)
    // 用户消息还没 delivered，因此立刻返回 false；先模拟 delivered 清掉内存 pending。
    expect(timedOut).toEqual({ timedOut: false })
    await mailbox.handleInboxEvent({
      id: "evt_user_delivered",
      type: "session.inbox.delivered",
      location: { directory: "/repo" },
      data: { sessionID: "root", inboxID: "msg_user_1" },
    })
    const second = await mailbox.wait("root", "root", 15, new AbortController().signal)
    expect(second).toEqual({ timedOut: true })

    const controller = new AbortController()
    const aborted = mailbox.wait("root", "root", 5_000, controller.signal)
    controller.abort()
    await expectCode(aborted, "SHADOW_CLONE_WAIT_ABORTED")

    const waiting = mailbox.wait("root", "root", 5_000, new AbortController().signal)
    mailbox.cancelSession("root", "SHADOW_CLONE_SESSION_DELETED", "root deleted")
    await expectCode(waiting, "SHADOW_CLONE_SESSION_DELETED")

    // 任务变化不写 inbox、不唤醒等待。
    const waitingTask = mailbox.wait("root", "root", 20, new AbortController().signal)
    await store.saveInbox("root", "root", { ...(await store.getInbox("root", "root")), revision: 99 })
    expect(await waitingTask).toEqual({ timedOut: true })
    expect(store).toBeDefined()
    expect(sessions).toBeDefined()
    expect(control).toBeDefined()
  })

  test("ignores other locations and duplicate event ids", async () => {
    const { mailbox } = await setup()
    const event = {
      id: "evt_dup",
      type: "session.inbox.enqueued",
      location: { directory: "/other" },
      data: {
        sessionID: "root",
        inboxID: "msg_x",
        item: { type: "user", payload: { text: "x" } },
      },
    }
    expect(await mailbox.claimEvent("/repo", event)).toBe(false)
    const own = { ...event, location: { directory: "/repo" } }
    expect(await mailbox.claimEvent("/repo", own)).toBe(true)
    expect(await mailbox.claimEvent("/repo", own)).toBe(false)

    // location 缺失时按 session 记录兜底；会话已删除时放行，交给幂等清理。
    const noLocation = { id: "evt_no_loc", type: "session.inbox.enqueued", data: { sessionID: "root", inboxID: "msg_y" } }
    expect(await mailbox.claimEvent("/repo", noLocation)).toBe(true)
    const gone = { id: "evt_gone", type: "session.deleted", data: { sessionID: "missing" } }
    expect(await mailbox.claimEvent("/repo", gone)).toBe(true)
  })
})

describe("fork completion notification", () => {
  test("delivers deterministic completion synthetic to parent and dedupes by event id", async () => {
    const { control, mailbox, sessions, store, fake } = await setup()
    await mailbox.claimEvent("/repo", { id: "dummy", location: { directory: "/repo" } })
    await store.saveFork("root", {
      childSessionID: "fork-1",
      rootSessionID: "root",
      forkOfSessionID: "root",
      boundaryMessageID: "msg_b",
      name: "worker",
      depth: 1,
      executionGeneration: 1,
      createdAt: Date.now(),
    })
    sessions.add("fork-1", { fork: { sessionID: "root", boundary: { type: "before", messageID: "msg_b" } } })
    fake.contextMessages.set("fork-1", [
      { type: "assistant", content: [{ type: "text", text: "final result text" }] },
    ])

    const event = {
      id: "evt_exec_1",
      type: "session.execution.succeeded",
      location: { directory: "/repo" },
      data: { sessionID: "fork-1" },
    }
    expect(await control.handleEvent("/repo", event)).toBe(true)
    expect(fake.calls).toHaveLength(1)
    const call = fake.calls[0]!
    expect(call.kind).toBe("synthetic")
    expect(call.input.sessionID).toBe("root")
    expect(call.input.id).toBe("msg_exec_1")
    expect(String(call.input.text)).toContain("final result text")
    expect(String(call.input.text)).toContain('kind="fork"')
    expect((await store.getInbox("root", "root")).messages[0]?.id).toBe("msg_exec_1")

    // 同一事件 id 再次到达（例如另一实例/重放）不重复投递。
    expect(await control.handleEvent("/repo", event)).toBe(false)
    expect(fake.calls).toHaveLength(1)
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
    expect(fake.calls).toHaveLength(0)
  })
})
