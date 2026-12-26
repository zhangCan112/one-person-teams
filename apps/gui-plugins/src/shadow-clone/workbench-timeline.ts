// Pure projection from the workbench model and snapshot into the "fork tracks" timeline: Fork clones inherit the
// main-session prefix, fresh subagents start from a clean context, and only root-targeted messages/completions
// cross the boundary. Everything here is read-only metadata; no transcripts are copied into the main session.

import type { ShadowCloneActivityItem, ShadowCloneSnapshot } from "./codec"
import {
  formatClock,
  type WorkbenchModel,
  type WorkbenchNode,
  type WorkbenchRoundOutcome,
  type WorkbenchStatus,
} from "./workbench-model"

export type TimelineBranchKind = "fork" | "fresh"
export type TimelineBranchStatus = "running" | "waiting" | "idle" | "succeeded" | "failed" | "interrupted"
export type TimelineTone = "neutral" | "fork" | "fresh" | "message" | "success" | "danger"

export type TimelineBranchEventKind =
  | "fork"
  | "fresh"
  | "message"
  | "completion"
  | "completed"
  | "failed"
  | "interrupted"

export type TimelineBranchEvent = {
  readonly id: string
  readonly at: number
  readonly position: number
  readonly kind: TimelineBranchEventKind
  readonly tone: TimelineTone
  readonly content?: string
  readonly targetSessionID?: string
  readonly targetName?: string
}

export type TimelineMainEventKind = "fork" | "message" | "completion"

export type TimelineMainEvent = {
  readonly id: string
  readonly at: number
  readonly position: number
  readonly kind: TimelineMainEventKind
  readonly tone: TimelineTone
  readonly count?: number
  readonly branchID?: string
  readonly branchName?: string
  readonly content?: string
  readonly delivered: boolean
  readonly row: "up" | "down"
}

export type TimelineReceipt = {
  readonly id: string
  readonly at: number
  readonly position: number
  readonly branchID: string
  readonly branchName: string
  readonly kind: "message" | "completion"
  readonly content?: string
  readonly delivered: boolean
}

export type TimelineAttentionItem = {
  readonly id: string
  readonly branchID: string
  readonly branchName: string
  readonly kind: "message" | "failed" | "interrupted"
  readonly at: number
  readonly content?: string
}

export type TimelineSegment = {
  readonly index: number
  readonly startAt: number
  readonly endAt: number
  readonly durationMs: number
  readonly activeStartMs: number
  readonly activeEndMs: number
  readonly startRatio: number
  readonly endRatio: number
  readonly widthRatio: number
  readonly overviewStartRatio: number
  readonly overviewEndRatio: number
}

export type TimelineGap = {
  readonly index: number
  readonly afterSegmentIndex: number
  readonly beforeSegmentIndex: number
  readonly startAt: number
  readonly endAt: number
  readonly omittedMs: number
  readonly startRatio: number
  readonly endRatio: number
  readonly widthRatio: number
  readonly overviewStartRatio: number
  readonly overviewEndRatio: number
}

export type TimelineTickMark = {
  readonly at: number
  readonly position: number
  readonly activeElapsedMs: number
}

export type TimelineOverviewSegment = {
  readonly index: number
  readonly startAt: number
  readonly endAt: number
  readonly durationMs: number
  readonly startRatio: number
  readonly endRatio: number
}

export type TimelineOverviewGap = {
  readonly index: number
  readonly startAt: number
  readonly endAt: number
  readonly omittedMs: number
  readonly startRatio: number
  readonly endRatio: number
}

export type TimelineOverview = {
  readonly segments: readonly TimelineOverviewSegment[]
  readonly gaps: readonly TimelineOverviewGap[]
  readonly forkPositions: readonly number[]
  readonly returnPositions: readonly number[]
}

export type TimelineTimeScale = {
  readonly windowStart: number
  readonly windowEnd: number
  readonly inactivityGapMs: number
  readonly gapWidthRatio: number
  readonly activeDurationMs: number
  readonly omittedDurationMs: number
  readonly wallDurationMs: number
  readonly segments: readonly TimelineSegment[]
  readonly gaps: readonly TimelineGap[]
  readonly ratioOf: (at: number) => number
  readonly activeElapsedOf: (at: number) => number
  readonly atActiveElapsed: (elapsedMs: number) => number
  readonly linearRatioOf: (at: number) => number
}

export type TimelineBranch = {
  readonly id: string
  readonly name: string
  readonly kind: TimelineBranchKind
  readonly subtitle: string
  readonly status: TimelineBranchStatus
  readonly archived: boolean
  readonly startAt: number
  readonly endAt: number
  readonly elapsedMs: number
  readonly startRatio: number
  readonly endRatio: number
  readonly ghost: boolean
  readonly ghostStartRatio: number
  readonly ghostEndRatio: number
  readonly events: readonly TimelineBranchEvent[]
  readonly parentID?: string
  readonly parentName?: string
  readonly parentKind?: TimelineBranchKind | "root"
  readonly boundaryMessageID?: string
  readonly model?: string
  readonly tokens: number
  readonly workspaceLabel?: string
  readonly workspaceIsolated: boolean
}

