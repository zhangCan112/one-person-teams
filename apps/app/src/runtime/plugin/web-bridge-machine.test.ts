import { expect, test } from "bun:test"
import { createWebBridgeState, transitionWebBridge, type WebBridgeEffect, type WebBridgeState } from "./web-bridge-machine"

const idle: WebBridgeState = { status: "idle" }
const refreshing: WebBridgeState = { status: "refreshing", queued: false }
const queued: WebBridgeState = { status: "refreshing", queued: true }
const refresh: readonly WebBridgeEffect[] = [{ type: "refresh" }]

/** A request that arrives while a refresh runs waits behind it and runs once, however many arrived. */
test("a request during a refresh runs once after it", () => {
  expect(createWebBridgeState()).toEqual(idle)

  const started = transitionWebBridge(idle, { type: "requested" })

  expect(started.state).toEqual(refreshing)
  expect(started.effects).toEqual(refresh)

  const first = transitionWebBridge(refreshing, { type: "requested" })

  expect(first.state).toEqual(queued)
  expect(first.effects).toEqual([])

  const again = transitionWebBridge(queued, { type: "requested" })

  expect(again.state).toBe(queued)
  expect(again.effects).toEqual([])

  const settled = transitionWebBridge(queued, { type: "settled" })

  expect(settled.state).toEqual(refreshing)
  expect(settled.effects).toEqual(refresh)

  const done = transitionWebBridge(refreshing, { type: "settled" })

  expect(done.state).toEqual(idle)
  expect(done.effects).toEqual([])
})

test("a settle without a refresh, and anything after dispose, changes nothing", () => {
  const settled = transitionWebBridge(idle, { type: "settled" })

  expect(settled.state).toBe(idle)
  expect(settled.effects).toEqual([])

  const disposed: WebBridgeState = { status: "disposed" }

  for (const event of [{ type: "requested" } as const, { type: "settled" } as const, { type: "disposed" } as const]) {
    const next = transitionWebBridge(disposed, event)

    expect(next.state).toBe(disposed)
    expect(next.effects).toEqual([])
  }
})
