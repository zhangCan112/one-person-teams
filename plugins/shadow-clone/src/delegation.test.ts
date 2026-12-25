import { describe, expect, test } from "bun:test"
import type { DelegationSessionPort, ForkAdapter, ForkRequest, ForkResult } from "./delegation"
import {
  createForkToolDefinition,
  forkSessionTitle,
  forkTaskPrompt,
  ShadowCloneDelegation,
  SUBAGENT_FORK_DESCRIPTION,
  SUBAGENT_FORK_INPUT,
} from "./delegation"
import { createShadowCloneStack, FakeSessions, sessionActivity } from "./test-support"
import { ShadowCloneError } from "./types"

class FakeDelegationSession implements DelegationSessionPort {
  readonly prompts: Array<Record<string, unknown>> = []
  readonly removed: string[] = []
  readonly updates: Array<{
    readonly sessionID: string
    readonly title?: string
    readonly archived?: boolean
  }> = []
  failPrompt = false
  failUpdate = false

  constructor(private readonly sessions: FakeSessions) {}

  async remove(input: { readonly sessionID: string }): Promise<unknown> {
    this.removed.push(input.sessionID)
    await this.sessions.remove(input)
    return undefined
  }

  async update(input: {
    readonly sessionID: string
    readonly title?: string
    readonly archived?: boolean
  }): Promise<unknown> {
    if (this.failUpdate) throw new Error("update boom")
    this.updates.push({
      sessionID: input.sessionID,
      ...(input.title === undefined ? {} : { title: input.title }),
      ...(input.archived === undefined ? {} : { archived: input.archived }),
    })
    return undefined
  }

  async prompt(
    input: Parameters<DelegationSessionPort["prompt"]>[0],
  ): Promise<{ readonly id?: string } | undefined> {
    const record = { ...input } as Record<string, unknown>
    if (this.failPrompt) throw new Error("prompt boom")
    this.prompts.push(record)
    return { id: input.id }
  }
}

class FakeForkAdapter implements ForkAdapter {
  readonly requests: ForkRequest[] = []
  next: (input: ForkRequest) => Promise<ForkResult> = async (input) => ({
    sessionID: "fork-1",
    parentID: input.sessionID,
    fork: { sessionID: input.sessionID },
  })