export type TimelineRound = {
  readonly id: string
  readonly index: number
  readonly status: "completed" | "active"
  readonly startAt: number
  readonly endAt: number
  readonly startRatio: number
  readonly endRatio: number
  readonly durationMs: number
  readonly final: boolean
  readonly outcome?: WorkbenchRoundOutcome
}

export type TimelineCounts = {
  readonly active: number
  readonly attention: number
  readonly returned: number
  readonly total: number
  readonly forks: number
  readonly fresh: number
}

export type TimelineModel = {
  readonly rootID: string
  readonly rounds: readonly TimelineRound[]
  readonly finalIdle: boolean
  readonly branches: readonly TimelineBranch[]
  readonly branchByID: ReadonlyMap<string, TimelineBranch>
  readonly mainEvents: readonly TimelineMainEvent[]
  readonly forkPositions: readonly number[]
  readonly receipts: readonly TimelineReceipt[]
  readonly attention: readonly TimelineAttentionItem[]
  readonly counts: TimelineCounts
  readonly branchTokens: number
  readonly windowStart: number
  readonly windowEnd: number
  readonly ticks: readonly number[]
  readonly tickPositions: readonly number[]
  readonly tickMarks: readonly TimelineTickMark[]
  readonly segments: readonly TimelineSegment[]
  readonly gaps: readonly TimelineGap[]
  readonly overview: TimelineOverview
  readonly activeDurationMs: number
  readonly omittedDurationMs: number
  readonly wallDurationMs: number
  readonly inactivityGapMs: number
  readonly gapWidthRatio: number
  readonly nowRatio: number
  readonly ratioOf: (at: number) => number
  readonly activeElapsedOf: (at: number) => number
  readonly linearRatioOf: (at: number) => number
}

const TICK_COUNT = 5
const MAX_MAIN_DELIVERY_LABELS = 6
const TERMINAL_EVENT_WINDOW_MS = 10_000
const GHOST_MIN_RATIO = 16
const GHOST_START_RATIO = 0.8
const GHOST_GAP_BEFORE_EVENT_RATIO = 1
const TIMELINE_MAX_TOTAL_GAP_RATIO = 60

/** A session break is inserted when consecutive recorded timestamps are farther apart than this threshold. */
export const TIMELINE_INACTIVITY_GAP_MS = 5 * 60_000
/** Each collapsed idle span takes this fixed percentage of the broken axis. */
export const TIMELINE_GAP_WIDTH_RATIO = 4

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function round2(value: number): number {
  return Math.round(value * 100) / 100
}

function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim()
  return trimmed ? trimmed : undefined
}

export function isTimelineActive(model: WorkbenchModel): boolean {
  for (const node of model.nodes.values()) if (node.status === "running") return true
  return false
}

function formatElapsedTick(deltaMs: number): string {
  const seconds = Math.max(0, Math.round(deltaMs / 1000))
  if (seconds < 60) return `+${seconds}s`
  const totalMinutes = Math.round(seconds / 60)
  if (totalMinutes < 60) return `+${totalMinutes}m`
  const hours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  return minutes === 0 ? `+${hours}h` : `+${hours}h ${minutes}m`
}

/** Compact duration for collapsed gaps and focus/context totals: 45s, 12m, 2h 15m, 1d 4h. */
export function formatTimelineDuration(deltaMs: number): string {
  if (!Number.isFinite(deltaMs) || deltaMs <= 0) return "0s"
  const seconds = Math.max(0, Math.round(deltaMs / 1000))
  if (seconds < 60) return `${seconds}s`
  const totalMinutes = Math.round(seconds / 60)
  if (totalMinutes < 60) return `${totalMinutes}m`
  const totalHours = Math.round(totalMinutes / 60)
  if (totalHours < 24) {
    const hours = Math.floor(totalMinutes / 60)
    const minutes = totalMinutes % 60
    return minutes === 0 ? `${hours}h` : `${hours}h ${minutes}m`
  }
  const days = Math.floor(totalHours / 24)
  const hours = totalHours % 24
  return hours === 0 ? `${days}d` : `${days}d ${hours}h`
}

