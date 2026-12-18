import { describe, expect, test } from "bun:test"
import type { DelegationSessionPort, ForkAdapter, ForkRequest, ForkResult } from "./delegation"
import { createForkToolDefinition, forkTaskPrompt, ShadowCloneDelegation } from "./delegation"
import { createShadowCloneStack, FakeSessions, sessionActivity } from "./test-support"
import { ShadowCloneError } from "./types"

class FakeDelegationSession implements DelegationSessionPort {
  readonly prompts: Array<Record<string, unknown>> = []
  readonly removed: string[] = []
  failPrompt = false
  onPrompt?: (input: Record<string, unknown>) => void

  constructor(private readonly sessions: FakeSessions) {}

  async get(input: { readonly sessionID: string }): Promise<unknown> {
    return this.sessions.get(input)
  }

  async remove(input: { readonly sessionID: string }): Promise<unknown> {
    this.removed.push(input.sessionID)
    await this.sessions.remove(input)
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
  sessions.add("root")
  sessions.add("fresh", { parentID: "root" })
  const stack = createShadowCloneStack(sessions)
  await stack.gate.setStartMode({ rootSessionID: "root", enabled: true, session: sessionActivity(sessions) })
  const fake = new FakeDelegationSession(sessions)
  const adapter = new FakeForkAdapter()
  const delegation = new ShadowCloneDelegation({ members: stack.members, session: fake, adapter })
  return { ...stack, fake, adapter, delegation }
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
  test("forks before current message, registers member before prompting, and appends role boundary after history", async () => {
    const { delegation, fake, adapter, members, storage, sessions, store } = await setup()
    const resolved = await members.resolve("root")
    fake.onPrompt = (input) => {
      // 成员记录在首条 prompt 之前已经落盘。
      expect(storage.map.has("shadow-clone/root/fork/fork-1")).toBe(true)
      expect(storage.map.has("shadow-clone/root/members")).toBe(true)
      const child = String(input.sessionID)
      sessions.add(child, { fork: { sessionID: "root", boundary: { type: "before", messageID: "msg_current" } } })
    }
    const member = await delegation.fork(
      resolved,
      { prompt: "Implement the widget", name: "widget-worker" },
      { signal: new AbortController().signal, messageID: "msg_current" },
    )
    expect(adapter.requests).toEqual([{ sessionID: "root", before: "msg_current" }])
    expect(member.childSessionID).toBe("fork-1")
    expect(member.name).toBe("widget-worker")
    expect(member.depth).toBe(1)
    expect(fake.prompts).toHaveLength(1)
    const prompt = fake.prompts[0]!
    expect(prompt.sessionID).toBe("fork-1")
    expect(prompt.delivery).toBe("steer")
    expect(prompt.resume).toBe(true)
    expect(String(prompt.text)).toContain("inherited history")
    expect(String(prompt.text)).toContain("Inherited history".toLowerCase())
    expect(String(prompt.text)).toContain("Implement the widget")
    expect(String(prompt.text)).toContain("widget-worker")
    expect((await members.getFork("fork-1"))?.name).toBe("widget-worker")
    expect((await store.getMembers("root")).members["fork-1"]?.boundaryMessageID).toBe("msg_current")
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
      delegation.fork(forkResolved, { prompt: "again" }, { signal: new AbortController().signal, messageID: "msg_x" }),
      "SHADOW_CLONE_FORK_DEPTH",
    )
    const freshResolved = await members.resolve("fresh")
    await expectCode(
      delegation.fork(freshResolved, { prompt: "again" }, { signal: new AbortController().signal, messageID: "msg_x" }),
      "SHADOW_CLONE_FORK_DEPTH",
    )
    const rootResolved = await members.resolve("root")
    await expectCode(
      delegation.fork(rootResolved, { prompt: "x" }, { signal: new AbortController().signal }),
      "SHADOW_CLONE_FORK_BOUNDARY_MISSING",
    )
    expect(adapter.requests).toHaveLength(0)
  })

