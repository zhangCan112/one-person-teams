import type { SessionInfo } from "@opencode/client/promise"

export const STORAGE_SCAN_TIMEOUT_MS = 30_000
export const STORAGE_DELETE_TIMEOUT_MS = 120_000

export const DEFAULT_RETENTION_DAYS = 30
export const MIN_RETENTION_DAYS = 1
export const MAX_RETENTION_DAYS = 3650

const DAY_MS = 86_400_000

export type CleanupMember = { readonly sessionID: string; readonly directory?: string }

export type CleanupTarget = {
  readonly sessionID: string
  readonly updated: number
  /** Sessions removed with this root: the root plus all of its descendants. */
  readonly members: readonly CleanupMember[]
}

export type CleanupPlan = {
  readonly cutoff: number
  readonly rootCount: number
  readonly sessionCount: number
  readonly subagentCount: number
  readonly skippedActiveRoots: number
  readonly totalSessionCount: number
  readonly targets: readonly CleanupTarget[]
}

export type StorageUsage = {
  readonly totalBytes: number
  readonly databaseBytes: number
  readonly snapshotBytes: number
  readonly otherBytes: number
  readonly measuredAt: number
}

export type StorageEstimate = {
  readonly currentBytes: number
  /** Estimated bytes of selected session data that deletion frees for reuse inside the database. */
  readonly cleanableBytes: number
  /** Disk usage after cleanup stays the same: deleting rows does not shrink the SQLite file. */
  readonly diskAfterBytes: number
}

export type CleanupResult = {
  readonly deletedRoots: number
  readonly deletedSessions: number
  readonly failedRoots: number
  readonly firstError?: string
}

export type StorageCleanupFailure = { readonly kind: "failed"; readonly message: string } | { readonly kind: "timeout" }

type StateBase = {
  readonly serverKey: string
  readonly days: number
  readonly issued: number
  readonly lastResult?: CleanupResult
  readonly usage?: StorageUsage
}

export type StorageCleanupState =
  | (StateBase & { readonly status: "loading"; readonly attempt: number })
  | (StateBase & { readonly status: "unavailable"; readonly attempt: number; readonly failure: StorageCleanupFailure })
  | (StateBase & { readonly status: "ready"; readonly attempt: number; readonly plan: CleanupPlan })
  | (StateBase & {
      readonly status: "running"
      readonly scanAttempt: number
      readonly plan: CleanupPlan
      readonly attempt: number
      readonly index: number
      readonly completed: number
      readonly deletedSessions: number
      readonly failed: number
      readonly firstError?: string
    })

export type StorageCleanupEvent =
  | { readonly type: "server.synced"; readonly serverKey: string }
  | { readonly type: "days.changed"; readonly days: number }
  | { readonly type: "retry.requested" }
  | { readonly type: "scan.succeeded"; readonly attempt: number; readonly plan: CleanupPlan; readonly usage?: StorageUsage }
  | { readonly type: "scan.failed"; readonly attempt: number; readonly message: string }
  | { readonly type: "scan.timed-out"; readonly attempt: number }
  | { readonly type: "cleanup.started" }
  | { readonly type: "delete.succeeded"; readonly attempt: number; readonly sessionID: string }
  | { readonly type: "delete.failed"; readonly attempt: number; readonly sessionID: string; readonly message: string }

export type StorageCleanupEffect =
  | {
      readonly type: "scan"
      readonly attempt: number
      readonly serverKey: string
      readonly days: number
      readonly timeoutMs: number
      readonly refreshUsage: boolean
    }
  | { readonly type: "remove"; readonly attempt: number; readonly serverKey: string; readonly sessionID: string }

export type StorageCleanupTransition = {
  readonly state: StorageCleanupState
  readonly effects: readonly StorageCleanupEffect[]
}

const NONE: readonly StorageCleanupEffect[] = []

export function isValidRetentionDays(days: number): boolean {
  return Number.isInteger(days) && days >= MIN_RETENTION_DAYS && days <= MAX_RETENTION_DAYS
}

export function createStorageCleanupState(
  serverKey: string,
  days: number = DEFAULT_RETENTION_DAYS,
  lastResult?: CleanupResult,
): StorageCleanupState {
  return { status: "loading", serverKey, days, issued: 1, attempt: 1, ...(lastResult ? { lastResult } : {}) }
}

function startScan(
  serverKey: string,
  days: number,
  issued: number,
  lastResult?: CleanupResult,
  usage?: StorageUsage,
  refreshUsage = false,
): StorageCleanupTransition {
  return {
    state: {
      status: "loading",
      serverKey,
      days,
      issued,
      attempt: issued,
      ...(lastResult ? { lastResult } : {}),
      ...(usage ? { usage } : {}),
    },
    effects: [
      { type: "scan", attempt: issued, serverKey, days, timeoutMs: STORAGE_SCAN_TIMEOUT_MS, refreshUsage },
    ],
  }
}

