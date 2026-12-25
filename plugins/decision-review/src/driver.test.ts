import { describe, expect, setSystemTime, test } from "bun:test"
import { createReviewDriver, discussionTitle, type ReviewDriverPorts } from "./driver"
import { discussionPrompt, reflectPrompt, showMeYourWorkPrompt } from "./prompts"
import * as store from "./store"
import { memoryIO, sampleDecisionRecord, sampleReport, sampleStoredReview } from "./test-support"
import type {
  ForkAdapter,
  ForkRequest,
  ForkResult,
  ReviewPromptInput,
  ReviewSessionCreateInput,
  ReviewSessionPort,
  Snapshot,
  StoredReview,
} from "./types"

type SessionState = {
  info: Record<string, unknown>
  messages: unknown[]
}

function assistantMessage(text: string) {
  return { type: "assistant", content: [{ type: "text", text }] }
}

function setSettled(sessions: Map<string, SessionState>, sessionID: string, outcome: string, idle: number) {
  const state = sessions.get(sessionID)
  if (!state) throw new Error(`missing session ${sessionID}`)
  const time = (state.info.time as Record<string, unknown> | undefined) ?? {}
  state.info = { ...state.info, outcome, time: { ...time, idle } }
}

async function waitFor<T>(check: () => T | undefined | false, timeoutMs = 3_000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = check()
    if (value) return value
    if (Date.now() >= deadline) throw new Error("timed out waiting for condition")
    await new Promise((resolve) => setTimeout(resolve, 1))
  }
}

type PromptCall = {
  readonly input: ReviewPromptInput
  readonly signal?: AbortSignal
}

function harness(options?: {
  directory?: string
  onPrompt?: (input: ReviewPromptInput) => void | Promise<void>
}) {
  const { io, values } = memoryIO()
  const notifications: Snapshot[] = []
  const promptCalls: PromptCall[] = []
  const created: ReviewSessionCreateInput[] = []
  const removed: string[] = []
  const interrupted: string[] = []
  const archived: string[] = []
  const archiveSignals: Array<AbortSignal | undefined> = []
  const forkRequests: ForkRequest[] = []
  const logs: Array<{ where: string; detail: string }> = []
  const sessions = new Map<string, SessionState>()
  let forkImpl: (input: ForkRequest) => Promise<ForkResult> = async (input) => {
    const branch = `fork-${forkRequests.length}`
    sessions.set(branch, {
      info: { id: branch, parentID: null, time: { idle: 100 } },
      messages: [],
    })
    return { sessionID: branch, parentID: null, fork: { sessionID: input.sessionID } }
  }
  let onCreate: (input: ReviewSessionCreateInput) => Promise<{ readonly id: string }> = async () => ({
    id: "ses_discuss_1",
  })
  let onRemove: (sessionID: string) => void | Promise<void> = () => {}
  let onInterrupt: (sessionID: string) => void | Promise<void> = () => {}
  let onArchive: (sessionID: string) => void | Promise<void> = () => {}
  let onPrompt = options?.onPrompt ?? (() => {})

  const session: ReviewSessionPort = {
    get: async (input) => {
      const state = sessions.get(input.sessionID)
      if (!state) throw new Error(`session ${input.sessionID} not found`)
      return state.info
    },
    context: async (input) => {
      const state = sessions.get(input.sessionID)
      if (!state) throw new Error(`session ${input.sessionID} not found`)
      return state.messages
    },
    prompt: async (input, promptOptions) => {
      promptCalls.push({ input, ...(promptOptions?.signal ? { signal: promptOptions.signal } : {}) })
      await onPrompt(input)
      return {}
    },
    create: async (input) => {
      created.push(input)
      return onCreate(input)
    },
    remove: async (input) => {
      removed.push(input.sessionID)
      await onRemove(input.sessionID)
    },
    interrupt: async (input) => {
      interrupted.push(input.sessionID)
      await onInterrupt(input.sessionID)
    },
    archive: async (input, archiveOptions) => {
      archived.push(input.sessionID)
      archiveSignals.push(archiveOptions?.signal)
      await onArchive(input.sessionID)
    },
  }

  const fork: ForkAdapter = {
    fork: async (input) => {
      forkRequests.push(input)
      return forkImpl(input)
    },
  }

  const ports: ReviewDriverPorts = {
    directory: options?.directory ?? "/repo",
    io,
    session,
    fork,
    notify: (snapshot) => {
      notifications.push(snapshot)
    },
    log: (where, detail) => {
      logs.push({ where, detail })
    },
  }
  const driver = createReviewDriver(ports)

  const succeedStep = (input: ReviewPromptInput) => {
    const state = sessions.get(input.sessionID)
    if (!state) throw new Error(`missing branch ${input.sessionID}`)
    if (input.metadata?.step === "decisions") {
      state.messages.push(assistantMessage(JSON.stringify(sampleDecisionRecord)))
      setSettled(sessions, input.sessionID, "succeeded", 200)
    } else {
      state.messages.push(assistantMessage(JSON.stringify(sampleReport)))
      setSettled(sessions, input.sessionID, "succeeded", 300)
    }
  }

  return {
    driver,
    io,
    values,
    notifications,
    promptCalls,
    created,
    removed,
    interrupted,
    archived,
    archiveSignals,
    forkRequests,
    logs,
    sessions,
    succeedStep,
    setFork(impl: typeof forkImpl) {
      forkImpl = impl
    },
    setPrompt(impl: typeof onPrompt) {
      onPrompt = impl
    },
    setCreate(impl: typeof onCreate) {
      onCreate = impl
    },
    setRemove(impl: typeof onRemove) {
      onRemove = impl
    },
    setInterrupt(impl: typeof onInterrupt) {
      onInterrupt = impl
    },
    setArchive(impl: typeof onArchive) {
      onArchive = impl
    },
  }
}

