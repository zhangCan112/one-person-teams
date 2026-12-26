import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test"
import type { SessionInfo } from "@opencode/client/promise"
import type { ShadowCloneSnapshot } from "./codec"
import { buildWorkbenchModel, formatClock } from "./workbench-model"
import {
  buildTimelineModel,
  buildTimelineTimeScale,
  formatTimelineDuration,
  TIMELINE_GAP_WIDTH_RATIO,
  TIMELINE_INACTIVITY_GAP_MS,
  timelineTickLabel,
} from "./workbench-timeline"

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

function gapSnapshot(): ShadowCloneSnapshot {
  return snapshot({
    members: [
      { sessionID: "root", name: "lead", kind: "lead", status: "idle", currentTaskIDs: [] },
      {
        sessionID: "fork-1",
        name: "跨断口分身",
        kind: "fork",
        parentSessionID: "root",
        forkOfSessionID: "root",
        boundaryMessageID: "msg_1",
        status: "idle",
        outcome: "succeeded",
        currentTaskIDs: [],
        createdAt: at(70 * MINUTE),
        updatedAt: at(10 * MINUTE),
      },
      {
        sessionID: "fresh-1",
        name: "首段评审",
        kind: "subagent",
        parentSessionID: "root",
        status: "idle",
        outcome: "succeeded",
        currentTaskIDs: [],
        createdAt: at(70 * MINUTE),
        updatedAt: at(68 * MINUTE),
      },
      {
        sessionID: "fork-2",
        name: "次段分身",
        kind: "fork",
        parentSessionID: "root",
        forkOfSessionID: "root",
        boundaryMessageID: "msg_2",
        status: "idle",
        outcome: "succeeded",
        currentTaskIDs: [],
        createdAt: at(14 * MINUTE),
        updatedAt: at(10 * MINUTE),
      },
    ],
    activity: [
      {
        id: "message:m1",
        at: at(69 * MINUTE),
        kind: "message",
        actorSessionID: "fork-1",
        actorName: "跨断口分身",
        targetSessionID: "root",
        targetName: "lead",
        content: "首段进展",
        deliveredAt: at(69 * MINUTE) + 500,
      },
      {
        id: "completion:c1",
        at: at(10 * MINUTE),
        kind: "completion",
        actorSessionID: "fork-1",
        actorName: "跨断口分身",
        targetSessionID: "root",
        targetName: "lead",
        content: "完成",
        deliveredAt: at(10 * MINUTE) + 200,
      },
    ],
    changedAt: at(10 * MINUTE),
  })
}

function gapSessions(): SessionInfo[] {
  return [
    session({ id: "root", title: "Main", time: { created: at(70 * MINUTE), updated: at(10 * MINUTE) } }),
    session({
      id: "fork-1",
      parentID: "root",
      fork: { sessionID: "root", boundary: { type: "before", messageID: "msg_1" } },
      title: "Cross-gap fork",
      time: {
        created: at(70 * MINUTE),
        updated: at(10 * MINUTE),
        busy: at(70 * MINUTE),
        idle: at(10 * MINUTE),
      },
    }),
    session({
      id: "fresh-1",
      parentID: "root",
      title: "First segment fresh",
      time: {
        created: at(70 * MINUTE),
        updated: at(68 * MINUTE),
        busy: at(70 * MINUTE),
        idle: at(68 * MINUTE),
      },
    }),
    session({
      id: "fork-2",
      parentID: "root",
      fork: { sessionID: "root", boundary: { type: "before", messageID: "msg_2" } },
      title: "Second segment fork",
      time: {
        created: at(14 * MINUTE),
        updated: at(10 * MINUTE),
        busy: at(14 * MINUTE),
        idle: at(10 * MINUTE),
      },
    }),
  ]
}

function gapModel(snap = gapSnapshot(), statusOf: (id: string) => "idle" | "running" = () => "idle") {
  return buildWorkbenchModel({
    snapshot: snap,
    currentSessionID: "root",
    sessions: gapSessions(),
    statusOf,
    messagesOf: () => [],
    untitledLabel: "Untitled",
  })
}

