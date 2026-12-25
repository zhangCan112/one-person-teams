import { describe, expect, test } from "bun:test"
import type { ReviewRow, ReviewSnapshot } from "./review-codec"
import {
  ALL_TRAIL,
  countTrailRows,
  durationParts,
  filterEquals,
  filterRuns,
  flaggedRowIds,
  FLAGGED_TRAIL,
  formatClock,
  formatEpochDateTime,
  formatEpochTime,
  passesTrailFilter,
  phaseOptions,
  phaseText,
  reviewView,
  rowTimestampShort,
  rowTimestampText,
  splitEvidence,
  splitRuns,
  stepStates,
} from "./review-model"

function row(id: string, phase: string, ts = "2026-12-21T09:02:00Z"): ReviewRow {
  return {
    id,
    ts,
    phase,
    decision: `Decision ${id}`,
    why: "Why",
    evidence: "commit abc",
    result: "Result",
    outcome: "verified",
  }
}

describe("reviewView", () => {
  test("derives the view from the stored result, active run and failure", () => {
    const base: ReviewSnapshot = { sessionID: "s", updatedAt: 1 }
    expect(reviewView(undefined)).toBeUndefined()
    expect(reviewView(base)).toBe("empty")
    expect(reviewView({ ...base, result: {} as NonNullable<ReviewSnapshot["result"]> })).toBe("ready")
    expect(
      reviewView({
        ...base,
        run: { attempt: 1, step: 0, startedAt: 1, branchSessionID: "b" },
      }),
    ).toBe("running")
    expect(
      reviewView({
        ...base,
        result: {} as NonNullable<ReviewSnapshot["result"]>,
        run: { attempt: 1, step: 1, startedAt: 1, branchSessionID: "b" },
      }),
    ).toBe("updating")
    expect(reviewView({ ...base, error: { code: "unknown", message: "Boom" } })).toBe("failed")
    expect(
      reviewView({
        ...base,
        result: {} as NonNullable<ReviewSnapshot["result"]>,
        error: { code: "unknown", message: "Boom" },
      }),
    ).toBe("update-failed")
  })

  test("a running attempt takes precedence over an older error", () => {
    expect(
      reviewView({
        sessionID: "s",
        updatedAt: 1,
        error: { code: "unknown", message: "old" },
        run: { attempt: 2, step: 0, startedAt: 1, branchSessionID: "b" },
      }),
    ).toBe("running")
  })
})

test("stepStates marks earlier steps done and the current one active", () => {
  expect(stepStates(0)).toEqual(["current", "todo"])
  expect(stepStates(1)).toEqual(["done", "current"])
})

describe("splitRuns", () => {
  test("splits before each start phase and records what came before", () => {
    const rows = [
      row("d01", "框定", "2026-12-21T09:02:00Z"),
      row("d02", "基线", "2026-12-21T09:40:00Z"),
      row("d03", "start", "2026-12-22T10:00:00Z"),
      row("d04", "实现", "2026-12-22T10:05:00Z"),
      row("d05", "start", "2026-12-23T08:30:00Z"),
    ]
    const runs = splitRuns(rows)
    expect(runs.map((run) => run.index)).toEqual([0, 1, 2])
    expect(runs[0]!.entries.map((entry) => entry.row.id)).toEqual(["d01", "d02"])
    expect(runs[0]!.prior).toBeUndefined()
    expect(runs[1]!.first.id).toBe("d03")
    expect(runs[1]!.firstIndex).toBe(2)
    expect(runs[1]!.prior).toEqual({ count: 2, fromID: "d01", toID: "d02" })
    expect(runs[1]!.entries.map((entry) => entry.index)).toEqual([2, 3])
    expect(runs[2]!.prior).toEqual({ count: 4, fromID: "d01", toID: "d04" })
    expect(runs[2]!.first.ts).toBe("2026-12-23T08:30:00Z")
  })

  test("a first row with phase start stays in the first run, and no rows make no runs", () => {
    expect(splitRuns([row("d01", "start"), row("d02", "实现")])).toHaveLength(1)
    expect(splitRuns([])).toEqual([])
  })
})

