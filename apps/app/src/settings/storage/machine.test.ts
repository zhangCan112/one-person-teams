import { describe, expect, test } from "bun:test"
import type { SessionInfo } from "@opencode/client/promise"
import {
  createStorageCleanupState,
  estimateStorage,
  formatBytes,
  initialScanEffect,
  planCleanup,
  readStorageUsage,
  transitionStorageCleanup,
  type CleanupPlan,
  type StorageCleanupState,
  type StorageUsage,
} from "./machine"

const NOW = Date.UTC(2026, 11, 24, 12, 0, 0)
const DAY = 86_400_000

function session(id: string, updated: number, parentID?: string, directory = "/repo"): SessionInfo {
  return {
    id,
    parentID,
    projectID: "project",
    cost: 0 as SessionInfo["cost"],
    tokens: {} as SessionInfo["tokens"],
    time: { created: updated - DAY, updated },
    location: { directory } as SessionInfo["location"],
  } as SessionInfo
}

describe("storage cleanup plan", () => {
  test("selects whole old trees, keeps recent trees and active trees, and sorts oldest first", () => {
    const sessions = [
      session("root_old", NOW - 40 * DAY, undefined, "/repo/old"),
      session("child_old", NOW - 45 * DAY, "root_old", "/repo/old-child"),
      session("root_old_more", NOW - 35 * DAY, undefined, "/repo/more"),
      session("child_more_1", NOW - 31 * DAY, "root_old_more", "/repo/more-1"),
      session("child_more_2", NOW - 32 * DAY, "root_old_more", "/repo/more-2"),
      session("root_recent", NOW - DAY),
      session("child_old_under_recent", NOW - 50 * DAY, "root_recent"),
      session("root_active", NOW - 40 * DAY),
      session("root_child_active", NOW - 40 * DAY),
      session("child_active", NOW - 40 * DAY, "root_child_active"),
    ]

    const plan = planCleanup({
      sessions,
      active: { root_active: { type: "running" }, child_active: { type: "running" } },
      days: 30,
      now: NOW,
    })

    expect(plan.cutoff).toBe(NOW - 30 * DAY)
    expect(plan.rootCount).toBe(2)
    expect(plan.sessionCount).toBe(5)
    expect(plan.subagentCount).toBe(3)
    expect(plan.skippedActiveRoots).toBe(2)
    expect(plan.totalSessionCount).toBe(10)
    expect(plan.targets).toEqual([
      {
        sessionID: "root_old",
        updated: NOW - 40 * DAY,
        members: [
          { sessionID: "child_old", directory: "/repo/old-child" },
          { sessionID: "root_old", directory: "/repo/old" },
        ],
      },
      {
        sessionID: "root_old_more",
        updated: NOW - 31 * DAY,
        members: [
          { sessionID: "child_more_1", directory: "/repo/more-1" },
          { sessionID: "child_more_2", directory: "/repo/more-2" },
          { sessionID: "root_old_more", directory: "/repo/more" },
        ],
      },
    ])
  })

  test("treats trees with an unknown update time as recent and tolerates missing parents", () => {
    const unknown = session("root_unknown", Number.NaN)
    const orphan = session("orphan", NOW - 40 * DAY, "missing_parent", "/repo/orphan")

    const plan = planCleanup({ sessions: [unknown, orphan], active: {}, days: 30, now: NOW })

    expect(plan.targets).toEqual([
      { sessionID: "orphan", updated: NOW - 40 * DAY, members: [{ sessionID: "orphan", directory: "/repo/orphan" }] },
    ])
    expect(plan.totalSessionCount).toBe(2)
  })

  test("estimates reusable session data without claiming disk usage drops", () => {
    const usage: StorageUsage = {
      totalBytes: 6 * 1024 * 1024 * 1024,
      databaseBytes: 3 * 1024 * 1024 * 1024,
      snapshotBytes: 1024 * 1024 * 1024,
      otherBytes: 2 * 1024 * 1024 * 1024,
      measuredAt: NOW,
    }

    expect(estimateStorage(PLAN, usage)).toEqual({
      currentBytes: 6 * 1024 * 1024 * 1024,
      cleanableBytes: 3 * 1024 * 1024 * 1024,
      diskAfterBytes: 6 * 1024 * 1024 * 1024,
    })
    expect(
      estimateStorage({ ...PLAN, sessionCount: 1, targets: PLAN.targets.slice(0, 1) }, usage),
    ).toEqual({
      currentBytes: 6 * 1024 * 1024 * 1024,
      cleanableBytes: Math.round((3 * 1024 * 1024 * 1024) / 4),
      diskAfterBytes: 6 * 1024 * 1024 * 1024,
    })
    expect(estimateStorage(PLAN, undefined)).toBeUndefined()
    expect(formatBytes(0)).toBe("0 B")
    expect(formatBytes(1536)).toBe("1.50 KB")
    expect(formatBytes(5.17 * 1024 * 1024 * 1024)).toBe("5.17 GB")
  })

  test("accepts only a complete non-negative storage usage response", () => {
    const valid = {
      totalBytes: 10,
      databaseBytes: 6,
      snapshotBytes: 1,
      otherBytes: 3,
      measuredAt: 123,
    }

    expect(readStorageUsage(valid)).toEqual(valid)
    expect(readStorageUsage({ ...valid, totalBytes: -1 })).toBeUndefined()
    expect(readStorageUsage({ ...valid, databaseBytes: "6" })).toBeUndefined()
    expect(readStorageUsage({ ...valid, measuredAt: Number.NaN })).toBeUndefined()
    expect(readStorageUsage(null)).toBeUndefined()
  })
})

