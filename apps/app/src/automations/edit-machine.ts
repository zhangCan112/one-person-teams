import { draftChanged, type EditDraft } from "./edit"

/** A save that never answers must give the dialog back, so the user can try again. */
export const EDIT_SAVE_TIMEOUT = 30_000

export type EditSaveState =
  | { status: "editing"; draft: EditDraft; attempt: number }
  | { status: "saving"; draft: EditDraft; attempt: number }
  | { status: "closed"; draft: EditDraft }

export type EditSaveEvent =
  | { type: "draft.changed"; draft: EditDraft }
  | { type: "submitted" }
  | { type: "save.succeeded"; attempt: number }
  | { type: "save.failed"; attempt: number; error: unknown }
  | { type: "save.timed-out"; attempt: number }
  | { type: "disposed" }

export type EditSaveEffect =
  | { type: "save"; attempt: number; draft: EditDraft }
  | { type: "timer.clear"; attempt: number }
  | { type: "close" }
  | { type: "failed"; error: unknown }

/**
 * The edit dialog has two live phases: the user types, then one save is in flight. Closing it moves to `closed`, which
 * ignores the answer to a save it can no longer show. A result that names an older attempt is stale (the save timed
 * out, the user changed the draft and saved again) and must not close the dialog.
 */
export function transitionEditSave(
  state: EditSaveState,
  event: EditSaveEvent,
): { state: EditSaveState; effects: EditSaveEffect[] } {
  if (event.type === "disposed") return { state: { status: "closed", draft: state.draft }, effects: [] }

  // A closed dialog ignores the answer to a save it can no longer show; the model still refreshes the list.
  if (state.status === "closed") return { state, effects: [] }

  switch (event.type) {
    case "draft.changed": {
      if (state.status !== "editing" || !draftChanged(state.draft, event.draft)) return { state, effects: [] }

      return { state: { ...state, draft: event.draft }, effects: [] }
    }

    case "submitted": {
      if (state.status !== "editing") return { state, effects: [] }

      const attempt = state.attempt + 1

      return {
        state: { status: "saving", draft: state.draft, attempt },
        effects: [{ type: "save", attempt, draft: state.draft }],
      }
    }

    case "save.succeeded": {
      if (state.status !== "saving" || state.attempt !== event.attempt) return { state, effects: [] }

      return { state, effects: [{ type: "timer.clear", attempt: event.attempt }, { type: "close" }] }
    }

    case "save.failed": {
      if (state.status !== "saving" || state.attempt !== event.attempt) return { state, effects: [] }

      return {
        state: { status: "editing", draft: state.draft, attempt: state.attempt },
        effects: [
          { type: "timer.clear", attempt: event.attempt },
          { type: "failed", error: event.error },
        ],
      }
    }

    case "save.timed-out": {
      if (state.status !== "saving" || state.attempt !== event.attempt) return { state, effects: [] }

      return {
        state: { status: "editing", draft: state.draft, attempt: state.attempt },
        effects: [{ type: "failed", error: undefined }],
      }
    }
  }
}
