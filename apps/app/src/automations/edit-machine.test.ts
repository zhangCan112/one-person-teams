import { expect, test } from "bun:test"
import type { EditDraft } from "./edit"
import { transitionEditSave, type EditSaveState } from "./edit-machine"

const draft = (): EditDraft => ({
  kind: "every",
  at: "2026-12-10T18:00",
  every: "2 hours",
  cron: "0 9 * * 1-5",
  text: "Summarize open pull requests",
})

test("a successful save clears its timer and closes the dialog", () => {
  const saving: EditSaveState = { status: "saving", draft: draft(), attempt: 2 }
  const saved = transitionEditSave(saving, { type: "save.succeeded", attempt: 2 })

  expect(saved.state).toBe(saving)
  expect(saved.effects).toEqual([
    { type: "timer.clear", attempt: 2 },
    { type: "close" },
  ])
})

test("a failed save returns to editing with the draft intact", () => {
  const saved = transitionEditSave({ status: "editing", draft: draft(), attempt: 0 }, { type: "submitted" })

  expect(saved.state).toEqual({ status: "saving", draft: draft(), attempt: 1 })
  expect(saved.effects).toEqual([{ type: "save", attempt: 1, draft: draft() }])

  const failed = transitionEditSave(saved.state, { type: "save.failed", attempt: 1, error: new Error("no") })

  expect(failed.state).toEqual({ status: "editing", draft: draft(), attempt: 1 })
  expect(failed.effects.map((effect) => effect.type)).toEqual(["timer.clear", "failed"])
})

test("a save that times out gives the dialog back", () => {
  const saving: EditSaveState = { status: "saving", draft: draft(), attempt: 4 }
  const timedOut = transitionEditSave(saving, { type: "save.timed-out", attempt: 4 })

  expect(timedOut.state).toEqual({ status: "editing", draft: draft(), attempt: 4 })
  expect(timedOut.effects).toEqual([{ type: "failed", error: undefined }])
})

test("ignores a result for an attempt that is no longer current", () => {
  const saving: EditSaveState = { status: "saving", draft: draft(), attempt: 4 }
  const editing: EditSaveState = { status: "editing", draft: draft(), attempt: 4 }

  // The request that timed out answered after the user went back to editing.
  expect(transitionEditSave(editing, { type: "save.succeeded", attempt: 4 }).effects).toEqual([])
  expect(transitionEditSave(editing, { type: "save.failed", attempt: 4, error: "no" }).effects).toEqual([])
  expect(transitionEditSave(saving, { type: "save.succeeded", attempt: 3 }).effects).toEqual([])
  expect(transitionEditSave(saving, { type: "save.timed-out", attempt: 3 }).effects).toEqual([])
  expect(transitionEditSave(saving, { type: "submitted" }).effects).toEqual([])
})

test("keeps the draft while saving and ignores changes until the save ends", () => {
  const saving: EditSaveState = { status: "saving", draft: draft(), attempt: 2 }
  const changed = transitionEditSave(saving, { type: "draft.changed", draft: { ...draft(), text: "Review the build" } })

  expect(changed.state).toBe(saving)
  expect(changed.effects).toEqual([])
})

test("a closed dialog ignores the answer to its last save", () => {
  const disposed = transitionEditSave({ status: "saving", draft: draft(), attempt: 2 }, { type: "disposed" })

  expect(disposed.state).toEqual({ status: "closed", draft: draft() })
  expect(disposed.effects).toEqual([])
  expect(transitionEditSave(disposed.state, { type: "save.succeeded", attempt: 2 }).effects).toEqual([])
  expect(transitionEditSave(disposed.state, { type: "save.failed", attempt: 2, error: "no" }).effects).toEqual([])
  expect(transitionEditSave(disposed.state, { type: "submitted" }).effects).toEqual([])
  expect(transitionEditSave(disposed.state, { type: "disposed" }).state).toEqual({ status: "closed", draft: draft() })
})
