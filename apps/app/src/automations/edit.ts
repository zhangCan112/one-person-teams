import type { AutomationInfo, ExperimentalAutomationUpdateInput } from "@opencode/client/promise"
import { durationMillis } from "@opencode/schema/automation"
import { Cron, Option, Result } from "effect"

const MINUTE = 60_000
const HOUR = 60 * MINUTE
/** The shortest `every` interval the server accepts for a prompt action. */
const MIN_PROMPT_INTERVAL = MINUTE

/** An automation whose schedule and prompt the editor can change. */
export type EditableAutomation = AutomationInfo & {
  trigger: Exclude<AutomationInfo["trigger"], { type: "event" }>
  action: Extract<AutomationInfo["action"], { type: "prompt" }>
}

export type EditableEntry<Entry extends { row: AutomationInfo }> = Omit<Entry, "row"> & { row: EditableAutomation }

/**
 * An automation whose schedule and prompt the editor can change. An event watch stays read-only because updating an
 * MCP event watch requires the local session's `automation_update` tool permission, and code/shell actions carry saved
 * state, tool authorization, and timeouts that this dialog does not manage.
 */
export function editable(row: AutomationInfo): row is EditableAutomation {
  return row.trigger.type !== "event" && row.action.type === "prompt"
}

export function editableEntry<Entry extends { row: AutomationInfo }>(entry: Entry): EditableEntry<Entry> | undefined {
  return editable(entry.row) ? (entry as EditableEntry<Entry>) : undefined
}

/** Which schedule field the editor shows. */
export type EditScheduleKind = EditableAutomation["trigger"]["type"]

/** What the editor holds while the user types. Inactive schedule fields keep their last value, so switching is lossless. */
export type EditDraft = {
  kind: EditScheduleKind
  /** A wall clock such as "2026-10-27T09:00", in the automation's zone. */
  at: string
  every: string
  cron: string
  /** The prompt the target session receives. */
  text: string
}

export type EditProblem = "at" | "every" | "cron" | "text"

export function initialDraft(row: EditableAutomation, now: number): EditDraft {
  return {
    kind: row.trigger.type,
    at: row.trigger.type === "at" ? writtenTime(row, now) : wallClock(now + HOUR, row.tz),
    every: row.trigger.type === "every" ? row.trigger.every : "1 hour",
    cron: row.trigger.type === "cron" ? row.trigger.cron : "0 9 * * *",
    text: row.action.prompt,
  }
}

/** The first-run instant of a wall clock time in `timeZone`, as "YYYY-MM-DDTHH:mm". */
export function wallClock(instant: number, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(instant))
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((item) => item.type === type)?.value ?? ""

  return `${part("year")}-${part("month")}-${part("day")}T${part("hour")}:${part("minute")}`
}

// A wall-clock time without an offset is already in the automation's zone, so it is shown as written.
const WALL_CLOCK = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?$/

function writtenTime(row: EditableAutomation, now: number) {
  if (row.trigger.type !== "at") return wallClock(now + HOUR, row.tz)

  const written = WALL_CLOCK.exec(row.trigger.at.trim())

  if (written) return written[1]!

  // An instant written with an offset, or "in 10 minutes" the server already resolved.
  const instant = row.nextDueAt ?? Date.parse(row.trigger.at)

  return Number.isNaN(instant) ? wallClock(now + HOUR, row.tz) : wallClock(instant, row.tz)
}

export function draftProblems(draft: EditDraft, row: EditableAutomation, now: number) {
  const problems: { schedule?: EditProblem; text?: EditProblem } = {}

  if (draft.kind === "at") {
    // Both sides are wall clocks in the automation's zone, so they compare as text.
    if (!WALL_CLOCK.test(draft.at) || draft.at.slice(0, 16) <= wallClock(now, row.tz)) problems.schedule = "at"
  } else if (draft.kind === "every") {
    const millis = durationMillis(draft.every.trim())

    if (Option.isNone(millis) || millis.value < MIN_PROMPT_INTERVAL) problems.schedule = "every"
  } else {
    const parsed = Cron.parse(draft.cron.trim(), row.tz)

    if (Result.isFailure(parsed) || parsed.success.seconds.size !== 1) problems.schedule = "cron"
  }

  if (!draft.text.trim()) problems.text = "text"

  return problems
}

function scheduleChanged(draft: EditDraft, initial: EditDraft) {
  if (draft.kind !== initial.kind) return true

  switch (draft.kind) {
    case "at":
      return draft.at.slice(0, 16) !== initial.at.slice(0, 16)
    case "every":
      return draft.every.trim() !== initial.every.trim()
    case "cron":
      return draft.cron.trim() !== initial.cron.trim()
  }
}

/** Whether the draft would change the automation; only the active schedule field and the text count. */
export function draftChanged(draft: EditDraft, initial: EditDraft) {
  return scheduleChanged(draft, initial) || draft.text !== initial.text
}

/**
 * An update request for `row`. Only changed fields are sent, so the server keeps the id, session, run count,
 * history, and every untouched field (`expires`, `timeout`, `state`). Changing the schedule removes an expiry that
 * has already passed, since the new first run would fall after it and be rejected; leaving the schedule alone keeps
 * that expiry as it is.
 */
export function updateInput(
  draft: EditDraft,
  initial: EditDraft,
  row: EditableAutomation,
  now: number,
): ExperimentalAutomationUpdateInput {
  const schedule = scheduleChanged(draft, initial)
  const text = draft.text !== initial.text
  const staleExpiry = schedule && row.expires !== undefined && row.expires <= now

  return {
    automationID: row.id,
    ...(schedule ? { trigger: triggerInput(draft, row) } : {}),
    ...(text ? { action: { type: "prompt" as const, prompt: draft.text, to: row.action.to } } : {}),
    ...(staleExpiry ? { expires: false as const } : {}),
  }
}

function triggerInput(draft: EditDraft, row: EditableAutomation) {
  switch (draft.kind) {
    case "at":
      return { type: "at" as const, at: draft.at.slice(0, 16), tz: row.tz }
    case "every":
      return { type: "every" as const, every: draft.every.trim(), tz: row.tz }
    case "cron":
      return { type: "cron" as const, cron: draft.cron.trim(), tz: row.tz }
  }
}