describe("decision review driver pipeline", () => {
  test("runs both steps in the same branch session and saves the merged result", async () => {
    const h = harness()
    h.setPrompt(h.succeedStep)

    const started = await h.driver.start({ sessionID: "ses_1" })
    expect(started.ok).toBe(true)
    expect(h.forkRequests).toEqual([{ sessionID: "ses_1" }])
    expect(h.archived).toEqual(["fork-1"])
    expect(started.snapshot).toMatchObject({
      sessionID: "ses_1",
      directory: "/repo",
      run: { step: 0, branchSessionID: "fork-1" },
    })
    expect(started.snapshot?.run?.attempt).toBeGreaterThan(0)
    expect(h.notifications[0]).toEqual(started.snapshot)

    const final = await waitFor(() =>
      h.notifications.find((snapshot) => snapshot.result !== undefined && snapshot.run === undefined),
    )
    expect(final.result).toMatchObject({
      sessionID: "ses_1",
      branchSessionID: "fork-1",
      reviewedBy: sampleDecisionRecord.reviewedBy,
      audit: sampleDecisionRecord.audit,
      attention: sampleDecisionRecord.attention,
      rows: sampleDecisionRecord.rows,
      report: sampleReport,
    })
    expect(typeof final.result?.analyzedAt).toBe("number")
    expect(final.result?.durationSeconds).toBeGreaterThanOrEqual(0)
    expect(final.error).toBeUndefined()
    expect(final.directory).toBe("/repo")

    expect(h.promptCalls).toHaveLength(2)
    const [first, second] = h.promptCalls
    expect(first?.input).toMatchObject({
      sessionID: "fork-1",
      text: showMeYourWorkPrompt(),
      delivery: "steer",
      resume: true,
      metadata: { source: "decision-review", step: "decisions" },
    })
    expect(second?.input).toMatchObject({
      sessionID: "fork-1",
      text: reflectPrompt(),
      delivery: "steer",
      resume: true,
      metadata: { source: "decision-review", step: "reflect" },
    })
    expect(h.forkRequests).toHaveLength(1)
    expect(h.archiveSignals[0]).toBe(first?.signal)

    const steps = h.notifications.filter((snapshot) => snapshot.run !== undefined).map((snapshot) => snapshot.run?.step)
    expect(steps).toEqual([0, 1])
    const stored = await store.load(h.io, "ses_1")
    expect(stored?.result).toEqual(final.result)
    expect(stored?.run).toBeUndefined()
  })

  test("archives the forked branch before the first analysis prompt", async () => {
    const h = harness()
    let archivedBeforePrompt: boolean | undefined
    h.setPrompt((input) => {
      if (archivedBeforePrompt === undefined) archivedBeforePrompt = h.archived.includes(input.sessionID)
      h.succeedStep(input)
    })

    const started = await h.driver.start({ sessionID: "ses_1" })
    expect(started.ok).toBe(true)
    expect(h.archived).toEqual(["fork-1"])
    const final = await waitFor(() =>
      h.notifications.find((snapshot) => snapshot.result !== undefined && snapshot.run === undefined),
    )
    expect(archivedBeforePrompt).toBe(true)
    expect(final.error).toBeUndefined()
    expect(final.result?.branchSessionID).toBe("fork-1")
  })

  test("logs an archive failure and still completes and saves the analysis", async () => {
    const h = harness()
    h.setPrompt(h.succeedStep)
    h.setArchive(async () => {
      throw new Error("archive boom")
    })

    const started = await h.driver.start({ sessionID: "ses_1" })
    expect(started.ok).toBe(true)
    const final = await waitFor(() =>
      h.notifications.find((snapshot) => snapshot.result !== undefined && snapshot.run === undefined),
    )
    expect(final.error).toBeUndefined()
    expect(final.result).toMatchObject({
      sessionID: "ses_1",
      branchSessionID: "fork-1",
      report: sampleReport,
    })
    expect(h.logs).toContainEqual({ where: "archiving branch session", detail: "archive boom" })
    expect((await store.load(h.io, "ses_1"))?.result).toEqual(final.result)
  })

  test("start sends both analysis prompts with the interface locale rule and saves the parsed result", async () => {
    const h = harness()
    h.setPrompt(h.succeedStep)

    const started = await h.driver.start({ sessionID: "ses_1", locale: "zh-Hans" })
    expect(started.ok).toBe(true)
    const final = await waitFor(() =>
      h.notifications.find((snapshot) => snapshot.result !== undefined && snapshot.run === undefined),
    )
    expect(final.error).toBeUndefined()
    expect(final.result).toMatchObject({
      sessionID: "ses_1",
      rows: sampleDecisionRecord.rows,
      report: sampleReport,
    })
    expect(h.promptCalls).toHaveLength(2)
    const [first, second] = h.promptCalls
    expect(first?.input.text).toBe(showMeYourWorkPrompt("zh-Hans"))
    expect(first?.input.text).toContain("Simplified Chinese")
    expect(second?.input.text).toBe(reflectPrompt("zh-Hans"))
    expect(second?.input.text).toContain("Simplified Chinese")
  })

  test("parse failure keeps the previous result, clears the run and stores an error", async () => {
    const h = harness()
    h.setPrompt(h.succeedStep)
    await h.driver.start({ sessionID: "ses_1" })
    const first = await waitFor(() => h.notifications.find((snapshot) => snapshot.result !== undefined))
    const oldResult = first.result as StoredReview

    const before = h.notifications.length
    h.setPrompt((input) => {
      const state = h.sessions.get(input.sessionID)!
      if (input.metadata?.step === "decisions") {
        state.messages.push(assistantMessage("I could not produce JSON."))
        setSettled(h.sessions, input.sessionID, "succeeded", 400)
      }
    })
    const secondStart = await h.driver.start({ sessionID: "ses_1" })
    expect(secondStart.ok).toBe(true)
    const failed = await waitFor(() => h.notifications.slice(before).find((snapshot) => snapshot.error !== undefined))
    expect(failed.result).toEqual(oldResult)
    expect(failed.run).toBeUndefined()
    expect(failed.error).toMatchObject({
      code: "parse",
      step: 0,
      branchSessionID: "fork-2",
      message: "could not read the decision record",
    })
    expect(failed.error?.detail).toContain("no JSON object")
    expect((await store.load(h.io, "ses_1"))?.error?.branchSessionID).toBe("fork-2")
    expect(h.promptCalls).toHaveLength(3)
  })

  test("step-1 failure clears the run and records a failure without a result", async () => {
    const h = harness()
    h.setPrompt((input) => {
      setSettled(h.sessions, input.sessionID, "failed", 200)
    })
    const started = await h.driver.start({ sessionID: "ses_1" })
    expect(started.ok).toBe(true)
    const failed = await waitFor(() => h.notifications.find((snapshot) => snapshot.error !== undefined))
    expect(failed.result).toBeUndefined()
    expect(failed.run).toBeUndefined()
    expect(failed.error).toMatchObject({
      code: "step-failed",
      step: 0,
      branchSessionID: "fork-1",
      message: expect.stringContaining("decision record step failed"),
    })
    expect(h.promptCalls).toHaveLength(1)
    expect(h.forkRequests).toHaveLength(1)
  })

  test("a stalled turn times out and fails cleanly", async () => {
    const h = harness()
    h.setPrompt(() => {
      setSystemTime(new Date(Date.now() + 31 * 60_000))
    })
    try {
      await h.driver.start({ sessionID: "ses_1" })
      const failed = await waitFor(() => h.notifications.find((snapshot) => snapshot.error !== undefined))
      expect(failed.run).toBeUndefined()
      expect(failed.error).toMatchObject({
        code: "timeout",
        step: 0,
        branchSessionID: "fork-1",
        message: expect.stringContaining("timed out after"),
      })
    } finally {
      setSystemTime()
    }
  })

  test("cancel aborts the local run, interrupts the branch best-effort and ignores late results", async () => {
    const h = harness()
    h.setPrompt(h.succeedStep)
    await h.driver.start({ sessionID: "ses_1" })
    const first = await waitFor(() => h.notifications.find((snapshot) => snapshot.result !== undefined))
    const oldResult = first.result as StoredReview

    h.setPrompt(() => {})
    const started = await h.driver.start({ sessionID: "ses_1" })
    expect(started.ok).toBe(true)
    await waitFor(() => h.promptCalls.length >= 3)
    const runSignal = h.promptCalls[2]?.signal
    expect(runSignal?.aborted).toBe(false)

    const before = h.notifications.length
    const cancelled = await h.driver.cancel({ sessionID: "ses_1" })
    expect(cancelled.ok).toBe(true)
    expect(runSignal?.aborted).toBe(true)
    expect(h.interrupted).toEqual(["fork-2"])
    expect(cancelled.snapshot).toMatchObject({ sessionID: "ses_1", result: oldResult })
    expect(cancelled.snapshot?.run).toBeUndefined()
    expect(cancelled.snapshot?.error).toBeUndefined()
    expect(h.notifications.length).toBe(before + 1)

    // 取消后分支才结束：迟到的流水线结果不能覆盖已取消的快照。
    const branch = h.sessions.get("fork-2")!
    branch.messages.push(assistantMessage(JSON.stringify(sampleDecisionRecord)))
    setSettled(h.sessions, "fork-2", "succeeded", 500)
    await new Promise((resolve) => setTimeout(resolve, 20))
    const stored = await store.load(h.io, "ses_1")
    expect(stored).toMatchObject({ result: oldResult })
    expect(stored?.run).toBeUndefined()
    expect(stored?.error).toBeUndefined()
    expect(h.notifications.length).toBe(before + 1)
  })

  test("rejects start while a run is active or a persisted run exists", async () => {
    const h = harness()
    h.setPrompt(() => {})
    await h.driver.start({ sessionID: "ses_1" })
    await waitFor(() => h.promptCalls.length >= 1)
    const again = await h.driver.start({ sessionID: "ses_1" })
    expect(again).toMatchObject({ ok: false, code: "already-running" })
    expect(h.forkRequests).toHaveLength(1)

    await h.driver.cancel({ sessionID: "ses_1" })

    await store.save(h.io, {
      sessionID: "ses_persisted",
      directory: "/repo",
      updatedAt: 1,
      run: { attempt: 1, step: 0, startedAt: 1, branchSessionID: "fork-old" },
    })
    const rejected = await h.driver.start({ sessionID: "ses_persisted" })
    expect(rejected).toMatchObject({ ok: false, code: "already-running" })
    expect(h.forkRequests).toHaveLength(1)
  })

  test("validates the fork belongs to the source with no parentID and cleans up the orphan", async () => {
    const h = harness()
    await store.save(h.io, {
      sessionID: "ses_1",
      directory: "/repo",
      updatedAt: 1,
      result: sampleStoredReview,
    })
    const cases: Array<{ result: ForkResult; detail: string; orphan: string }> = [
      {
        result: { sessionID: "bad-child", parentID: "ses_1", fork: { sessionID: "ses_1" } },
        detail: "parentID",
        orphan: "bad-child",
      },
      {
        result: { sessionID: "bad-fork", parentID: null, fork: { sessionID: "other" } },
        detail: "fork of the expected source",
        orphan: "bad-fork",
      },
      {
        result: { sessionID: "ses_1", parentID: null, fork: { sessionID: "ses_1" } },
        detail: "source session",
        orphan: "",
      },
    ]
    for (const entry of cases) {
      h.setFork(async () => entry.result)
      const answer = await h.driver.start({ sessionID: "ses_1" })
      expect(answer.ok).toBe(false)
      expect(answer.code).toBe("start-failed")
      expect(answer.detail).toContain(entry.detail)
      expect(answer.snapshot?.error).toMatchObject({
        code: "fork",
        message: expect.stringContaining("branch session"),
      })
      expect(answer.snapshot?.error?.branchSessionID).toBeUndefined()
      expect(answer.snapshot?.run).toBeUndefined()
      expect(answer.snapshot?.result).toEqual(sampleStoredReview)
      if (entry.orphan) expect(h.removed).toContain(entry.orphan)
    }
    // 源会话 id 被原样返回时不能把源会话删掉，也不能归档任何会话。
    expect(h.removed).not.toContain("ses_1")
    expect(h.archived).toEqual([])
    expect(h.promptCalls).toHaveLength(0)
  })

  test("get reconciles a persisted run without a live driver and startup cleanup only touches this directory", async () => {
    const h = harness({ directory: "/repo" })
    const staleResult = { ...sampleStoredReview, sessionID: "ses_stale" }
    await store.save(h.io, {
      sessionID: "ses_stale",
      directory: "/repo",
      updatedAt: 1,
      result: staleResult,
      run: { attempt: 3, step: 1, startedAt: 1, branchSessionID: "fork-stale" },
    })
    const got = await h.driver.get({ sessionID: "ses_stale" })
    expect(got.ok).toBe(true)
    expect(got.snapshot?.run).toBeUndefined()
    expect(got.snapshot?.result).toEqual(staleResult)
    expect(got.snapshot?.error).toMatchObject({
      code: "stale",
      step: 1,
      branchSessionID: "fork-stale",
      message: expect.stringContaining("interrupted"),
    })
    expect((await store.load(h.io, "ses_stale"))?.error?.message).toContain("interrupted")
    expect(h.notifications).toHaveLength(1)

    const repoResult = { ...sampleStoredReview, sessionID: "ses_repo" }
    const otherResult = { ...sampleStoredReview, sessionID: "ses_other" }
    await store.save(h.io, {
      sessionID: "ses_repo",
      directory: "/repo",
      updatedAt: 1,
      result: repoResult,
      run: { attempt: 4, step: 0, startedAt: 1, branchSessionID: "fork-a" },
    })
    await store.save(h.io, {
      sessionID: "ses_other",
      directory: "/other",
      updatedAt: 1,
      result: otherResult,
      run: { attempt: 5, step: 0, startedAt: 1, branchSessionID: "fork-b" },
    })
    await h.driver.reconcileStale()
    const repo = await store.load(h.io, "ses_repo")
    const other = await store.load(h.io, "ses_other")
    expect(repo?.run).toBeUndefined()
    expect(repo?.error).toMatchObject({ code: "stale", branchSessionID: "fork-a" })
    expect(repo?.result).toEqual(repoResult)
    expect(other?.run).toBeDefined()
    expect(other?.error).toBeUndefined()
  })

  test("dispose aborts active runs and interrupts their branch sessions", async () => {
    const h = harness()
    h.setPrompt(() => {})
    await h.driver.start({ sessionID: "ses_1" })
    await waitFor(() => h.promptCalls.length >= 1)
    const signal = h.promptCalls[0]?.signal
    expect(signal?.aborted).toBe(false)

    h.driver.dispose()
    expect(signal?.aborted).toBe(true)
    expect(h.interrupted).toEqual(["fork-1"])
    const stored = await store.load(h.io, "ses_1")
    expect(stored?.run?.attempt).toBe(1)
  })

  test("returns a fresh snapshot for a session that has never been reviewed", async () => {
    const h = harness()
    const got = await h.driver.get({ sessionID: "ses_new" })
    expect(got).toMatchObject({
      ok: true,
      snapshot: { sessionID: "ses_new", directory: "/repo" },
    })
    expect(typeof got.snapshot?.updatedAt).toBe("number")
    expect(h.values.size).toBe(0)
  })
})

