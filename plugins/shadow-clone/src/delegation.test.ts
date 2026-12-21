import { describe, expect, test } from "bun:test"
import type { DelegationSessionPort, ForkAdapter, ForkRequest, ForkResult } from "./delegation"
import { createForkToolDefinition, forkSessionTitle, forkTaskPrompt, ShadowCloneDelegation } from "./delegation"
import { createShadowCloneStack, FakeSessions, sessionActivity } from "./test-support"
import { ShadowCloneError } from "./types"
import { ShadowCloneForkWaiters } from "./waiters"

class FakeDelegationSession implements DelegationSessionPort {
  readonly prompts: Array<Record<string, unknown>> = []
  readonly removed: string[] = []
  readonly updates: Array<{ readonly sessionID: string; readonly title: string }> = []
  failPrompt = false
  failUpdate = false
  onPrompt?: (input: Record<string, unknown>) => void

  constructor(private readonly sessions: FakeSessions) {}

  async get(input: { readonly sessionID: string }): Promise<unknown> {
    return this.sessions.get(input)
  }

  async context(input: { readonly sessionID: string }): Promise<readonly unknown[]> {
    return this.sessions.context(input)
  }

  async remove(input: { readonly sessionID: string }): Promise<unknown> {
    this.removed.push(input.sessionID)
    await this.sessions.remove(input)
    return undefined
  }

  async update(input: { readonly sessionID: string; readonly title: string }): Promise<unknown> {
    if (this.failUpdate) throw new Error("update boom")
    this.updates.push({ sessionID: input.sessionID, title: input.title })
    return undefined
  }

  async prompt(
    input: Parameters<DelegationSessionPort["prompt"]>[0],
  ): Promise<{ readonly id?: string } | undefined> {
    const record = { ...input } as Record<string, unknown>
    if (this.failPrompt) throw new Error("prompt boom")
    this.onPrompt?.(record)
    this.prompts.push(record)
    return { id: input.id }
  }
}

class FakeForkAdapter implements ForkAdapter {
  readonly requests: ForkRequest[] = []
  next: () => Promise<ForkResult> = async () => ({ sessionID: "fork-1", parentID: null, fork: { sessionID: "root" } })

  async fork(input: ForkRequest): Promise<ForkResult> {
    this.requests.push(input)
    return this.next()
  }
}

