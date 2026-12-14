import type { CustomPromptPreset, ProactiveCompactionConfig } from "opencode-proactive-compaction/config"

export const PROACTIVE_COMPACTION_TIMEOUT_MS = 15_000

export type ProactiveCompactionFailure = { readonly kind: "failed"; readonly message: string } | { readonly kind: "timeout" }

export type ProactiveCompactionSaveState =
  | { readonly status: "idle" }
  | {
      readonly status: "saving"
      readonly attempt: number
      readonly confirmed: ProactiveCompactionConfig
      readonly active: ProactiveCompactionConfig
      readonly queued: ProactiveCompactionConfig | undefined
      readonly reread: boolean
    }

export type ProactiveCompactionPageState =
  | { readonly status: "loading"; readonly serverKey: string; readonly attempt: number; readonly issued: number }
  | {
      readonly status: "unavailable"
      readonly serverKey: string
      readonly issued: number
      readonly failure: ProactiveCompactionFailure
    }
  | {
      readonly status: "ready"
      readonly serverKey: string
      readonly issued: number
      readonly config: ProactiveCompactionConfig
      readonly save: ProactiveCompactionSaveState
    }

export type ProactiveCompactionPageEvent =
  | { readonly type: "server.synced"; readonly serverKey: string }
  | { readonly type: "retry.requested" }
  | { readonly type: "load.succeeded"; readonly attempt: number; readonly config: ProactiveCompactionConfig }
  | { readonly type: "load.failed"; readonly attempt: number; readonly message: string }
  | { readonly type: "load.timed-out"; readonly attempt: number }
  | { readonly type: "save.requested"; readonly next: ProactiveCompactionConfig }
  | { readonly type: "save.succeeded"; readonly attempt: number; readonly config: ProactiveCompactionConfig }
  | { readonly type: "save.failed"; readonly attempt: number; readonly message: string }
  | { readonly type: "save.timed-out"; readonly attempt: number }

export type ProactiveCompactionPageEffect =
  | { readonly type: "load"; readonly attempt: number; readonly serverKey: string; readonly timeoutMs: number }
  | {
      readonly type: "save"
      readonly attempt: number
      readonly serverKey: string
      readonly config: ProactiveCompactionConfig
      readonly timeoutMs: number
    }
  | { readonly type: "notify.error"; readonly failure: ProactiveCompactionFailure }

export interface ProactiveCompactionTransition {
  readonly state: ProactiveCompactionPageState
  readonly effects: readonly ProactiveCompactionPageEffect[]
}

export function createProactiveCompactionPageState(serverKey: string): ProactiveCompactionPageState {
  return { status: "loading", serverKey, attempt: 1, issued: 1 }
}

export function initialLoadEffect(state: ProactiveCompactionPageState): readonly ProactiveCompactionPageEffect[] {
  if (state.status !== "loading") return []
  return [{ type: "load", attempt: state.attempt, serverKey: state.serverKey, timeoutMs: PROACTIVE_COMPACTION_TIMEOUT_MS }]
}

function sameCustomPresets(a: readonly CustomPromptPreset[], b: readonly CustomPromptPreset[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i]!.id !== b[i]!.id || a[i]!.name !== b[i]!.name || a[i]!.prompt !== b[i]!.prompt) return false
  }
  return true
}

function sameConfig(a: ProactiveCompactionConfig, b: ProactiveCompactionConfig): boolean {
  return (
    a.enabled === b.enabled &&
    a.thresholdMode === b.thresholdMode &&
    a.thresholdPercent === b.thresholdPercent &&
    a.thresholdTokens === b.thresholdTokens &&
    a.cooldownSteps === b.cooldownSteps &&
    a.keepRecentMessages === b.keepRecentMessages &&
    a.reminderPreset === b.reminderPreset &&
    a.reminderPrompt === b.reminderPrompt &&
    sameCustomPresets(a.customReminderPresets, b.customReminderPresets) &&
    a.summaryPreset === b.summaryPreset &&
    a.summaryPrompt === b.summaryPrompt &&
    sameCustomPresets(a.customSummaryPresets, b.customSummaryPresets)
  )
}

export function selectDisplayedConfig(state: ProactiveCompactionPageState): ProactiveCompactionConfig | undefined {
  if (state.status !== "ready") return undefined
  if (state.save.status === "idle") return state.config
  return state.save.queued ?? state.save.active
}

export function selectSaving(state: ProactiveCompactionPageState): boolean {
  return state.status === "ready" && state.save.status === "saving"
}

