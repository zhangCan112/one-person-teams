import { describe, expect, test } from "bun:test"
import {
  decodeActionAnswer,
  decodeChanged,
  decodeDiscussAnswer,
  decodeSnapshot,
  decodeSnapshotAnswer,
  type ReviewSnapshot,
} from "./review-codec"

const snapshot: ReviewSnapshot = {
  sessionID: "ses_source",
  directory: "/repo",
  updatedAt: 100,
  result: {
    sessionID: "ses_source",
    analyzedAt: 1_766_392_680_000,
    durationSeconds: 126,
    branchSessionID: "ses_branch",
    reviewedBy: "gemini-4-neon",
    audit: { checkedRows: 2, summary: "All rows checked." },
    attention: [{ rowId: "d01", note: "No evidence." }, { note: "General note." }],
    rows: [
      {
        id: "d01",
        ts: "2026-12-21T09:02:00Z",
        phase: "框定",
        decision: "Count first",
        why: "Know the size",
        evidence: "commit 3a9f1c2",
        result: "Found 5 issues",
        outcome: "verified",
      },
      {
        id: "d02",
        ts: "2026-12-21T09:40:00Z",
        phase: "start",
        decision: "Baseline first",
        why: "Compare",
        evidence: "scripts/snapshot.sh, baseline/",
        result: "Saved 120 baselines",
        outcome: "open",
      },
    ],
    report: {
      summary: "Summary",
      accepted: [{ id: "a1", problem: "P", proposal: "Do", target: "prompt" }],
      backlog: [{ id: "b1", title: "T", note: "N" }],
      rejected: [{ id: "r1", finding: "F", reason: "R" }],
    },
  },
}

describe("decodeSnapshot", () => {
  test("decodes a stored result with every field", () => {
    expect(decodeSnapshot(snapshot)).toEqual(snapshot)
  })

  test("decodes an active run, a failure and a nullable attention row id", () => {
    const running = decodeSnapshot({
      sessionID: "ses_1",
      updatedAt: 5,
      run: { attempt: 2, step: 1, startedAt: 4, branchSessionID: "ses_b" },
    })
    expect(running).toEqual({
      sessionID: "ses_1",
      updatedAt: 5,
      run: { attempt: 2, step: 1, startedAt: 4, branchSessionID: "ses_b" },
    })

    const withNullRow = decodeSnapshot({
      ...snapshot,
      result: {
        ...snapshot.result!,
        attention: [{ rowId: null, note: "Unbound note" }],
      },
    })
    expect(withNullRow?.result?.attention).toEqual([{ note: "Unbound note" }])

    const failed = decodeSnapshot({
      sessionID: "ses_1",
      updatedAt: 6,
      error: {
        code: "step-failed",
        step: 1,
        branchSessionID: "ses_branch",
        message: "Boom",
        detail: "429",
      },
    })
    expect(failed?.error).toEqual({
      code: "step-failed",
      step: 1,
      branchSessionID: "ses_branch",
      message: "Boom",
      detail: "429",
    })

    const emptyDetail = decodeSnapshot({
      sessionID: "ses_1",
      updatedAt: 6,
      error: { code: "stale", message: "Boom", detail: "" },
    })
    expect(emptyDetail?.error).toEqual({ code: "stale", message: "Boom" })
  })

  test("rejects run steps outside 0 or 1 instead of clamping", () => {
    const run = (step: number) =>
      decodeSnapshot({ sessionID: "ses_1", updatedAt: 1, run: { attempt: 1, step, startedAt: 1, branchSessionID: "b" } })
        ?.run?.step
    expect(run(0)).toBe(0)
    expect(run(1)).toBe(1)
    expect(run(2)).toBeUndefined()
    expect(run(-1)).toBeUndefined()
  })

  test("rejects malformed snapshots instead of returning partial data", () => {
    expect(decodeSnapshot(undefined)).toBeUndefined()
    expect(decodeSnapshot({ updatedAt: 1 })).toBeUndefined()
    expect(decodeSnapshot({ sessionID: "ses_1", updatedAt: Number.NaN })).toBeUndefined()
    expect(decodeSnapshot({ ...snapshot, result: { ...snapshot.result, rows: [{ ...snapshot.result!.rows[0], outcome: "bad" }] } }))
      .toBeUndefined()
    expect(decodeSnapshot({ ...snapshot, result: { ...snapshot.result, rows: [{ ...snapshot.result!.rows[0], id: "" }] } }))
      .toBeUndefined()
    expect(decodeSnapshot({ ...snapshot, result: { ...snapshot.result, report: { summary: "x", accepted: [], backlog: [], rejected: [{}] } } }))
      .toBeUndefined()
    expect(decodeSnapshot({ ...snapshot, result: { ...snapshot.result, audit: { checkedRows: "2", summary: "x" } } }))
      .toBeUndefined()
    expect(decodeSnapshot({ ...snapshot, result: { ...snapshot.result, audit: { checkedRows: -1, summary: "x" } } }))
      .toBeUndefined()
    expect(decodeSnapshot({ ...snapshot, result: { ...snapshot.result, sessionID: "other" } })).toBeUndefined()
    expect(decodeSnapshot({ ...snapshot, run: { attempt: 1, step: 0, startedAt: 1 } })).toBeUndefined()
    expect(decodeSnapshot({ ...snapshot, error: { detail: "no message" } })).toBeUndefined()
    expect(decodeSnapshot({ ...snapshot, error: { code: "bogus", message: "bad code" } })).toBeUndefined()
    expect(decodeSnapshot({ ...snapshot, error: { code: "parse", step: 2, message: "bad step" } })).toBeUndefined()
    expect(decodeSnapshot({ ...snapshot, error: { code: "parse", branchSessionID: "", message: "bad branch" } }))
      .toBeUndefined()
  })
})

