import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test"
import type { SessionInfo } from "@opencode/client/promise"
import type { ShadowCloneSnapshot } from "./codec"
import { buildWorkbenchModel } from "./workbench-model"
import { buildTimelineModel } from "./workbench-timeline"

const NOW = Date.parse("2026-12-18T12:00:00.000Z")
const MINUTE = 60_000
const SECOND = 1_000

function at(offsetMs: number): number {
  return NOW - offsetMs
}

function session(overrides: Partial<SessionInfo> & { id: string }): SessionInfo {
  return {
    projectID: "project",
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: at(5 * MINUTE), updated: at(MINUTE) },
    location: { directory: "/repo" },
    ...overrides,
  } as SessionInfo
}

function snapshot(overrides: Partial<ShadowCloneSnapshot> = {}): ShadowCloneSnapshot {
  return {
    sessionID: "root",
    rootSessionID: "root",
    mode: { enabled: true, locked: true },
    tasks: [],
    members: [
      { sessionID: "root", name: "lead", kind: "lead", status: "idle", currentTaskIDs: [] },
      {
        sessionID: "fork-1",
        name: "界面原型",
        kind: "fork",
        parentSessionID: "root",
        forkOfSessionID: "root",
        boundaryMessageID: "msg_1",
        status: "running",
        currentTaskIDs: [],
        createdAt: at(5 * MINUTE),
        updatedAt: at(2 * MINUTE),
      },
      {
        sessionID: "fork-2",
        name: "进度投影",
        kind: "fork",
        parentSessionID: "root",
        forkOfSessionID: "root",
        boundaryMessageID: "msg_2",
        status: "idle",
        currentTaskIDs: [],
        createdAt: at(3 * MINUTE),
        updatedAt: at(30 * SECOND),
      },
      {
        sessionID: "fresh-1",
        name: "独立评审",
        kind: "subagent",
        parentSessionID: "root",
        status: "idle",
        outcome: "succeeded",
        currentTaskIDs: [],
        createdAt: at(4 * MINUTE),
        updatedAt: at(MINUTE),
      },
      {
        sessionID: "fresh-2",
        name: "截图检查",
        kind: "subagent",
        parentSessionID: "fork-1",
        status: "idle",
        outcome: "failed",
        currentTaskIDs: [],
        createdAt: at(2 * MINUTE),
        updatedAt: at(20 * SECOND),
      },
    ],
    activity: [
      {
        id: "message:m1",
        at: at(2 * MINUTE),
        kind: "message",
        actorSessionID: "fork-1",
        actorName: "界面原型",
        targetSessionID: "root",
        targetName: "lead",
        content: "进度更新：三套结构已完成",
        deliveredAt: at(2 * MINUTE) + 500,
      },
      {
        id: "message:m2",
        at: at(30 * SECOND),
        kind: "message",
        actorSessionID: "fork-2",
        actorName: "进度投影",
        targetSessionID: "root",
        targetName: "lead",
        content: "是否把原始步骤默认展开？",
      },
    ],
    worktrees: [],
    policyRevision: 1,
    changedAt: at(10 * SECOND),
    ...overrides,
  }
}

function sessions(): SessionInfo[] {
  return [
    session({ id: "root", title: "Main", time: { created: at(10 * MINUTE), updated: at(MINUTE) } }),
    session({
      id: "fork-1",
      title: "Fork work",
      model: { providerID: "p", id: "claude-sonnet" },
      tokens: { input: 100, output: 50, reasoning: 0, cache: { read: 0, write: 0 } },
      time: { created: at(5 * MINUTE), updated: at(2 * MINUTE), busy: at(5 * MINUTE) },
    }),
    session({
      id: "fork-2",
      title: "Projection work",
      tokens: { input: 40, output: 10, reasoning: 0, cache: { read: 0, write: 0 } },
      time: { created: at(3 * MINUTE), updated: at(30 * SECOND), busy: at(3 * MINUTE), idle: at(40 * SECOND) },
    }),
    session({
      id: "fresh-1",
      title: "Fresh review",
      tokens: { input: 30, output: 15, reasoning: 0, cache: { read: 0, write: 0 } },
      time: { created: at(4 * MINUTE), updated: at(MINUTE), busy: at(4 * MINUTE), idle: at(MINUTE) },
    }),
    session({
      id: "fresh-2",
      parentID: "fork-1",
      title: "Fresh check",
      time: { created: at(2 * MINUTE), updated: at(20 * SECOND), busy: at(2 * MINUTE), idle: at(20 * SECOND) },
    }),
  ]
}

function model(snap = snapshot(), statusOf: (id: string) => "idle" | "running" = () => "idle") {
  return buildWorkbenchModel({
    snapshot: snap,
    currentSessionID: "root",
    sessions: sessions(),
    statusOf,
    messagesOf: () => [],
    untitledLabel: "Untitled",
  })
}

beforeEach(() => setSystemTime(new Date(NOW)))
afterEach(() => setSystemTime())

