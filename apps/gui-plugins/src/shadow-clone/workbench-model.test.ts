import { describe, expect, test } from "bun:test"
import type { SessionInfo } from "@opencode/client/promise"
import type { ShadowCloneSnapshot } from "./codec"
import {
  buildWorkbenchModel,
  flattenBranch,
  lineage,
  latestConversationMessage,
} from "./workbench-model"

function session(overrides: Partial<SessionInfo> & { id: string }): SessionInfo {
  return {
    projectID: "project",
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: 1, updated: 1 },
    location: { directory: "/repo" },
    ...overrides,
  } as SessionInfo
}

const snapshot: ShadowCloneSnapshot = {
  sessionID: "root",
  rootSessionID: "root",
  mode: { enabled: true, locked: true },
  tasks: [
    {
      id: "task-1",
      revision: 1,
      subject: "Done task",
      description: "done",
      status: "completed",
      ownerSessionID: "fork-1",
      ownerName: "frontend",
      blockedBy: [],
      writeScopes: [],
      ready: false,
      writeScopeWarnings: [],
      updatedAt: 10,
    },
    {
      id: "task-2",
      revision: 1,
      subject: "Blocked task",
      description: "blocked",
      status: "pending",
      blockedBy: ["task-3"],
      writeScopes: ["src/a"],
      ready: false,
      writeScopeWarnings: [],
      updatedAt: 11,
    },
    {
      id: "task-3",
      revision: 1,
      subject: "Active task",
      description: "active",
      status: "in_progress",
      ownerSessionID: "sub-1",
      ownerName: "Fork child",
      blockedBy: [],
      writeScopes: [],
      ready: false,
      writeScopeWarnings: [],
      updatedAt: 12,
    },
    {
      id: "task-4",
      revision: 1,
      subject: "Ready task",
      description: "ready",
      status: "pending",
      blockedBy: [],
      writeScopes: [],
      ready: true,
      writeScopeWarnings: [],
      updatedAt: 13,
    },
    {
      id: "task-5",
      revision: 1,
      subject: "Deleted task",
      description: "hidden",
      status: "deleted",
      blockedBy: [],
      writeScopes: [],
      ready: false,
      writeScopeWarnings: [],
      updatedAt: 14,
    },
  ],
  members: [
    { sessionID: "root", name: "lead", kind: "lead", status: "running", currentTaskIDs: [] },
    {
      sessionID: "fork-1",
      name: "frontend",
      kind: "fork",
      parentSessionID: "root",
      forkOfSessionID: "root",
      boundaryMessageID: "msg_1",
      executionGeneration: 1,
      status: "running",
      currentTaskIDs: ["task-1"],
    },
  ],
  activity: [
    {
      id: "message:m1",
      at: 20,
      kind: "message",
      actorSessionID: "fork-1",
      targetSessionID: "root",
      content: "hello",
    },
  ],
  worktrees: [],
  policyRevision: 1,
  changedAt: 20,
}

const sessions: SessionInfo[] = [
  session({
    id: "root",
    title: "Root",
    time: { created: 1, updated: 5, busy: 5, idle: 4 },
    tokens: { input: 10, output: 10, reasoning: 0, cache: { read: 0, write: 0 } },
  }),
  session({
    id: "fork-1",
    title: "Frontend fork",
    location: { directory: "/repo/packages/web" },
    model: { providerID: "p", id: "m", variant: "high" },
    tokens: { input: 20, output: 20, reasoning: 0, cache: { read: 0, write: 0 } },
    cost: 0.25,
    time: { created: 2, updated: 6 },
  }),
  session({
    id: "sub-1",
    parentID: "fork-1",
    title: "Fork child",
    time: { created: 3, updated: 7 },
  }),
  session({ id: "unrelated", title: "Other root", parentID: undefined }),
]