  test("rejects non-flat fork results and removes the unexpected child", async () => {
    const { delegation, fake, adapter, members } = await setup()
    adapter.next = async () => ({ sessionID: "fork-1", parentID: "root" })
    const resolved = await members.resolve("root")
    await expectCode(
      delegation.fork(resolved, { prompt: "x" }, { signal: new AbortController().signal, messageID: "msg_1" }),
      "SHADOW_CLONE_FORK_UNSUPPORTED",
    )
    expect(fake.removed).toEqual(["fork-1"])

    fake.removed.length = 0
    adapter.next = async () => ({ sessionID: "fork-2", parentID: null })
    await expectCode(
      delegation.fork(resolved, { prompt: "x" }, { signal: new AbortController().signal, messageID: "msg_1" }),
      "SHADOW_CLONE_FORK_UNSUPPORTED",
    )
    expect(fake.removed).toEqual(["fork-2"])
  })

  test("cleans up orphan session when registering membership fails", async () => {
    const { delegation, fake, members, storage } = await setup()
    storage.failOnSet = (key) => key.endsWith("/members")
    const resolved = await members.resolve("root")
    await expect(delegation.fork(resolved, { prompt: "x" }, { signal: new AbortController().signal, messageID: "msg_1" })).rejects.toThrow()
    expect(fake.removed).toEqual(["fork-1"])
    expect(storage.map.has("shadow-clone/root/fork/fork-1")).toBe(false)
    expect(storage.map.has("shadow-clone/root/members")).toBe(false)
  })

  test("cleans up membership and orphan session when the first prompt fails", async () => {
    const { delegation, fake, members, storage } = await setup()
    fake.failPrompt = true
    const resolved = await members.resolve("root")
    await expectCode(
      delegation.fork(resolved, { prompt: "x" }, { signal: new AbortController().signal, messageID: "msg_1" }),
      "SHADOW_CLONE_FORK_START_FAILED",
    )
    expect(fake.removed).toEqual(["fork-1"])
    expect(storage.map.has("shadow-clone/root/fork/fork-1")).toBe(false)
    expect(await members.listForks("root")).toEqual([])
  })

  test("tool definition returns session id/name/state and maps adapter failures", async () => {
    const { delegation, members, adapter } = await setup()
    const tool = createForkToolDefinition({ members, delegation })
    const ok = await tool.execute(
      { prompt: "do work" },
      { sessionID: "root", signal: new AbortController().signal, messageID: "msg_1" },
    )
    expect(ok.metadata.ok).toBe(true)
    expect(JSON.parse(ok.content)).toMatchObject({
      sessionID: "fork-1",
      name: "fork-1",
      depth: 1,
      state: "running",
    })

    adapter.next = async () => {
      throw new ShadowCloneError("SHADOW_CLONE_FORK_BOUNDARY_NOT_FOUND", "missing boundary")
    }
    const failed = await tool.execute(
      { prompt: "do work" },
      { sessionID: "root", signal: new AbortController().signal, messageID: "msg_1" },
    )
    expect(failed.metadata).toMatchObject({ ok: false, code: "SHADOW_CLONE_FORK_BOUNDARY_NOT_FOUND" })
    expect(JSON.parse(failed.content).error.code).toBe("SHADOW_CLONE_FORK_BOUNDARY_NOT_FOUND")
  })

  test("fork prompt declares role boundary and identity after inherited history", () => {
    const text = forkTaskPrompt({
      name: "worker",
      childSessionID: "fork-1",
      delegatingSessionID: "root",
      prompt: "task body",
    })
    expect(text).toContain('shadow clone fork teammate "worker" (session id: fork-1)')
    expect(text).toContain("background context, not your current task instructions")
    expect(text).toContain("do not create further forks")
    expect(text).toContain("task body")
    expect(text).toContain("concise handoff")
    expect(text).not.toContain("task board")
  })
})