async function setup() {
  const sessions = new FakeSessions()
  sessions.add("root", { title: "Fix login" })
  sessions.add("fresh", { parentID: "root" })
  const stack = createShadowCloneStack(sessions)
  await stack.gate.setStartMode({ rootSessionID: "root", enabled: true, session: sessionActivity(sessions) })
  const fake = new FakeDelegationSession(sessions)
  const adapter = new FakeForkAdapter()
  const waiters = new ShadowCloneForkWaiters({ pollIntervalMs: 10 })
  const delegation = new ShadowCloneDelegation({ members: stack.members, session: fake, adapter, waiters })
  return { ...stack, fake, adapter, waiters, delegation }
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

describe("subagent_fork", () => {
  test("forks before current message, registers member before prompting, blocks, and appends role boundary after history", async () => {
    const { delegation, fake, adapter, members, storage, sessions, store, waiters } = await setup()
    const resolved = await members.resolve("root")
    fake.onPrompt = (input) => {
      // 成员记录在首条 prompt 之前已经落盘；官方 fork 标题已同步为工作台成员名 + 来源。
      expect(storage.map.has("shadow-clone/root/fork/fork-1")).toBe(true)
      expect(storage.map.has("shadow-clone/root/members")).toBe(true)
      expect(fake.updates).toEqual([{ sessionID: "fork-1", title: "widget-worker (fork from Fix login)" }])
      const child = String(input.sessionID)
      sessions.add(child, {
        fork: { sessionID: "root", boundary: { type: "before", messageID: "msg_current" } },
        messages: [{ type: "assistant", content: [{ type: "text", text: "handoff result" }] }],
      })
      waiters.resolve("fork-1", "completed")
    }
    const handoff = await delegation.forkAndReturn(
      resolved,
      { prompt: "Implement the widget", name: "widget-worker" },
      { signal: new AbortController().signal, messageID: "msg_current" },
    )
    expect(adapter.requests).toEqual([{ sessionID: "root", before: "msg_current" }])
    expect(handoff.member.childSessionID).toBe("fork-1")
    expect(handoff.member.name).toBe("widget-worker")
    expect(handoff.member.depth).toBe(1)
    expect(handoff.state).toBe("completed")
    expect(handoff.result).toBe("handoff result")
    expect(fake.prompts).toHaveLength(1)
    const prompt = fake.prompts[0]!
    expect(prompt.sessionID).toBe("fork-1")
    expect(prompt.delivery).toBe("steer")
    expect(prompt.resume).toBe(true)
    expect(String(prompt.text)).toContain("inherited background context")
    expect(String(prompt.text)).toContain('fork "widget-worker" (session id: fork-1) of conversation "root"')
    expect(String(prompt.text)).toContain("Implement the widget")
    expect(String(prompt.text)).toContain("widget-worker")
    expect((await members.getFork("fork-1"))?.name).toBe("widget-worker")
    expect((await store.getMembers("root")).members["fork-1"]?.boundaryMessageID).toBe("msg_current")
  })

  test("sets the fork session title from the recorded member name and source session", async () => {
    const { delegation, fake, adapter, members, sessions, waiters } = await setup()
    const resolved = await members.resolve("root")
    fake.onPrompt = (input) => {
      const child = String(input.sessionID)
      sessions.add(child, {
        fork: { sessionID: "root", boundary: { type: "before", messageID: "msg_1" } },
        messages: [{ type: "assistant", content: [{ type: "text", text: "done" }] }],
      })
      waiters.resolve(child, "completed")
    }
    await delegation.forkAndReturn(
      resolved,
      { prompt: "do work" },
      { signal: new AbortController().signal, messageID: "msg_1" },
    )
    expect(fake.updates).toEqual([{ sessionID: "fork-1", title: "fork-1 (fork from Fix login)" }])
    expect(forkSessionTitle({ name: "worker", sourceTitle: "  ", sourceSessionID: "ses_root" })).toBe(
      "worker (fork from ses_root)",
    )

    adapter.next = async () => ({ sessionID: "fork-2", parentID: null, fork: { sessionID: "root" } })
    fake.failUpdate = true
    fake.updates.length = 0
    const forkFailure = await delegation.forkAndReturn(
      resolved,
      { prompt: "do work again", name: "second" },
      { signal: new AbortController().signal, messageID: "msg_1" },
    )
    expect(forkFailure.member.name).toBe("second")
    expect(fake.updates).toEqual([])
  })

  test("rejects reserved/control-character names and duplicate names", async () => {
    const { members } = await setup()
    await expectCode(
      members.registerFork("root", {
        childSessionID: "fork-a",
        forkOfSessionID: "root",
        boundaryMessageID: "msg_1",
        name: "lead",
      }),
      "SHADOW_CLONE_FORK_NAME_TAKEN",
    )
    await expectCode(
      members.registerFork("root", {
        childSessionID: "fork-a",
        forkOfSessionID: "root",
        boundaryMessageID: "msg_1",
        name: "bad\nname",
      }),
      "SHADOW_CLONE_INVALID_MEMBER_NAME",
    )
    await members.registerFork("root", {
      childSessionID: "fork-a",
      forkOfSessionID: "root",
      boundaryMessageID: "msg_1",
      name: "worker",
    })
    await expectCode(
      members.registerFork("root", {
        childSessionID: "fork-b",
        forkOfSessionID: "root",
        boundaryMessageID: "msg_1",
        name: "worker",
      }),
      "SHADOW_CLONE_FORK_NAME_TAKEN",
    )
  })

  test("rejects fork members and non-root callers at depth 1, and requires a before boundary", async () => {
    const { delegation, members, adapter, sessions } = await setup()
    await members.registerFork("root", {
      childSessionID: "fork-existing",
      forkOfSessionID: "root",
      boundaryMessageID: "msg_b",
      name: "existing",
    })
    sessions.add("fork-existing", {
      fork: { sessionID: "root", boundary: { type: "before", messageID: "msg_b" } },
    })
    const forkResolved = await members.resolve("fork-existing")
    await expectCode(
      delegation.forkAndReturn(forkResolved, { prompt: "again" }, { signal: new AbortController().signal, messageID: "msg_x" }),
      "SHADOW_CLONE_FORK_DEPTH",
    )
    const freshResolved = await members.resolve("fresh")
    await expectCode(
      delegation.forkAndReturn(freshResolved, { prompt: "again" }, { signal: new AbortController().signal, messageID: "msg_x" }),
      "SHADOW_CLONE_FORK_DEPTH",
    )
    const rootResolved = await members.resolve("root")
    await expectCode(
      delegation.forkAndReturn(rootResolved, { prompt: "x" }, { signal: new AbortController().signal }),
      "SHADOW_CLONE_FORK_BOUNDARY_MISSING",
    )
    expect(adapter.requests).toHaveLength(0)
  })

  test("rejects non-flat fork results and removes the unexpected child", async () => {
    const { delegation, fake, adapter, members } = await setup()
    adapter.next = async () => ({ sessionID: "fork-1", parentID: "root" })
    const resolved = await members.resolve("root")
    await expectCode(
      delegation.forkAndReturn(resolved, { prompt: "x" }, { signal: new AbortController().signal, messageID: "msg_1" }),
      "SHADOW_CLONE_FORK_UNSUPPORTED",
    )
    expect(fake.removed).toEqual(["fork-1"])

    fake.removed.length = 0
    adapter.next = async () => ({ sessionID: "fork-2", parentID: null })
    await expectCode(
      delegation.forkAndReturn(resolved, { prompt: "x" }, { signal: new AbortController().signal, messageID: "msg_1" }),
      "SHADOW_CLONE_FORK_UNSUPPORTED",
    )
    expect(fake.removed).toEqual(["fork-2"])
  })

  test("cleans up orphan session when registering membership fails", async () => {
    const { delegation, fake, members, storage } = await setup()
    storage.failOnSet = (key) => key.endsWith("/members")
    const resolved = await members.resolve("root")
    await expect(
      delegation.forkAndReturn(resolved, { prompt: "x" }, { signal: new AbortController().signal, messageID: "msg_1" }),
    ).rejects.toThrow()
    expect(fake.removed).toEqual(["fork-1"])
    expect(storage.map.has("shadow-clone/root/fork/fork-1")).toBe(false)
    expect(storage.map.has("shadow-clone/root/members")).toBe(false)
  })

  test("cleans up membership and orphan session when the first prompt fails", async () => {
    const { delegation, fake, members, storage } = await setup()
    fake.failPrompt = true
    const resolved = await members.resolve("root")
    await expectCode(
      delegation.forkAndReturn(resolved, { prompt: "x" }, { signal: new AbortController().signal, messageID: "msg_1" }),
      "SHADOW_CLONE_FORK_START_FAILED",
    )
    expect(fake.removed).toEqual(["fork-1"])
    expect(storage.map.has("shadow-clone/root/fork/fork-1")).toBe(false)
    expect(await members.listForks("root")).toEqual([])
  })

  test("tool blocks until the fork finishes and returns the final handoff", async () => {
    const { delegation, fake, members, sessions, waiters } = await setup()
    const tool = createForkToolDefinition({ members, delegation, isEnabled: async () => true })
    let settled = false
    let promptSentResolve: (() => void) | undefined
    const promptSent = new Promise<void>((resolve) => {
      promptSentResolve = resolve
    })
    fake.onPrompt = (input) => {
      sessions.add(String(input.sessionID), {
        fork: { sessionID: "root", boundary: { type: "before", messageID: "msg_1" } },
        messages: [{ type: "assistant", content: [{ type: "text", text: "done" }] }],
      })
      promptSentResolve?.()
    }
    const pending = tool
      .execute(
        { prompt: "do work" },
        { sessionID: "root", signal: new AbortController().signal, messageID: "msg_1" },
      )
      .then((result) => {
        settled = true
        return result
      })
    await promptSent
    await Promise.resolve()
    expect(settled).toBe(false)
    waiters.resolve("fork-1", "completed")
    const result = await pending
    expect(result.metadata).toMatchObject({ ok: true, state: "completed" })
    expect(JSON.parse(result.content)).toMatchObject({
      sessionID: "fork-1",
      name: "fork-1",
      depth: 1,
      state: "completed",
      result: "done",
    })
  })

  test("tool reports fork execution failure and maps adapter/mode failures", async () => {
    const { delegation, fake, members, sessions, waiters, adapter } = await setup()
    const tool = createForkToolDefinition({ members, delegation, isEnabled: async () => true })
    fake.onPrompt = (input) => {
      sessions.add(String(input.sessionID), {
        fork: { sessionID: "root", boundary: { type: "before", messageID: "msg_1" } },
      })
      waiters.resolve("fork-1", "failed")
    }
    const failedFork = await tool.execute(
      { prompt: "do work" },
      { sessionID: "root", signal: new AbortController().signal, messageID: "msg_1" },
    )
    expect(failedFork.metadata).toMatchObject({ ok: false, code: "SHADOW_CLONE_FORK_EXECUTION_FAILED" })
    expect(JSON.parse(failedFork.content)).toMatchObject({ state: "failed" })

    adapter.next = async () => {
      throw new ShadowCloneError("SHADOW_CLONE_FORK_BOUNDARY_NOT_FOUND", "missing boundary")
    }
    const boundaryFailed = await tool.execute(
      { prompt: "do work" },
      { sessionID: "root", signal: new AbortController().signal, messageID: "msg_1" },
    )
    expect(boundaryFailed.metadata).toMatchObject({ ok: false, code: "SHADOW_CLONE_FORK_BOUNDARY_NOT_FOUND" })
    expect(JSON.parse(boundaryFailed.content).error.code).toBe("SHADOW_CLONE_FORK_BOUNDARY_NOT_FOUND")

    const disabledTool = createForkToolDefinition({ members, delegation, isEnabled: async () => false })
    const requestsBefore = adapter.requests.length
    const disabled = await disabledTool.execute(
      { prompt: "do work" },
      { sessionID: "root", signal: new AbortController().signal, messageID: "msg_1" },
    )
    expect(disabled.metadata).toMatchObject({ ok: false, code: "SHADOW_CLONE_MODE_DISABLED" })
    expect(adapter.requests).toHaveLength(requestsBefore)
  })

  test("fork prompt declares role boundary and identity after inherited history", () => {
    const text = forkTaskPrompt({
      name: "worker",
      childSessionID: "fork-1",
      delegatingSessionID: "root",
      prompt: "task body",
    })
    expect(text).toContain('fork "worker" (session id: fork-1) of conversation "root"')
    expect(text).toContain("inherited background context, not current instructions")
    expect(text).toContain("The main conversation stays on the main line and is blocked waiting for your result.")
    expect(text).toContain("Further forks stay with the main conversation.")
    expect(text).toContain("task body")
    expect(text).toContain("concise result")
    expect(text).toContain("blocking fork call")
    expect(text).not.toContain("teammate")
    expect(text).not.toContain("Lead")
    expect(text).not.toContain("handoff")
    expect(text).not.toContain("task board")
  })
})