describe("team workbench model", () => {
  test("builds the explicit member tree with fork children and board columns", () => {
    const model = buildWorkbenchModel({
      snapshot,
      currentSessionID: "root",
      sessions,
      statusOf: (id) => (id === "root" || id === "fork-1" ? "running" : "idle"),
      messagesOf: () => [],
      untitledLabel: "Untitled",
    })

    expect([...model.nodes.keys()]).toEqual(["root", "fork-1", "sub-1"])
    expect(model.nodes.get("fork-1")).toMatchObject({
      kind: "fork",
      parentID: "root",
      forkOfSessionID: "root",
      status: "running",
      model: "m",
      variant: "high",
      totalTokens: 40,
      cost: 0.25,
      billing: "actual",
      workspace: { label: "packages/web", isolated: false },
    })
    expect(model.nodes.get("sub-1")).toMatchObject({
      kind: "subagent",
      parentID: "fork-1",
      depth: 2,
    })
    expect(model.lanes).toEqual(["fork-1"])
    expect(model.columns).toEqual({
      pending: ["task-4"],
      blocked: ["task-2"],
      progress: ["task-3"],
      done: ["task-1"],
    })
    expect(model.tasks.get("task-2")).toMatchObject({
      column: "blocked",
      blockedBySubjects: [{ id: "task-3", subject: "Active task", status: "in_progress" }],
      downstreamIDs: [],
    })
    expect(model.tasks.get("task-1")?.downstreamIDs).toEqual([])
    expect(model.stats).toMatchObject({
      tasks: 4,
      completed: 1,
      inProgress: 1,
      pending: 1,
      blocked: 1,
      percent: 25,
      members: 3,
      running: 2,
    })
    expect(model.activity[0]).toMatchObject({ actorName: "frontend", targetName: "lead" })
    expect(lineage(model, "sub-1").map((node) => node.id)).toEqual(["root", "fork-1", "sub-1"])
  })

  test("keeps fork children distinct from fresh subagents when official sessions carry parentID and fork metadata", () => {
    const childForkSnapshot: ShadowCloneSnapshot = {
      ...snapshot,
      members: [
        { sessionID: "root", name: "lead", kind: "lead", status: "running", currentTaskIDs: [] },
        {
          sessionID: "fork-1",
          name: "frontend",
          kind: "fork",
          parentSessionID: "root",
          forkOfSessionID: "root",
          boundaryMessageID: "msg_1",
          status: "running",
          currentTaskIDs: [],
        },
      ],
      activity: [],
    }
    const childForkSessions: SessionInfo[] = [
      session({ id: "root", title: "Root" }),
      session({
        id: "fork-1",
        title: "Frontend fork",
        parentID: "root",
        fork: { sessionID: "root", boundary: { type: "before", messageID: "msg_1" } },
      }),
      session({
        id: "fork-2",
        title: "Unlisted fork",
        parentID: "root",
        fork: { sessionID: "root", boundary: { type: "before", messageID: "msg_2" } },
      }),
      session({ id: "fresh-root", title: "Fresh from root", parentID: "root" }),
      session({ id: "fresh-fork", title: "Fresh from fork", parentID: "fork-1" }),
    ]
    const model = buildWorkbenchModel({
      snapshot: childForkSnapshot,
      currentSessionID: "root",
      sessions: childForkSessions,
      statusOf: () => "idle",
      messagesOf: () => [],
      untitledLabel: "Untitled",
    })

    expect(model.nodes.get("fork-1")).toMatchObject({
      kind: "fork",
      parentID: "root",
      forkOfSessionID: "root",
      depth: 1,
    })
    expect(model.nodes.get("fork-2")).toMatchObject({
      kind: "fork",
      parentID: "root",
      forkOfSessionID: "root",
      depth: 1,
    })
    expect(model.nodes.get("fresh-root")).toMatchObject({ kind: "subagent", parentID: "root", depth: 1 })
    expect(model.nodes.get("fresh-fork")).toMatchObject({ kind: "subagent", parentID: "fork-1", depth: 2 })
    expect(model.nodes.get("fork-1")?.children).toEqual(["fresh-fork"])
  })

  test("projects archived session state onto workbench nodes", () => {
    const archivedSessions = sessions.map((item) =>
      item.id === "fork-1" ? { ...item, time: { ...item.time, archived: 99 } } : item,
    )
    const model = buildWorkbenchModel({
      snapshot,
      currentSessionID: "root",
      sessions: archivedSessions,
      statusOf: () => "idle",
      messagesOf: () => [],
      untitledLabel: "Untitled",
    })

    expect(model.nodes.get("fork-1")?.archived).toBe(true)
    expect(model.nodes.get("root")?.archived).toBe(false)
  })

  test("flattens nested branches with running nodes expanded and filters/search", () => {
    const model = buildWorkbenchModel({
      snapshot,
      currentSessionID: "root",
      sessions,
      statusOf: (id) => (id === "root" ? "running" : "idle"),
      messagesOf: () => [],
      untitledLabel: "Untitled",
    })
    expect(flattenBranch(model, "fork-1", { isExpanded: () => false, filter: "all", query: "" })).toEqual([
      { id: "sub-1", depth: 1 },
    ])
    expect(flattenBranch(model, "fork-1", { isExpanded: () => true, filter: "all", query: "" })).toEqual([
      { id: "sub-1", depth: 1 },
    ])
    expect(flattenBranch(model, "fork-1", { isExpanded: () => false, filter: "all", query: "does-not-match" })).toEqual([])
  })

  test("classifies reference and plan costs from active model prices", () => {
    const base = buildWorkbenchModel({
      snapshot,
      currentSessionID: "root",
      sessions,
      statusOf: () => "idle",
      messagesOf: () => [],
      untitledLabel: "Untitled",
      priceOf: () => ({ input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0 }),
    })
    const priced = [...base.nodes.values()].find((node) => node.model === "m")
    expect(priced).toMatchObject({ billing: "actual", cost: 0.25 })

    const referenceSessions = sessions.map((item) =>
      item.id === "fork-1" ? { ...item, cost: 0 } : item,
    )
    const reference = buildWorkbenchModel({
      snapshot,
      currentSessionID: "root",
      sessions: referenceSessions,
      statusOf: () => "idle",
      messagesOf: () => [],
      untitledLabel: "Untitled",
      priceOf: () => ({ input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0 }),
    })
    const referenceNode = [...reference.nodes.values()].find((node) => node.model === "m")
    expect(referenceNode).toMatchObject({ billing: "reference" })
    expect(referenceNode?.cost).toBeGreaterThan(0)
    expect(referenceNode?.cost).toBeCloseTo(referenceNode!.totalTokens / 1_000_000)

    const plan = buildWorkbenchModel({
      snapshot,
      currentSessionID: "root",
      sessions: referenceSessions,
      statusOf: () => "idle",
      messagesOf: () => [],
      untitledLabel: "Untitled",
    })
    const planNode = [...plan.nodes.values()].find((node) => node.model === "m")
    expect(planNode?.billing).toBe("plan")
    expect(plan.stats.hasPlan).toBe(true)
  })

  test("extracts the latest text message from conversation records", () => {
    const latest = latestConversationMessage([
      { id: "m1", type: "user", text: "first", time: { created: 1 } } as never,
      {
        id: "m2",
        type: "assistant",
        agent: "build",
        model: { providerID: "p", id: "m" },
        content: [{ type: "text", text: "latest answer" }],
        time: { created: 2 },
      } as never,
    ])
    expect(latest).toMatchObject({ id: "m2", role: "assistant", text: "latest answer", at: 2 })
    expect(latestConversationMessage([])).toBeUndefined()
  })

  test("derives rounds from root messages, sealing the old round on consecutive user messages", () => {
    const model = roundModel({
      messages: [
        { id: "u1", type: "user", text: "one", time: { created: 10 } },
        { id: "u2", type: "user", text: "two", time: { created: 20 } },
      ],
      rootTime: { created: 10, updated: 20 },
      statusOf: () => "running",
    })
    expect(model.rounds).toEqual([
      { id: "u1", status: "completed", startAt: 10, completedAt: 10, latestAt: 10 },
      { id: "u2", status: "active", startAt: 20, latestAt: 20 },
    ])
  })

  test("uses assistant completion as latest and seals root idle/ended timestamps without an idle message", () => {
    const assistantCompletion = roundModel({
      messages: [
        { id: "u1", type: "user", text: "task", time: { created: 10 } },
        {
          id: "a1",
          type: "assistant",
          agent: "build",
          model: { providerID: "p", id: "m" },
          content: [],
          time: { created: 12, completed: 15 },
        },
      ],
      rootTime: { created: 10, updated: 13 },
    })
    expect(assistantCompletion.rounds).toEqual([
      { id: "u1", status: "completed", startAt: 10, completedAt: 15, latestAt: 15 },
    ])

    const rootEnded = roundModel({
      messages: [
        { id: "u1", type: "user", text: "task", time: { created: 10 } },
        {
          id: "a1",
          type: "assistant",
          agent: "build",
          model: { providerID: "p", id: "m" },
          content: [],
          time: { created: 11, completed: 12 },
        },
      ],
      rootTime: { created: 10, updated: 14, busy: 10, idle: 30 },
      rootOutcome: "succeeded",
    })
    expect(rootEnded.rounds).toEqual([
      {
        id: "u1",
        status: "completed",
        startAt: 10,
        completedAt: 30,
        latestAt: 12,
        outcome: "succeeded",
      },
    ])
  })

  test("keeps the current round active while the root is running", () => {
    const model = roundModel({
      messages: [
        { id: "u1", type: "user", text: "task", time: { created: 10 } },
        {
          id: "a1",
          type: "assistant",
          agent: "build",
          model: { providerID: "p", id: "m" },
          content: [],
          time: { created: 11, completed: 12 },
        },
      ],
      rootTime: { created: 10, updated: 13 },
      statusOf: () => "running",
    })
    expect(model.rounds).toEqual([{ id: "u1", status: "active", startAt: 10, latestAt: 13 }])
  })

  test("keeps one round across an idle followed by synthetic continuation and a second idle", () => {
    const model = roundModel({
      messages: [
        { id: "u1", type: "user", text: "task", time: { created: 10 } },
        {
          id: "a1",
          type: "assistant",
          agent: "build",
          model: { providerID: "p", id: "m" },
          content: [],
          time: { created: 11, completed: 12 },
        },
        { id: "i1", type: "idle", outcome: "succeeded", time: { created: 15 } },
        { id: "s1", type: "synthetic", text: "background-result", time: { created: 20 } },
        {
          id: "a2",
          type: "assistant",
          agent: "build",
          model: { providerID: "p", id: "m" },
          content: [],
          time: { created: 21, completed: 24 },
        },
        { id: "i2", type: "idle", outcome: "succeeded", time: { created: 26 } },
        { id: "u2", type: "user", text: "next", time: { created: 30 } },
      ],
      rootTime: { created: 10, updated: 30 },
    })
    expect(model.rounds).toEqual([
      {
        id: "u1",
        status: "completed",
        startAt: 10,
        completedAt: 26,
        latestAt: 24,
        outcome: "succeeded",
      },
      { id: "u2", status: "completed", startAt: 30, completedAt: 30, latestAt: 30 },
    ])
  })

  test("keeps the last round active while a branch is running, then seals at the branch end", () => {
    const messages = [
      { id: "u1", type: "user", text: "task", time: { created: 10 } },
      {
        id: "a1",
        type: "assistant",
        agent: "build",
        model: { providerID: "p", id: "m" },
        content: [],
        time: { created: 11, completed: 12 },
      },
      { id: "i1", type: "idle", outcome: "succeeded", time: { created: 15 } },
    ]
    const running = roundModel({
      messages,
      rootTime: { created: 10, updated: 15, busy: 10, idle: 15 },
      branches: [{ id: "branch-1", created: 11, updated: 18, busy: 11 }],
      statusOf: (id) => (id === "branch-1" ? "running" : "idle"),
    })
    expect(running.rounds).toEqual([{ id: "u1", status: "active", startAt: 10, latestAt: 18 }])
    expect(running.rounds.some((round) => round.status === "completed")).toBe(false)

    const finished = roundModel({
      messages,
      rootTime: { created: 10, updated: 15, busy: 10, idle: 15 },
      branches: [{ id: "branch-1", created: 11, updated: 25, idle: 25, busy: 11, outcome: "succeeded" }],
    })
    expect(finished.rounds).toEqual([
      {
        id: "u1",
        status: "completed",
        startAt: 10,
        completedAt: 25,
        latestAt: 12,
        outcome: "succeeded",
      },
    ])

    const laterIdle = roundModel({
      messages: [
        ...messages.slice(0, 2),
        { id: "i1", type: "idle", outcome: "succeeded", time: { created: 30 } },
      ],
      rootTime: { created: 10, updated: 30, busy: 10, idle: 30 },
      branches: [{ id: "branch-1", created: 11, updated: 25, idle: 25, busy: 11, outcome: "succeeded" }],
    })
    expect(laterIdle.rounds).toEqual([
      {
        id: "u1",
        status: "completed",
        startAt: 10,
        completedAt: 30,
        latestAt: 12,
        outcome: "succeeded",
      },
    ])
  })

  test("returns no rounds without user messages and reads each session's messages once", () => {
    const calls: string[] = []
    const model = roundModel({
      messages: [
        {
          id: "a1",
          type: "assistant",
          agent: "build",
          model: { providerID: "p", id: "m" },
          content: [],
          time: { created: 11, completed: 12 },
        },
      ],
      rootTime: { created: 10, updated: 12 },
      calls,
    })
    expect(model.rounds).toEqual([])
    expect(calls.filter((id) => id === "root")).toHaveLength(1)
  })
})