const PLAN: CleanupPlan = {
  cutoff: NOW - 30 * DAY,
  rootCount: 2,
  sessionCount: 4,
  subagentCount: 2,
  skippedActiveRoots: 0,
  totalSessionCount: 4,
  targets: [
    { sessionID: "root_a", updated: NOW - 40 * DAY, members: [{ sessionID: "root_a", directory: "/repo/a" }] },
    {
      sessionID: "root_b",
      updated: NOW - 35 * DAY,
      members: [
        { sessionID: "child_b1", directory: "/repo/b1" },
        { sessionID: "child_b2", directory: "/repo/b2" },
        { sessionID: "root_b", directory: "/repo/b" },
      ],
    },
  ],
}

const USAGE: StorageUsage = {
  totalBytes: 6 * 1024 * 1024 * 1024,
  databaseBytes: 4 * 1024 * 1024 * 1024,
  snapshotBytes: 1024 * 1024 * 1024,
  otherBytes: 1024 * 1024 * 1024,
  measuredAt: NOW,
}

function ready(serverKey = "srv-a"): StorageCleanupState {
  const init = createStorageCleanupState(serverKey)
  return transitionStorageCleanup(init, { type: "scan.succeeded", attempt: 1, plan: PLAN, usage: USAGE }).state
}