export function initialScanEffect(state: StorageCleanupState): readonly StorageCleanupEffect[] {
  if (state.status !== "loading") return NONE

  return [
    {
      type: "scan",
      attempt: state.attempt,
      serverKey: state.serverKey,
      days: state.days,
      timeoutMs: STORAGE_SCAN_TIMEOUT_MS,
      refreshUsage: false,
    },
  ]
}

export function transitionStorageCleanup(
  state: StorageCleanupState,
  event: StorageCleanupEvent,
): StorageCleanupTransition {
  if (event.type === "server.synced") {
    if (event.serverKey === state.serverKey) return { state, effects: NONE }

    return startScan(event.serverKey, state.days, state.issued + 1, state.lastResult)
  }

  if (event.type === "days.changed") {
    if (state.status === "running" || !isValidRetentionDays(event.days) || event.days === state.days) {
      return { state, effects: NONE }
    }

    return startScan(state.serverKey, event.days, state.issued + 1, state.lastResult, state.usage)
  }

  if (event.type === "retry.requested") {
    if (state.status !== "unavailable") return { state, effects: NONE }

    return startScan(state.serverKey, state.days, state.issued + 1, state.lastResult, state.usage)
  }

  if (event.type === "scan.succeeded") {
    if (state.status !== "loading" || state.attempt !== event.attempt) return { state, effects: NONE }

    return {
      state: {
        status: "ready",
        serverKey: state.serverKey,
        days: state.days,
        issued: state.issued,
        attempt: state.attempt,
        plan: event.plan,
        ...(state.lastResult ? { lastResult: state.lastResult } : {}),
        ...(event.usage ?? state.usage ? { usage: event.usage ?? state.usage } : {}),
      },
      effects: NONE,
    }
  }

  if (event.type === "scan.failed" || event.type === "scan.timed-out") {
    if (state.status !== "loading" || state.attempt !== event.attempt) return { state, effects: NONE }

    const failure: StorageCleanupFailure =
      event.type === "scan.timed-out" ? { kind: "timeout" } : { kind: "failed", message: event.message }

    return {
      state: {
        status: "unavailable",
        serverKey: state.serverKey,
        days: state.days,
        issued: state.issued,
        attempt: state.attempt,
        failure,
        ...(state.lastResult ? { lastResult: state.lastResult } : {}),
        ...(state.usage ? { usage: state.usage } : {}),
      },
      effects: NONE,
    }
  }

  if (event.type === "cleanup.started") {
    if (state.status !== "ready" || state.plan.targets.length === 0) return { state, effects: NONE }

    const attempt = state.issued + 1
    const first = state.plan.targets[0]

    if (!first) return { state, effects: NONE }

    return {
      state: {
        status: "running",
        serverKey: state.serverKey,
        days: state.days,
        issued: attempt,
        scanAttempt: state.attempt,
        plan: state.plan,
        attempt,
        index: 0,
        completed: 0,
        deletedSessions: 0,
        failed: 0,
        ...(state.usage ? { usage: state.usage } : {}),
      },
      effects: [{ type: "remove", attempt, serverKey: state.serverKey, sessionID: first.sessionID }],
    }
  }

  if (event.type === "delete.succeeded" || event.type === "delete.failed") {
    if (state.status !== "running" || state.attempt !== event.attempt) return { state, effects: NONE }

    const target = state.plan.targets[state.index]

    if (!target || target.sessionID !== event.sessionID) return { state, effects: NONE }

    const ok = event.type === "delete.succeeded"
    const failed = state.failed + (ok ? 0 : 1)
    const firstError = ok ? state.firstError : (state.firstError ?? event.message)
    const deletedSessions = state.deletedSessions + (ok ? target.members.length : 0)
    const completed = state.completed + 1

    if (completed >= state.plan.targets.length) {
      const result: CleanupResult = {
        deletedRoots: completed - failed,
        deletedSessions,
        failedRoots: failed,
        ...(firstError !== undefined ? { firstError } : {}),
      }

      return startScan(state.serverKey, state.days, state.issued + 1, result, state.usage, true)
    }

    const nextIndex = state.index + 1
    const next = state.plan.targets[nextIndex]

    if (!next) return { state, effects: NONE }

    return {
      state: {
        ...state,
        index: nextIndex,
        completed,
        deletedSessions,
        failed,
        ...(firstError !== undefined ? { firstError } : {}),
      },
      effects: [{ type: "remove", attempt: state.attempt, serverKey: state.serverKey, sessionID: next.sessionID }],
    }
  }

  return { state, effects: NONE }
}