/** Start and end ticks show wall-clock time; ticks between them show active elapsed time (omitted gaps excluded). */
export function timelineTickLabel(
  model: Pick<TimelineModel, "windowStart" | "windowEnd" | "ticks"> & {
    readonly tickMarks?: readonly TimelineTickMark[]
  },
  index: number,
  locale?: string,
): string {
  const tick = model.ticks[index]
  if (tick === undefined) return ""
  if (index === 0) return formatClock(model.windowStart, locale)
  if (index === model.ticks.length - 1) return formatClock(model.windowEnd, locale)
  const activeElapsedMs = model.tickMarks?.[index]?.activeElapsedMs
  return formatElapsedTick(activeElapsedMs ?? tick - model.windowStart)
}

type RawTimelineSession = {
  startAt: number
  endAt: number
}

type ExactTimelineSegment = {
  startAt: number
  endAt: number
  durationMs: number
  activeStartMs: number
  activeEndMs: number
  startRatio: number
  endRatio: number
}

type ExactTimelineGap = {
  startAt: number
  endAt: number
  omittedMs: number
  startRatio: number
  endRatio: number
  activeBeforeMs: number
}

function normalizeInactivityGapMs(value: number | undefined): number {
  if (value === undefined) return TIMELINE_INACTIVITY_GAP_MS
  return Number.isFinite(value) && value > 0 ? value : TIMELINE_INACTIVITY_GAP_MS
}

function uniqueTimelineAnchors(
  timestamps: readonly number[],
  windowStart: number,
  windowEnd: number,
  gapMs: number,
): RawTimelineSession[] {
  const values = [...new Set(timestamps.filter((value) => Number.isFinite(value) && value >= windowStart && value <= windowEnd))]
  values.sort((left, right) => left - right)
  if (values.length === 0 || values[0]! > windowStart) values.unshift(windowStart)
  const sessions: RawTimelineSession[] = []
  let sessionStart = values[0]!
  let previous = values[0]!
  for (let index = 1; index < values.length; index++) {
    const current = values[index]!
    if (current - previous > gapMs) {
      sessions.push({ startAt: sessionStart, endAt: previous })
      sessionStart = current
    }
    previous = current
  }
  sessions.push({ startAt: sessionStart, endAt: previous })
  // The active NOW tail belongs to the final session instead of opening a synthetic zero-width segment.
  const tail = sessions[sessions.length - 1]!
  if (tail.endAt < windowEnd) tail.endAt = windowEnd
  return sessions
}

/**
 * Build the monotonic broken time scale: sessionization splits recorded timestamps at inactivity gaps, each idle
 * span becomes a fixed-width break, and active segments share the remaining width linearly by active duration.
 */