function sessions(): SessionInfo[] {
  return [
    session({ id: "root", title: "Main", time: { created: at(10 * MINUTE), updated: at(MINUTE) } }),
    session({
      id: "fork-1",
      parentID: "root",
      fork: { sessionID: "root", boundary: { type: "before", messageID: "msg_1" } },
      title: "Fork work",
      model: { providerID: "p", id: "claude-sonnet" },
      tokens: { input: 100, output: 50, reasoning: 0, cache: { read: 0, write: 0 } },
      time: { created: at(5 * MINUTE), updated: at(2 * MINUTE), busy: at(5 * MINUTE) },
    }),
    session({
      id: "fork-2",
      parentID: "root",
      fork: { sessionID: "root", boundary: { type: "before", messageID: "msg_2" } },
      title: "Projection work",
      tokens: { input: 40, output: 10, reasoning: 0, cache: { read: 0, write: 0 } },
      time: { created: at(3 * MINUTE), updated: at(30 * SECOND), busy: at(3 * MINUTE), idle: at(40 * SECOND) },
    }),
    session({
      id: "fresh-1",
      parentID: "root",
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

function roundSnapshot(input: {
  status?: "idle" | "running"
  outcome?: "succeeded" | "failed" | "interrupted"
  changedAt?: number
}): ShadowCloneSnapshot {
  return {
    ...snapshot(),
    members: [
      {
        sessionID: "root",
        name: "lead",
        kind: "lead",
        status: input.status ?? "idle",
        ...(input.outcome ? { outcome: input.outcome } : {}),
        currentTaskIDs: [],
      },
    ],
    activity: [],
    ...(input.changedAt !== undefined ? { changedAt: input.changedAt } : {}),
  }
}

function roundModel(input: {
  messages: readonly unknown[]
  status?: "idle" | "running"
  outcome?: "succeeded" | "failed" | "interrupted"
  rootTime: { created: number; updated: number; busy?: number; idle?: number }
  changedAt?: number
}) {
  const snap = roundSnapshot(input)
  const status = input.status ?? "idle"
  const assembled = buildWorkbenchModel({
    snapshot: snap,
    currentSessionID: "root",
    sessions: [session({ id: "root", title: "Main", time: input.rootTime })],
    statusOf: (id) => (id === "root" ? status : "idle"),
    messagesOf: (id) => (id === "root" ? (input.messages as never) : []),
    untitledLabel: "Untitled",
  })
  return { snap, assembled }
}

beforeEach(() => setSystemTime(new Date(NOW)))
afterEach(() => setSystemTime())

describe("shadow clone timeline model", () => {
  test("projects fork and fresh lanes with distinct origins, statuses and window positions", () => {
    const timeline = buildTimelineModel({
      model: model(snapshot(), (id) => (id === "root" || id === "fork-1" ? "running" : "idle")),
      snapshot: snapshot(),
    })

    expect(timeline.windowEnd).toBe(at(20 * SECOND))
    expect(timeline.windowStart).toBe(NOW - 10 * MINUTE)
    expect(timeline.ticks).toHaveLength(5)
    expect(timeline.ticks[0]).toBe(timeline.windowStart)
    expect(timeline.ticks[4]).toBe(timeline.windowEnd)
    expect(timeline.finalIdle).toBe(false)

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
    expect(fork.startRatio).toBe(51.72)
    expect(fork.endRatio).toBe(100)
    expect(fork.events.map((event) => event.kind)).toEqual(["fork", "message"])

    const waiting = timeline.branchByID.get("fork-2")!
    expect(waiting).toMatchObject({ kind: "fork", status: "waiting", ghost: true })
    expect(waiting.startRatio).toBe(72.41)
    expect(waiting.endRatio).toBe(98.28)
    expect(waiting.events.map((event) => event.kind)).toEqual(["fork", "message"])

    const fresh = timeline.branchByID.get("fresh-1")!
    expect(fresh).toMatchObject({ kind: "fresh", status: "succeeded", ghost: true, parentKind: "root" })
    expect(fresh.startRatio).toBe(62.07)
    expect(fresh.endRatio).toBe(93.1)
    expect(fresh.events.map((event) => event.kind)).toEqual(["fresh", "completed"])

    const nestedFresh = timeline.branchByID.get("fresh-2")!
    expect(nestedFresh).toMatchObject({ kind: "fresh", status: "failed", parentKind: "fork", parentName: "界面原型" })
    expect(nestedFresh.startRatio).toBe(82.76)
    expect(nestedFresh.endRatio).toBe(100)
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

  test("projects archived session state onto timeline branches", () => {
    const snap = snapshot()
    const archivedSessions = sessions().map((item) =>
      item.id === "fork-1" ? { ...item, time: { ...item.time, archived: NOW } } : item,
    )
    const assembled = buildWorkbenchModel({
      snapshot: snap,
      currentSessionID: "root",
      sessions: archivedSessions,
      statusOf: () => "idle",
      messagesOf: () => [],
      untitledLabel: "Untitled",
    })
    const timeline = buildTimelineModel({ model: assembled, snapshot: snap })

    expect(timeline.branchByID.get("fork-1")?.archived).toBe(true)
    expect(timeline.branchByID.get("fork-2")?.archived).toBe(false)
  })

  test("keeps root receipts, main markers, attention and fork positions tied to the same clock", () => {
    const snap = snapshot()
    const timeline = buildTimelineModel({
      model: model(snap, (id) => (id === "root" || id === "fork-1" ? "running" : "idle")),
      snapshot: snap,
    })

    expect(timeline.forkPositions).toEqual([51.72, 72.41])
    expect(timeline.receipts).toMatchObject([
      {
        id: "message:m1",
        branchID: "fork-1",
        branchName: "界面原型",
        kind: "message",
        content: "进度更新：三套结构已完成",
        delivered: true,
        position: 82.76,
      },
      {
        id: "message:m2",
        branchID: "fork-2",
        branchName: "进度投影",
        kind: "message",
        content: "是否把原始步骤默认展开？",
        delivered: false,
        position: 98.28,
      },
    ])
    expect(timeline.mainEvents.map((event) => [event.kind, event.position, event.row])).toEqual([
      ["fork", 51.72, "up"],
      ["message", 82.76, "down"],
      ["message", 98.28, "up"],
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
    expect(branch.endRatio).toBe(98.28)
    expect(timeline.receipts).toMatchObject([{ kind: "completion", delivered: true, position: 93.1 }])
    expect(timeline.mainEvents.some((event) => event.kind === "completion" && event.position === 93.1)).toBe(true)
  })

  test("returns an empty window with no lanes when only the root session exists", () => {
    const snap = snapshot({
      members: [{ sessionID: "root", name: "lead", kind: "lead", status: "idle", currentTaskIDs: [] }],
      activity: [],
    })
    const rootOnly = buildWorkbenchModel({
      snapshot: snap,
      currentSessionID: "root",
      sessions: [session({ id: "root", title: "Main", time: { created: at(10 * MINUTE), updated: at(MINUTE) } })],
      statusOf: () => "idle",
      messagesOf: () => [],
      untitledLabel: "Untitled",
    })
    const timeline = buildTimelineModel({ model: rootOnly, snapshot: snap })
    expect(timeline.branches).toEqual([])
    expect(timeline.branchByID.size).toBe(0)
    expect(timeline.mainEvents).toEqual([])
    expect(timeline.receipts).toEqual([])
    expect(timeline.attention).toEqual([])
    expect(timeline.counts).toEqual({ active: 0, attention: 0, returned: 0, total: 0, forks: 0, fresh: 0 })
    expect(timeline.windowStart).toBe(NOW - 10 * MINUTE)
    expect(timeline.windowEnd).toBe(NOW - MINUTE)
    expect(timeline.branchTokens).toBe(0)
    expect(timeline.segments).toHaveLength(1)
    expect(timeline.gaps).toEqual([])
    expect(timeline.segments[0]).toMatchObject({
      startAt: NOW - 10 * MINUTE,
      endAt: NOW - MINUTE,
      durationMs: 9 * MINUTE,
      startRatio: 0,
      endRatio: 100,
      widthRatio: 100,
    })
    expect(timeline.activeDurationMs).toBe(9 * MINUTE)
    expect(timeline.omittedDurationMs).toBe(0)
    expect(timeline.ratioOf(timeline.windowStart)).toBe(0)
    expect(timeline.ratioOf(timeline.windowEnd)).toBe(100)
    expect(timeline.tickPositions).toEqual([0, 25, 50, 75, 100])
  })

  test("maps a single-instant window to one centered point instead of overflowing the axis", () => {
    const snap = snapshot({
      members: [{ sessionID: "root", name: "lead", kind: "lead", status: "idle", currentTaskIDs: [] }],
      activity: [],
      changedAt: NOW,
    })
    const rootOnly = buildWorkbenchModel({
      snapshot: snap,
      currentSessionID: "root",
      sessions: [session({ id: "root", title: "Main", time: { created: NOW, updated: NOW } })],
      statusOf: () => "idle",
      messagesOf: () => [],
      untitledLabel: "Untitled",
    })
    const timeline = buildTimelineModel({ model: rootOnly, snapshot: snap })

    expect(timeline.windowStart).toBe(NOW)
    expect(timeline.windowEnd).toBe(NOW)
    expect(timeline.segments).toHaveLength(1)
    expect(timeline.gaps).toEqual([])
    expect(timeline.segments[0]).toMatchObject({
      durationMs: 0,
      activeStartMs: 0,
      activeEndMs: 0,
      startRatio: 50,
      endRatio: 50,
      widthRatio: 0,
      overviewStartRatio: 50,
      overviewEndRatio: 50,
    })
    expect(timeline.activeDurationMs).toBe(0)
    expect(timeline.omittedDurationMs).toBe(0)
    expect(timeline.ratioOf(NOW)).toBe(50)
    expect(timeline.nowRatio).toBe(50)
    expect(timeline.ticks).toEqual([NOW])
    expect(timeline.tickPositions).toEqual([50])
    expect(timeline.tickMarks).toEqual([{ at: NOW, position: 50, activeElapsedMs: 0 }])
    expect(timeline.linearRatioOf(NOW)).toBe(50)
  })

  test("freezes an ended task at its last recorded event even as wall-clock time advances", () => {
    const endedSnapshot = snapshot({
      members: snapshot().members.map((member) => {
        if (member.sessionID === "root") return { ...member, status: "idle" }
        if (member.sessionID === "fork-1") return { ...member, status: "idle", outcome: "succeeded" }
        return member
      }),
      changedAt: NOW + 60 * MINUTE,
    })
    const first = buildTimelineModel({ model: model(endedSnapshot), snapshot: endedSnapshot })
    expect(first.windowStart).toBe(NOW - 10 * MINUTE)
    expect(first.windowEnd).toBe(at(20 * SECOND))
    expect(first.branches.some((branch) => branch.status === "running")).toBe(false)
    const waiting = first.branchByID.get("fork-2")!
    expect(waiting.status).toBe("waiting")
    expect(waiting.endRatio).toBe(98.28)
    expect(waiting.elapsedMs).toBe(2.5 * MINUTE)

    setSystemTime(new Date(NOW + 120 * MINUTE))
    const later = buildTimelineModel({ model: model(endedSnapshot), snapshot: endedSnapshot })
    expect(later.windowStart).toBe(first.windowStart)
    expect(later.windowEnd).toBe(first.windowEnd)
    expect(later.ticks).toEqual(first.ticks)
    for (const branch of later.branches) {
      expect(branch.endRatio).toBe(first.branchByID.get(branch.id)!.endRatio)
      expect(branch.elapsedMs).toBe(first.branchByID.get(branch.id)!.elapsedMs)
    }
  })

  test("keeps active runs at the latest recorded time without following the system clock", () => {
    const snap = snapshot()
    const running = () =>
      buildTimelineModel({
        model: model(snap, (id) => (id === "root" ? "running" : "idle")),
        snapshot: snap,
      })
    const first = running()
    expect(first.windowEnd).toBe(at(20 * SECOND))
    expect(first.finalIdle).toBe(false)
    expect(first.rounds).toHaveLength(1)
    expect(first.rounds[0]).toMatchObject({ index: 1, status: "active", final: false, startAt: first.windowStart, endAt: first.windowEnd })

    setSystemTime(new Date(NOW + 5 * MINUTE))
    const later = running()
    expect(later.windowEnd).toBe(first.windowEnd)
    const fork = later.branchByID.get("fork-1")!
    expect(fork.endAt).toBe(later.windowEnd)
    expect(fork.endRatio).toBe(later.nowRatio)
    expect(fork.endRatio).toBe(100)
    expect(fork.elapsedMs).toBe(4 * MINUTE + 40 * SECOND)
  })

  test("ends the timeline at the last assistant message completion", () => {
    const endedSnapshot = snapshot({
      members: snapshot().members.map((member) => {
        if (member.sessionID === "root") return { ...member, status: "idle" }
        if (member.sessionID === "fork-1") return { ...member, status: "idle", outcome: "succeeded" }
        return member
      }),
      changedAt: NOW + 60 * MINUTE,
    })
    const assembled = buildWorkbenchModel({
      snapshot: endedSnapshot,
      currentSessionID: "root",
      sessions: sessions(),
      statusOf: () => "idle",
      messagesOf: (id) =>
        id === "root"
          ? ([
              { id: "m1", type: "user", text: "task", time: { created: at(10 * MINUTE) } },
              {
                id: "m2",
                type: "assistant",
                agent: "build",
                model: { providerID: "p", id: "m" },
                content: [{ type: "text", text: "final" }],
                time: { created: at(MINUTE), completed: at(5 * SECOND) },
              },
            ] as never)
          : [],
      untitledLabel: "Untitled",
    })
    const timeline = buildTimelineModel({ model: assembled, snapshot: endedSnapshot })
    expect(assembled.nodes.get("root")?.lastMessageAt).toBe(at(5 * SECOND))
    expect(timeline.windowEnd).toBe(at(5 * SECOND))
  })

  test("labels the endpoints with absolute time and inner ticks with elapsed time from the start", () => {
    const start = Date.parse("2026-12-18T10:00:00.000Z")
    const end = start + 8 * MINUTE
    const ticks = [start, start + 2 * MINUTE, start + 4 * MINUTE, start + 6 * MINUTE, end]
    const model = { windowStart: start, windowEnd: end, ticks }
    expect(timelineTickLabel(model, 0, "en-US")).toBe(formatClock(start, "en-US"))
    expect(timelineTickLabel(model, 1, "en-US")).toBe("+2m")
    expect(timelineTickLabel(model, 2, "en-US")).toBe("+4m")
    expect(timelineTickLabel(model, 3, "en-US")).toBe("+6m")
    expect(timelineTickLabel(model, 4, "en-US")).toBe(formatClock(end, "en-US"))
  })

  test("folds inactivity gaps into fixed breaks and maps every marker through one monotone piecewise scale", () => {
    const snap = gapSnapshot()
    const timeline = buildTimelineModel({ model: gapModel(snap), snapshot: snap })

    expect(timeline.windowStart).toBe(at(70 * MINUTE))
    expect(timeline.windowEnd).toBe(at(10 * MINUTE))
    expect(timeline.inactivityGapMs).toBe(TIMELINE_INACTIVITY_GAP_MS)
    expect(timeline.segments).toHaveLength(2)
    expect(timeline.gaps).toHaveLength(1)
    expect(timeline.segments[0]).toMatchObject({
      startAt: at(70 * MINUTE),
      endAt: at(68 * MINUTE),
      durationMs: 2 * MINUTE,
      activeStartMs: 0,
      activeEndMs: 2 * MINUTE,
      startRatio: 0,
      endRatio: 32,
      widthRatio: 32,
      overviewStartRatio: 0,
      overviewEndRatio: 3.33,
    })
    expect(timeline.gaps[0]).toMatchObject({
      startAt: at(68 * MINUTE),
      endAt: at(14 * MINUTE),
      omittedMs: 54 * MINUTE,
      startRatio: 32,
      endRatio: 36,
      widthRatio: TIMELINE_GAP_WIDTH_RATIO,
      overviewStartRatio: 3.33,
      overviewEndRatio: 93.33,
    })
    expect(timeline.segments[1]).toMatchObject({
      startAt: at(14 * MINUTE),
      endAt: at(10 * MINUTE),
      durationMs: 4 * MINUTE,
      activeStartMs: 2 * MINUTE,
      activeEndMs: 6 * MINUTE,
      startRatio: 36,
      endRatio: 100,
      widthRatio: 64,
      overviewStartRatio: 93.33,
      overviewEndRatio: 100,
    })
    expect(timeline.activeDurationMs).toBe(6 * MINUTE)
    expect(timeline.omittedDurationMs).toBe(54 * MINUTE)
    expect(timeline.wallDurationMs).toBe(60 * MINUTE)

    const segmentStart = timeline.segments[0]!
    const segmentEnd = timeline.segments[1]!
    const gap = timeline.gaps[0]!
    expect(timeline.ratioOf(segmentStart.startAt)).toBe(segmentStart.startRatio)
    expect(timeline.ratioOf(segmentStart.endAt)).toBe(segmentStart.endRatio)
    expect(timeline.ratioOf(gap.startAt)).toBe(gap.startRatio)
    expect(timeline.ratioOf(gap.endAt)).toBe(gap.endRatio)
    expect(timeline.ratioOf(segmentEnd.startAt)).toBe(segmentEnd.startRatio)
    expect(timeline.ratioOf(segmentEnd.endAt)).toBe(segmentEnd.endRatio)
    expect(timeline.ratioOf(at(41 * MINUTE))).toBe(34)
    expect(timeline.activeElapsedOf(at(68 * MINUTE))).toBe(2 * MINUTE)
    expect(timeline.activeElapsedOf(at(41 * MINUTE))).toBe(2 * MINUTE)
    expect(timeline.activeElapsedOf(at(14 * MINUTE))).toBe(2 * MINUTE)
    expect(timeline.activeElapsedOf(at(10 * MINUTE))).toBe(6 * MINUTE)

    const samples = Array.from({ length: 31 }, (_, index) => at((70 - index * 2) * MINUTE))
    const positions = samples.map((timestamp) => timeline.ratioOf(timestamp))
    for (let index = 1; index < positions.length; index++) {
      expect(positions[index]!).toBeGreaterThanOrEqual(positions[index - 1]!)
    }

    const crossGap = timeline.branchByID.get("fork-1")!
    expect(crossGap.startRatio).toBe(0)
    expect(crossGap.endRatio).toBe(100)
    expect(crossGap.events.map((event) => [event.kind, event.position])).toEqual([
      ["fork", 0],
      ["message", 16],
      ["completion", 100],
    ])
    expect(crossGap.endRatio - crossGap.startRatio).toBeGreaterThan(gap.widthRatio)

    const afterGap = timeline.branchByID.get("fork-2")!
    expect(afterGap).toMatchObject({
      startRatio: 36,
      endRatio: 100,
      ghost: true,
      ghostStartRatio: 0.8,
      ghostEndRatio: 35,
    })
    expect(afterGap.events.map((event) => [event.kind, event.position])).toEqual([
      ["fork", 36],
      ["completed", 100],
    ])

    expect(timeline.forkPositions).toEqual([0, 36])
    expect(timeline.receipts.map((receipt) => receipt.position)).toEqual([16, 100])
    expect(timeline.mainEvents.map((event) => [event.kind, event.position, event.row])).toEqual([
      ["fork", 0, "up"],
      ["message", 16, "down"],
      ["completion", 100, "up"],
    ])

    expect(timeline.tickPositions).toEqual([0, 24, 52, 76, 100])
    expect(timeline.tickMarks.map((mark) => mark.activeElapsedMs)).toEqual([
      0,
      1.5 * MINUTE,
      3 * MINUTE,
      4.5 * MINUTE,
      6 * MINUTE,
    ])
    expect(timeline.ticks).toEqual([at(70 * MINUTE), at(68.5 * MINUTE), at(13 * MINUTE), at(11.5 * MINUTE), at(10 * MINUTE)])
    expect(timelineTickLabel(timeline, 0, "en-US")).toBe(formatClock(at(70 * MINUTE), "en-US"))
    expect(timelineTickLabel(timeline, 1, "en-US")).toBe("+2m")
    expect(timelineTickLabel(timeline, 2, "en-US")).toBe("+3m")
    expect(timelineTickLabel(timeline, 3, "en-US")).toBe("+5m")
    expect(timelineTickLabel(timeline, 4, "en-US")).toBe(formatClock(at(10 * MINUTE), "en-US"))

    expect(timeline.overview.segments.map((segment) => [segment.startRatio, segment.endRatio])).toEqual([
      [0, 3.33],
      [93.33, 100],
    ])
    expect(timeline.overview.gaps[0]).toMatchObject({
      omittedMs: 54 * MINUTE,
      startRatio: 3.33,
      endRatio: 93.33,
    })
    expect(timeline.overview.gaps[0]!.endRatio - timeline.overview.gaps[0]!.startRatio).toBe(90)
    expect(timeline.overview.gaps[0]!.endRatio - timeline.overview.gaps[0]!.startRatio).toBeGreaterThan(gap.widthRatio)
    expect(timeline.overview.forkPositions).toEqual([0, 93.33])
    expect(timeline.overview.returnPositions).toEqual([1.67, 100])
  })

  test("keeps a single linear axis when the inactivity gap does not exceed the threshold", () => {
    const snap = gapSnapshot()
    const timeline = buildTimelineModel({
      model: gapModel(snap),
      snapshot: snap,
      inactivityGapMs: 54 * MINUTE,
    })

    expect(timeline.gaps).toEqual([])
    expect(timeline.segments).toHaveLength(1)
    expect(timeline.activeDurationMs).toBe(60 * MINUTE)
    expect(timeline.omittedDurationMs).toBe(0)
    expect(timeline.ratioOf(at(68 * MINUTE))).toBe(3.33)
    expect(timeline.tickPositions).toEqual([0, 25, 50, 75, 100])
    expect(timeline.tickMarks.map((mark) => mark.activeElapsedMs)).toEqual([
      0,
      15 * MINUTE,
      30 * MINUTE,
      45 * MINUTE,
      60 * MINUTE,
    ])
    expect(timeline.overview.gaps).toEqual([])
    expect(timeline.overview.segments[0]).toMatchObject({ startRatio: 0, endRatio: 100 })
  })

  test("assigns equal fixed widths to multiple gap breaks", () => {
    const start = Date.parse("2026-12-18T10:00:00.000Z")
    const scale = buildTimelineTimeScale({
      timestamps: [
        start,
        start + MINUTE,
        start + 31 * MINUTE,
        start + 32 * MINUTE,
        start + 62 * MINUTE,
        start + 64 * MINUTE,
      ],
      windowStart: start,
      windowEnd: start + 64 * MINUTE,
    })

    expect(scale.segments).toHaveLength(3)
    expect(scale.gaps).toHaveLength(2)
    expect(scale.gaps.map((gap) => gap.widthRatio)).toEqual([
      TIMELINE_GAP_WIDTH_RATIO,
      TIMELINE_GAP_WIDTH_RATIO,
    ])
    expect(scale.segments.map((segment) => [segment.startRatio, segment.endRatio])).toEqual([
      [0, 23],
      [27, 50],
      [54, 100],
    ])
    expect(scale.gaps.map((gap) => [gap.omittedMs, gap.startRatio, gap.endRatio])).toEqual([
      [30 * MINUTE, 23, 27],
      [30 * MINUTE, 50, 54],
    ])
    expect(scale.ratioOf(start + 16 * MINUTE)).toBe(25)
    expect(scale.ratioOf(start + 47 * MINUTE)).toBe(52)
    expect(scale.activeElapsedOf(start + 47 * MINUTE)).toBe(2 * MINUTE)
    expect(scale.atActiveElapsed(MINUTE)).toBe(start + MINUTE)
    expect(scale.atActiveElapsed(2 * MINUTE)).toBe(start + 32 * MINUTE)
    expect(scale.ratioOf(start + 64 * MINUTE)).toBe(100)

    expect(formatTimelineDuration(45 * SECOND)).toBe("45s")
    expect(formatTimelineDuration(12 * MINUTE)).toBe("12m")
    expect(formatTimelineDuration(2 * 60 * MINUTE + 15 * MINUTE)).toBe("2h 15m")
    expect(formatTimelineDuration(26 * 60 * MINUTE)).toBe("1d 2h")
  })

  test("keeps zero-duration singleton sessions on the same mapping between positive segments", () => {
    const start = Date.parse("2026-12-18T10:00:00.000Z")
    const scale = buildTimelineTimeScale({
      timestamps: [
        start,
        start + MINUTE,
        start + 31 * MINUTE,
        start + 62 * MINUTE,
        start + 63 * MINUTE,
      ],
      windowStart: start,
      windowEnd: start + 63 * MINUTE,
    })

    expect(scale.activeDurationMs).toBe(2 * MINUTE)
    expect(scale.segments.map((segment) => [segment.startRatio, segment.endRatio, segment.durationMs])).toEqual([
      [0, 46, MINUTE],
      [50, 50, 0],
      [54, 100, MINUTE],
    ])
    expect(scale.gaps.map((gap) => [gap.startRatio, gap.endRatio, gap.widthRatio])).toEqual([
      [46, 50, 4],
      [50, 54, 4],
    ])
    expect(scale.ratioOf(start + 31 * MINUTE)).toBe(50)
    for (const segment of scale.segments) {
      expect(scale.ratioOf(segment.startAt)).toBe(segment.startRatio)
      expect(scale.ratioOf(segment.endAt)).toBe(segment.endRatio)
    }
    for (const gap of scale.gaps) {
      expect(scale.ratioOf(gap.startAt)).toBe(gap.startRatio)
      expect(scale.ratioOf(gap.endAt)).toBe(gap.endRatio)
    }
  })

  test("caps many break widths inside the budget and keeps rounded boundaries continuous", () => {
    const start = Date.parse("2026-12-18T10:00:00.000Z")
    const timestamps: number[] = []
    let cursor = start
    for (let index = 0; index < 18; index++) {
      timestamps.push(cursor, cursor + MINUTE)
      cursor += 31 * MINUTE
    }
    const windowEnd = timestamps[timestamps.length - 1]!
    const scale = buildTimelineTimeScale({
      timestamps,
      windowStart: start,
      windowEnd,
    })

    expect(scale.segments).toHaveLength(18)
    expect(scale.gaps).toHaveLength(17)
    expect(new Set(scale.gaps.map((gap) => gap.widthRatio)).size).toBe(1)
    expect(scale.gaps[0]!.widthRatio).toBe(3.53)
    expect(scale.segments.at(-1)!.endRatio).toBe(100)
    for (let index = 0; index < scale.segments.length; index++) {
      const segment = scale.segments[index]!
      expect(segment.startRatio).toBeGreaterThanOrEqual(0)
      expect(segment.endRatio).toBeLessThanOrEqual(100)
      expect(segment.widthRatio).toBeCloseTo(segment.endRatio - segment.startRatio, 2)
      expect(scale.ratioOf(segment.startAt)).toBe(segment.startRatio)
      expect(scale.ratioOf(segment.endAt)).toBe(segment.endRatio)
      if (index === 0) continue
      const gap = scale.gaps[index - 1]!
      expect(gap.startRatio).toBe(scale.segments[index - 1]!.endRatio)
      expect(gap.endRatio).toBe(segment.startRatio)
      expect(gap.endRatio - gap.startRatio).toBeGreaterThan(0)
      expect(Math.abs(gap.startRatio + gap.widthRatio - gap.endRatio)).toBeLessThanOrEqual(0.011)
      expect(scale.ratioOf(gap.startAt)).toBe(gap.startRatio)
      expect(scale.ratioOf(gap.endAt)).toBe(gap.endRatio)
    }
  })

  test("falls back to the default threshold for zero or invalid inactivity gaps", () => {
    const snap = gapSnapshot()
    const reference = buildTimelineModel({ model: gapModel(snap), snapshot: snap })
    for (const inactivityGapMs of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const timeline = buildTimelineModel({ model: gapModel(snap), snapshot: snap, inactivityGapMs })
      expect(timeline.inactivityGapMs).toBe(TIMELINE_INACTIVITY_GAP_MS)
      expect(timeline.segments).toHaveLength(reference.segments.length)
      expect(timeline.gaps).toEqual(reference.gaps)
      expect(timeline.tickPositions).toEqual(reference.tickPositions)
    }
  })

  test("keeps a running branch anchored to the recorded window without a synthetic gap", () => {
    const base = gapSnapshot()
    const snap: ShadowCloneSnapshot = {
      ...base,
      members: base.members.map((member) =>
        member.sessionID === "fork-2" ? { ...member, status: "running", outcome: undefined } : member,
      ),
    }
    const running = () =>
      buildTimelineModel({
        model: gapModel(snap, (id) => (id === "fork-2" ? "running" : "idle")),
        snapshot: snap,
      })

    const timeline = running()
    expect(timeline.windowEnd).toBe(at(10 * MINUTE))
    expect(timeline.segments).toHaveLength(2)
    expect(timeline.gaps).toHaveLength(1)
    expect(timeline.segments[1]).toMatchObject({
      startAt: at(14 * MINUTE),
      endAt: at(10 * MINUTE),
      durationMs: 4 * MINUTE,
      activeStartMs: 2 * MINUTE,
      activeEndMs: 6 * MINUTE,
      startRatio: 36,
      endRatio: 100,
    })
    expect(timeline.gaps[0]).toMatchObject({ startRatio: 32, endRatio: 36 })
    expect(timeline.activeDurationMs).toBe(6 * MINUTE)
    expect(timeline.nowRatio).toBe(100)
    const branch = timeline.branchByID.get("fork-2")!
    expect(branch).toMatchObject({
      status: "running",
      startAt: at(14 * MINUTE),
      endAt: at(10 * MINUTE),
      startRatio: 36,
      endRatio: 100,
      elapsedMs: 4 * MINUTE,
    })
    expect(branch.events.map((event) => [event.kind, event.position])).toEqual([["fork", 36]])
    expect(timeline.tickPositions).toEqual([0, 24, 52, 76, 100])
    expect(timeline.ratioOf(at(14 * MINUTE))).toBe(timeline.gaps[0]!.endRatio)
    expect(timeline.ratioOf(timeline.windowEnd)).toBe(timeline.nowRatio)

    setSystemTime(new Date(NOW + 5 * MINUTE))
    const later = running()
    expect(later.windowEnd).toBe(at(10 * MINUTE))
    expect(later.segments).toHaveLength(2)
    expect(later.gaps).toHaveLength(1)
    expect(later.segments[1]!.endAt).toBe(at(10 * MINUTE))
    expect(later.branchByID.get("fork-2")).toMatchObject({
      endAt: at(10 * MINUTE),
      endRatio: later.nowRatio,
      elapsedMs: 4 * MINUTE,
    })
    expect(later.nowRatio).toBe(100)
    for (const segment of later.segments) {
      expect(later.ratioOf(segment.startAt)).toBe(segment.startRatio)
      expect(later.ratioOf(segment.endAt)).toBe(segment.endRatio)
    }
    for (const gapItem of later.gaps) {
      expect(later.ratioOf(gapItem.startAt)).toBe(gapItem.startRatio)
      expect(later.ratioOf(gapItem.endAt)).toBe(gapItem.endRatio)
    }
  })

  test("drives the axis from round milestones and ends at the last idle without following the system clock", () => {
    const messages = [
      { id: "u1", type: "user", text: "first", time: { created: at(30 * MINUTE) } },
      {
        id: "a1",
        type: "assistant",
        agent: "build",
        model: { providerID: "p", id: "m" },
        content: [{ type: "text", text: "first answer" }],
        time: { created: at(29 * MINUTE), completed: at(28 * MINUTE) },
      },
      { id: "i1", type: "idle", outcome: "succeeded", time: { created: at(27 * MINUTE) } },
      { id: "u2", type: "user", text: "second", time: { created: at(7 * MINUTE) } },
      {
        id: "a2",
        type: "assistant",
        agent: "build",
        model: { providerID: "p", id: "m" },
        content: [{ type: "text", text: "second answer" }],
        time: { created: at(6 * MINUTE), completed: at(5 * MINUTE) },
      },
      { id: "i2", type: "idle", outcome: "succeeded", time: { created: at(4 * MINUTE) } },
    ]
    const { snap, assembled } = roundModel({
      messages,
      // A later session update/idle timestamp must not stretch the axis past the idle message that closed round 2.
      rootTime: { created: at(30 * MINUTE), updated: at(MINUTE), busy: at(30 * MINUTE), idle: at(MINUTE) },
    })
    const timeline = buildTimelineModel({ model: assembled, snapshot: snap })

    expect(assembled.rounds).toMatchObject([
      {
        id: "u1",
        status: "completed",
        startAt: at(30 * MINUTE),
        completedAt: at(27 * MINUTE),
        latestAt: at(28 * MINUTE),
        outcome: "succeeded",
      },
      {
        id: "u2",
        status: "completed",
        startAt: at(7 * MINUTE),
        completedAt: at(4 * MINUTE),
        latestAt: at(5 * MINUTE),
        outcome: "succeeded",
      },
    ])
    expect(timeline.windowStart).toBe(at(30 * MINUTE))
    expect(timeline.windowEnd).toBe(at(4 * MINUTE))
    expect(timeline.rounds).toHaveLength(2)
    const [first, second] = timeline.rounds
    expect(first).toMatchObject({
      id: "u1",
      index: 1,
      status: "completed",
      startAt: at(30 * MINUTE),
      endAt: at(27 * MINUTE),
      startRatio: 0,
      endRatio: 48,
      durationMs: 3 * MINUTE,
      final: false,
      outcome: "succeeded",
    })
    expect(second).toMatchObject({
      id: "u2",
      index: 2,
      status: "completed",
      startAt: at(7 * MINUTE),
      endAt: at(4 * MINUTE),
      startRatio: 52,
      endRatio: 100,
      durationMs: 3 * MINUTE,
      final: true,
      outcome: "succeeded",
    })
    expect(first!.startRatio).toBe(timeline.ratioOf(first!.startAt))
    expect(first!.endRatio).toBe(timeline.ratioOf(first!.endAt))
    expect(second!.startRatio).toBe(timeline.ratioOf(second!.startAt))
    expect(second!.endRatio).toBe(timeline.ratioOf(second!.endAt))
    expect(timeline.finalIdle).toBe(true)
    expect(timeline.gaps).toHaveLength(1)
    expect(timeline.gaps[0]).toMatchObject({
      startAt: at(27 * MINUTE),
      endAt: at(7 * MINUTE),
      omittedMs: 20 * MINUTE,
      startRatio: 48,
      endRatio: 52,
    })
    expect(timeline.segments).toHaveLength(2)

    setSystemTime(new Date(NOW + 3 * 60 * MINUTE))
    const later = buildTimelineModel({ model: assembled, snapshot: snap })
    expect(later.windowStart).toBe(at(30 * MINUTE))
    expect(later.windowEnd).toBe(at(4 * MINUTE))
    expect(later.rounds.map((round) => [round.startRatio, round.endRatio])).toEqual([
      [0, 48],
      [52, 100],
    ])
    expect(later.finalIdle).toBe(true)
  })

  test("keeps an active round open until its idle arrives", () => {
    const openingMessages = [
      { id: "u1", type: "user", text: "first", time: { created: at(20 * MINUTE) } },
      {
        id: "a1",
        type: "assistant",
        agent: "build",
        model: { providerID: "p", id: "m" },
        content: [],
        time: { created: at(19 * MINUTE), completed: at(18 * MINUTE) },
      },
      { id: "i1", type: "idle", outcome: "succeeded", time: { created: at(17 * MINUTE) } },
      { id: "u2", type: "user", text: "second", time: { created: at(8 * MINUTE) } },
      {
        id: "a2",
        type: "assistant",
        agent: "build",
        model: { providerID: "p", id: "m" },
        content: [],
        time: { created: at(7 * MINUTE), completed: at(6 * MINUTE) },
      },
    ]
    const activeModel = roundModel({
      messages: openingMessages,
      status: "running",
      rootTime: { created: at(20 * MINUTE), updated: at(6 * MINUTE), busy: at(20 * MINUTE) },
    })
    const active = buildTimelineModel({ model: activeModel.assembled, snapshot: activeModel.snap })
    expect(activeModel.assembled.rounds).toEqual([
      { id: "u1", status: "completed", startAt: at(20 * MINUTE), completedAt: at(17 * MINUTE), latestAt: at(18 * MINUTE), outcome: "succeeded" },
      { id: "u2", status: "active", startAt: at(8 * MINUTE), latestAt: at(6 * MINUTE) },
    ])
    expect(active.windowStart).toBe(at(20 * MINUTE))
    expect(active.windowEnd).toBe(at(6 * MINUTE))
    expect(active.finalIdle).toBe(false)
    expect(active.rounds[0]).toMatchObject({ index: 1, status: "completed", endAt: at(17 * MINUTE), final: false })
    expect(active.rounds[1]).toMatchObject({
      id: "u2",
      index: 2,
      status: "active",
      startAt: at(8 * MINUTE),
      endAt: at(6 * MINUTE),
      endRatio: 100,
      final: false,
    })
    expect(active.rounds[1]!.endRatio).toBe(active.ratioOf(active.rounds[1]!.endAt))
    expect(active.rounds.some((round) => round.final)).toBe(false)

    setSystemTime(new Date(NOW + 2 * 60 * MINUTE))
    const stillActive = buildTimelineModel({ model: activeModel.assembled, snapshot: activeModel.snap })
    expect(stillActive.windowStart).toBe(at(20 * MINUTE))
    expect(stillActive.windowEnd).toBe(at(6 * MINUTE))
    expect(stillActive.rounds[1]).toMatchObject({
      status: "active",
      endAt: at(6 * MINUTE),
      endRatio: 100,
      final: false,
    })
    expect(stillActive.finalIdle).toBe(false)

    const completedModel = roundModel({
      messages: [...openingMessages, { id: "i2", type: "idle", outcome: "succeeded", time: { created: at(5 * MINUTE) } }],
      status: "idle",
      rootTime: { created: at(20 * MINUTE), updated: at(5 * MINUTE), busy: at(20 * MINUTE), idle: at(5 * MINUTE) },
    })
    const completed = buildTimelineModel({ model: completedModel.assembled, snapshot: completedModel.snap })
    expect(completedModel.assembled.rounds[1]).toMatchObject({
      id: "u2",
      status: "completed",
      completedAt: at(5 * MINUTE),
      outcome: "succeeded",
    })
    expect(completed.windowEnd).toBe(at(5 * MINUTE))
    expect(completed.rounds[1]).toMatchObject({
      index: 2,
      status: "completed",
      endAt: at(5 * MINUTE),
      endRatio: 100,
      final: true,
    })
    expect(completed.finalIdle).toBe(true)
  })

  test("covers the subagent completion and the final continuation idle in the last round", () => {
    const branchID = "branch-axis"
    const rootMessages = [
      { id: "u8", type: "user", text: "第 8 轮", time: { created: at(20 * MINUTE) } },
      {
        id: "a8",
        type: "assistant",
        agent: "build",
        model: { providerID: "p", id: "m" },
        content: [],
        time: { created: at(18 * MINUTE), completed: at(17 * MINUTE) },
      },
      { id: "i8-early", type: "idle", outcome: "succeeded", time: { created: at(15 * MINUTE) } },
      { id: "s8", type: "synthetic", text: "background-result", time: { created: at(3 * MINUTE) } },
      {
        id: "a8-cont",
        type: "assistant",
        agent: "build",
        model: { providerID: "p", id: "m" },
        content: [{ type: "text", text: "整合完成" }],
        time: { created: at(2 * MINUTE), completed: at(MINUTE) },
      },
      { id: "i8-final", type: "idle", outcome: "succeeded", time: { created: at(30 * SECOND) } },
    ]
    const branchMessages = [
      { id: "b1", type: "user", text: "实现轮次时间轴方案 A", time: { created: at(14 * MINUTE) } },
      {
        id: "b2",
        type: "assistant",
        agent: "build",
        model: { providerID: "p", id: "m" },
        content: [{ type: "text", text: "完成" }],
        time: { created: at(11 * MINUTE), completed: at(10 * MINUTE) },
      },
    ]
    const snap: ShadowCloneSnapshot = {
      ...snapshot(),
      members: [
        { sessionID: "root", name: "lead", kind: "lead", status: "idle", outcome: "succeeded", currentTaskIDs: [] },
        {
          sessionID: branchID,
          name: "实现轮次时间轴方案 A",
          kind: "subagent",
          parentSessionID: "root",
          status: "idle",
          outcome: "succeeded",
          currentTaskIDs: [],
          createdAt: at(14 * MINUTE),
          updatedAt: at(10 * MINUTE),
        },
      ],
      activity: [],
    }
    const assembled = buildWorkbenchModel({
      snapshot: snap,
      currentSessionID: "root",
      sessions: [
        session({
          id: "root",
          title: "Main",
          time: { created: at(20 * MINUTE), updated: at(30 * SECOND), busy: at(20 * MINUTE), idle: at(30 * SECOND) },
        }),
        session({
          id: branchID,
          parentID: "root",
          title: "实现轮次时间轴方案 A",
          time: { created: at(14 * MINUTE), updated: at(10 * MINUTE), busy: at(14 * MINUTE), idle: at(10 * MINUTE) },
        }),
      ],
      statusOf: () => "idle",
      messagesOf: (id) => (id === "root" ? (rootMessages as never) : id === branchID ? (branchMessages as never) : []),
      untitledLabel: "Untitled",
    })
    const timeline = buildTimelineModel({ model: assembled, snapshot: snap })

    expect(assembled.rounds).toEqual([
      {
        id: "u8",
        status: "completed",
        startAt: at(20 * MINUTE),
        completedAt: at(30 * SECOND),
        latestAt: at(MINUTE),
        outcome: "succeeded",
      },
    ])
    expect(timeline.rounds).toHaveLength(1)
    const round = timeline.rounds[0]!
    expect(round).toMatchObject({
      id: "u8",
      index: 1,
      status: "completed",
      startAt: at(20 * MINUTE),
      endAt: at(30 * SECOND),
      endRatio: 100,
      final: true,
      outcome: "succeeded",
    })
    expect(timeline.windowEnd).toBe(at(30 * SECOND))
    expect(round.endRatio).toBe(100)
    expect(timeline.finalIdle).toBe(true)
    expect(round.final).toBe(true)
    const branch = timeline.branchByID.get(branchID)!
    expect(branch.endAt).toBe(at(10 * MINUTE))
    expect(round.endAt).toBeGreaterThan(branch.endAt)

    setSystemTime(new Date(NOW + 5 * MINUTE))
    const later = buildTimelineModel({ model: assembled, snapshot: snap })
    expect(later.windowEnd).toBe(timeline.windowEnd)
    expect(later.rounds[0]).toMatchObject({ endAt: round.endAt, endRatio: 100, final: true })
    expect(later.finalIdle).toBe(true)
  })

  test("keeps the last round active while the root is idle but a branch is still running", () => {
    const branchID = "branch-running"
    const snap: ShadowCloneSnapshot = {
      ...snapshot(),
      members: [
        { sessionID: "root", name: "lead", kind: "lead", status: "idle", currentTaskIDs: [] },
        {
          sessionID: branchID,
          name: "仍在运行的分支",
          kind: "fork",
          parentSessionID: "root",
          forkOfSessionID: "root",
          boundaryMessageID: "msg_1",
          status: "running",
          currentTaskIDs: [],
          createdAt: at(14 * MINUTE),
          updatedAt: at(6 * MINUTE),
        },
      ],
      activity: [],
    }
    const rootMessages = [
      { id: "u1", type: "user", text: "task", time: { created: at(20 * MINUTE) } },
      { id: "i1", type: "idle", outcome: "succeeded", time: { created: at(10 * MINUTE) } },
    ]
    const assembled = buildWorkbenchModel({
      snapshot: snap,
      currentSessionID: "root",
      sessions: [
        session({
          id: "root",
          title: "Main",
          time: { created: at(20 * MINUTE), updated: at(10 * MINUTE), busy: at(20 * MINUTE), idle: at(10 * MINUTE) },
        }),
        session({
          id: branchID,
          parentID: "root",
          title: "仍在运行的分支",
          fork: { sessionID: "root", boundary: { type: "before", messageID: "msg_1" } },
          time: { created: at(14 * MINUTE), updated: at(6 * MINUTE), busy: at(14 * MINUTE) },
        }),
      ],
      statusOf: (id) => (id === branchID ? "running" : "idle"),
      messagesOf: (id) => (id === "root" ? (rootMessages as never) : []),
      untitledLabel: "Untitled",
    })
    const timeline = buildTimelineModel({ model: assembled, snapshot: snap })

    expect(assembled.rounds).toEqual([
      { id: "u1", status: "active", startAt: at(20 * MINUTE), latestAt: at(6 * MINUTE) },
    ])
    expect(timeline.rounds[0]).toMatchObject({ status: "active", endAt: at(6 * MINUTE), final: false })
    expect(timeline.finalIdle).toBe(false)
    expect(timeline.rounds.some((round) => round.status === "completed")).toBe(false)
  })

  test("falls back to a single round when the root has no user messages", () => {
    const idleModel = roundModel({
      messages: [],
      status: "idle",
      outcome: "succeeded",
      rootTime: { created: at(10 * MINUTE), updated: at(MINUTE), busy: at(10 * MINUTE), idle: at(MINUTE) },
    })
    const idleTimeline = buildTimelineModel({ model: idleModel.assembled, snapshot: idleModel.snap })
    expect(idleModel.assembled.rounds).toEqual([])
    expect(idleTimeline.rounds).toHaveLength(1)
    expect(idleTimeline.rounds[0]).toMatchObject({
      index: 1,
      status: "completed",
      startAt: idleTimeline.windowStart,
      endAt: idleTimeline.windowEnd,
      startRatio: 0,
      endRatio: 100,
      durationMs: 9 * MINUTE,
      final: true,
      outcome: "succeeded",
    })
    expect(idleTimeline.finalIdle).toBe(true)

    const runningModel = roundModel({
      messages: [],
      status: "running",
      rootTime: { created: at(10 * MINUTE), updated: at(MINUTE), busy: at(10 * MINUTE) },
    })
    const runningTimeline = buildTimelineModel({ model: runningModel.assembled, snapshot: runningModel.snap })
    expect(runningTimeline.rounds).toHaveLength(1)
    expect(runningTimeline.rounds[0]).toMatchObject({
      index: 1,
      status: "active",
      startAt: runningTimeline.windowStart,
      endAt: runningTimeline.windowEnd,
      final: false,
    })
    expect(runningTimeline.finalIdle).toBe(false)
  })
})
