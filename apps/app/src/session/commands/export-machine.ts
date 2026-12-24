import type { ServerConnection } from "@/runtime/server/registry"
import type { SessionExportData, SessionExportFormat } from "./export"

export type SessionExportTarget = {
  readonly server: ServerConnection.Key
  readonly sessionID: string
}

/**
 * Session exports, keyed by server, session and format: /export, the session menus and Home's rows share one export per
 * session and format, which holds it from the first page fetch until the save dialog answers. JSON and Markdown of the
 * same session can run alongside without replacing each other's attempt.
 */
export type SessionExportState =
  | {
      readonly status: "active"
      readonly issued: number
      readonly exporting: Readonly<Record<string, number>>
    }
  | { readonly status: "disposed" }

export type SessionExportEvent =
  | {
      readonly type: "export.requested"
      readonly target: SessionExportTarget
      readonly format: SessionExportFormat
    }
  | {
      readonly type: "export.fetched"
      readonly attempt: number
      readonly target: SessionExportTarget
      readonly format: SessionExportFormat
      readonly data: SessionExportData
    }
  | {
      readonly type: "export.saved"
      readonly attempt: number
      readonly target: SessionExportTarget
      readonly format: SessionExportFormat
      readonly filename: string
      readonly saved: boolean
    }
  | {
      readonly type: "export.failed"
      readonly attempt: number
      readonly target: SessionExportTarget
      readonly format: SessionExportFormat
      readonly message?: string
    }
  | { readonly type: "disposed" }

export type SessionExportEffect =
  | {
      readonly type: "export.fetch"
      readonly attempt: number
      readonly target: SessionExportTarget
      readonly format: SessionExportFormat
    }
  | {
      readonly type: "export.save"
      readonly attempt: number
      readonly target: SessionExportTarget
      readonly format: SessionExportFormat
      readonly data: SessionExportData
    }
  | { readonly type: "export.abort"; readonly attempt: number }
  | { readonly type: "toast.exported"; readonly filename: string }
  | { readonly type: "toast.export-failed"; readonly message?: string }

export type SessionExportTransition = {
  readonly state: SessionExportState
  readonly effects: readonly SessionExportEffect[]
}

const NO_EFFECTS: readonly never[] = Object.freeze([])

export function createSessionExportState(): SessionExportState {
  return { status: "active", issued: 0, exporting: {} }
}

export function transitionSessionExport(state: SessionExportState, event: SessionExportEvent): SessionExportTransition {
  if (state.status === "disposed") return { state, effects: NO_EFFECTS }

  if (event.type === "disposed") {
    return {
      state: { status: "disposed" },
      effects: Object.values(state.exporting).map((attempt) => ({ type: "export.abort", attempt })),
    }
  }

  const key = sessionExportKey(event.target, event.format)

  if (event.type === "export.requested") {
    // Another surface, or a second click, joins the export already running for this session and format.
    if (state.exporting[key] !== undefined) return { state, effects: NO_EFFECTS }
    const attempt = state.issued + 1

    return {
      state: { status: "active", issued: attempt, exporting: { ...state.exporting, [key]: attempt } },
      effects: [{ type: "export.fetch", attempt, target: event.target, format: event.format }],
    }
  }

  if (state.exporting[key] !== event.attempt) return { state, effects: NO_EFFECTS }

  // The save dialog may stay open a long time; the export still holds the session until it answers.
  if (event.type === "export.fetched")
    return {
      state,
      effects: [
        { type: "export.save", attempt: event.attempt, target: event.target, format: event.format, data: event.data },
      ],
    }

  const next: SessionExportState = {
    ...state,
    exporting: Object.fromEntries(Object.entries(state.exporting).filter(([entry]) => entry !== key)),
  }

  if (event.type === "export.failed")
    return { state: next, effects: [{ type: "toast.export-failed", message: event.message }] }

  // A cancelled save dialog is not a failure.
  return { state: next, effects: event.saved ? [{ type: "toast.exported", filename: event.filename }] : NO_EFFECTS }
}

export function selectSessionExporting(state: SessionExportState, target: SessionExportTarget) {
  if (state.status !== "active") return false
  const prefix = `${target.server}\0${target.sessionID}\0`

  return Object.keys(state.exporting).some((key) => key.startsWith(prefix))
}

function sessionExportKey(target: SessionExportTarget, format: SessionExportFormat) {
  return `${target.server}\0${target.sessionID}\0${format}`
}