  async fork(input: ForkRequest): Promise<ForkResult> {
    this.requests.push(input)
    return this.next(input)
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
  test("creates a real child fork, registers membership before prompting, and returns running immediately", async () => {
    const { delegation, fake, adapter, members, storage, sessions } = await setup()
    const resolved = await members.resolve("root")
    sessions.add("fork-1", {
      parentID: "root",
      fork: { sessionID: "root", boundary: { type: "before", messageID: "msg_current" } },
    })
    const handoff = await delegation.fork(
      resolved,
      { prompt: "Implement the widget", name: "widget-worker" },
      { signal: new AbortController().signal, messageID: "msg_current" },
    )
    expect(adapter.requests).toEqual([{ sessionID: "root", before: "msg_current" }])
    expect(handoff.member.childSessionID).toBe("fork-1")
    expect(handoff.member.name).toBe("widget-worker")
    expect(handoff.member.depth).toBe(1)
    expect(handoff.parentID).toBe("root")
    expect(fake.prompts).toHaveLength(1)
    const prompt = fake.prompts[0]!
    expect(prompt.sessionID).toBe("fork-1")
    expect(prompt.delivery).toBe("steer")
    expect(prompt.resume).toBe(true)
    expect(prompt.metadata).toMatchObject({
      source: "shadow-clone-fork",
      rootSessionID: "root",
      parentSessionID: "root",
      boundaryMessageID: "msg_current",
      memberName: "widget-worker",
    })
    expect(String(prompt.text)).toContain("inherited background context")
    expect(String(prompt.text)).toContain('fork "widget-worker" (session id: fork-1) of conversation "root"')
    expect(String(prompt.text)).toContain("Implement the widget")
    expect(String(prompt.text)).not.toContain("blocked waiting")
    expect((await members.getFork("fork-1"))?.name).toBe("widget-worker")
    expect((await members.listForks("root")).map((fork) => fork.childSessionID)).toEqual(["fork-1"])
    expect(storage.map.has("shadow-clone/root/fork/fork-1")).toBe(true)
    expect(storage.map.has("shadow-clone/root/members")).toBe(true)
    expect(fake.updates).toEqual([
      { sessionID: "fork-1", title: "widget-worker (fork from Fix login)" },
      { sessionID: "fork-1", archived: true },
    ])

    // No wait is held: the child can finish later through the official runtime notification path.
    expect((await members.getFork("fork-1"))?.name).toBe("widget-worker")
  })

  test("sets the fork session title from the recorded member name and tolerates title update failures", async () => {
    const { delegation, fake, adapter, members } = await setup()
    const resolved = await members.resolve("root")
    await delegation.fork(
      resolved,
      { prompt: "do work" },
      { signal: new AbortController().signal, messageID: "msg_1" },
    )
    expect(fake.updates).toEqual([
      { sessionID: "fork-1", title: "fork-1 (fork from Fix login)" },
      { sessionID: "fork-1", archived: true },
    ])
    expect(forkSessionTitle({ name: "worker", sourceTitle: "  ", sourceSessionID: "ses_root" })).toBe(
      "worker (fork from ses_root)",
    )

    adapter.next = async (input) => ({ sessionID: "fork-2", parentID: input.sessionID, fork: { sessionID: input.sessionID } })
    fake.failUpdate = true
    fake.updates.length = 0
    const forkFailure = await delegation.fork(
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
      parentID: "root",
      fork: { sessionID: "root", boundary: { type: "before", messageID: "msg_b" } },
    })
    const forkResolved = await members.resolve("fork-existing")
    expect(forkResolved.depth).toBe(1)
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

  test("rejects imports that are not a real child with a fork pointer and removes the unexpected child", async () => {
    const { delegation, fake, adapter, members } = await setup()
    adapter.next = async () => ({ sessionID: "fork-1", parentID: null })
    const resolved = await members.resolve("root")
    await expectCode(
      delegation.fork(resolved, { prompt: "x" }, { signal: new AbortController().signal, messageID: "msg_1" }),
      "SHADOW_CLONE_FORK_UNSUPPORTED",
    )
    expect(fake.removed).toEqual(["fork-1"])

    fake.removed.length = 0
    adapter.next = async () => ({ sessionID: "fork-2", parentID: "root" })
    await expectCode(
      delegation.fork(resolved, { prompt: "x" }, { signal: new AbortController().signal, messageID: "msg_1" }),
      "SHADOW_CLONE_FORK_UNSUPPORTED",
    )
    expect(fake.removed).toEqual(["fork-2"])

    fake.removed.length = 0
    adapter.next = async () => ({ sessionID: "fork-3", parentID: "other", fork: { sessionID: "other" } })
    await expectCode(
      delegation.fork(resolved, { prompt: "x" }, { signal: new AbortController().signal, messageID: "msg_1" }),
      "SHADOW_CLONE_FORK_UNSUPPORTED",
    )
    expect(fake.removed).toEqual(["fork-3"])
  })

  test("cleans up orphan session when registering membership fails", async () => {
    const { delegation, fake, members, storage } = await setup()
    storage.failOnSet = (key) => key.endsWith("/members")
    const resolved = await members.resolve("root")
    await expect(
      delegation.fork(resolved, { prompt: "x" }, { signal: new AbortController().signal, messageID: "msg_1" }),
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
      delegation.fork(resolved, { prompt: "x" }, { signal: new AbortController().signal, messageID: "msg_1" }),
      "SHADOW_CLONE_FORK_START_FAILED",
    )
    expect(fake.removed).toEqual(["fork-1"])
    expect(storage.map.has("shadow-clone/root/fork/fork-1")).toBe(false)
    expect(await members.listForks("root")).toEqual([])
  })

  test("tool returns running immediately and starts multiple forks concurrently", async () => {
    const { delegation, fake, adapter, members } = await setup()
    let count = 0
    adapter.next = async (input) => {
      count += 1
      const id = `fork-${count}`
      await Promise.resolve()
      return {
        sessionID: id,
        parentID: input.sessionID,
        fork: { sessionID: input.sessionID },
      }
    }
    const tool = createForkToolDefinition({ members, delegation, isEnabled: async () => true })
    const [first, second] = await Promise.all([
      tool.execute(
        { prompt: "first task", name: "alpha" },
        { sessionID: "root", signal: new AbortController().signal, messageID: "msg_1" },
      ),
      tool.execute(
        { prompt: "second task", name: "beta" },
        { sessionID: "root", signal: new AbortController().signal, messageID: "msg_1" },
      ),
    ])
    expect(first.metadata).toMatchObject({ ok: true, state: "running" })
    expect(second.metadata).toMatchObject({ ok: true, state: "running" })
    expect(JSON.parse(first.content)).toMatchObject({
      name: "alpha",
      rootSessionID: "root",
      parentID: "root",
      boundaryMessageID: "msg_1",
      depth: 1,
      state: "running",
    })
    expect(JSON.parse(second.content)).toMatchObject({
      name: "beta",
      rootSessionID: "root",
      parentID: "root",
      boundaryMessageID: "msg_1",
      depth: 1,
      state: "running",
    })
    expect((await members.listForks("root")).map((fork) => fork.name).sort()).toEqual(["alpha", "beta"])
    expect(fake.prompts.map((prompt) => prompt.sessionID).sort()).toEqual(["fork-1", "fork-2"])
    expect(adapter.requests).toHaveLength(2)
  })

  test("tool maps adapter and mode failures", async () => {
    const { delegation, adapter, members } = await setup()
    const tool = createForkToolDefinition({ members, delegation, isEnabled: async () => true })
    adapter.next = async () => {
      throw new ShadowCloneError("SHADOW_CLONE_SESSION_NOT_FOUND", "missing session")
    }
    const failed = await tool.execute(
      { prompt: "do work" },
      { sessionID: "root", signal: new AbortController().signal, messageID: "msg_1" },
    )
    expect(failed.metadata).toMatchObject({ ok: false, code: "SHADOW_CLONE_SESSION_NOT_FOUND" })
    expect(JSON.parse(failed.content).error.code).toBe("SHADOW_CLONE_SESSION_NOT_FOUND")

    const disabledTool = createForkToolDefinition({ members, delegation, isEnabled: async () => false })
    const requestsBefore = adapter.requests.length
    const disabled = await disabledTool.execute(
      { prompt: "do work" },
      { sessionID: "root", signal: new AbortController().signal, messageID: "msg_1" },
    )
    expect(disabled.metadata).toMatchObject({ ok: false, code: "SHADOW_CLONE_MODE_DISABLED" })
    expect(adapter.requests).toHaveLength(requestsBefore)
  })

  test("fork tool description owns capability mechanics and fork prompt stays minimal", () => {
    expect(SUBAGENT_FORK_DESCRIPTION).toContain("inherits the conversation prefix")
    expect(SUBAGENT_FORK_DESCRIPTION).toContain("returns immediately with the fork's session id and running state")
    expect(SUBAGENT_FORK_DESCRIPTION).toContain("background-result")
    expect(SUBAGENT_FORK_DESCRIPTION).toContain("subagent_fork belongs to the root session")
    expect(SUBAGENT_FORK_DESCRIPTION).toContain("configured subagent depth")
    expect(SUBAGENT_FORK_DESCRIPTION).not.toContain("Choose a fork")
    expect(SUBAGENT_FORK_DESCRIPTION).not.toContain("subagent tool")
    const inputPrompt = SUBAGENT_FORK_INPUT.properties.prompt.description
    const inputName = SUBAGENT_FORK_INPUT.properties.name.description
    expect(inputPrompt).toContain("State the new goal, new or changed constraints, acceptance criteria, write scopes")
    expect(inputPrompt).not.toContain("Guard the context window")
    expect(inputName).toContain("unique among forks and distinct from the root session id")
    const text = forkTaskPrompt({
      name: "worker",
      childSessionID: "fork-1",
      delegatingSessionID: "root",
      prompt: "task body",
    })
    expect(text).toContain('fork "worker" (session id: fork-1) of conversation "root"')
    expect(text).toContain("inherited background context")
    expect(text).toContain("The task below is your current instruction")
    expect(text).toContain("Your task:\ntask body")
    expect(text).not.toContain("todo list")
    expect(text).not.toContain("Guard your context window")
    expect(text).not.toContain("Forking belongs")
    expect(text).not.toContain("shadow-clone:policy")
  })
})
