import { describe, expect, test } from "bun:test"
import type { ShadowCloneSnapshot } from "./codec"
import {
  createShadowCloneState,
  selectEditable,
  selectSnapshot,
  selectToggleBlocked,
  selectTogglePending,
  transitionShadowClone,
  type ShadowCloneModeEvent,
  type ShadowCloneModeState,
  type ShadowCloneModeTransition,
} from "./machine"

const target = {
  key: "server\nroot",
  serverID: "server",
  sessionID: "root",
  directory: "/repo",
} as const

function snapshot(input: { sessionID?: string; rootSessionID?: string; enabled?: boolean; locked?: boolean } = {}): ShadowCloneSnapshot {
  return {
    sessionID: input.sessionID ?? "root",
    rootSessionID: input.rootSessionID ?? "root",
    mode: { enabled: input.enabled ?? false, locked: input.locked ?? false },
    tasks: [],
    members: [],
    activity: [],
    worktrees: [],
    policyRevision: 1,
    changedAt: 1,
  }
}

function attach(): ShadowCloneModeTransition {
  return transitionShadowClone(createShadowCloneState(), { type: "target.attached", ...target })
}

function live(input?: Parameters<typeof snapshot>[0]): { state: ShadowCloneModeState; effects: readonly unknown[] } {
  const attached = attach()
  const loaded = transitionShadowClone(attached.state, {
    type: "snapshot.loaded",
    attempt: 2,
    snapshot: snapshot(input),
  })
  return loaded
}

function dispatch(state: ShadowCloneModeState, event: ShadowCloneModeEvent): ShadowCloneModeTransition {
  return transitionShadowClone(state, event)
}

