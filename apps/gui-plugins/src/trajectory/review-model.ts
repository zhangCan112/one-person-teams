// Pure selectors and formatters for the decision-review view: which view a snapshot shows, how the
// decision trail splits into runs and filters, and how durations and timestamps are written.

import type { ReviewAttention, ReviewRow, ReviewSnapshot } from "./review-codec"

export type ReviewView = "empty" | "running" | "ready" | "updating" | "failed" | "update-failed"

/** Which view a stored snapshot shows: a run in flight wins over a stored result, a failure over an idle one. */
export function reviewView(snapshot: ReviewSnapshot | undefined): ReviewView | undefined {
  if (!snapshot) return undefined
  if (snapshot.run) return snapshot.result ? "updating" : "running"
  if (snapshot.error) return snapshot.result ? "update-failed" : "failed"
  return snapshot.result ? "ready" : "empty"
}

export type StepState = "done" | "current" | "todo"

/** Status of the two analysis steps (`0` decision record, `1` reflect) while step `step` is running. */
export function stepStates(step: 0 | 1): readonly [StepState, StepState] {
  return step === 0 ? ["current", "todo"] : ["done", "current"]
}

export type TrailFilter =
  | { readonly kind: "all" }
  | { readonly kind: "flagged" }
  | { readonly kind: "phase"; readonly phase: string }

export const ALL_TRAIL: TrailFilter = { kind: "all" }
export const FLAGGED_TRAIL: TrailFilter = { kind: "flagged" }

export function filterEquals(a: TrailFilter, b: TrailFilter): boolean {
  if (a.kind === "phase" && b.kind === "phase") return a.phase === b.phase
  return a.kind === b.kind
}

/** Row ids that at least one attention item points at. */
export function flaggedRowIds(attention: readonly ReviewAttention[]): ReadonlySet<string> {
  const ids = new Set<string>()
  for (const item of attention) if (item.rowId) ids.add(item.rowId)
  return ids
}

export function passesTrailFilter(
  row: Pick<ReviewRow, "id" | "phase">,
  filter: TrailFilter,
  flagged: ReadonlySet<string>,
): boolean {
  if (filter.kind === "all") return true
  if (filter.kind === "flagged") return flagged.has(row.id)
  return row.phase === filter.phase
}

export function countTrailRows(
  rows: readonly Pick<ReviewRow, "id" | "phase">[],
  filter: TrailFilter,
  flagged: ReadonlySet<string>,
): number {
  let count = 0
  for (const row of rows) if (passesTrailFilter(row, filter, flagged)) count++
  return count
}

/** Phases in the order they first appear in the trail. */
export function phaseOptions(rows: readonly Pick<ReviewRow, "phase">[]): readonly string[] {
  const phases: string[] = []
  const seen = new Set<string>()
  for (const row of rows) {
    if (seen.has(row.phase)) continue
    seen.add(row.phase)
    phases.push(row.phase)
  }
  return phases
}

/** What a phase chip shows: the special `start` phase is a new run, every other phase names itself. */
export function phaseText(phase: string, startLabel: string): string {
  return phase === "start" ? startLabel : phase
}

