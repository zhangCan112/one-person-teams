// Header lifecycle for one mounted header: attach to the active session and its server, subscribe to changed
// events, fetch the snapshot, retry transient failures, and run one Shadow clone mode toggle at a time.

import type { ShadowCloneSnapshot } from "./codec"

/** How long a snapshot fetch may take before it counts as failed. */
export const SHADOW_CLONE_SNAPSHOT_TIMEOUT_MS = 15_000
/** How long a Shadow clone mode toggle may take before its button frees up again. */
export const SHADOW_CLONE_ACTION_TIMEOUT_MS = 15_000

// Retry delays after a failed snapshot fetch; after the third retry the header stays hidden until reattached.
const RETRY_DELAYS = [1_000, 2_000, 4_000]

export type ShadowCloneModeTarget = {
  readonly subscription: number
  readonly key: string
  readonly serverID: string
  readonly sessionID: string
  readonly directory: string
}

export type ShadowCloneToggleFailure =
  | { readonly kind: "timeout" }
  | { readonly kind: "transport"; readonly detail?: string }
  | { readonly kind: "rejected"; readonly code: string; readonly detail?: string }

export type ShadowCloneModePhase =
  /** Fetching the snapshot; `retries` counts earlier failed tries of this target. */
  | { readonly status: "loading"; readonly attempt: number; readonly retries: number }
  /** Waiting for the retry timer of `attempt`. */
  | { readonly status: "retrying"; readonly attempt: number; readonly retries: number }
  /** The snapshot or a later change: authoritative while subscribed. */
  | { readonly status: "live"; readonly snapshot: ShadowCloneSnapshot }
  /** Every fetch failed; the header hides until the session reattaches. */
  | { readonly status: "failed" }

export type ShadowCloneModeState =
  | { readonly status: "idle"; readonly issued: number }
  | {
      readonly status: "active"
      readonly issued: number
      readonly target: ShadowCloneModeTarget
      readonly phase: ShadowCloneModePhase
      readonly toggle?: { readonly attempt: number; readonly enabled: boolean }
    }
  | { readonly status: "disposed" }

export type ShadowCloneModeEffect =
  | { readonly type: "subscribe"; readonly subscription: number; readonly serverID: string }
  | { readonly type: "unsubscribe"; readonly subscription: number }
  | { readonly type: "fetch"; readonly attempt: number; readonly target: ShadowCloneModeTarget }
  | { readonly type: "schedule-retry"; readonly attempt: number; readonly delay: number }
  | { readonly type: "cancel"; readonly attempt: number }
  | { readonly type: "toggle"; readonly attempt: number; readonly target: ShadowCloneModeTarget; readonly enabled: boolean }
  | { readonly type: "toast-enabled"; readonly enabled: boolean }
  | { readonly type: "toast-error"; readonly failure: ShadowCloneToggleFailure }

export type ShadowCloneModeEvent =
  | {
      readonly type: "target.attached"
      readonly key: string
      readonly serverID: string
      readonly sessionID: string
      readonly directory: string
    }
  | { readonly type: "target.detached" }
  | { readonly type: "changed"; readonly subscription: number; readonly sessionID: string; readonly snapshot: ShadowCloneSnapshot | null }
  | { readonly type: "snapshot.loaded"; readonly attempt: number; readonly snapshot: ShadowCloneSnapshot }
  | { readonly type: "snapshot.failed"; readonly attempt: number }
  | { readonly type: "retry.due"; readonly attempt: number }
  | { readonly type: "toggle.requested"; readonly enabled: boolean }
  | { readonly type: "toggle.succeeded"; readonly attempt: number; readonly snapshot: ShadowCloneSnapshot }
  | { readonly type: "toggle.failed"; readonly attempt: number; readonly failure: ShadowCloneToggleFailure }
  | { readonly type: "disposed" }

export type ShadowCloneModeTransition = { readonly state: ShadowCloneModeState; readonly effects: readonly ShadowCloneModeEffect[] }

type Active = Extract<ShadowCloneModeState, { status: "active" }>