export function buildTimelineTimeScale(input: {
  readonly timestamps: readonly number[]
  readonly windowStart: number
  readonly windowEnd: number
  readonly inactivityGapMs?: number
}): TimelineTimeScale {
  const windowStart = Number.isFinite(input.windowStart) ? input.windowStart : 0
  const windowEnd = Number.isFinite(input.windowEnd) ? Math.max(windowStart, input.windowEnd) : windowStart
  const inactivityGapMs = normalizeInactivityGapMs(input.inactivityGapMs)
  const wallDurationMs = Math.max(0, windowEnd - windowStart)
  let rawSessions = uniqueTimelineAnchors(input.timestamps, windowStart, windowEnd, inactivityGapMs)
  let activeDurationMs = rawSessions.reduce((sum, session) => sum + Math.max(0, session.endAt - session.startAt), 0)
  // Without any positive-duration session there is nothing to focus, so keep the measured window linear instead of
  // giving every point anchor a full-width zero-duration segment.
  if (activeDurationMs <= 0 && wallDurationMs > 0) {
    rawSessions = [{ startAt: windowStart, endAt: windowEnd }]
    activeDurationMs = wallDurationMs
  }
  const pointOnly = activeDurationMs <= 0
  const omittedDurationMs = Math.max(0, wallDurationMs - activeDurationMs)
  const gapCount = Math.max(0, rawSessions.length - 1)
  const gapWidthRatio =
    gapCount === 0 ? 0 : Math.min(TIMELINE_GAP_WIDTH_RATIO, TIMELINE_MAX_TOTAL_GAP_RATIO / gapCount)
  const activeAreaRatio = Math.max(0, 100 - gapWidthRatio * gapCount)

  const linearRatioOf = (at: number): number => {
    if (wallDurationMs <= 0) return 50
    if (!Number.isFinite(at)) return 50
    return round2(clamp(((at - windowStart) / wallDurationMs) * 100, 0, 100))
  }

  const exactSegments: ExactTimelineSegment[] = []
  const exactGaps: ExactTimelineGap[] = []
  const segments: TimelineSegment[] = []
  const gaps: TimelineGap[] = []
  let cursor = 0
  let activeCursor = 0
  for (let index = 0; index < rawSessions.length; index++) {
    const session = rawSessions[index]!
    const durationMs = Math.max(0, session.endAt - session.startAt)
    const width = pointOnly ? 0 : (durationMs / activeDurationMs) * activeAreaRatio
    const startRatio = pointOnly ? 50 : cursor
    const endRatio = pointOnly ? 50 : cursor + width
    const roundedStart = round2(startRatio)
    const roundedEnd = round2(endRatio)
    const activeStartMs = activeCursor
    const activeEndMs = activeCursor + durationMs
    exactSegments.push({
      startAt: session.startAt,
      endAt: session.endAt,
      durationMs,
      activeStartMs,
      activeEndMs,
      startRatio,
      endRatio,
    })
    segments.push({
      index,
      startAt: session.startAt,
      endAt: session.endAt,
      durationMs,
      activeStartMs,
      activeEndMs,
      startRatio: roundedStart,
      endRatio: roundedEnd,
      widthRatio: round2(roundedEnd - roundedStart),
      overviewStartRatio: linearRatioOf(session.startAt),
      overviewEndRatio: linearRatioOf(session.endAt),
    })
    cursor = endRatio
    activeCursor = activeEndMs
    if (index < rawSessions.length - 1) {
      const next = rawSessions[index + 1]!
      const omittedMs = Math.max(0, next.startAt - session.endAt)
      const gapStartRatio = cursor
      const gapEndRatio = cursor + gapWidthRatio
      exactGaps.push({
        startAt: session.endAt,
        endAt: next.startAt,
        omittedMs,
        startRatio: gapStartRatio,
        endRatio: gapEndRatio,
        activeBeforeMs: activeEndMs,
      })
      gaps.push({
        index,
        afterSegmentIndex: index,
        beforeSegmentIndex: index + 1,
        startAt: session.endAt,
        endAt: next.startAt,
        omittedMs,
        startRatio: round2(gapStartRatio),
        endRatio: round2(gapEndRatio),
        widthRatio: round2(gapWidthRatio),
        overviewStartRatio: linearRatioOf(session.endAt),
        overviewEndRatio: linearRatioOf(next.startAt),
      })
      cursor = gapEndRatio
    }
  }

  const ratioOf = (at: number): number => {
    if (activeDurationMs <= 0) return 50
    if (!Number.isFinite(at)) return 50
    if (at <= windowStart) return 0
    if (at >= windowEnd) return 100
    for (const segment of exactSegments) {
      if (at >= segment.startAt && at <= segment.endAt) {
        if (segment.durationMs <= 0) return round2(segment.startRatio)
        const progress = clamp((at - segment.startAt) / segment.durationMs, 0, 1)
        return round2(clamp(segment.startRatio + progress * (segment.endRatio - segment.startRatio), 0, 100))
      }
    }
    for (const gap of exactGaps) {
      if (at > gap.startAt && at < gap.endAt) {
        const progress = gap.omittedMs > 0 ? clamp((at - gap.startAt) / gap.omittedMs, 0, 1) : 0
        return round2(clamp(gap.startRatio + progress * (gap.endRatio - gap.startRatio), 0, 100))
      }
    }
    return at <= windowStart ? 0 : 100
  }

  const activeElapsedOf = (at: number): number => {
    if (activeDurationMs <= 0) return 0
    if (!Number.isFinite(at) || at <= windowStart) return 0
    if (at >= windowEnd) return activeDurationMs
    for (const segment of exactSegments) {
      if (at >= segment.startAt && at <= segment.endAt) {
        if (segment.durationMs <= 0) return segment.activeStartMs
        const progress = clamp((at - segment.startAt) / segment.durationMs, 0, 1)
        return segment.activeStartMs + progress * segment.durationMs
      }
    }
    for (const gap of exactGaps) {
      if (at > gap.startAt && at < gap.endAt) return gap.activeBeforeMs
    }
    return at <= windowStart ? 0 : activeDurationMs
  }

  const atActiveElapsed = (elapsedMs: number): number => {
    if (activeDurationMs <= 0) return windowStart
    const target = clamp(Number.isFinite(elapsedMs) ? elapsedMs : 0, 0, activeDurationMs)
    if (target <= 0) return windowStart
    if (target >= activeDurationMs) return windowEnd
    for (const segment of exactSegments) {
      if (target <= segment.activeEndMs) {
        if (segment.durationMs <= 0) return segment.startAt
        return segment.startAt + clamp(target - segment.activeStartMs, 0, segment.durationMs)
      }
    }
    return windowEnd
  }

  return {
    windowStart,
    windowEnd,
    inactivityGapMs,
    gapWidthRatio,
    activeDurationMs,
    omittedDurationMs,
    wallDurationMs,
    segments,
    gaps,
    ratioOf,
    activeElapsedOf,
    atActiveElapsed,
    linearRatioOf,
  }
}

function isBranchNode(node: WorkbenchNode, rootID: string): boolean {
  return node.id !== rootID && (node.kind === "fork" || node.kind === "subagent")
}