/** Evidence pointers are stored comma-separated; each pointer becomes its own copyable chip. */
export function splitEvidence(text: string): readonly string[] {
  return text
    .split(/,\s+/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
}

export type TrailEntry = {
  readonly row: ReviewRow
  readonly index: number
}

export type TrailPrior = {
  readonly count: number
  readonly fromID: string
  readonly toID: string
}

export type TrailRun = {
  /** Zero-based run index across all rows, kept when a filter hides earlier runs. */
  readonly index: number
  readonly first: ReviewRow
  readonly firstIndex: number
  /** Rows before this run; present when this run was not the first written to the trail. */
  readonly prior?: TrailPrior
  readonly entries: readonly TrailEntry[]
}

/** Split rows into runs before each row whose phase is `start`; the first row always starts the first run. */
export function splitRuns(rows: readonly ReviewRow[]): readonly TrailRun[] {
  const runs: TrailRun[] = []
  let entries: TrailEntry[] = []
  const flush = () => {
    if (entries.length === 0) return
    const first = entries[0]!
    const firstIndex = first.index
    const prior =
      firstIndex > 0
        ? { count: firstIndex, fromID: rows[0]!.id, toID: rows[firstIndex - 1]!.id }
        : undefined
    runs.push({
      index: runs.length,
      first: first.row,
      firstIndex,
      ...(prior ? { prior } : {}),
      entries,
    })
  }
  rows.forEach((row, index) => {
    if (index > 0 && row.phase === "start") {
      flush()
      entries = []
    }
    entries.push({ row, index })
  })
  flush()
  return runs
}

export type VisibleTrailRun = {
  readonly run: TrailRun
  readonly entries: readonly TrailEntry[]
}

/** Runs with only the rows that pass the filter; runs left empty are dropped. */
export function filterRuns(
  runs: readonly TrailRun[],
  filter: TrailFilter,
  flagged: ReadonlySet<string>,
): readonly VisibleTrailRun[] {
  const visible: VisibleTrailRun[] = []
  for (const run of runs) {
    const entries = run.entries.filter((entry) => passesTrailFilter(entry.row, filter, flagged))
    if (entries.length > 0) visible.push({ run, entries })
  }
  return visible
}

export type DurationParts =
  | { readonly kind: "seconds"; readonly seconds: number }
  | { readonly kind: "minutesSeconds"; readonly minutes: number; readonly seconds: number }
  | { readonly kind: "minutes"; readonly minutes: number }

/** Break a stored duration into the pieces the localized duration templates take. */
export function durationParts(durationSeconds: number): DurationParts {
  const total = Number.isFinite(durationSeconds) ? Math.max(0, Math.floor(durationSeconds)) : 0
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  if (minutes === 0) return { kind: "seconds", seconds }
  if (seconds === 0) return { kind: "minutes", minutes }
  return { kind: "minutesSeconds", minutes, seconds }
}

/** Elapsed wall time as `m:ss`, for the running clock. */
export function formatClock(ms: number): string {
  const total = Number.isFinite(ms) ? Math.max(0, Math.floor(ms / 1000)) : 0
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  return `${minutes}:${String(seconds).padStart(2, "0")}`
}

const ISO_PREFIX = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/

/** A row timestamp shows the stored wall-clock digits (`YYYY-MM-DD HH:mm`); other text is kept as written. */
export function rowTimestampText(ts: string): string {
  const trimmed = ts.trim()
  const match = ISO_PREFIX.exec(trimmed)
  if (!match) return trimmed
  return `${match[1]}-${match[2]}-${match[3]} ${match[4]}:${match[5]}`
}

/** The short form of a row timestamp (`MM-DD HH:mm`); other text is kept as written. */
export function rowTimestampShort(ts: string): string {
  const trimmed = ts.trim()
  const match = ISO_PREFIX.exec(trimmed)
  if (!match) return trimmed
  return `${match[2]}-${match[3]} ${match[4]}:${match[5]}`
}

export type EpochDateTimeParts = {
  readonly year: string
  readonly month: string
  readonly day: string
  readonly hour: string
  readonly minute: string
}

/** Local (or given time zone) `YYYY-MM-DD HH:mm` parts for an epoch-millisecond timestamp. */
export function epochDateTimeParts(ms: number, locale: string, timeZone?: string): EpochDateTimeParts {
  const date = new Date(Number.isFinite(ms) ? ms : 0)
  try {
    const parts = new Intl.DateTimeFormat(locale || "en", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
      ...(timeZone ? { timeZone } : {}),
    }).formatToParts(date)
    const pick = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value
    const year = pick("year")
    const month = pick("month")
    const day = pick("day")
    const hour = pick("hour")
    const minute = pick("minute")
    if (year && month && day && hour && minute) return { year, month, day, hour, minute }
  } catch {
    // fall through to local digits
  }
  const pad = (value: number) => String(value).padStart(2, "0")
  return {
    year: String(date.getFullYear()),
    month: pad(date.getMonth() + 1),
    day: pad(date.getDate()),
    hour: pad(date.getHours()),
    minute: pad(date.getMinutes()),
  }
}

/** `YYYY-MM-DD HH:mm` for a stored epoch-millisecond timestamp. */
export function formatEpochDateTime(ms: number, locale: string, timeZone?: string): string {
  const parts = epochDateTimeParts(ms, locale, timeZone)
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`
}

/** `HH:mm` for a stored epoch-millisecond timestamp. */
export function formatEpochTime(ms: number, locale: string, timeZone?: string): string {
  const parts = epochDateTimeParts(ms, locale, timeZone)
  return `${parts.hour}:${parts.minute}`
}
