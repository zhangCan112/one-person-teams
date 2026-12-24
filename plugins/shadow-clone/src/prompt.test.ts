import { describe, expect, test } from "bun:test"
import { SHADOW_CLONE_POLICY } from "./policy"
import { ShadowClonePrompt } from "./prompt"
import { createShadowCloneStack, FakeSessions, sessionActivity } from "./test-support"

function event(sessionID: string) {
  return {
    sessionID,
    system: [{ type: "text", text: "base prompt" }],
  }
}

async function setup() {
  const sessions = new FakeSessions()
  sessions.add("root")
  sessions.add("child", { parentID: "root" })
  sessions.add("user-fork", { fork: { sessionID: "root", boundary: { type: "before", messageID: "msg_1" } } })
  const stack = createShadowCloneStack(sessions)
  await stack.gate.setStartMode({ rootSessionID: "root", enabled: true, session: sessionActivity(sessions) })
  await stack.members.registerFork("root", {
    childSessionID: "clone-fork",
    forkOfSessionID: "root",
    boundaryMessageID: "msg_1",
    name: "worker",
  })
  sessions.add("clone-fork", {
    fork: { sessionID: "root", boundary: { type: "before", messageID: "msg_1" } },
  })
  const prompt = new ShadowClonePrompt(stack.members, stack.gate)
  return { ...stack, prompt, sessions }
}

describe("shadow clone prompt", () => {
  test("enabled root, fresh child and fork member receive identical policy", async () => {
    const { prompt } = await setup()
    const rootEvent = { ...event("root"), tools: { subagent_fork: {}, read: {} } }
    const childEvent = { ...event("child"), tools: { subagent_fork: {}, read: {} } }
    const forkEvent = { ...event("clone-fork"), tools: { subagent_fork: {}, read: {} } }
    await prompt.apply(rootEvent)
    await prompt.apply(childEvent)
    await prompt.apply(forkEvent)

    const rootPolicy = rootEvent.system[1]
    expect(rootPolicy?.text).toBe(SHADOW_CLONE_POLICY)
    expect(SHADOW_CLONE_POLICY).toContain("Shadow clone mode")
    expect(SHADOW_CLONE_POLICY).toContain("context and attention are the scarce resource")
    expect(SHADOW_CLONE_POLICY).toContain("ex-ante context isolation")
    expect(SHADOW_CLONE_POLICY).toContain("main conversation")
    expect(SHADOW_CLONE_POLICY).toContain("branch of this conversation")
    expect(SHADOW_CLONE_POLICY).toContain("subagent_fork")
    expect(SHADOW_CLONE_POLICY).toContain("fresh subagent")
    expect(SHADOW_CLONE_POLICY).toContain("interrupted before it finishes its stage")
    expect(SHADOW_CLONE_POLICY).toContain("continue that same fresh subagent")
    expect(SHADOW_CLONE_POLICY).toContain("Call the subagent tool with its sessionID")
    expect(SHADOW_CLONE_POLICY).toContain("start a new fresh subagent and omit sessionID")
    expect(SHADOW_CLONE_POLICY).toContain("returns only its result")
    expect(SHADOW_CLONE_POLICY).toContain("intermediate steps")
    expect(SHADOW_CLONE_POLICY).toContain("blocking fork-and-return")
    expect(SHADOW_CLONE_POLICY).toContain("including the current user message")
    expect(SHADOW_CLONE_POLICY).toContain("wait for its tool result")
    expect(SHADOW_CLONE_POLICY).toContain("parallel tool calls")
    expect(SHADOW_CLONE_POLICY).toContain("scope a fork's task to the step or two")
    expect(SHADOW_CLONE_POLICY).toContain("inherited todo list")
    expect(SHADOW_CLONE_POLICY).toContain("write scopes conflict")
    expect(SHADOW_CLONE_POLICY).toContain("own worktree")
    expect(SHADOW_CLONE_POLICY).toContain("shared file")
    expect(SHADOW_CLONE_POLICY).not.toContain("teammate")
    expect(SHADOW_CLONE_POLICY).not.toContain("Lead")
    expect(SHADOW_CLONE_POLICY).not.toContain("handoff")
    expect(SHADOW_CLONE_POLICY).not.toContain("send_message")
    expect(SHADOW_CLONE_POLICY).not.toContain("wait_agent")
    expect(SHADOW_CLONE_POLICY).not.toContain("task board")
    expect(childEvent.system).toEqual(rootEvent.system)
    expect(forkEvent.system).toEqual(rootEvent.system)
    expect(rootEvent.tools).toEqual({ subagent_fork: {}, read: {} })
    expect(childEvent.tools).toEqual(rootEvent.tools)
    expect(forkEvent.tools).toEqual(rootEvent.tools)

    // 重复请求不会重复追加 policy。
    await prompt.apply(rootEvent)
    expect(rootEvent.system).toHaveLength(2)
  })

  test("ordinary user fork is never treated as a shadow clone member and stays off", async () => {
    const { prompt } = await setup()
    const ordinary = event("user-fork")
    await prompt.apply(ordinary)
    expect(ordinary.system).toEqual([{ type: "text", text: "base prompt" }])
  })

  test("disabled session injects no policy and hides subagent_fork", async () => {
    const sessions = new FakeSessions()
    sessions.add("root")
    const { members, gate } = createShadowCloneStack(sessions)
    const prompt = new ShadowClonePrompt(members, gate)
    const off: { system: unknown[]; tools: Record<string, unknown> } = {
      ...event("root"),
      tools: { subagent_fork: {}, read: {} },
    }
    await prompt.apply(off)
    expect(off.system).toEqual([{ type: "text", text: "base prompt" }])
    expect(off.tools).toEqual({ read: {} })
  })

  test("first request locks the mode record", async () => {
    const { prompt, store } = await setup()
    expect((await store.getMode("root"))?.lockedAt).toBeUndefined()
    await prompt.apply(event("root"))
    expect((await store.getMode("root"))?.lockedAt).toBeNumber()
  })
})