function branchKind(node: WorkbenchNode): TimelineBranchKind {
  return node.kind === "fork" ? "fork" : "fresh"
}

function timelineStatus(status: WorkbenchStatus, hasUndeliveredMessage: boolean): TimelineBranchStatus {
  if (status === "running" || status === "succeeded" || status === "failed" || status === "interrupted") return status
  return hasUndeliveredMessage ? "waiting" : "idle"
}

function branchSubtitle(node: WorkbenchNode): string {
  const name = nonEmpty(node.name) ?? node.id
  const title = nonEmpty(node.title)
  if (title && title !== name) return title
  const model = [nonEmpty(node.agent), nonEmpty(node.model)].filter((part): part is string => part !== undefined)
  if (model.length > 0) return model.join(" · ")
  return nonEmpty(node.workspace.label) ?? ""
}

function modelLabel(node: WorkbenchNode): string | undefined {
  const model = nonEmpty(node.model)
  if (!model) return nonEmpty(node.agent)
  const variant = nonEmpty(node.variant)
  return variant ? `${model} · ${variant}` : model
}

function activityContent(item: ShadowCloneActivityItem): string | undefined {
  const content = nonEmpty(item.content)
  return content
}

function activityTone(kind: "message" | "completion", inbound: boolean): TimelineTone {
  if (inbound) return "neutral"
  return kind === "completion" ? "success" : "message"
}

function sortBranches(branches: readonly TimelineBranch[]): TimelineBranch[] {
  const rank: Record<TimelineBranchStatus, number> = {
    waiting: 0,
    running: 1,
    idle: 2,
    failed: 3,
    interrupted: 4,
    succeeded: 5,
  }
  return [...branches].sort(
    (left, right) =>
      rank[left.status] - rank[right.status] ||
      left.startAt - right.startAt ||
      left.id.localeCompare(right.id),
  )
}