describe("trail filters", () => {
  const rows = [row("d01", "框定"), row("d02", "start"), row("d03", "实现"), row("d04", "start")]
  const flagged = flaggedRowIds([{ rowId: "d02", note: "check" }, { note: "unbound" }])

  test("flagged ids ignore attention items without a row", () => {
    expect([...flagged]).toEqual(["d02"])
  })

  test("filters count and match rows", () => {
    expect(countTrailRows(rows, ALL_TRAIL, flagged)).toBe(4)
    expect(countTrailRows(rows, FLAGGED_TRAIL, flagged)).toBe(1)
    expect(countTrailRows(rows, { kind: "phase", phase: "start" }, flagged)).toBe(2)
    expect(passesTrailFilter(rows[2]!, FLAGGED_TRAIL, flagged)).toBe(false)
    expect(filterEquals(ALL_TRAIL, { kind: "all" })).toBe(true)
    expect(filterEquals({ kind: "phase", phase: "start" }, { kind: "phase", phase: "start" })).toBe(true)
    expect(filterEquals({ kind: "phase", phase: "start" }, { kind: "phase", phase: "实现" })).toBe(false)
    expect(filterEquals(ALL_TRAIL, FLAGGED_TRAIL)).toBe(false)
  })

  test("phase options keep first appearance order and phaseText labels start", () => {
    expect(phaseOptions(rows)).toEqual(["框定", "start", "实现"])
    expect(phaseText("start", "New run")).toBe("New run")
    expect(phaseText("实现", "New run")).toBe("实现")
  })

  test("filterRuns drops runs left empty but keeps the original run index", () => {
    const runs = splitRuns(rows)
    const visible = filterRuns(runs, { kind: "phase", phase: "实现" }, flagged)
    expect(visible).toHaveLength(1)
    expect(visible[0]!.run.index).toBe(1)
    expect(visible[0]!.entries.map((entry) => entry.row.id)).toEqual(["d03"])
  })
})

describe("evidence pointers", () => {
  test("splits on comma plus whitespace and trims blanks", () => {
    expect(splitEvidence("scripts/snapshot.sh, baseline/")).toEqual(["scripts/snapshot.sh", "baseline/"])
    expect(splitEvidence("commit 3a9f1c2")).toEqual(["commit 3a9f1c2"])
    expect(splitEvidence("a,  b , ")).toEqual(["a", "b"])
    expect(splitEvidence("a,b")).toEqual(["a,b"])
    expect(splitEvidence("")).toEqual([])
  })
})

describe("durations and clocks", () => {
  test("duration parts cover seconds, minutes and mixed durations", () => {
    expect(durationParts(0)).toEqual({ kind: "seconds", seconds: 0 })
    expect(durationParts(45)).toEqual({ kind: "seconds", seconds: 45 })
    expect(durationParts(60)).toEqual({ kind: "minutes", minutes: 1 })
    expect(durationParts(120)).toEqual({ kind: "minutes", minutes: 2 })
    expect(durationParts(126)).toEqual({ kind: "minutesSeconds", minutes: 2, seconds: 6 })
    expect(durationParts(-5)).toEqual({ kind: "seconds", seconds: 0 })
    expect(durationParts(Number.NaN)).toEqual({ kind: "seconds", seconds: 0 })
  })

  test("formatClock rounds down to seconds and pads", () => {
    expect(formatClock(0)).toBe("0:00")
    expect(formatClock(999)).toBe("0:00")
    expect(formatClock(2_000)).toBe("0:02")
    expect(formatClock(61_000)).toBe("1:01")
    expect(formatClock(600_000)).toBe("10:00")
    expect(formatClock(-1)).toBe("0:00")
  })
})

describe("timestamps", () => {
  test("row timestamps keep the stored wall-clock digits", () => {
    expect(rowTimestampText("2026-12-21T09:02:00Z")).toBe("2026-12-21 09:02")
    expect(rowTimestampText("2026-12-22T11:18:00+08:00")).toBe("2026-12-22 11:18")
    expect(rowTimestampShort("2026-12-21T09:02:00Z")).toBe("12-21 09:02")
    expect(rowTimestampText("  soon  ")).toBe("soon")
    expect(rowTimestampShort("yesterday")).toBe("yesterday")
  })

  test("epoch timestamps format as 24-hour wall-clock strings", () => {
    const ms = Date.UTC(2026, 11, 22, 11, 18)
    expect(formatEpochDateTime(ms, "en", "UTC")).toBe("2026-12-22 11:18")
    expect(formatEpochTime(ms, "en", "UTC")).toBe("11:18")
    const midnight = Date.UTC(2026, 0, 2, 0, 5)
    expect(formatEpochDateTime(midnight, "en", "UTC")).toBe("2026-01-02 00:05")
    expect(formatEpochTime(midnight, "zh-CN", "UTC")).toBe("00:05")
  })
})