export function createShadowCloneState(): ShadowCloneModeState {
  return { status: "idle", issued: 0 }
}

export function transitionShadowClone(state: ShadowCloneModeState, event: ShadowCloneModeEvent): ShadowCloneModeTransition {
  if (state.status === "disposed") return { state, effects: [] }

  if (event.type === "disposed") return dispose(state)

  if (event.type === "target.attached") return attach(state, event)

  if (event.type === "target.detached") return state.status === "active" ? leave(state) : { state, effects: [] }

  if (state.status !== "active") return { state, effects: [] }

  if (event.type === "snapshot.loaded") {
    const phase = state.phase
    if (phase.status !== "loading" || phase.attempt !== event.attempt) return { state, effects: [] }

    return { state: { ...state, phase: { status: "live", snapshot: event.snapshot } }, effects: [] }
  }

  if (event.type === "snapshot.failed") {
    const phase = state.phase
    if (phase.status !== "loading" || phase.attempt !== event.attempt) return { state, effects: [] }
    const delay = RETRY_DELAYS[phase.retries]
    if (delay === undefined) return { state: { ...state, phase: { status: "failed" } }, effects: [] }

    return {
      state: { ...state, phase: { status: "retrying", attempt: phase.attempt, retries: phase.retries } },
      effects: [{ type: "schedule-retry", attempt: phase.attempt, delay }],
    }
  }

  if (event.type === "retry.due") {
    const phase = state.phase
    if (phase.status !== "retrying" || phase.attempt !== event.attempt) return { state, effects: [] }

    return {
      state: {
        ...state,
        phase: { status: "loading", attempt: phase.attempt, retries: phase.retries + 1 },
      },
      effects: [{ type: "fetch", attempt: phase.attempt, target: state.target }],
    }
  }

  if (event.type === "changed") return changed(state, event.subscription, event.sessionID, event.snapshot)

  if (event.type === "toggle.requested") {
    if (!selectEditable(state) || state.phase.status !== "live") return { state, effects: [] }
    if (state.phase.snapshot.mode.enabled === event.enabled) return { state, effects: [] }

    const attempt = state.issued + 1
    return {
      state: { ...state, issued: attempt, toggle: { attempt, enabled: event.enabled } },
      effects: [{ type: "toggle", attempt, target: state.target, enabled: event.enabled }],
    }
  }

  if (event.type === "toggle.succeeded") {
    const pending = state.toggle
    if (!pending || pending.attempt !== event.attempt) return { state, effects: [] }

    const { toggle: _toggle, ...rest } = state
    const snapshot = snapshotForTarget(event.snapshot, state.target)
    const next: Active =
      state.phase.status === "live" && state.phase.snapshot.rootSessionID === snapshot.rootSessionID
        ? { ...rest, phase: { status: "live", snapshot } }
        : { ...rest, phase: state.phase }

    return { state: next, effects: [{ type: "toast-enabled", enabled: snapshot.mode.enabled }] }
  }

  if (event.type === "toggle.failed") {
    const pending = state.toggle
    if (!pending || pending.attempt !== event.attempt) return { state, effects: [] }

    const { toggle: _toggle, ...rest } = state
    const locked = event.failure.kind === "rejected" && event.failure.code === "SHADOW_CLONE_MODE_LOCKED"
    const next: Active =
      locked && state.phase.status === "live" && !state.phase.snapshot.mode.locked
        ? {
            ...rest,
            phase: {
              status: "live",
              snapshot: {
                ...state.phase.snapshot,
                mode: {
                  ...state.phase.snapshot.mode,
                  locked: true,
                  ...(state.phase.snapshot.mode.lockedAt !== undefined
                    ? { lockedAt: state.phase.snapshot.mode.lockedAt }
                    : {}),
                },
              },
            },
          }
        : rest

    return { state: next, effects: [{ type: "toast-error", failure: event.failure }] }
  }

  return { state, effects: [] }
}

/** The live snapshot for the target session, or undefined while loading, retrying, failed or idle. */
export function selectSnapshot(state: ShadowCloneModeState): ShadowCloneSnapshot | undefined {
  return state.status === "active" && state.phase.status === "live" ? state.phase.snapshot : undefined
}