describe("decision review forgetSession", () => {
  test("removes the stored snapshot for its directory, leaves other directories alone and is idempotent", async () => {
    const h = harness({ directory: "/repo" })
    await store.save(h.io, {
      sessionID: "ses_1",
      directory: "/repo",
      updatedAt: 1,
      result: sampleStoredReview,
    })
    await store.save(h.io, {
      sessionID: "ses_other",
      directory: "/other",
      updatedAt: 1,
      result: { ...sampleStoredReview, sessionID: "ses_other" },
    })

    await h.driver.forgetSession("ses_1")
    expect(await store.load(h.io, "ses_1")).toBeUndefined()
    expect(await store.load(h.io, "ses_other")).toMatchObject({
      sessionID: "ses_other",
      directory: "/other",
    })

    await h.driver.forgetSession("ses_1")
    expect(await store.load(h.io, "ses_1")).toBeUndefined()

    await h.driver.forgetSession("ses_other")
    expect(await store.load(h.io, "ses_other")).toMatchObject({
      sessionID: "ses_other",
      directory: "/other",
    })

    await h.driver.forgetSession("")
    await h.driver.forgetSession("   ")
    expect(await store.load(h.io, "ses_other")).toBeDefined()
  })

  test("removes branch sessions recorded by the result, run and failure", async () => {
    const h = harness({ directory: "/repo" })
    await store.save(h.io, {
      sessionID: "ses_1",
      directory: "/repo",
      updatedAt: 1,
      result: { ...sampleStoredReview, branchSessionID: "fork-result" },
      error: { code: "parse", branchSessionID: "fork-error", message: "failed" },
    })

    await h.driver.forgetSession("ses_1")
    expect(await store.load(h.io, "ses_1")).toBeUndefined()
    expect(h.removed).toEqual(["fork-result", "fork-error"])
  })

  test("logs a branch removal failure and still removes the stored snapshot", async () => {
    const h = harness({ directory: "/repo" })
    await store.save(h.io, {
      sessionID: "ses_1",
      directory: "/repo",
      updatedAt: 1,
      result: { ...sampleStoredReview, branchSessionID: "fork-1" },
    })
    h.setRemove(async () => {
      throw new Error("remove boom")
    })

    await h.driver.forgetSession("ses_1")
    expect(await store.load(h.io, "ses_1")).toBeUndefined()
    expect(h.logs).toContainEqual({
      where: "removing branch session on forget",
      detail: "remove boom",
    })
  })

  test("does not start a new review after the session was forgotten", async () => {
    const h = harness()
    await h.driver.forgetSession("ses_1")

    const answer = await h.driver.start({ sessionID: "ses_1" })
    expect(answer).toMatchObject({ ok: false, code: "start-failed" })
    expect(h.forkRequests).toHaveLength(0)
    expect(await store.load(h.io, "ses_1")).toBeUndefined()
  })

  test("aborts an active run, interrupts its branch and keeps late results from writing the snapshot back", async () => {
    const h = harness()
    h.setPrompt(() => {})
    await h.driver.start({ sessionID: "ses_1" })
    await waitFor(() => h.promptCalls.length >= 1)
    const signal = h.promptCalls[0]?.signal
    expect(signal?.aborted).toBe(false)

    await h.driver.forgetSession("ses_1")
    expect(signal?.aborted).toBe(true)
    expect(h.interrupted).toEqual(["fork-1"])
    expect(h.removed).toEqual(["fork-1"])
    expect(await store.load(h.io, "ses_1")).toBeUndefined()

    const branch = h.sessions.get("fork-1")!
    branch.messages.push(assistantMessage(JSON.stringify(sampleDecisionRecord)))
    setSettled(h.sessions, "fork-1", "succeeded", 500)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(await store.load(h.io, "ses_1")).toBeUndefined()
  })

  test("logs an interrupt failure and still removes the stored snapshot", async () => {
    const h = harness()
    h.setPrompt(() => {})
    h.setInterrupt(async () => {
      throw new Error("interrupt boom")
    })
    h.setRemove(async () => {
      throw new Error("remove boom")
    })
    await h.driver.start({ sessionID: "ses_1" })
    await waitFor(() => h.promptCalls.length >= 1)

    await h.driver.forgetSession("ses_1")
    await waitFor(() => h.logs.some((entry) => entry.where === "interrupting branch session on forget"))
    await waitFor(() => h.logs.some((entry) => entry.where === "removing branch session on forget"))
    expect(h.logs).toContainEqual({
      where: "interrupting branch session on forget",
      detail: "interrupt boom",
    })
    expect(h.logs).toContainEqual({
      where: "removing branch session on forget",
      detail: "remove boom",
    })
    expect(await store.load(h.io, "ses_1")).toBeUndefined()
  })
})

