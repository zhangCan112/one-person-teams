import { describe, expect, test } from "bun:test"
import {
  createRecordsState,
  DEFAULT_FOLD,
  FOLLOW_THRESHOLD,
  toggleFold,
  visibleRows,
  selectRecords,
  transitionFollow,
  transitionRecords,
  type FollowState,
  type RecordsEvent,
} from "./machine"
import { decodeHead, decodeRecords, isTrackerMissing } from "./tracker"
import type { Row } from "./rows"

const records = [{ seq: 1 }] as never

describe("transitionRecords", () => {
  test("有了目标会话就开始读，读完就绪", () => {
    const loading = transitionRecords(createRecordsState(), { type: "target.changed", sessionID: "ses_1" })
    expect(loading.state.status).toBe("loading")
    expect(loading.effects).toEqual([{ type: "load", attempt: 1, sessionID: "ses_1" }])

    const ready = transitionRecords(loading.state, { type: "load.succeeded", attempt: 1, sessionID: "ses_1", records })
    expect(ready.state).toMatchObject({ status: "ready", records })
    expect(ready.effects).toEqual([])
  })

  test("同一个会话再来一次也重读，重读期间保留上次的记录", () => {
    const first = transitionRecords(createRecordsState(), { type: "target.changed", sessionID: "ses_1" }).state
    const ready = transitionRecords(first, { type: "load.succeeded", attempt: 1, sessionID: "ses_1", records }).state
    const again = transitionRecords(ready, { type: "target.changed", sessionID: "ses_1" })

    expect(again.state.status).toBe("loading")
    expect(selectRecords(again.state)).toBe(records)
    expect(again.effects).toHaveLength(1)
  })

  test("换了会话不带上一会的记录，迟到的旧结果被丢掉", () => {
    const first = transitionRecords(createRecordsState(), { type: "target.changed", sessionID: "ses_1" }).state
    const second = transitionRecords(first, { type: "target.changed", sessionID: "ses_2" }).state
    expect(selectRecords(second)).toEqual([])

    const stale = transitionRecords(second, { type: "load.succeeded", attempt: 1, sessionID: "ses_1", records })
    expect(stale.state).toBe(second)
    expect(selectRecords(stale.state)).toEqual([])
  })

  test("插件没装是 missing，别的错是 failed；没目标时什么都收不下", () => {
    const loading = transitionRecords(createRecordsState(), { type: "target.changed", sessionID: "ses_1" }).state
    const missing = transitionRecords(loading, { type: "load.failed", attempt: 1, sessionID: "ses_1", missing: true })
    const failed = transitionRecords(loading, { type: "load.failed", attempt: 1, sessionID: "ses_1", missing: false })
    expect(missing.state.status).toBe("missing")
    expect(failed.state.status).toBe("failed")

    const idle = transitionRecords(createRecordsState(), { type: "target.changed", sessionID: undefined })
    expect(idle.state.status).toBe("idle")
    const dropped = transitionRecords(idle.state, { type: "load.succeeded", attempt: 1, sessionID: "ses_1", records })
    expect(dropped.state.status).toBe("idle")
  })

  test("销毁后不再变化", () => {
    const disposed = transitionRecords(createRecordsState(), { type: "disposed" })
    const event: RecordsEvent = { type: "target.changed", sessionID: "ses_1" }
    expect(transitionRecords(disposed.state, event)).toEqual({ state: disposed.state, effects: [] })
  })
})

describe("transitionFollow", () => {
  const following: FollowState = { status: "following" }
  const paused: FollowState = { status: "paused" }

  test("在底部附近就跟随，离开就暂停", () => {
    expect(transitionFollow(paused, { type: "scrolled", distance: FOLLOW_THRESHOLD })).toMatchObject({
      state: { status: "following" },
    })
    expect(transitionFollow(following, { type: "scrolled", distance: FOLLOW_THRESHOLD + 1 })).toMatchObject({
      state: { status: "paused" },
    })
  })

  test("行数变化时只有跟随才滚到底", () => {
    expect(transitionFollow(following, { type: "rows.changed" }).effects).toEqual(["scroll-to-end"])
    expect(transitionFollow(paused, { type: "rows.changed" }).effects).toEqual([])
  })
})