/** Build the fork-track timeline from the explicit members and activity; unknown/missing timestamps fall back safely. */
export function buildTimelineModel(input: {
  readonly model: WorkbenchModel
  readonly snapshot: ShadowCloneSnapshot
  readonly inactivityGapMs?: number
}): TimelineModel {
  const { model, snapshot } = input
  const rootID = model.rootID
  const rootNode = model.nodes.get(rootID)
  const memberByID = new Map(snapshot.members.map((member) => [member.sessionID, member]))

  const branchNodes = [...model.nodes.values()].filter((node) => isBranchNode(node, rootID))
  const branchIDs = new Set(branchNodes.map((node) => node.id))
  const missingTimeFallback = rootNode && rootNode.created > 0 ? rootNode.created : snapshot.changedAt

  const startAtOf = (node: WorkbenchNode): number => {
    const created = node.created > 0 ? node.created : (memberByID.get(node.id)?.createdAt ?? 0)
    return created > 0 ? created : missingTimeFallback
  }
  const updatedAtOf = (node: WorkbenchNode): number => {
    const updated = node.updated > 0 ? node.updated : (memberByID.get(node.id)?.updatedAt ?? 0)
    return updated > 0 ? updated : startAtOf(node)
  }

  // Root-targeted messages/completions are the only activity that crosses into the main session.
  const allBranchActivity = model.activity.filter(
    (item) =>
      (item.kind === "message" || item.kind === "completion") &&
      ((item.actorSessionID !== undefined && branchIDs.has(item.actorSessionID)) ||
        (item.targetSessionID !== undefined && branchIDs.has(item.targetSessionID))),
  )
  const rootActivity = model.activity.filter(
    (item) =>
      (item.kind === "message" || item.kind === "completion") &&
      item.targetSessionID === rootID &&
      item.actorSessionID !== undefined &&
      item.actorSessionID !== rootID &&
      branchIDs.has(item.actorSessionID),
  )

  // The window covers the recorded task itself: from its earliest timestamp to the last recorded message/event.
  const recorded: number[] = []
  const remember = (value: number | undefined): void => {
    if (value !== undefined && Number.isFinite(value) && value > 0) recorded.push(value)
  }
  // With root messages, round boundaries are authoritative for the root timeline; a later session updated/idle
  // timestamp from metadata must not stretch the axis past the final round's completion and idle marker.
  if (rootNode && model.rounds.length === 0) {
    remember(rootNode.created)
    remember(rootNode.startedAt)
    remember(rootNode.lastMessageAt)
    remember(rootNode.endedAt ?? rootNode.updated)
  }
  for (const node of branchNodes) {
    remember(startAtOf(node))
    remember(node.lastMessageAt)
    remember(updatedAtOf(node))
    remember(node.endedAt)
  }
  for (const item of [...allBranchActivity, ...rootActivity]) remember(item.at)
  for (const round of model.rounds) {
    remember(round.startAt)
    remember(round.status === "completed" ? round.completedAt : round.latestAt)
    remember(round.latestAt)
  }

  const earliest = recorded.length === 0 ? undefined : Math.min(...recorded)
  const latestRecorded = recorded.length === 0 ? undefined : Math.max(...recorded)
  const active = isTimelineActive(model)
  const firstRound = model.rounds[0]
  const windowStart = firstRound ? firstRound.startAt : (earliest ?? snapshot.changedAt)
  const windowEnd = Math.max(windowStart, latestRecorded ?? windowStart)
  const scale = buildTimelineTimeScale({
    timestamps: recorded,
    windowStart,
    windowEnd,
    inactivityGapMs: input.inactivityGapMs,
  })
  const {
    segments,
    gaps,
    ratioOf,
    activeElapsedOf,
    linearRatioOf,
    activeDurationMs,
    omittedDurationMs,
    wallDurationMs,
    inactivityGapMs,
    gapWidthRatio,
  } = scale
  const tickMarks: TimelineTickMark[] = []
  if (activeDurationMs <= 0) {
    tickMarks.push({ at: windowStart, position: ratioOf(windowStart), activeElapsedMs: 0 })
  } else {
    for (let index = 0; index < TICK_COUNT; index++) {
      if (index === 0) {
        tickMarks.push({ at: windowStart, position: ratioOf(windowStart), activeElapsedMs: 0 })
      } else if (index === TICK_COUNT - 1) {
        tickMarks.push({ at: windowEnd, position: ratioOf(windowEnd), activeElapsedMs: activeDurationMs })
      } else {
        const targetActiveMs = (activeDurationMs * index) / (TICK_COUNT - 1)
        const at = scale.atActiveElapsed(targetActiveMs)
        tickMarks.push({ at, position: ratioOf(at), activeElapsedMs: targetActiveMs })
      }
    }
  }
  const ticks = tickMarks.map((mark) => mark.at)
  const tickPositions = tickMarks.map((mark) => mark.position)
  const nowRatio = ratioOf(windowEnd)

  const timelineRound = (
    source: {
      readonly id: string
      readonly startAt: number
      readonly endAt: number
      readonly status: "completed" | "active"
      readonly outcome?: WorkbenchRoundOutcome
    },
    index: number,
    final: boolean,
  ): TimelineRound => ({
    id: source.id,
    index,
    status: source.status,
    startAt: source.startAt,
    endAt: source.endAt,
    startRatio: ratioOf(source.startAt),
    endRatio: ratioOf(source.endAt),
    durationMs: Math.max(0, source.endAt - source.startAt),
    final,
    ...(source.outcome ? { outcome: source.outcome } : {}),
  })

  const timelineRounds: TimelineRound[] = []
  if (model.rounds.length > 0) {
    for (let index = 0; index < model.rounds.length; index++) {
      const round = model.rounds[index]!
      const endAt = round.status === "completed" ? round.completedAt : round.latestAt
      const final = index === model.rounds.length - 1 && round.status === "completed" && !active
      timelineRounds.push(
        timelineRound(
          {
            id: round.id,
            startAt: round.startAt,
            endAt,
            status: round.status,
            outcome: round.status === "completed" ? round.outcome : undefined,
          },
          index + 1,
          final,
        ),
      )
    }
  } else {
    timelineRounds.push(
      timelineRound(
        {
          id: "fallback",
          startAt: windowStart,
          endAt: windowEnd,
          status: active ? "active" : "completed",
          outcome: active ? undefined : rootNode?.outcome,
        },
        1,
        !active,
      ),
    )
  }
  const finalIdle = timelineRounds.length > 0 && timelineRounds[timelineRounds.length - 1]!.final

  const attention: TimelineAttentionItem[] = []
  const unsorted: TimelineBranch[] = []

  for (const node of branchNodes) {
    const kind = branchKind(node)
    const startAt = startAtOf(node)
    const updatedAt = updatedAtOf(node)
    const parentID = kind === "fork" ? (node.forkOfSessionID ?? node.parentID) : node.parentID
    const parentNode = parentID ? model.nodes.get(parentID) : undefined
    const parentKind: TimelineBranchKind | "root" | undefined =
      parentID === undefined
        ? undefined
        : parentID === rootID
          ? "root"
          : parentNode
            ? branchKind(parentNode)
            : undefined

    const branchRootMessages = rootActivity.filter((item) => item.actorSessionID === node.id)
    const hasUndeliveredMessage = branchRootMessages.some((item) => item.kind === "message" && item.deliveredAt === undefined)
    const status = timelineStatus(node.status, hasUndeliveredMessage)

    // Events on the branch lane: start point, real activity involving this branch, then a terminal marker when needed.
    const events: Omit<TimelineBranchEvent, "position">[] = [
      {
        id: `${node.id}:start`,
        at: startAt,
        kind: kind === "fork" ? "fork" : "fresh",
        tone: kind === "fork" ? "fork" : "fresh",
      },
    ]

    const activityEvents = allBranchActivity
      .filter(
        (item) =>
          item.actorSessionID === node.id ||
          (item.targetSessionID === node.id && item.actorSessionID !== undefined && item.actorSessionID !== rootID),
      )
      .map((item): Omit<TimelineBranchEvent, "position"> => {
        const inbound = item.actorSessionID !== node.id
        const activityKind: "message" | "completion" = item.kind === "completion" ? "completion" : "message"
        return {
          id: item.id,
          at: item.at,
          kind: activityKind,
          tone: activityTone(activityKind, inbound),
          ...(activityContent(item) ? { content: activityContent(item) } : {}),
          ...(item.targetSessionID ? { targetSessionID: item.targetSessionID } : {}),
          ...(item.targetName ? { targetName: item.targetName } : {}),
        }
      })
    events.push(...activityEvents)

    events.sort((left, right) => left.at - right.at || left.id.localeCompare(right.id))
    const lastActivity = events[events.length - 1]
    const observedEndAt = Math.max(startAt, updatedAt, node.lastMessageAt ?? 0, lastActivity?.at ?? startAt)

    let endAt: number
    if (status === "running") {
      endAt = windowEnd
    } else if (status === "idle" || status === "waiting") {
      endAt = observedEndAt
    } else {
      endAt = Math.max(observedEndAt, node.endedAt ?? 0)
    }

    if (status === "failed" || status === "interrupted") {
      // Drop a completion notice that lands at the same moment as the failure marker; the failure marker carries it.
      for (let index = events.length - 1; index >= 0; index--) {
        const event = events[index]!
        if (event.kind === "completion" && endAt - event.at <= TERMINAL_EVENT_WINDOW_MS) events.splice(index, 1)
      }
      events.push({
        id: `${node.id}:terminal`,
        at: endAt,
        kind: status === "failed" ? "failed" : "interrupted",
        tone: "danger",
      })
    } else if (status === "succeeded") {
      const hasCompletion = events.some((event) => event.kind === "completion")
      if (!hasCompletion) {
        events.push({
          id: `${node.id}:terminal`,
          at: endAt,
          kind: "completed",
          tone: "success",
        })
      }
    }

    events.sort((left, right) => left.at - right.at || left.id.localeCompare(right.id))

    const projectedEvents: TimelineBranchEvent[] = events.map((event) => ({
      ...event,
      position: ratioOf(event.at),
    }))
    const terminalLastEvent = projectedEvents[projectedEvents.length - 1]
    const effectiveEnd = Math.max(endAt, terminalLastEvent?.at ?? endAt)
    const effectiveStart = Math.min(startAt, terminalLastEvent?.at ?? startAt)
    const startRatio = ratioOf(effectiveStart)
    const endRatio = status === "running" ? nowRatio : ratioOf(effectiveEnd)
    const ghostStartRatio = GHOST_START_RATIO
    const ghostEndRatio = round2(Math.max(ghostStartRatio, startRatio - GHOST_GAP_BEFORE_EVENT_RATIO))

    const branch: TimelineBranch = {
      id: node.id,
      name: nonEmpty(node.name) ?? node.id,
      kind,
      subtitle: branchSubtitle(node),
      status,
      archived: node.archived,
      startAt: effectiveStart,
      endAt: effectiveEnd,
      elapsedMs: Math.max(0, effectiveEnd - effectiveStart),
      startRatio,
      endRatio,
      ghost: startRatio > GHOST_MIN_RATIO,
      ghostStartRatio,
      ghostEndRatio,
      events: projectedEvents,
      ...(parentID ? { parentID } : {}),
      ...(parentNode ? { parentName: parentNode.name } : {}),
      ...(parentKind ? { parentKind } : {}),
      ...(node.boundaryMessageID ? { boundaryMessageID: node.boundaryMessageID } : {}),
      ...(modelLabel(node) ? { model: modelLabel(node) } : {}),
      tokens: node.totalTokens,
      ...(node.workspace.label ? { workspaceLabel: node.workspace.label } : {}),
      workspaceIsolated: node.workspace.isolated,
    }
    unsorted.push(branch)

    if (status === "failed" || status === "interrupted") {
      const latestContent = [...projectedEvents].reverse().find((event) => event.content !== undefined)?.content
      attention.push({
        id: `${status}:${node.id}`,
        branchID: node.id,
        branchName: branch.name,
        kind: status,
        at: effectiveEnd,
        ...(latestContent ? { content: latestContent } : {}),
      })
    } else if (status === "waiting") {
      const pending = [...branchRootMessages]
        .reverse()
        .find((item) => item.kind === "message" && item.deliveredAt === undefined)
      if (pending) {
        const content = activityContent(pending)
        attention.push({
          id: `message:${pending.id}`,
          branchID: node.id,
          branchName: branch.name,
          kind: "message",
          at: pending.at,
          ...(content ? { content } : {}),
        })
      }
    }
  }

  const branches = sortBranches(unsorted)
  const branchByID = new Map(branches.map((branch) => [branch.id, branch]))

  // Receipts are the messages/completions addressed to the root session; main events mirror only the latest few.
  const rawReceipts = [...rootActivity].sort((left, right) => left.at - right.at || left.id.localeCompare(right.id))
  const receipts: TimelineReceipt[] = rawReceipts.map((item) => {
    const content = activityContent(item)
    const actorID = item.actorSessionID ?? ""
    const branchName =
      branchByID.get(actorID)?.name ?? nonEmpty(item.actorName) ?? memberByID.get(actorID)?.name ?? actorID
    return {
      id: item.id,
      at: item.at,
      position: ratioOf(item.at),
      branchID: actorID,
      branchName,
      kind: item.kind === "completion" ? "completion" : "message",
      ...(content ? { content } : {}),
      delivered: item.deliveredAt !== undefined,
    }
  })

  const forkBranches = branches.filter((branch) => branch.kind === "fork")
  const forkPositions = [...new Set(forkBranches.map((branch) => branch.startRatio))].sort((a, b) => a - b)

  const mainEvents: TimelineMainEvent[] = []
  if (forkBranches.length > 0) {
    const firstFork = Math.min(...forkBranches.map((branch) => branch.startAt))
    mainEvents.push({
      id: "main:forks",
      at: firstFork,
      position: ratioOf(firstFork),
      kind: "fork",
      tone: "fork",
      count: forkBranches.length,
      delivered: true,
      row: "up",
    })
  }
  const recentReceipts = receipts.slice(-MAX_MAIN_DELIVERY_LABELS)
  for (let index = 0; index < recentReceipts.length; index++) {
    const receipt = recentReceipts[index]!
    mainEvents.push({
      id: `main:${receipt.id}`,
      at: receipt.at,
      position: receipt.position,
      kind: receipt.kind,
      tone: receipt.kind === "completion" ? "success" : "message",
      branchID: receipt.branchID,
      branchName: receipt.branchName,
      ...(receipt.content ? { content: receipt.content } : {}),
      delivered: receipt.delivered,
      row: index % 2 === 0 ? "down" : "up",
    })
  }
  mainEvents.sort((left, right) => left.at - right.at || left.id.localeCompare(right.id))

  attention.sort((left, right) => {
    const priority = (item: TimelineAttentionItem): number => (item.kind === "message" ? 1 : 0)
    return priority(left) - priority(right) || right.at - left.at || left.id.localeCompare(right.id)
  })

  const overview: TimelineOverview = {
    segments: segments.map((segment) => ({
      index: segment.index,
      startAt: segment.startAt,
      endAt: segment.endAt,
      durationMs: segment.durationMs,
      startRatio: segment.overviewStartRatio,
      endRatio: segment.overviewEndRatio,
    })),
    gaps: gaps.map((gap) => ({
      index: gap.index,
      startAt: gap.startAt,
      endAt: gap.endAt,
      omittedMs: gap.omittedMs,
      startRatio: gap.overviewStartRatio,
      endRatio: gap.overviewEndRatio,
    })),
    forkPositions: [...new Set(forkBranches.map((branch) => linearRatioOf(branch.startAt)))].sort(
      (left, right) => left - right,
    ),
    returnPositions: receipts.map((receipt) => linearRatioOf(receipt.at)),
  }

  const count = (predicate: (branch: TimelineBranch) => boolean): number => branches.filter(predicate).length
  return {
    rootID,
    rounds: timelineRounds,
    finalIdle,
    branches,
    branchByID,
    mainEvents,
    forkPositions,
    receipts,
    attention,
    counts: {
      active: count((branch) => branch.status === "running"),
      attention: attention.length,
      returned: count((branch) => branch.status === "succeeded"),
      total: branches.length,
      forks: count((branch) => branch.kind === "fork"),
      fresh: count((branch) => branch.kind === "fresh"),
    },
    branchTokens: branches.reduce((sum, branch) => sum + branch.tokens, 0),
    windowStart,
    windowEnd,
    ticks,
    tickPositions,
    tickMarks,
    segments,
    gaps,
    overview,
    activeDurationMs,
    omittedDurationMs,
    wallDurationMs,
    inactivityGapMs,
    gapWidthRatio,
    nowRatio,
    ratioOf,
    activeElapsedOf,
    linearRatioOf,
  }
}
