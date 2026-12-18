import { describe, expect, test } from "bun:test"
import { decodeChanged, decodeModeAnswer, decodePolicyDelta, decodeSnapshot } from "./codec"

const snapshot = {
  sessionID: "ses_1",
  rootSessionID: "ses_1",
  mode: { enabled: true, locked: false, chosenAt: 10 },
  tasks: [
    {
      id: "task-1",
      revision: 2,
      subject: "Task A",
      description: "Details",
      status: "in_progress",
      ownerSessionID: "ses_2",
      ownerName: "frontend",
      blockedBy: [],
      writeScopes: ["src/a"],
      ready: false,
      writeScopeWarnings: [],
      updatedAt: 12,
    },
  ],
  members: [
    {
      sessionID: "ses_1",
      name: "lead",
      kind: "lead",
      status: "idle",
      currentTaskIDs: [],
    },
    {
      sessionID: "ses_2",
      name: "frontend",
      kind: "fork",
      parentSessionID: "ses_1",
      forkOfSessionID: "ses_1",
      boundaryMessageID: "msg_1",
      executionGeneration: 1,
      status: "running",
      currentTaskIDs: ["task-1"],
    },
  ],
  activity: [
    {
      id: "task:task-1:2",
      at: 12,
      kind: "task",
      actorSessionID: "ses_2",
      actorName: "frontend",
      taskID: "task-1",
      taskStatus: "in_progress",
      taskSubject: "Task A",
    },
  ],
  worktrees: [],
  policyRevision: 1,
  changedAt: 11,
}

describe("shadow clone mode codec", () => {
  test("decodes a snapshot and its optional mode timestamps", () => {
    expect(decodeSnapshot(snapshot)).toMatchObject({
      sessionID: "ses_1",
      rootSessionID: "ses_1",
      mode: { enabled: true, locked: false, chosenAt: 10 },
      tasks: [{ id: "task-1", status: "in_progress", ownerName: "frontend", ready: false }],
      members: [
        { sessionID: "ses_1", kind: "lead" },
        { sessionID: "ses_2", kind: "fork", forkOfSessionID: "ses_1", currentTaskIDs: ["task-1"] },
      ],
      activity: [{ id: "task:task-1:2", kind: "task", taskID: "task-1" }],
      policyRevision: 1,
      changedAt: 11,
    })
    expect(decodeSnapshot({ ...snapshot, mode: { enabled: false, locked: true, lockedAt: 20 } })?.mode).toEqual({
      enabled: false,
      locked: true,
      lockedAt: 20,
    })
    expect(decodeSnapshot({ ...snapshot, mode: { enabled: true, locked: false, lockedAt: "x" } })).toBeUndefined()
    expect(decodeSnapshot({ ...snapshot, rootSessionID: "" })).toBeUndefined()
    expect(decodeSnapshot({ ...snapshot, changedAt: Number.NaN })).toBeUndefined()
    expect(decodeSnapshot({ ...snapshot, tasks: [{ id: "task-1" }] })).toBeUndefined()
    expect(decodeSnapshot({ ...snapshot, members: [{ sessionID: "ses_1" }] })).toBeUndefined()
    expect(decodeSnapshot({ ...snapshot, activity: [{ id: "a", at: 1, kind: "unknown" }] })).toBeUndefined()
  })

  test("accepts snapshots without the retired task fields", () => {
    const withoutTasks = {
      ...snapshot,
      tasks: undefined,
      members: snapshot.members.map(({ currentTaskIDs: _currentTaskIDs, ...member }) => member),
      activity: snapshot.activity.filter((item) => item.kind !== "task"),
    }
    const decoded = decodeSnapshot(withoutTasks)
    expect(decoded).toMatchObject({
      sessionID: "ses_1",
      tasks: [],
      members: [
        { sessionID: "ses_1", currentTaskIDs: [] },
        { sessionID: "ses_2", currentTaskIDs: [] },
      ],
    })
  })

  test("decodes success and failure mode answers", () => {
    const decoded = decodeModeAnswer({ ok: true, snapshot })
    expect(decoded).toMatchObject({
      ok: true,
      snapshot: {
        sessionID: "ses_1",
        rootSessionID: "ses_1",
        mode: { enabled: true, locked: false, chosenAt: 10 },
        policyRevision: 1,
        changedAt: 11,
      },
    })
    expect(decodeModeAnswer({ ok: false, code: "SHADOW_CLONE_MODE_LOCKED", detail: "locked" })).toEqual({
      ok: false,
      code: "SHADOW_CLONE_MODE_LOCKED",
      detail: "locked",
    })
    expect(decodeModeAnswer({ ok: false })).toBeUndefined()
    expect(decodeModeAnswer({ ok: true })).toBeUndefined()
  })

  test("decodes changed events with a snapshot or null payload", () => {
    expect(decodeChanged({ sessionID: "ses_1", snapshot })).toMatchObject({
      sessionID: "ses_1",
      snapshot: { sessionID: "ses_1", mode: { enabled: true, locked: false } },
    })
    expect(decodeChanged({ sessionID: "ses_1", snapshot: null })).toEqual({ sessionID: "ses_1", snapshot: null })
    expect(decodeChanged({ sessionID: "ses_1", snapshot: { bad: true } })).toBeUndefined()
    expect(decodeChanged({ sessionID: "", snapshot: null })).toBeUndefined()
  })

  test("decodes the policy delta and rejects malformed tool lists", () => {
    const delta = {
      policy: "Shadow clone mode is enabled.",
      policyRevision: 2,
      tools: [],
      controlTools: ["subagent_fork", "send_message", "wait_agent"],
      subagent: "subagent",
      cache: "cache",
      worktree: "worktree",
    }
    expect(decodePolicyDelta(delta)).toEqual(delta)
    expect(decodePolicyDelta({ ...delta, tools: [{ name: "", description: "x" }] })).toBeUndefined()
    expect(decodePolicyDelta({ ...delta, controlTools: ["ok", 1] })).toBeUndefined()
    expect(decodePolicyDelta({ ...delta, policy: "" })).toBeUndefined()
    expect(decodePolicyDelta(null)).toBeUndefined()
  })
})
