import { describe, expect, test } from "bun:test"
import { createShadowCloneStack, FakeSessions, sessionActivity } from "./test-support"
import { ShadowCloneError } from "./types"

async function expectCode(promise: Promise<unknown>, code: string) {
  try {
    await promise
    throw new Error(`expected ${code}`)
  } catch (error) {
    expect(error).toBeInstanceOf(ShadowCloneError)
    expect((error as ShadowCloneError).code).toBe(code)
  }
}

describe("shadow clone mode lock", () => {
  test("can choose before start, then locks after start and refuses writes", async () => {
    const sessions = new FakeSessions()
    sessions.add("root")
    const { gate, store } = createShadowCloneStack(sessions)
    expect(await gate.isEnabled("root")).toBe(false)

    const mode = await gate.setStartMode({
      rootSessionID: "root",
      enabled: true,
      session: sessionActivity(sessions),
    })
    expect(mode.enabled).toBe(true)
    expect(mode.lockedAt).toBeUndefined()

    gate.markStarted("root")
    const locked = await gate.lockIfNeeded("root")
    expect(locked?.enabled).toBe(true)
    expect(locked?.lockedAt).toBeNumber()

    await expectCode(
      gate.setStartMode({ rootSessionID: "root", enabled: false, session: sessionActivity(sessions) }),
      "SHADOW_CLONE_MODE_LOCKED",
    )
    expect((await store.getMode("root"))?.enabled).toBe(true)
  })

  test("a session that starts without a mode record cannot be enabled later", async () => {
    const sessions = new FakeSessions()
    sessions.add("root", { messages: [{ type: "user" }] })
    const { gate, store } = createShadowCloneStack(sessions)
    gate.markStarted("root")
    await expectCode(
      gate.setStartMode({ rootSessionID: "root", enabled: true, session: sessionActivity(sessions) }),
      "SHADOW_CLONE_MODE_LOCKED",
    )
    expect(await store.getMode("root")).toBeUndefined()
  })

  test("detectStarted sees official timestamps and existing copied context", async () => {
    const sessions = new FakeSessions()
    sessions.add("busy", { time: { busy: 123 } })
    sessions.add("forked", { messages: [{ type: "user" }] })
    const { gate } = createShadowCloneStack(sessions)
    expect(await gate.detectStarted("busy", sessionActivity(sessions))).toBe(true)
    expect(await gate.detectStarted("forked", sessionActivity(sessions))).toBe(true)
  })
})