describe("shadow clone mode header machine", () => {
  test("attaching subscribes and fetches; loads the snapshot; detaching cancels everything", () => {
    const attached = attach()
    expect(attached.state).toMatchObject({ status: "active", issued: 2, target: { subscription: 1 } })
    expect(attached.effects).toEqual([
      { type: "subscribe", subscription: 1, serverID: "server" },
      { type: "fetch", attempt: 2, target: { subscription: 1, ...target } },
    ])
    expect(selectSnapshot(attached.state)).toBeUndefined()
    expect(selectEditable(attached.state)).toBe(false)

    const loaded = transitionShadowClone(attached.state, { type: "snapshot.loaded", attempt: 2, snapshot: snapshot({ enabled: true }) })
    expect(selectSnapshot(loaded.state)?.mode).toEqual({ enabled: true, locked: false })
    expect(selectEditable(loaded.state)).toBe(true)
    expect(loaded.effects).toEqual([])

    const left = transitionShadowClone(loaded.state, { type: "target.detached" })
    expect(left.state).toEqual({ status: "idle", issued: 2 })
    expect(left.effects).toEqual([{ type: "unsubscribe", subscription: 1 }])
  })

  test("failed snapshots retry three times and then hide, ignoring stale attempts", () => {
    let state = attach().state
    for (const delay of [1_000, 2_000, 4_000]) {
      const failed = dispatch(state, { type: "snapshot.failed", attempt: 2 })
      expect(failed.effects).toEqual([{ type: "schedule-retry", attempt: 2, delay }])
      expect(failed.state).toMatchObject({ status: "active", phase: { status: "retrying" } })
      // A timer from another attempt never advances the retry.
      expect(dispatch(failed.state, { type: "retry.due", attempt: 99 })).toEqual({ state: failed.state, effects: [] })
      state = dispatch(failed.state, { type: "retry.due", attempt: 2 }).state
    }
    const final = dispatch(state, { type: "snapshot.failed", attempt: 2 })
    expect(final.state).toMatchObject({ phase: { status: "failed" } })
    expect(final.effects).toEqual([])
    expect(selectSnapshot(final.state)).toBeUndefined()

    // Late results for an old attempt are ignored.
    expect(
      dispatch(final.state, { type: "snapshot.loaded", attempt: 2, snapshot: snapshot() }),
    ).toEqual({ state: final.state, effects: [] })
  })

  test("a changed event while loading cancels the fetch and updates only the matching session/root", () => {
    const attached = attach()
    const other = dispatch(attached.state, {
      type: "changed",
      subscription: 1,
      sessionID: "other",
      snapshot: snapshot({ sessionID: "other", rootSessionID: "other" }),
    })
    expect(other).toEqual({ state: attached.state, effects: [] })

    const applied = dispatch(attached.state, {
      type: "changed",
      subscription: 1,
      sessionID: "root",
      snapshot: snapshot({ enabled: true }),
    })
    expect(selectSnapshot(applied.state)?.mode.enabled).toBe(true)
    expect(applied.effects).toEqual([{ type: "cancel", attempt: 2 }])

    // A child session keeps its own sessionID when its root's changed event arrives.
    const childAttached = dispatch(createShadowCloneState(), {
      type: "target.attached",
      key: "server\nchild",
      serverID: "server",
      sessionID: "child",
      directory: "/repo",
    })
    const child = dispatch(childAttached.state, {
      type: "snapshot.loaded",
      attempt: 2,
      snapshot: snapshot({ sessionID: "child", rootSessionID: "root" }),
    }).state
    const changed = dispatch(child, {
      type: "changed",
      subscription: 1,
      sessionID: "root",
      snapshot: snapshot({ enabled: true, locked: true }),
    })
    expect(selectSnapshot(changed.state)).toMatchObject({
      sessionID: "child",
      rootSessionID: "root",
      mode: { enabled: true, locked: true },
    })
    expect(selectToggleBlocked(changed.state)).toBe("root")
  })

  test("toggle runs once, updates from its answer, and surfaces locked refusal", () => {
    const state = live({ enabled: false }).state
    const requested = dispatch(state, { type: "toggle.requested", enabled: true })
    expect(requested.state).toMatchObject({ issued: 3, toggle: { attempt: 3, enabled: true } })
    expect(requested.effects).toEqual([
      { type: "toggle", attempt: 3, target: { subscription: 1, ...target }, enabled: true },
    ])
    expect(selectTogglePending(requested.state)).toEqual({ attempt: 3, enabled: true })
    expect(selectToggleBlocked(requested.state)).toBe("busy")
    expect(dispatch(requested.state, { type: "toggle.requested", enabled: false })).toEqual({
      state: requested.state,
      effects: [],
    })

    const succeeded = dispatch(requested.state, {
      type: "toggle.succeeded",
      attempt: 3,
      snapshot: snapshot({ enabled: true }),
    })
    expect(selectSnapshot(succeeded.state)?.mode.enabled).toBe(true)
    expect(selectEditable(succeeded.state)).toBe(true)
    expect(succeeded.effects).toEqual([{ type: "toast-enabled", enabled: true }])

    const refused = dispatch(requested.state, {
      type: "toggle.failed",
      attempt: 3,
      failure: { kind: "rejected", code: "SHADOW_CLONE_MODE_LOCKED", detail: "locked" },
    })
    expect(selectTogglePending(refused.state)).toBeUndefined()
    expect(selectSnapshot(refused.state)?.mode.locked).toBe(true)
    expect(selectEditable(refused.state)).toBe(false)
    expect(refused.effects).toEqual([
      { type: "toast-error", failure: { kind: "rejected", code: "SHADOW_CLONE_MODE_LOCKED", detail: "locked" } },
    ])
  })

  test("locked sessions ignore toggle requests and dispose cancels the target and toggle", () => {
    const locked = live({ enabled: true, locked: true }).state
    expect(selectBlockReason(locked)).toBe("locked")
    expect(dispatch(locked, { type: "toggle.requested", enabled: false })).toEqual({ state: locked, effects: [] })

    const requested = dispatch(live().state, { type: "toggle.requested", enabled: true }).state
    const disposed = dispatch(requested, { type: "disposed" })
    expect(disposed.state).toEqual({ status: "disposed" })
    expect(disposed.effects).toEqual([
      { type: "unsubscribe", subscription: 1 },
      { type: "cancel", attempt: 3 },
    ])
  })
})

function selectBlockReason(state: ShadowCloneModeState) {
  return selectToggleBlocked(state)
}