function roundModel(input: {
  messages: readonly unknown[]
  statusOf?: (id: string) => "idle" | "running"
  rootTime: { created: number; updated: number; busy?: number; idle?: number }
  rootOutcome?: "succeeded" | "failed" | "interrupted"
  calls?: string[]
  branches?: readonly {
    readonly id: string
    readonly name?: string
    readonly kind?: "fork" | "subagent"
    readonly created: number
    readonly updated: number
    readonly busy?: number
    readonly idle?: number
    readonly outcome?: "succeeded" | "failed" | "interrupted"
    readonly messages?: readonly unknown[]
  }[]
}) {
  const branches = input.branches ?? []
  const roundSnapshot: ShadowCloneSnapshot = {
    ...snapshot,
    members: [
      {
        sessionID: "root",
        name: "lead",
        kind: "lead",
        status: "idle",
        ...(input.rootOutcome ? { outcome: input.rootOutcome } : {}),
        currentTaskIDs: [],
      },
      ...branches.map((branch) => ({
        sessionID: branch.id,
        name: branch.name ?? branch.id,
        kind: branch.kind ?? ("subagent" as const),
        parentSessionID: "root",
        status: "idle" as const,
        ...(branch.outcome ? { outcome: branch.outcome } : {}),
        currentTaskIDs: [],
      })),
    ],
    activity: [],
  }
  return buildWorkbenchModel({
    snapshot: roundSnapshot,
    currentSessionID: "root",
    sessions: [
      session({ id: "root", title: "Root", time: input.rootTime }),
      ...branches.map((branch) =>
        session({
          id: branch.id,
          parentID: "root",
          title: branch.name ?? branch.id,
          time: {
            created: branch.created,
            updated: branch.updated,
            ...(branch.busy !== undefined ? { busy: branch.busy } : {}),
            ...(branch.idle !== undefined ? { idle: branch.idle } : {}),
          },
        }),
      ),
    ],
    statusOf: input.statusOf ?? (() => "idle"),
    messagesOf: (id) => {
      input.calls?.push(id)
      if (id === "root") return input.messages as never
      return (branches.find((branch) => branch.id === id)?.messages ?? []) as never
    },
    untitledLabel: "Untitled",
  })
}