describe("decision review discuss", () => {
  test("requires a stored result", async () => {
    const h = harness()
    const answer = await h.driver.discuss({ sessionID: "ses_1" })
    expect(answer).toMatchObject({ ok: false, code: "no-result" })
    expect(h.created).toHaveLength(0)
    expect(h.promptCalls).toHaveLength(0)
  })

  test("opens a fresh top-level session with references and no inline report or branch id", async () => {
    const h = harness()
    await store.save(h.io, {
      sessionID: "ses_1",
      directory: "/repo",
      updatedAt: 1,
      result: sampleStoredReview,
    })
    const answer = await h.driver.discuss({ sessionID: "ses_1", locale: "en-US" })
    expect(answer).toEqual({ ok: true, sessionID: "ses_discuss_1" })
    expect(h.created).toEqual([
      {
        title: "Decision review discussion (ses_1)",
        location: { directory: "/repo" },
        metadata: { source: "decision-review", kind: "discuss", sourceSessionID: "ses_1" },
      },
    ])
    expect(h.created[0]?.title).not.toContain("fork-1")

    expect(h.promptCalls).toHaveLength(1)
    const input = h.promptCalls[0]!.input
    expect(input.sessionID).toBe("ses_discuss_1")
    expect(input.delivery).toBe("steer")
    expect(input.resume).toBe(true)
    expect(input.metadata).toEqual({ source: "decision-review", kind: "discuss", sourceSessionID: "ses_1" })
    expect(input.text).toContain("ses_1")
    expect(input.text).toContain("final merged decision-review report")
    expect(input.text).toContain("original session")
    expect(input.text).toContain("worth doing")
    expect(input.text).toContain("which one to do first")
    expect(input.text).toContain("read_decision_review")
    expect(input.text).toContain("review")
    expect(input.text).toContain("tools.review.read_decision_review")
    expect(input.text).not.toContain("fork-1")
    expect(input.text).not.toContain("One durable lesson about verifying on the real artifact.")
    expect(input.text).not.toContain("counted the work before starting")
    expect(input.text).toBe(discussionPrompt("ses_1", "en-US"))
    expect(input.text).toContain("Reply in")
    expect(input.text).toContain("current interface language")
  })

  test("discuss sends the interface locale rule in the discussion prompt", async () => {
    const h = harness()
    await store.save(h.io, {
      sessionID: "ses_1",
      directory: "/repo",
      updatedAt: 1,
      result: sampleStoredReview,
    })
    const answer = await h.driver.discuss({ sessionID: "ses_1", locale: "zh-Hans" })
    expect(answer).toEqual({ ok: true, sessionID: "ses_discuss_1" })
    expect(h.created[0]?.title).toBe("决策复盘讨论 (ses_1)")
    const text = h.promptCalls[0]?.input.text
    expect(text).toBe(discussionPrompt("ses_1", "zh-Hans"))
    expect(text).toContain("Reply in Simplified Chinese")
    expect(text).toContain("current interface language")
  })

  test("localizes the discussion session title by locale", () => {
    expect(discussionTitle("ses_1", "zh-CN")).toBe("决策复盘讨论 (ses_1)")
    expect(discussionTitle("ses_1", "zh")).toBe("决策复盘讨论 (ses_1)")
    expect(discussionTitle("ses_1", "zh-Hans")).toBe("决策复盘讨论 (ses_1)")
    expect(discussionTitle("ses_1", "zh-TW")).toBe("決策復盤討論 (ses_1)")
    expect(discussionTitle("ses_1", "zh-Hant-HK")).toBe("決策復盤討論 (ses_1)")
    expect(discussionTitle("ses_1", "en-US")).toBe("Decision review discussion (ses_1)")
    expect(discussionTitle("ses_1")).toBe("Decision review discussion (ses_1)")
  })

  test("cleans up and reports failures when create or prompt fails", async () => {
    const h = harness()
    await store.save(h.io, {
      sessionID: "ses_1",
      directory: "/repo",
      updatedAt: 1,
      result: sampleStoredReview,
    })
    h.setCreate(async () => {
      throw new Error("create boom")
    })
    const createFailed = await h.driver.discuss({ sessionID: "ses_1" })
    expect(createFailed).toMatchObject({ ok: false, code: "discuss-failed" })
    expect(createFailed.detail).toContain("create boom")
    expect(h.promptCalls).toHaveLength(0)

    h.setCreate(async () => ({ id: "ses_discuss_2" }))
    h.setPrompt(() => {
      throw new Error("prompt boom")
    })
    const promptFailed = await h.driver.discuss({ sessionID: "ses_1" })
    expect(promptFailed).toMatchObject({ ok: false, code: "discuss-failed" })
    expect(promptFailed.detail).toContain("prompt boom")
    expect(h.removed).toEqual(["ses_discuss_2"])
  })
})
