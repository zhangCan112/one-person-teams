// Pure projection from the workbench model and snapshot into the "fork tracks" timeline: Fork clones inherit the
// main-session prefix, fresh subagents start from a clean context, and only root-targeted messages/completions
// cross the boundary. Everything here is read-only metadata; no transcripts are copied into the main session.

import type { ShadowCloneActivityItem, ShadowCloneSnapshot } from "./codec"
import { formatClock, type WorkbenchModel, type WorkbenchNode, type WorkbenchStatus } from "./workbench-model"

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
}

const TICK_COUNT = 5
const MAX_MAIN_DELIVERY_LABELS = 6
const TERMINAL_EVENT_WINDOW_MS = 10_000
const GHOST_MIN_RATIO = 16
const EVENT_MARGIN_RATIO = 1.5
const EVENT_MAX_RATIO = 98.5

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

/** Start and end ticks show wall-clock time; ticks between them show elapsed time since the start. */
export function timelineTickLabel(
  model: Pick<TimelineModel, "windowStart" | "windowEnd" | "ticks">,
  index: number,
  locale?: string,
): string {
  const tick = model.ticks[index]
  if (tick === undefined) return ""
  if (index === 0) return formatClock(model.windowStart, locale)
  if (index === model.ticks.length - 1) return formatClock(model.windowEnd, locale)
  return formatElapsedTick(tick - model.windowStart)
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
  if (rootNode) {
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

  const earliest = recorded.length === 0 ? undefined : Math.min(...recorded)
  const latestRecorded = recorded.length === 0 ? undefined : Math.max(...recorded)
  const active = isTimelineActive(model)
  const windowStart = earliest ?? snapshot.changedAt
  const windowEnd = active
    ? Math.max(windowStart, Date.now(), latestRecorded ?? windowStart)
    : Math.max(windowStart, latestRecorded ?? windowStart)
  const duration = windowEnd - windowStart
  const ticks: number[] = []
  for (let index = 0; index < TICK_COUNT; index++) {
    ticks.push(
      index === 0
        ? windowStart
        : index === TICK_COUNT - 1
          ? windowEnd
          : windowStart + (duration * index) / (TICK_COUNT - 1),
    )
  }
  const ratioOf = (at: number): number =>
    duration <= 0 ? 50 : round2(clamp(((at - windowStart) / duration) * 100, EVENT_MARGIN_RATIO, EVENT_MAX_RATIO))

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
    const endRatio = status === "running" ? 100 : ratioOf(effectiveEnd)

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

  const count = (predicate: (branch: TimelineBranch) => boolean): number => branches.filter(predicate).length
  return {
    rootID,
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
  }
}
