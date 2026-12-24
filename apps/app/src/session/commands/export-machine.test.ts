import { expect, test } from "bun:test"
import type { SessionInfo } from "@opencode/client/promise"
import { ServerConnection } from "@/runtime/server/registry"
import type { SessionExportFormat } from "./export"
import {
  createSessionExportState,
  selectSessionExporting,
  transitionSessionExport,
  type SessionExportEvent,
  type SessionExportState,
  type SessionExportTransition,
} from "./export-machine"

/* oxlint-disable anti-slop/require-safety-comment-for-type-assertion -- the machine passes export data through untouched */
const exported = { info: { id: "ses_1" } as SessionInfo, messages: [] }

const server = ServerConnection.Key.make("srv_1")

const target = { server, sessionID: "ses_1" }

const requested = (format: SessionExportFormat = "json", from = target): SessionExportEvent => ({
  type: "export.requested",
  target: from,
  format,
})

function replay(events: SessionExportEvent[], from: SessionExportState = createSessionExportState()) {
  return events.reduce<SessionExportTransition[]>((steps, event) => {
    steps.push(transitionSessionExport(steps.at(-1)?.state ?? from, event))

    return steps
  }, [])
}

test("Export from the header menu while /export runs, or a second click on a Home row, fetches and saves once", () => {
  const [first, repeat, fetched, again, saved] = replay([
    requested(),
    requested("json", { ...target }),
    { type: "export.fetched", attempt: 1, target, format: "json", data: exported },
    requested(),
    { type: "export.saved", attempt: 1, target, format: "json", filename: "ses_1.json", saved: true },
  ])

  expect(first?.effects).toEqual([{ type: "export.fetch", attempt: 1, target, format: "json" }])
  expect(repeat?.state).toBe(first!.state)
  expect(repeat?.effects).toEqual([])
  // The save dialog may stay open a long time; the export still holds the session until it answers.
  expect(fetched?.state).toBe(first!.state)
  expect(fetched?.effects).toEqual([
    { type: "export.save", attempt: 1, target, format: "json", data: exported },
  ])
  expect(selectSessionExporting(fetched!.state, target)).toBe(true)
  expect(again?.effects).toEqual([])
  expect(saved?.effects).toEqual([{ type: "toast.exported", filename: "ses_1.json" }])
  expect(selectSessionExporting(saved!.state, target)).toBe(false)
})

test("JSON and Markdown of the same session export alongside, and each result settles only its own", () => {
  const [first, second, fetchedJson, fetchedMarkdown, savedJson, savedMarkdown] = replay([
    requested("json"),
    requested("markdown"),
    { type: "export.fetched", attempt: 1, target, format: "json", data: exported },
    { type: "export.fetched", attempt: 2, target, format: "markdown", data: exported },
    { type: "export.saved", attempt: 1, target, format: "json", filename: "ses_1.json", saved: true },
    { type: "export.saved", attempt: 2, target, format: "markdown", filename: "ses_1.md", saved: true },
  ])

  expect(first?.effects).toEqual([{ type: "export.fetch", attempt: 1, target, format: "json" }])
  expect(second?.effects).toEqual([{ type: "export.fetch", attempt: 2, target, format: "markdown" }])
  expect(second?.state).not.toBe(first!.state)
  // Starting Markdown did not replace the JSON attempt.
  expect(fetchedJson?.effects).toEqual([
    { type: "export.save", attempt: 1, target, format: "json", data: exported },
  ])
  expect(fetchedMarkdown?.effects).toEqual([
    { type: "export.save", attempt: 2, target, format: "markdown", data: exported },
  ])
  expect(savedJson?.effects).toEqual([{ type: "toast.exported", filename: "ses_1.json" }])
  expect(savedMarkdown?.effects).toEqual([{ type: "toast.exported", filename: "ses_1.md" }])
  expect(selectSessionExporting(savedJson!.state, target)).toBe(true)
  expect(selectSessionExporting(savedMarkdown!.state, target)).toBe(false)
})

test("a mismatched format result is stale and leaves the active attempt alone", () => {
  const [loading, wrongFormat] = replay([
    requested("markdown"),
    { type: "export.saved", attempt: 1, target, format: "json", filename: "ses_1.json", saved: true },
  ])

  expect(wrongFormat?.state).toBe(loading!.state)
  expect(wrongFormat?.effects).toEqual([])
})

test("another session, or the same session on another server, exports alongside", () => {
  const [, otherSession, otherServer] = replay([
    requested(),
    requested("json", { server, sessionID: "ses_2" }),
    requested("json", { server: ServerConnection.Key.make("srv_2"), sessionID: "ses_1" }),
  ])

  expect(otherSession?.effects).toEqual([
    { type: "export.fetch", attempt: 2, target: { server, sessionID: "ses_2" }, format: "json" },
  ])
  expect(otherServer?.effects).toMatchObject([{ type: "export.fetch", attempt: 3, format: "json" }])
})

test("a cancelled save is quiet, a failure toasts, and a stale result is dropped", () => {
  const [, , cancelled] = replay([
    requested(),
    { type: "export.fetched", attempt: 1, target, format: "json", data: exported },
    { type: "export.saved", attempt: 1, target, format: "json", filename: "ses_1.json", saved: false },
  ])

  const [, failed, retried, stale] = replay([
    requested(),
    { type: "export.failed", attempt: 1, target, format: "json", message: "timed out" },
    requested(),
    { type: "export.fetched", attempt: 1, target, format: "json", data: exported },
  ])

  expect(cancelled?.effects).toEqual([])
  expect(selectSessionExporting(cancelled!.state, target)).toBe(false)
  expect(failed?.effects).toEqual([{ type: "toast.export-failed", message: "timed out" }])
  expect(retried?.effects).toEqual([{ type: "export.fetch", attempt: 2, target, format: "json" }])
  expect(stale?.state).toBe(retried!.state)
  expect(stale?.effects).toEqual([])
})

test("leaving the screen aborts the fetches still paging, and no save dialog or toast follows", () => {
  const [, , disposed, lateFetch, lateFailure] = replay([
    requested(),
    requested("markdown", { server, sessionID: "ses_2" }),
    { type: "disposed" },
    { type: "export.fetched", attempt: 1, target, format: "json", data: exported },
    {
      type: "export.failed",
      attempt: 2,
      target: { server, sessionID: "ses_2" },
      format: "markdown",
      message: "aborted",
    },
  ])

  expect(disposed?.state).toEqual({ status: "disposed" })
  expect(disposed?.effects).toEqual([
    { type: "export.abort", attempt: 1 },
    { type: "export.abort", attempt: 2 },
  ])
  expect(lateFetch?.state).toBe(disposed!.state)
  expect(lateFetch?.effects).toEqual([])
  expect(lateFailure?.effects).toEqual([])
})
