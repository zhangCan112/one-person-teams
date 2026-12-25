import { describe, expect, test } from "bun:test"
import { keyOf, list, load, markStale, readSnapshot, readStored, save, STALE_RUN_MESSAGE, type ReviewIO } from "./store"
import { memoryIO, sampleStoredReview } from "./test-support"
import type { Snapshot } from "./types"

const T0 = 1_000

function snapshot(overrides: Partial<Snapshot> = {}): Snapshot {
  return {
    sessionID: "ses_1",
    directory: "/repo",
    updatedAt: T0,
    run: { attempt: 1, step: 0, startedAt: T0, branchSessionID: "fork-1" },
    ...overrides,
  }
}

describe("decision review store", () => {
  test("one key per source session and the value wraps the snapshot with its directory", async () => {
    const { io, values } = memoryIO()
    expect(keyOf("ses_1")).toBe("review/ses_1")

    const value = snapshot({ result: sampleStoredReview, error: undefined })
    await save(io, value)

    const raw = values.get("review/ses_1") as { snapshot: Record<string, unknown> }
    expect(raw.snapshot.sessionID).toBe("ses_1")
    expect(raw.snapshot.directory).toBe("/repo")
    expect(Object.keys(raw.snapshot)).not.toContain("error")
    expect(await load(io, "ses_1")).toEqual(value)
  })

  test("round-trips result, run and failure while dropping undefined optional fields", async () => {
    const { io, values } = memoryIO()
    const value: Snapshot = {
      sessionID: "ses_1",
      directory: "/repo",
      updatedAt: T0 + 5,
      result: sampleStoredReview,
      error: {
        code: "parse",
        step: 1,
        branchSessionID: "fork-1",
        message: "failed",
        detail: "parse error",
      },
    }
    await save(io, value)
    expect(await load(io, "ses_1")).toEqual(value)
    const raw = values.get("review/ses_1") as { snapshot: Record<string, unknown> }
    expect(raw.snapshot.result).toMatchObject({ branchSessionID: "fork-1" })
    expect(Object.keys(raw.snapshot)).not.toContain("run")
  })

  test("invalid stored values are treated as missing", () => {
    for (const value of [
      undefined,
      null,
      "x",
      {},
      { snapshot: null },
      { snapshot: { sessionID: "ses_1" } },
      { snapshot: { sessionID: "", updatedAt: T0 } },
      { snapshot: { sessionID: "ses_1", updatedAt: T0, directory: 3 } },
      { snapshot: { sessionID: "ses_1", updatedAt: T0, run: { attempt: 1 } } },
      {
        snapshot: {
          sessionID: "ses_1",
          updatedAt: T0,
          run: { attempt: 1, step: 2, startedAt: T0, branchSessionID: "fork-1" },
        },
      },
      { snapshot: { sessionID: "ses_1", updatedAt: T0, error: { detail: "missing message" } } },
      { snapshot: { sessionID: "ses_1", updatedAt: T0, error: { code: "bogus", message: "bad code" } } },
      { snapshot: { sessionID: "ses_1", updatedAt: T0, error: { code: "stale", step: 2, message: "bad step" } } },
      { snapshot: { sessionID: "ses_1", updatedAt: T0, error: { code: "stale", branchSessionID: "", message: "x" } } },
      { snapshot: { sessionID: "ses_1", updatedAt: T0, result: { ...sampleStoredReview, rows: [{}] } } },
      {
        snapshot: {
          sessionID: "ses_1",
          updatedAt: T0,
          result: { ...sampleStoredReview, sessionID: "ses_other" },
        },
      },
      {
        snapshot: {
          sessionID: "ses_1",
          updatedAt: T0,
          result: { ...sampleStoredReview, audit: { checkedRows: 3, summary: "too many" } },
        },
      },
      {
        snapshot: {
          sessionID: "ses_1",
          updatedAt: T0,
          result: {
            ...sampleStoredReview,
            attention: [{ rowId: "d99", note: "missing row" }],
          },
        },
      },
      {
        snapshot: {
          sessionID: "ses_1",
          updatedAt: T0,
          result: {
            ...sampleStoredReview,
            rows: [{ ...sampleStoredReview.rows[0], outcome: "done" }],
          },
        },
      },
      {
        snapshot: {
          sessionID: "ses_1",
          updatedAt: T0,
          result: { ...sampleStoredReview, report: { ...sampleStoredReview.report, accepted: [{}] } },
        },
      },
    ]) {
      expect(readStored(value)).toBeUndefined()
    }
    expect(readSnapshot(snapshot())).toEqual(snapshot())
    expect(readSnapshot(snapshot({ directory: undefined }))).toEqual(snapshot({ directory: undefined }))
  })

  test("lists all snapshots across pages and skips broken entries", async () => {
    const { io, values } = memoryIO(2)
    await save(io, snapshot({ sessionID: "ses_1" }))
    await save(io, snapshot({ sessionID: "ses_2" }))
    await save(io, snapshot({ sessionID: "ses_3" }))
    values.set("review/broken", { nope: true })
    values.set("other/key", { snapshot: snapshot({ sessionID: "ses_9" }) })

    expect((await list(io)).map((item) => item.sessionID)).toEqual(["ses_1", "ses_2", "ses_3"])
  })

  test("markStale clears the run, keeps the old result, keeps the directory and records the reload failure", () => {
    const running = snapshot({
      result: sampleStoredReview,
      run: { attempt: 2, step: 1, startedAt: T0, branchSessionID: "fork-2" },
    })
    expect(markStale(running, T0 + 99)).toEqual({
      sessionID: "ses_1",
      directory: "/repo",
      updatedAt: T0 + 99,
      result: sampleStoredReview,
      error: {
        code: "stale",
        step: 1,
        branchSessionID: "fork-2",
        message: STALE_RUN_MESSAGE,
      },
    })
  })

  test("storage failures bubble from save and load", async () => {
    const io: ReviewIO = {
      get: async () => {
        throw new Error("read boom")
      },
      set: async () => {
        throw new Error("write boom")
      },
      remove: async () => {},
      scan: async () => ({ entries: [] }),
    }
    await expect(save(io, snapshot())).rejects.toThrow("write boom")
    await expect(load(io, "ses_1")).rejects.toThrow("read boom")
  })
})
