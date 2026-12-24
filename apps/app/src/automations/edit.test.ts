import { expect, test } from "bun:test"
import type { AutomationInfo } from "@opencode/client/promise"
import { draftChanged, draftProblems, editable, initialDraft, updateInput, wallClock, type EditDraft } from "./edit"

const automation = (overrides: Partial<AutomationInfo> = {}) =>
  ({
    id: "aut_1",
    name: "Morning review",
    projectID: "prj_1",
    sessionID: "ses_1",
    directory: "/repo",
    trigger: { type: "at", at: "2026-12-10T18:00", tz: "Europe/Berlin" },
    tz: "Europe/Berlin",
    action: { type: "prompt", prompt: "Summarize open pull requests", to: { session: "ses_2" } },
    status: "active",
    runCount: 3,
    nextDueAt: Date.parse("2026-12-10T17:00:00Z"),
    time: { created: 0, updated: 0 },
    ...overrides,
  }) as AutomationInfo

const editableRow = (overrides: Partial<AutomationInfo> = {}) => {
  const row = automation(overrides)

  if (!editable(row)) throw new Error("fixture is not editable")

  return row
}

const draft = (overrides: Partial<EditDraft> = {}): EditDraft => ({
  kind: "every",
  at: "2026-12-10T18:00",
  every: "2 hours",
  cron: "0 9 * * 1-5",
  text: "Summarize open pull requests",
  ...overrides,
})

// 17:00 UTC is 18:00 in Berlin, the automation's zone.
const NOW = Date.parse("2026-12-10T17:00:00Z")

test("shows a written wall clock as written and an instant in the automation's zone", () => {
  expect(initialDraft(editableRow(), 0).at).toBe("2026-12-10T18:00")

  const instant = editableRow({
    trigger: { type: "at", at: "2026-12-10T17:00:00Z", tz: "Asia/Shanghai" },
    tz: "Asia/Shanghai",
    nextDueAt: Date.parse("2026-12-10T17:00:00Z"),
  })

  expect(initialDraft(instant, 0).at).toBe("2026-12-11T01:00")
  expect(wallClock(Date.parse("2026-12-10T23:30:00Z"), "UTC")).toBe("2026-12-10T23:30")
})

test("requires a deadline after now, in the automation's zone", () => {
  const row = editableRow()

  expect(draftProblems(draft({ kind: "at", at: "2026-12-10T18:01" }), row, NOW).schedule).toBeUndefined()
  expect(draftProblems(draft({ kind: "at", at: "2026-12-10T18:00" }), row, NOW).schedule).toBe("at")
  expect(draftProblems(draft({ kind: "at", at: "" }), row, NOW).schedule).toBe("at")
})

test("requires a duration and a cron the server accepts", () => {
  const row = editableRow()

  expect(draftProblems(draft(), row, NOW)).toEqual({})
  expect(draftProblems(draft({ every: "30 seconds" }), row, NOW).schedule).toBe("every")
  expect(draftProblems(draft({ every: "soon" }), row, NOW).schedule).toBe("every")
  expect(draftProblems(draft({ kind: "cron", cron: "*/5 * * * *" }), row, NOW).schedule).toBeUndefined()
  expect(draftProblems(draft({ kind: "cron", cron: "* * * * * *" }), row, NOW).schedule).toBe("cron")
  expect(draftProblems(draft({ kind: "cron", cron: "0 9 * *" }), row, NOW).schedule).toBe("cron")
  expect(draftProblems(draft({ text: "  " }), row, NOW).text).toBe("text")
})

test("sends only changed fields so the server keeps expires, timeout, state, and the rest of the row", () => {
  const row = editableRow({
    trigger: { type: "cron", cron: "0 9 * * 1-5", tz: "Europe/Berlin" },
    expires: Date.parse("2026-12-11T17:00:00Z"),
    timeout: "10 minutes",
    state: { cursor: 2 },
  })
  const initial = initialDraft(row, NOW)

  expect(updateInput({ ...initial, text: "Review the build" }, initial, row, NOW)).toEqual({
    automationID: "aut_1",
    action: { type: "prompt", prompt: "Review the build", to: { session: "ses_2" } },
  })

  expect(updateInput({ ...initial, cron: " 0 8 * * 1-5 " }, initial, row, NOW)).toEqual({
    automationID: "aut_1",
    trigger: { type: "cron", cron: "0 8 * * 1-5", tz: "Europe/Berlin" },
  })

  expect(
    updateInput({ ...initial, kind: "every", every: "2 hours", text: "Review the build" }, initial, row, NOW),
  ).toEqual({
    automationID: "aut_1",
    trigger: { type: "every", every: "2 hours", tz: "Europe/Berlin" },
    action: { type: "prompt", prompt: "Review the build", to: { session: "ses_2" } },
  })
})

test("removes a passed expiry only when the schedule changes, and keeps it otherwise", () => {
  const row = editableRow({
    trigger: { type: "cron", cron: "0 9 * * 1-5", tz: "Europe/Berlin" },
    expires: Date.parse("2026-01-01T00:00:00Z"),
  })
  const initial = initialDraft(row, NOW)

  expect(updateInput({ ...initial, text: "Review the build" }, initial, row, NOW)).toEqual({
    automationID: "aut_1",
    action: { type: "prompt", prompt: "Review the build", to: { session: "ses_2" } },
  })

  expect(updateInput({ ...initial, cron: "0 8 * * 1-5" }, initial, row, NOW)).toEqual({
    automationID: "aut_1",
    trigger: { type: "cron", cron: "0 8 * * 1-5", tz: "Europe/Berlin" },
    expires: false,
  })
})

test("counts only the active schedule field and the prompt as changes", () => {
  const initial = draft({ kind: "at", at: "2026-12-10T18:00", every: "2 hours" })

  expect(draftChanged(initial, initial)).toBe(false)
  expect(draftChanged({ ...initial, every: "3 hours" }, initial)).toBe(false)
  expect(draftChanged({ ...initial, at: "2026-12-10T19:00" }, initial)).toBe(true)
  expect(draftChanged({ ...initial, kind: "every" }, initial)).toBe(true)
  expect(draftChanged({ ...initial, text: "Review the build" }, initial)).toBe(true)
})
