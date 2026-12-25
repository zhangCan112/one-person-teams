import { expect, test } from "bun:test"
import { ServerConnection } from "@/runtime/server/registry"
import { notifySessionsDeleted, onSessionsDeleted } from "./session-cleanup"

test("session cleanup listeners are isolated and unsubscribing stops delivery", () => {
  const seen: string[] = []
  const errors: unknown[][] = []
  const original = console.error
  console.error = (...args: unknown[]) => {
    errors.push(args)
  }

  const offBad = onSessionsDeleted(() => {
    throw new Error("listener boom")
  })
  const offGood = onSessionsDeleted((detail) => {
    seen.push(detail.sessions[0]?.sessionID ?? "")
  })

  try {
    const detail = {
      server: ServerConnection.Key.make("local"),
      sessions: [{ sessionID: "ses_1", directory: "/repo" }],
    }

    notifySessionsDeleted(detail)
    expect(seen).toEqual(["ses_1"])
    expect(errors).toHaveLength(1)

    offGood()
    offBad()
    notifySessionsDeleted(detail)
    expect(seen).toEqual(["ses_1"])
    expect(errors).toHaveLength(1)
  } finally {
    offBad()
    offGood()
    console.error = original
  }
})