/** The toggle request in flight, or undefined. */
export function selectTogglePending(state: ShadowCloneModeState): { readonly attempt: number; readonly enabled: boolean } | undefined {
  return state.status === "active" ? state.toggle : undefined
}

/** Why the switch cannot be flipped right now; undefined when it can. */
export function selectToggleBlocked(state: ShadowCloneModeState): "root" | "locked" | "busy" | undefined {
  if (state.status !== "active") return undefined
  const snapshot = state.phase.status === "live" ? state.phase.snapshot : undefined
  if (!snapshot) return undefined
  if (snapshot.sessionID !== snapshot.rootSessionID) return "root"
  if (snapshot.mode.locked) return "locked"
  if (state.toggle) return "busy"
  return undefined
}

/** Whether the switch can be flipped right now. */
export function selectEditable(state: ShadowCloneModeState): boolean {
  return selectToggleBlocked(state) === undefined && selectSnapshot(state) !== undefined
}

function attach(state: ShadowCloneModeState, event: Extract<ShadowCloneModeEvent, { type: "target.attached" }>): ShadowCloneModeTransition {
  if (
    state.status === "active" &&
    state.target.key === event.key &&
    state.target.serverID === event.serverID &&
    state.target.sessionID === event.sessionID &&
    state.target.directory === event.directory
  )
    return { state, effects: [] }

  const left = state.status === "active" ? leave(state) : { state, effects: [] as readonly ShadowCloneModeEffect[] }
  const issued = left.state.status === "idle" ? left.state.issued : 0
  const subscription = issued + 1
  const attempt = subscription + 1
  const target: ShadowCloneModeTarget = {
    subscription,
    key: event.key,
    serverID: event.serverID,
    sessionID: event.sessionID,
    directory: event.directory,
  }

  return {
    state: {
      status: "active",
      issued: attempt,
      target,
      phase: { status: "loading", attempt, retries: 0 },
    },
    effects: [
      ...left.effects,
      { type: "subscribe", subscription, serverID: event.serverID },
      { type: "fetch", attempt, target },
    ],
  }
}

function leave(state: Active): ShadowCloneModeTransition {
  const effects: ShadowCloneModeEffect[] = [{ type: "unsubscribe", subscription: state.target.subscription }]
  if (state.phase.status === "loading" || state.phase.status === "retrying") {
    effects.push({ type: "cancel", attempt: state.phase.attempt })
  }
  if (state.toggle) effects.push({ type: "cancel", attempt: state.toggle.attempt })

  return { state: { status: "idle", issued: state.issued }, effects }
}

function dispose(state: ShadowCloneModeState): ShadowCloneModeTransition {
  const left = state.status === "active" ? leave(state) : { state, effects: [] as readonly ShadowCloneModeEffect[] }
  return { state: { status: "disposed" }, effects: left.effects }
}

function changed(
  state: Active,
  subscription: number,
  eventSessionID: string,
  raw: ShadowCloneSnapshot | null,
): ShadowCloneModeTransition {
  if (state.target.subscription !== subscription || !raw) return { state, effects: [] }
  const current = state.phase.status === "live" ? state.phase.snapshot : undefined
  const matches =
    eventSessionID === state.target.sessionID ||
    raw.sessionID === state.target.sessionID ||
    (current !== undefined && raw.rootSessionID === current.rootSessionID)
  if (!matches) return { state, effects: [] }

  const snapshot = snapshotForTarget(raw, state.target)
  const effects: ShadowCloneModeEffect[] = []
  if (state.phase.status === "loading" || state.phase.status === "retrying") {
    effects.push({ type: "cancel", attempt: state.phase.attempt })
  }
  return { state: { ...state, phase: { status: "live", snapshot } }, effects }
}

function snapshotForTarget(snapshot: ShadowCloneSnapshot, target: ShadowCloneModeTarget): ShadowCloneSnapshot {
  return snapshot.sessionID === target.sessionID ? snapshot : { ...snapshot, sessionID: target.sessionID }
}
