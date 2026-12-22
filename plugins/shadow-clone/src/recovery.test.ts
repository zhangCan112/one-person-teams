import { describe, expect, test } from "bun:test"
import {
  classifyForkTail,
  findRestartInterruptedForkCall,
  isRestartNotice,
  orderForkRecoveryCandidates,
} from "./recovery"
import type { ForkMemberRecord } from "./types"

function toolMessage(
  id: string,
  parts: ReadonlyArray<{ readonly name?: string; readonly status: "completed" | "error" | "running" }>,
) {
  return {
    id,
    type: "assistant",
    content: parts.map((part, index) => ({
      type: "tool",
      id: `call_${index}`,
      name: "subagent_fork",
      state: {
        status: part.status,
        input: part.name ? { name: part.name } : {},
      },
    })),
  }
}

const restart = {
  id: "msg_restart",
  type: "synthetic",
  metadata: { notice: "restart" },
  description: "Continuing after restart",
  text: "The server restarted while you were working.",
}

const current = toolMessage("msg_current", [{ name: "retry", status: "running" }])

function member(overrides: Partial<ForkMemberRecord & { readonly callMessageID?: string }>): ForkMemberRecord & {
  readonly callMessageID?: string
} {
  return {
    childSessionID: "fork-1",
    rootSessionID: "root",
    forkOfSessionID: "root",
    boundaryMessageID: "msg_call",
    name: "worker",
    depth: 1,
    executionGeneration: 1,
    createdAt: 1,
    ...overrides,
  }
}

describe("restart-interrupted fork call detection", () => {
  test("finds the latest interrupted subagent_fork call followed by a restart notice", () => {
    const messages = [
      toolMessage("msg_old", [{ name: "done", status: "completed" }]),
      toolMessage("msg_call", [{ name: "worker", status: "error" }]),
      restart,
      { id: "msg_shell", type: "assistant", content: [{ type: "tool", name: "shell", state: { status: "completed" } }] },
      current,
    ]
    expect(findRestartInterruptedForkCall(messages, "msg_current")).toEqual({
      messageID: "msg_call",
      interruptedParts: [{ name: "worker" }],
      completedNames: [],
    })
  })

  test("requires both an interrupted call and a restart notice after it", () => {
    expect(
      findRestartInterruptedForkCall(
        [toolMessage("msg_call", [{ name: "worker", status: "error" }]), current],
        "msg_current",
      ),
    ).toBeUndefined()
    expect(
      findRestartInterruptedForkCall(
        [restart, toolMessage("msg_call", [{ name: "worker", status: "error" }]), current],
        "msg_current",
      ),
    ).toBeUndefined()
    expect(
      findRestartInterruptedForkCall(
        [toolMessage("msg_call", [{ name: "worker", status: "completed" }]), restart, current],
        "msg_current",
      ),
    ).toBeUndefined()
  })

  test("handles parallel fork calls where only one part was interrupted", () => {
    const messages = [
      toolMessage("msg_call", [
        { name: "a", status: "completed" },
        { name: "b", status: "error" },
      ]),
      restart,
      current,
    ]
    expect(findRestartInterruptedForkCall(messages, "msg_current")).toEqual({
      messageID: "msg_call",
      interruptedParts: [{ name: "b" }],
      completedNames: ["a"],
    })
  })

  test("recognizes the canonical restart synthetic notice", () => {
    expect(isRestartNotice(restart)).toBe(true)
    expect(isRestartNotice({ type: "synthetic", description: "Continuing after restart" })).toBe(true)
    expect(isRestartNotice({ type: "synthetic", metadata: { notice: "instructions" } })).toBe(false)
  })
})

describe("fork tail classification", () => {
  test("distinguishes running, idle outcomes, and stopped error tails", () => {
    expect(classifyForkTail([{ id: "a", type: "assistant", content: [] }])).toEqual({ kind: "running" })
    expect(classifyForkTail([restart])).toEqual({ kind: "running" })
    expect(classifyForkTail([{ id: "i", type: "idle", outcome: "succeeded" }])).toEqual({
      kind: "idle",
      outcome: "completed",
    })
    expect(classifyForkTail([{ id: "i", type: "idle", outcome: "failed" }])).toEqual({
      kind: "idle",
      outcome: "failed",
    })
    expect(classifyForkTail([{ id: "i", type: "idle", outcome: "interrupted" }])).toEqual({
      kind: "idle",
      outcome: "interrupted",
    })
    expect(
      classifyForkTail([{ id: "a", type: "assistant", finish: "error", error: { type: "aborted" } }]),
    ).toEqual({ kind: "error-tail" })
    expect(
      classifyForkTail([
        { id: "a", type: "assistant", finish: "error", error: { type: "api" }, retry: { attempt: 2 } },
      ]),
    ).toEqual({ kind: "running" })
  })
})

describe("fork recovery candidate ordering", () => {
  const interruptedCall = {
    messageID: "msg_call",
    interruptedParts: [{ name: "worker" }],
    completedNames: [],
  }

  test("prefers exact, case-insensitive, then prefix name matches and skips claimed candidates", () => {
    const worker = member({ childSessionID: "fork-worker", name: "worker" })
    const other = member({ childSessionID: "fork-other", name: "other" })
    expect(
      orderForkRecoveryCandidates({
        candidates: [other, worker],
        interruptedCall,
        requestedName: "worker-retry",
        claimed: new Set(),
      }).map((candidate) => candidate.childSessionID),
    ).toEqual(["fork-worker"])
    expect(
      orderForkRecoveryCandidates({
        candidates: [other, worker],
        interruptedCall,
        requestedName: "worker",
        claimed: new Set(["fork-worker"]),
      }).map((candidate) => candidate.childSessionID),
    ).toEqual(["fork-other"])
  })

  test("matches a retry call against the pending call message id updated across restarts", () => {
    const retried = member({ childSessionID: "fork-1", name: "a", boundaryMessageID: "msg_call" })
    const withCall = { ...retried, callMessageID: "msg_second" }
    const secondCall = {
      messageID: "msg_second",
      interruptedParts: [{ name: "a" }],
      completedNames: [],
    }
    expect(
      orderForkRecoveryCandidates({
        candidates: [withCall],
        interruptedCall: secondCall,
        requestedName: "a-3rd",
        claimed: new Set(),
      }).map((candidate) => candidate.childSessionID),
    ).toEqual(["fork-1"])
  })

  test("excludes members that belonged to a completed sibling fork call", () => {
    const done = member({
      childSessionID: "fork-done",
      name: "a",
      boundaryMessageID: "msg_call",
    })
    const interrupted = member({
      childSessionID: "fork-stuck",
      name: "b",
      boundaryMessageID: "msg_call",
    })
    const call = {
      messageID: "msg_call",
      interruptedParts: [{ name: "b" }],
      completedNames: ["a"],
    }
    expect(
      orderForkRecoveryCandidates({
        candidates: [done, interrupted],
        interruptedCall: call,
        requestedName: "b-retry",
        claimed: new Set(),
      }).map((candidate) => candidate.childSessionID),
    ).toEqual(["fork-stuck"])
  })
})
