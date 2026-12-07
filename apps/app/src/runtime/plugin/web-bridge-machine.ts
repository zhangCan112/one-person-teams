/**
 * Serializes the bridge's refreshes: one reads the server at a time, and a request that comes while one runs waits
 * behind it as a single later refresh, so an older list never lands after a newer one.
 */
export type WebBridgeState =
  | { readonly status: "idle" }
  | { readonly status: "refreshing"; readonly queued: boolean }
  | { readonly status: "disposed" }

export type WebBridgeEvent = { readonly type: "requested" } | { readonly type: "settled" } | { readonly type: "disposed" }

export type WebBridgeEffect = { readonly type: "refresh" }

export type WebBridgeTransition = {
  readonly state: WebBridgeState
  readonly effects: readonly WebBridgeEffect[]
}

const IDLE: WebBridgeState = { status: "idle" }
const DISPOSED: WebBridgeState = { status: "disposed" }
const REFRESH: WebBridgeEffect = { type: "refresh" }

export const createWebBridgeState = (): WebBridgeState => IDLE

const NOTHING: WebBridgeTransition = { state: IDLE, effects: [] }

export function transitionWebBridge(state: WebBridgeState, event: WebBridgeEvent): WebBridgeTransition {
  if (state.status === "disposed") return { state, effects: [] }

  if (event.type === "disposed") return { state: DISPOSED, effects: [] }

  if (event.type === "requested") {
    if (state.status === "refreshing") return state.queued ? { state, effects: [] } : { state: { ...state, queued: true }, effects: [] }

    return { state: { status: "refreshing", queued: false }, effects: [REFRESH] }
  }

  // settled
  if (state.status !== "refreshing") return { state, effects: [] }

  return state.queued ? { state: { status: "refreshing", queued: false }, effects: [REFRESH] } : NOTHING
}