describe("fold", () => {
  const rows: Row[] = [
    { kind: "turn", id: "turn/a" },
    { kind: "step", id: "step/a1" },
    { kind: "tool", id: "tool/a1/x" },
    { kind: "turn", id: "turn/b" },
    { kind: "step", id: "step/b1" },
    { kind: "tool", id: "tool/b1/x" },
    // SAFETY: `visibleRows` and `toggleFold` read only `kind` and `id`.
  ] as unknown as Row[]
  const ids = (shown: readonly { id: string }[]) => shown.map((row) => row.id)

  test("默认：轮次正文打开，工具调用收起", () => {
    expect(DEFAULT_FOLD).toMatchObject({ turns: "open", calls: "folded" })
    expect(ids(visibleRows(rows, DEFAULT_FOLD))).toEqual(["turn/a", "step/a1", "turn/b", "step/b1"])
  })

  test("整体开关翻一面，并清掉这一面的个别例外", () => {
    const one = toggleFold(DEFAULT_FOLD, { kind: "step", id: "step/a1" })
    expect(ids(visibleRows(rows, one))).toEqual(["turn/a", "step/a1", "tool/a1/x", "turn/b", "step/b1"])
    const all = toggleFold(one, { kind: "calls" })
    expect(all).toMatchObject({ calls: "open", callExceptions: [] })
    expect(visibleRows(rows, all)).toHaveLength(rows.length)
    const folded = toggleFold(all, { kind: "step", id: "step/b1" })
    expect(ids(visibleRows(rows, folded))).not.toContain("tool/b1/x")
    expect(ids(visibleRows(rows, folded))).toContain("tool/a1/x")
  })

  test("收起的轮次只剩轮次行；单独翻一个轮次和整体相反", () => {
    const all = toggleFold(DEFAULT_FOLD, { kind: "turns" })
    expect(ids(visibleRows(rows, all))).toEqual(["turn/a", "turn/b"])
    const one = toggleFold(all, { kind: "turn", id: "turn/b" })
    expect(ids(visibleRows(rows, one))).toEqual(["turn/a", "turn/b", "step/b1"])
  })
})

describe("tracker 解码", () => {
  const hash = "a".repeat(64)
  const record = {
    seq: 1,
    sessionID: "ses_1",
    agent: "build",
    model: { providerID: "p", id: "m" },
    created: 1,
    head: hash,
    messages: { count: 3, hash: "b".repeat(64), bytes: 99 },
    snapshot: undefined,
  }

  test("形状对的记录留下，不对的丢掉，不抛错", () => {
    expect(decodeRecords([record, { seq: "x" }, null, "junk"])).toEqual([record])
    expect(decodeRecords(undefined)).toEqual([])
    expect(decodeRecords({ output: [] })).toEqual([])
  })

  test("头部缺字段就不认", () => {
    const head = { hash, system: [], tools: {}, options: {}, bytes: 1, refs: 1, firstSeen: 1 }
    expect(decodeHead(head)).toEqual(head)
    expect(decodeHead({ ...head, refs: "1" })).toBeUndefined()
    expect(decodeHead(undefined)).toBeUndefined()
  })

  test("只有插件不在的两个错算没装", () => {
    expect(isTrackerMissing({ _tag: "RpcError", type: "rpc.method_not_found", message: "" })).toBe(true)
    expect(isTrackerMissing({ _tag: "RpcError", type: "rpc.unavailable", message: "" })).toBe(true)
    expect(isTrackerMissing({ _tag: "RpcError", type: "rpc.internal", message: "" })).toBe(false)
    expect(isTrackerMissing(new Error("offline"))).toBe(false)
  })
})
