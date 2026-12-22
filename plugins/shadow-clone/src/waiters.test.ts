import { describe, expect, test } from "bun:test"
import { ShadowCloneForkWaiters } from "./waiters"

describe("shadow clone fork waiters", () => {
  test("resolves when the fork completion event arrives", async () => {
    const waiters = new ShadowCloneForkWaiters()
    const waiting = waiters.wait({
      childSessionID: "fork-1",
      rootSessionID: "root",
      signal: new AbortController().signal,
    })
    expect(waiters.resolve("fork-1", "completed")).toBe(true)
    expect(await waiting).toEqual({ outcome: "completed" })
    expect(waiters.resolve("fork-1", "failed")).toBe(false)

    const interrupted = waiters.wait({
      childSessionID: "fork-r",
      rootSessionID: "root",
      signal: new AbortController().signal,
    })
    expect(waiters.resolve("fork-r", "interrupted", "inactivity")).toBe(true)
    expect(await interrupted).toEqual({ outcome: "interrupted", reason: "inactivity" })
  })

  test("rejects on abort, session deletion, root deletion, and unload", async () => {
    const waiters = new ShadowCloneForkWaiters()

    const controller = new AbortController()
    const aborted = waiters.wait({
      childSessionID: "fork-a",
      rootSessionID: "root-a",
      signal: controller.signal,
    })
    controller.abort()
    await expect(aborted).rejects.toMatchObject({ code: "SHADOW_CLONE_ABORTED" })

    const bySession = waiters.wait({
      childSessionID: "fork-b",
      rootSessionID: "root-b",
      signal: new AbortController().signal,
    })
    waiters.cancelSession("fork-b", "SHADOW_CLONE_SESSION_DELETED", "deleted")
    await expect(bySession).rejects.toMatchObject({ code: "SHADOW_CLONE_SESSION_DELETED" })

    const byRoot = waiters.wait({
      childSessionID: "fork-c",
      rootSessionID: "root-c",
      signal: new AbortController().signal,
    })
    const otherRoot = waiters.wait({
      childSessionID: "fork-d",
      rootSessionID: "root-d",
      signal: new AbortController().signal,
    })
    waiters.cancelRoot("root-c", "SHADOW_CLONE_SESSION_DELETED", "root deleted")
    await expect(byRoot).rejects.toMatchObject({ code: "SHADOW_CLONE_SESSION_DELETED" })
    expect(waiters.resolve("fork-d", "completed")).toBe(true)
    expect(await otherRoot).toEqual({ outcome: "completed" })

    const all = waiters.wait({
      childSessionID: "fork-e",
      rootSessionID: "root-e",
      signal: new AbortController().signal,
    })
    waiters.cancelAll("SHADOW_CLONE_ABORTED", "unloaded")
    await expect(all).rejects.toMatchObject({ code: "SHADOW_CLONE_ABORTED" })
  })

  test("falls back to polling session outcome when the event is missed", async () => {
    const waiters = new ShadowCloneForkWaiters({ pollIntervalMs: 5 })
    let calls = 0
    const waiting = waiters.wait({
      childSessionID: "fork-poll",
      rootSessionID: "root",
      signal: new AbortController().signal,
      poll: async () => {
        calls++
        if (calls === 1) throw new Error("temporary")
        if (calls === 2) return undefined
        return { outcome: "completed" }
      },
    })
    expect(await waiting).toEqual({ outcome: "completed" })
    expect(calls).toBeGreaterThanOrEqual(3)
  })
})