/**
 * Picks whole top-level conversation trees whose latest update is older than the cutoff. Active sessions are never
 * deleted; a tree with any active member is kept, and its root is counted in `skippedActiveRoots`.
 */
export function planCleanup(input: {
  readonly sessions: readonly SessionInfo[]
  readonly active: Readonly<Record<string, unknown>>
  readonly days: number
  readonly now: number
}): CleanupPlan {
  const cutoff = input.now - input.days * DAY_MS
  const activeIDs = new Set(Object.keys(input.active))
  const byID = new Map<string, SessionInfo>()

  for (const session of input.sessions) if (session.id) byID.set(session.id, session)

  const children = new Map<string, string[]>()

  for (const session of input.sessions) {
    if (!session.id || !session.parentID || !byID.has(session.parentID)) continue
    const list = children.get(session.parentID) ?? []
    list.push(session.id)
    children.set(session.parentID, list)
  }

  const roots = input.sessions.filter((session) => session.id && (!session.parentID || !byID.has(session.parentID)))
  const targets: CleanupTarget[] = []
  let skippedActiveRoots = 0
  let sessionCount = 0
  let subagentCount = 0

  for (const root of roots) {
    const seen = new Set<string>()
    const stack = [root.id]
    let latest = updatedAt(root)
    let active = false
    const members: CleanupMember[] = []

    while (stack.length > 0) {
      const id = stack.pop()!

      if (seen.has(id)) continue
      seen.add(id)
      if (activeIDs.has(id)) active = true
      const session = byID.get(id)
      const directory = session?.location?.directory
      members.push({
        sessionID: id,
        ...(typeof directory === "string" && directory.length > 0 ? { directory } : {}),
      })
      const updated = updatedAt(session)
      if (updated > latest) latest = updated
      for (const child of children.get(id) ?? []) stack.push(child)
    }

    if (!(latest < cutoff)) continue

    if (active) {
      skippedActiveRoots += 1
      continue
    }

    members.sort((left, right) => (left.sessionID < right.sessionID ? -1 : left.sessionID > right.sessionID ? 1 : 0))
    targets.push({ sessionID: root.id, updated: latest, members })
    sessionCount += members.length
    subagentCount += members.length - 1
  }

  targets.sort((left, right) => left.updated - right.updated || (left.sessionID < right.sessionID ? -1 : 1))

  return {
    cutoff,
    rootCount: targets.length,
    sessionCount,
    subagentCount,
    skippedActiveRoots,
    totalSessionCount: byID.size,
    targets,
  }
}

/** Validates the local storage-usage response before using it in the page. */
export function readStorageUsage(value: unknown): StorageUsage | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined
  const record = value as Record<string, unknown>
  const number = (key: string) => {
    const raw = record[key]
    return typeof raw === "number" && Number.isFinite(raw) && raw >= 0 ? raw : undefined
  }

  const totalBytes = number("totalBytes")
  const databaseBytes = number("databaseBytes")
  const snapshotBytes = number("snapshotBytes")
  const otherBytes = number("otherBytes")
  const measuredAt = number("measuredAt")

  if (
    totalBytes === undefined ||
    databaseBytes === undefined ||
    snapshotBytes === undefined ||
    otherBytes === undefined ||
    measuredAt === undefined
  ) {
    return undefined
  }

  return { totalBytes, databaseBytes, snapshotBytes, otherBytes, measuredAt }
}

/**
 * Estimates the session database share the selected cleanup frees for reuse by session-count share. SQLite keeps the
 * freed pages in the same file (auto_vacuum is off, with no public VACUUM API), so disk usage after cleanup equals the
 * measured usage instead of shrinking by that share.
 */
export function estimateStorage(plan: CleanupPlan, usage: StorageUsage | undefined): StorageEstimate | undefined {
  if (!usage) return undefined
  const share = plan.totalSessionCount > 0 ? Math.min(1, plan.sessionCount / plan.totalSessionCount) : 0
  const cleanableBytes = Math.round(usage.databaseBytes * share)

  return {
    currentBytes: usage.totalBytes,
    cleanableBytes,
    diskAfterBytes: usage.totalBytes,
  }
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B"
  const units = ["B", "KB", "MB", "GB", "TB"] as const
  let value = bytes
  let unit = 0

  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }

  const digits = unit === 0 ? 0 : value >= 100 ? 0 : value >= 10 ? 1 : 2
  return `${value.toFixed(digits)} ${units[unit]}`
}

function updatedAt(session: SessionInfo | undefined): number {
  const value = session?.time?.updated ?? session?.time?.created
  return typeof value === "number" && Number.isFinite(value) ? value : Number.POSITIVE_INFINITY
}