describe("decodeSnapshotAnswer", () => {
  test("decodes ok and failure answers", () => {
    expect(decodeSnapshotAnswer({ ok: true, snapshot })).toEqual({ ok: true, snapshot })
    expect(decodeSnapshotAnswer({ ok: false, code: "NOT_FOUND", detail: "gone" })).toEqual({
      ok: false,
      code: "NOT_FOUND",
      detail: "gone",
    })
    expect(decodeSnapshotAnswer({ ok: false })).toEqual({ ok: false })
  })

  test("requires a snapshot on success and an ok flag always", () => {
    expect(decodeSnapshotAnswer({ ok: true })).toBeUndefined()
    expect(decodeSnapshotAnswer({ ok: true, snapshot: { sessionID: "ses_1" } })).toBeUndefined()
    expect(decodeSnapshotAnswer({ snapshot })).toBeUndefined()
    expect(decodeSnapshotAnswer({ ok: false, code: 3 })).toBeUndefined()
  })
})

describe("decodeActionAnswer", () => {
  test("allows a successful action without a snapshot or with one", () => {
    expect(decodeActionAnswer({ ok: true })).toEqual({ ok: true })
    expect(decodeActionAnswer({ ok: true, snapshot })).toEqual({ ok: true, snapshot })
    expect(decodeActionAnswer({ ok: false, detail: "already running" })).toEqual({ ok: false, detail: "already running" })
    expect(decodeActionAnswer({ ok: true, snapshot: { sessionID: "ses_1" } })).toBeUndefined()
    expect(decodeActionAnswer(null)).toBeUndefined()
  })
})

describe("decodeDiscussAnswer", () => {
  test("requires the new session id on success", () => {
    expect(decodeDiscussAnswer({ ok: true, sessionID: "ses_new" })).toEqual({ ok: true, sessionID: "ses_new" })
    expect(decodeDiscussAnswer({ ok: true })).toBeUndefined()
    expect(decodeDiscussAnswer({ ok: true, sessionID: "" })).toBeUndefined()
    expect(decodeDiscussAnswer({ ok: false, code: "NO_RESULT" })).toEqual({ ok: false, code: "NO_RESULT" })
  })
})

describe("decodeChanged", () => {
  test("decodes a changed event and rejects malformed ones", () => {
    expect(decodeChanged({ sessionID: "ses_source", snapshot })).toEqual({ sessionID: "ses_source", snapshot })
    expect(decodeChanged({ sessionID: "ses_source", snapshot: null })).toBeUndefined()
    expect(decodeChanged({ sessionID: "", snapshot })).toBeUndefined()
    expect(decodeChanged({ snapshot })).toBeUndefined()
  })
})