describe("storage cleanup page machine", () => {
  test("loads, degrades on failure, retries, and ignores stale scans", () => {
    const init = createStorageCleanupState("srv-a")
    expect(init.status).toBe("loading")
    expect(initialScanEffect(init)).toEqual([
      { type: "scan", attempt: 1, serverKey: "srv-a", days: 30, timeoutMs: 30_000, refreshUsage: false },
    ])

    const failed = transitionStorageCleanup(init, { type: "scan.failed", attempt: 1, message: "network" })
    expect(failed.state.status).toBe("unavailable")

    const retried = transitionStorageCleanup(failed.state, { type: "retry.requested" })
    expect(retried.state).toMatchObject({ status: "loading", attempt: 2 })
    expect(retried.effects).toHaveLength(1)

    const stale = transitionStorageCleanup(retried.state, { type: "scan.succeeded", attempt: 1, plan: PLAN })
    expect(stale.state).toBe(retried.state)

    const loaded = transitionStorageCleanup(retried.state, { type: "scan.succeeded", attempt: 2, plan: PLAN })
    expect(loaded.state).toMatchObject({ status: "ready", plan: PLAN })
  })

  test("changing days or server starts a fresh scan and resets in-flight results", () => {
    const withUsage = transitionStorageCleanup(createStorageCleanupState("srv-a"), {
      type: "scan.succeeded",
      attempt: 1,
      plan: PLAN,
      usage: USAGE,
    }).state
    const changed = transitionStorageCleanup(withUsage, { type: "days.changed", days: 60 })

    expect(changed.state).toMatchObject({ status: "loading", days: 60, attempt: 2, usage: USAGE })
    expect(changed.effects[0]).toMatchObject({ type: "scan", attempt: 2, refreshUsage: false })

    const server = transitionStorageCleanup(withUsage, { type: "server.synced", serverKey: "srv-b" })
    expect(server.state).toMatchObject({ status: "loading", serverKey: "srv-b", attempt: 2 })
    expect(server.state.usage).toBeUndefined()
    expect(transitionStorageCleanup(withUsage, { type: "days.changed", days: 0 }).state).toBe(withUsage)
    expect(transitionStorageCleanup(withUsage, { type: "days.changed", days: 30 }).state).toBe(withUsage)
  })

  test("deletes targets one by one, records failures, rescans, and keeps the result", () => {
    const started = transitionStorageCleanup(ready(), { type: "cleanup.started" })
    expect(started.state).toMatchObject({ status: "running", attempt: 2, completed: 0, index: 0 })
    expect(started.effects).toEqual([{ type: "remove", attempt: 2, serverKey: "srv-a", sessionID: "root_a" }])

    // Input and day changes are locked while running; stale or mismatched results do nothing.
    expect(transitionStorageCleanup(started.state, { type: "days.changed", days: 60 }).state).toBe(started.state)
    expect(
      transitionStorageCleanup(started.state, { type: "delete.succeeded", attempt: 1, sessionID: "root_a" }).state,
    ).toBe(started.state)
    expect(
      transitionStorageCleanup(started.state, { type: "delete.succeeded", attempt: 2, sessionID: "wrong" }).state,
    ).toBe(started.state)

    const first = transitionStorageCleanup(started.state, {
      type: "delete.succeeded",
      attempt: 2,
      sessionID: "root_a",
    })
    expect(first.state).toMatchObject({ status: "running", index: 1, completed: 1, deletedSessions: 1, failed: 0 })
    expect(first.effects).toEqual([{ type: "remove", attempt: 2, serverKey: "srv-a", sessionID: "root_b" }])

    const settled = transitionStorageCleanup(first.state, {
      type: "delete.failed",
      attempt: 2,
      sessionID: "root_b",
      message: "server error",
    })
    expect(settled.state).toMatchObject({
      status: "loading",
      attempt: 3,
      lastResult: { deletedRoots: 1, deletedSessions: 1, failedRoots: 1, firstError: "server error" },
      usage: USAGE,
    })
    expect(settled.effects[0]).toMatchObject({ type: "scan", attempt: 3, refreshUsage: true })

    const reloaded = transitionStorageCleanup(settled.state, {
      type: "scan.succeeded",
      attempt: 3,
      plan: { ...PLAN, targets: [], rootCount: 0, sessionCount: 0, subagentCount: 0 },
    })
    expect(reloaded.state).toMatchObject({
      status: "ready",
      lastResult: { deletedRoots: 1, deletedSessions: 1, failedRoots: 1, firstError: "server error" },
    })

    // An empty plan never starts a run.
    expect(transitionStorageCleanup(reloaded.state, { type: "cleanup.started" }).state).toBe(reloaded.state)
  })

  test("a full success returns to scanning with no failure", () => {
    const started = transitionStorageCleanup(ready(), { type: "cleanup.started" })
    const first = transitionStorageCleanup(started.state, {
      type: "delete.succeeded",
      attempt: 2,
      sessionID: "root_a",
    })
    const finished = transitionStorageCleanup(first.state, {
      type: "delete.succeeded",
      attempt: 2,
      sessionID: "root_b",
    })

    expect(finished.state).toMatchObject({
      status: "loading",
      attempt: 3,
      lastResult: { deletedRoots: 2, deletedSessions: 4, failedRoots: 0 },
    })
    expect(finished.state.lastResult).not.toHaveProperty("firstError")
    expect(finished.effects[0]).toMatchObject({ type: "scan", attempt: 3, refreshUsage: true })
  })
})