describe("shadow clone timeline model", () => {
  test("projects fork and fresh lanes with distinct origins, statuses and window positions", () => {
    const timeline = buildTimelineModel({
      model: model(snapshot(), (id) => (id === "root" || id === "fork-1" ? "running" : "idle")),
      snapshot: snapshot(),
    })

    expect(timeline.windowEnd).toBe(NOW)
    expect(timeline.windowStart).toBe(NOW - 8 * MINUTE)
    expect(timeline.ticks).toHaveLength(5)
    expect(timeline.ticks[0]).toBe(timeline.windowStart)
    expect(timeline.ticks[4]).toBe(timeline.windowEnd)

    // Attention/failed lanes sort above running, idle and succeeded lanes.
    expect(timeline.branches.map((branch) => branch.id)).toEqual(["fork-2", "fork-1", "fresh-2", "fresh-1"])
    const fork = timeline.branchByID.get("fork-1")!
    expect(fork).toMatchObject({
      kind: "fork",
      status: "running",
      ghost: true,
      parentKind: "root",
      boundaryMessageID: "msg_1",
      model: "claude-sonnet",
      subtitle: "Fork work",
    })
    expect(fork.startRatio).toBe(37.5)
    expect(fork.endRatio).toBe(100)
    expect(fork.events.map((event) => event.kind)).toEqual(["fork", "message"])

    const waiting = timeline.branchByID.get("fork-2")!
    expect(waiting).toMatchObject({ kind: "fork", status: "waiting", ghost: true })
    expect(waiting.startRatio).toBe(62.5)
    expect(waiting.endRatio).toBe(100)
    expect(waiting.events.map((event) => event.kind)).toEqual(["fork", "message"])

    const fresh = timeline.branchByID.get("fresh-1")!
    expect(fresh).toMatchObject({ kind: "fresh", status: "succeeded", ghost: true, parentKind: "root" })
    expect(fresh.startRatio).toBe(50)
    expect(fresh.endRatio).toBe(87.5)
    expect(fresh.events.map((event) => event.kind)).toEqual(["fresh", "completed"])

    const nestedFresh = timeline.branchByID.get("fresh-2")!
    expect(nestedFresh).toMatchObject({ kind: "fresh", status: "failed", parentKind: "fork", parentName: "界面原型" })
    expect(nestedFresh.events.map((event) => event.kind)).toEqual(["fresh", "failed"])

    expect(timeline.counts).toEqual({
      active: 1,
      attention: 2,
      returned: 1,
      total: 4,
      forks: 2,
      fresh: 2,
    })
    expect(timeline.branchTokens).toBe(245)
  })

  test("keeps root receipts, main markers, attention and fork positions tied to the same clock", () => {
    const snap = snapshot()
    const timeline = buildTimelineModel({
      model: model(snap, (id) => (id === "root" || id === "fork-1" ? "running" : "idle")),
      snapshot: snap,
    })

    expect(timeline.forkPositions).toEqual([37.5, 62.5])
    expect(timeline.receipts).toMatchObject([
      {
        id: "message:m1",
        branchID: "fork-1",
        branchName: "界面原型",
        kind: "message",
        content: "进度更新：三套结构已完成",
        delivered: true,
        position: 75,
      },
      {
        id: "message:m2",
        branchID: "fork-2",
        branchName: "进度投影",
        kind: "message",
        content: "是否把原始步骤默认展开？",
        delivered: false,
        position: 93.75,
      },
    ])
    expect(timeline.mainEvents.map((event) => [event.kind, event.position, event.row])).toEqual([
      ["fork", 37.5, "up"],
      ["message", 75, "down"],
      ["message", 93.75, "up"],
    ])
    expect(timeline.attention.map((item) => [item.kind, item.branchID, item.content])).toEqual([
      ["failed", "fresh-2", undefined],
      ["message", "fork-2", "是否把原始步骤默认展开？"],
    ])
  })

  test("uses completion activity as the fork return event instead of adding a second terminal event", () => {
    const snap = snapshot({
      members: snapshot().members.map((member) =>
        member.sessionID === "fork-2" ? { ...member, status: "idle", outcome: "succeeded", updatedAt: at(MINUTE) } : member,
      ),
      activity: [
        {
          id: "completion:c1",
          at: at(MINUTE),
          kind: "completion",
          actorSessionID: "fork-2",
          actorName: "进度投影",
          targetSessionID: "root",
          targetName: "lead",
          content: "完成：字段已确认",
          deliveredAt: at(MINUTE) + 200,
        },
      ],
    })
    const timeline = buildTimelineModel({ model: model(snap), snapshot: snap })
    const branch = timeline.branchByID.get("fork-2")!
    expect(branch.status).toBe("succeeded")
    expect(branch.events.map((event) => event.kind)).toEqual(["fork", "completion"])
    expect(branch.endRatio).toBe(93.75)
    expect(timeline.receipts).toMatchObject([{ kind: "completion", delivered: true, position: 87.5 }])
    expect(timeline.mainEvents.some((event) => event.kind === "completion" && event.position === 87.5)).toBe(true)
  })

  test("returns an empty window with no lanes when only the root session exists", () => {
    const snap = snapshot({
      members: [{ sessionID: "root", name: "lead", kind: "lead", status: "idle", currentTaskIDs: [] }],
      activity: [],
    })
    const timeline = buildTimelineModel({ model: model(snap), snapshot: snap })
    expect(timeline.branches).toEqual([])
    expect(timeline.branchByID.size).toBe(0)
    expect(timeline.mainEvents).toEqual([])
    expect(timeline.receipts).toEqual([])
    expect(timeline.attention).toEqual([])
    expect(timeline.counts).toEqual({ active: 0, attention: 0, returned: 0, total: 0, forks: 0, fresh: 0 })
    expect(timeline.windowStart).toBe(NOW - 8 * MINUTE)
    expect(timeline.windowEnd).toBe(NOW)
    expect(timeline.branchTokens).toBe(0)
  })
})
