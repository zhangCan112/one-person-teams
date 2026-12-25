import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test"
import type { SessionInfo } from "@opencode/client/promise"
import type { ShadowCloneSnapshot } from "./codec"
import { buildWorkbenchModel, formatClock } from "./workbench-model"
import { buildTimelineModel, timelineTickLabel } from "./workbench-timeline"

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

beforeEach(() => setSystemTime(new Date(NOW)))
afterEach(() => setSystemTime())

describe("shadow clone timeline model", () => {
  test("projects fork and fresh lanes with distinct origins, statuses and window positions", () => {
    const timeline = buildTimelineModel({
      model: model(snapshot(), (id) => (id === "root" || id === "fork-1" ? "running" : "idle")),
      snapshot: snapshot(),
    })

    expect(timeline.windowEnd).toBe(NOW)
    expect(timeline.windowStart).toBe(NOW - 10 * MINUTE)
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
    expect(fork.startRatio).toBe(50)
    expect(fork.endRatio).toBe(100)
    expect(fork.events.map((event) => event.kind)).toEqual(["fork", "message"])

    const waiting = timeline.branchByID.get("fork-2")!
    expect(waiting).toMatchObject({ kind: "fork", status: "waiting", ghost: true })
    expect(waiting.startRatio).toBe(70)
    expect(waiting.endRatio).toBe(95)
    expect(waiting.events.map((event) => event.kind)).toEqual(["fork", "message"])

    const fresh = timeline.branchByID.get("fresh-1")!
    expect(fresh).toMatchObject({ kind: "fresh", status: "succeeded", ghost: true, parentKind: "root" })
    expect(fresh.startRatio).toBe(60)
    expect(fresh.endRatio).toBe(90)
    expect(fresh.events.map((event) => event.kind)).toEqual(["fresh", "completed"])

    const nestedFresh = timeline.branchByID.get("fresh-2")!
    expect(nestedFresh).toMatchObject({ kind: "fresh", status: "failed", parentKind: "fork", parentName: "界面原型" })
    expect(nestedFresh.startRatio).toBe(80)
    expect(nestedFresh.endRatio).toBe(96.67)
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

    expect(timeline.forkPositions).toEqual([50, 70])
    expect(timeline.receipts).toMatchObject([
      {
        id: "message:m1",
        branchID: "fork-1",
        branchName: "界面原型",
        kind: "message",
        content: "进度更新：三套结构已完成",
        delivered: true,
        position: 80,
      },
      {
        id: "message:m2",
        branchID: "fork-2",
        branchName: "进度投影",
        kind: "message",
        content: "是否把原始步骤默认展开？",
        delivered: false,
        position: 95,
      },
    ])
    expect(timeline.mainEvents.map((event) => [event.kind, event.position, event.row])).toEqual([
      ["fork", 50, "up"],
      ["message", 80, "down"],
      ["message", 95, "up"],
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
    expect(branch.endRatio).toBe(95)
    expect(timeline.receipts).toMatchObject([{ kind: "completion", delivered: true, position: 90 }])
    expect(timeline.mainEvents.some((event) => event.kind === "completion" && event.position === 90)).toBe(true)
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

  test("extends active runs to the current time only while work is running", () => {
    const snap = snapshot()
    const running = () =>
      buildTimelineModel({
        model: model(snap, (id) => (id === "root" ? "running" : "idle")),
        snapshot: snap,
      })
    expect(running().windowEnd).toBe(NOW)
    setSystemTime(new Date(NOW + 5 * MINUTE))
    const later = running()
    expect(later.windowEnd).toBe(NOW + 5 * MINUTE)
    const fork = later.branchByID.get("fork-1")!
    expect(fork.endRatio).toBe(100)
    expect(fork.elapsedMs).toBe(10 * MINUTE)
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
})
