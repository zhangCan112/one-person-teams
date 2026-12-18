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
    const rootEvent = event("root")
    const childEvent = event("child")
    const forkEvent = event("clone-fork")
    await prompt.apply(rootEvent)
    await prompt.apply(childEvent)
    await prompt.apply(forkEvent)

    const rootPolicy = rootEvent.system[1]
    expect(rootPolicy?.text).toBe(SHADOW_CLONE_POLICY)
    expect(SHADOW_CLONE_POLICY).toContain("Shadow clone mode")
    expect(SHADOW_CLONE_POLICY).toContain("context-fork")
    expect(SHADOW_CLONE_POLICY).toContain("subagent_fork")
    expect(SHADOW_CLONE_POLICY).toContain("fresh subagent")
    expect(SHADOW_CLONE_POLICY).not.toContain("task board")
    expect(childEvent.system).toEqual(rootEvent.system)
    expect(forkEvent.system).toEqual(rootEvent.system)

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

  test("disabled session injects no policy", async () => {
    const sessions = new FakeSessions()
    sessions.add("root")
    const { members, gate } = createShadowCloneStack(sessions)
    const prompt = new ShadowClonePrompt(members, gate)
    const off = event("root")
    await prompt.apply(off)
    expect(off.system).toEqual([{ type: "text", text: "base prompt" }])
  })

  test("first request locks the mode record", async () => {
    const { prompt, store } = await setup()
    expect((await store.getMode("root"))?.lockedAt).toBeUndefined()
    await prompt.apply(event("root"))
    expect((await store.getMode("root"))?.lockedAt).toBeNumber()
  })
})
