import { describe, expect, test } from "bun:test"
import { SHADOW_CLONE_POLICY, SHADOW_CLONE_POLICY_REVISION } from "./policy"
import { ShadowClonePrompt, SHADOW_CLONE_POLICY_SOURCE } from "./prompt"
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
    parentID: "root",
    fork: { sessionID: "root", boundary: { type: "before", messageID: "msg_1" } },
  })
  const prompt = new ShadowClonePrompt(stack.members, stack.gate)
  return { ...stack, prompt, sessions }
}

describe("shadow clone prompt", () => {
  test("enabled root, fresh child and true fork child receive identical policy and tool config", async () => {
    const { prompt, members } = await setup()
    expect(await members.rootOf("clone-fork")).toBe("root")
    const rootEvent = { ...event("root"), tools: { subagent_fork: {}, read: {} } }
    const childEvent = { ...event("child"), tools: { subagent_fork: {}, read: {} } }
    const forkEvent = { ...event("clone-fork"), tools: { subagent_fork: {}, read: {} } }
    await prompt.apply(rootEvent)
    await prompt.apply(childEvent)
    await prompt.apply(forkEvent)

    const rootPolicy = rootEvent.system[1] as
      | { readonly text?: string; readonly metadata?: Record<string, unknown> }
      | undefined
    expect(rootPolicy?.text).toBe(SHADOW_CLONE_POLICY)
    expect(rootPolicy?.metadata).toEqual({
      source: SHADOW_CLONE_POLICY_SOURCE,
      revision: SHADOW_CLONE_POLICY_REVISION,
    })
    expect(SHADOW_CLONE_POLICY).toContain("planner, orchestrator, integrator, and verifier of record")
    expect(SHADOW_CLONE_POLICY).toContain("Guard the context window proactively")
    expect(SHADOW_CLONE_POLICY).toContain("verified handoff")
    expect(SHADOW_CLONE_POLICY).toContain("ex-ante context isolation")
    expect(SHADOW_CLONE_POLICY).toContain("subagent_fork")
    expect(SHADOW_CLONE_POLICY).toContain("fresh subagent")
    expect(SHADOW_CLONE_POLICY).toContain("configured subagent depth")
    expect(SHADOW_CLONE_POLICY).toContain("background-result")
    expect(SHADOW_CLONE_POLICY).toContain("single-writer principle")
    expect(SHADOW_CLONE_POLICY).toContain("In the main conversation:")
    expect(SHADOW_CLONE_POLICY).toContain("In a child agent:")
    expect(SHADOW_CLONE_POLICY.length).toBeLessThanOrEqual(6_500)
    expect(SHADOW_CLONE_POLICY).not.toContain("worktree")
    expect(SHADOW_CLONE_POLICY).not.toContain("leaf worker")
    expect(SHADOW_CLONE_POLICY).not.toContain("teammate")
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