export function transitionProactiveCompactionPage(
  state: ProactiveCompactionPageState,
  event: ProactiveCompactionPageEvent,
): ProactiveCompactionTransition {
  if (event.type === "server.synced") {
    if (event.serverKey === state.serverKey) return { state, effects: [] }
    const attempt = state.issued + 1
    return {
      state: { status: "loading", serverKey: event.serverKey, attempt, issued: attempt },
      effects: [{ type: "load", attempt, serverKey: event.serverKey, timeoutMs: PROACTIVE_COMPACTION_TIMEOUT_MS }],
    }
  }

  if (event.type === "retry.requested") {
    if (state.status !== "unavailable") return { state, effects: [] }
    const attempt = state.issued + 1
    return {
      state: { status: "loading", serverKey: state.serverKey, attempt, issued: attempt },
      effects: [{ type: "load", attempt, serverKey: state.serverKey, timeoutMs: PROACTIVE_COMPACTION_TIMEOUT_MS }],
    }
  }

  if (event.type === "load.succeeded" || event.type === "load.failed" || event.type === "load.timed-out") {
    if (state.status !== "loading" || state.attempt !== event.attempt) return { state, effects: [] }

    if (event.type === "load.succeeded") {
      return {
        state: {
          status: "ready",
          serverKey: state.serverKey,
          issued: state.issued,
          config: event.config,
          save: { status: "idle" },
        },
        effects: [],
      }
    }

    const failure: ProactiveCompactionFailure =
      event.type === "load.timed-out" ? { kind: "timeout" } : { kind: "failed", message: event.message }

    return {
      state: { status: "unavailable", serverKey: state.serverKey, issued: state.issued, failure },
      effects: [],
    }
  }

  if (event.type === "save.requested") {
    if (state.status !== "ready") return { state, effects: [] }
    const currentDisplayed = selectDisplayedConfig(state)!
    if (sameConfig(event.next, currentDisplayed)) return { state, effects: [] }

    if (state.save.status === "saving") {
      return {
        state: {
          ...state,
          save: {
            ...state.save,
            queued: sameConfig(event.next, state.save.active) ? undefined : event.next,
          },
        },
        effects: [],
      }
    }

    const attempt = state.issued + 1
    return {
      state: {
        ...state,
        issued: attempt,
        save: {
          status: "saving",
          attempt,
          confirmed: state.config,
          active: event.next,
          queued: undefined,
          reread: false,
        },
      },
      effects: [
        { type: "save", attempt, serverKey: state.serverKey, config: event.next, timeoutMs: PROACTIVE_COMPACTION_TIMEOUT_MS },
      ],
    }
  }

  if (state.status !== "ready" || state.save.status !== "saving" || state.save.attempt !== event.attempt) {
    return { state, effects: [] }
  }

  if (event.type === "save.succeeded") {
    const queued = state.save.queued
    if (queued && !sameConfig(queued, event.config)) {
      const attempt = state.issued + 1
      return {
        state: {
          ...state,
          issued: attempt,
          config: event.config,
          save: {
            status: "saving",
            attempt,
            confirmed: event.config,
            active: queued,
            queued: undefined,
            reread: state.save.reread,
          },
        },
        effects: [
          { type: "save", attempt, serverKey: state.serverKey, config: queued, timeoutMs: PROACTIVE_COMPACTION_TIMEOUT_MS },
        ],
      }
    }

    if (state.save.reread) {
      const attempt = state.issued + 1
      return {
        state: { status: "loading", serverKey: state.serverKey, attempt, issued: attempt },
        effects: [{ type: "load", attempt, serverKey: state.serverKey, timeoutMs: PROACTIVE_COMPACTION_TIMEOUT_MS }],
      }
    }

    return {
      state: { ...state, config: event.config, save: { status: "idle" } },
      effects: [],
    }
  }

  const failure: ProactiveCompactionFailure =
    event.type === "save.timed-out" ? { kind: "timeout" } : { kind: "failed", message: event.message }
  const reread = state.save.reread || failure.kind === "timeout"
  const queued = state.save.queued

  if (queued && !sameConfig(queued, state.save.confirmed)) {
    const attempt = state.issued + 1
    return {
      state: {
        ...state,
        issued: attempt,
        save: {
          status: "saving",
          attempt,
          confirmed: state.save.confirmed,
          active: queued,
          queued: undefined,
          reread,
        },
      },
      effects: [
        { type: "save", attempt, serverKey: state.serverKey, config: queued, timeoutMs: PROACTIVE_COMPACTION_TIMEOUT_MS },
      ],
    }
  }

  if (reread) {
    const attempt = state.issued + 1
    return {
      state: { status: "loading", serverKey: state.serverKey, attempt, issued: attempt },
      effects: [
        { type: "notify.error", failure },
        { type: "load", attempt, serverKey: state.serverKey, timeoutMs: PROACTIVE_COMPACTION_TIMEOUT_MS },
      ],
    }
  }

  return {
    state: { ...state, config: state.save.confirmed, save: { status: "idle" } },
    effects: [{ type: "notify.error", failure }],
  }
}
