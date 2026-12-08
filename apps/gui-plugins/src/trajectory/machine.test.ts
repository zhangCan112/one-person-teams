import { describe, expect, test } from "bun:test"
import {
  allTurnsFolded,
  createFold,
  createRecordsState,
  FOLLOW_THRESHOLD,
  leadingTurnNeedsParent,
  toggleFold,
  turnSections,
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
    { kind: "tool", id: "tool/a1/x", name: "read" },
    { kind: "turn", id: "turn/b" },
    { kind: "step", id: "step/b1" },
    { kind: "tool", id: "tool/b1/x", name: "bash" },
    // SAFETY: `visibleRows` reads only `kind`, `id` and the tool `name`.
  ] as unknown as Row[]
  const ids = (shown: readonly { id: string }[]) => shown.map((row) => row.id)

  test("默认：轮次正文打开，工具调用收起", () => {
    expect(createFold()).toEqual({ turns: "open", calls: "folded", turnExceptions: [], callExceptions: [] })
    expect(ids(visibleRows(rows, createFold()))).toEqual([
      "turn/a",
      "step/a1",
      "summary/calls/step/a1",
      "turn/b",
      "step/b1",
      "summary/calls/step/b1",
    ])
  })

  test("折叠一步的调用后，步骤行后面跟一条摘要行，toolNames 是收起的工具名", () => {
    const shown = visibleRows(rows, createFold())
    const summary = (id: string) => shown.find((row) => row.id === id)
    expect(summary("summary/calls/step/a1")).toMatchObject({ of: "calls", target: "step/a1", steps: 0, toolNames: ["read"] })
    expect(summary("summary/calls/step/b1")).toMatchObject({ of: "calls", target: "step/b1", steps: 0, toolNames: ["bash"] })
  })

  test("折叠一轮后，轮次行后面跟一条摘要行，steps 是被折掉的步骤行数", () => {
    const long: Row[] = [
      { kind: "turn", id: "turn/a" },
      { kind: "step", id: "step/a1" },
      { kind: "step", id: "step/a2" },
      { kind: "tool", id: "tool/a2/x", name: "write" },
      { kind: "turn", id: "turn/b" },
      { kind: "step", id: "step/b1" },
      // SAFETY: `visibleRows` reads only `kind`, `id` and the tool `name`.
    ] as unknown as Row[]
    const shown = visibleRows(long, toggleFold(createFold(), { kind: "turn", id: "turn/a" }))
    expect(ids(shown)).toEqual(["turn/a", "summary/turn/turn/a", "turn/b", "step/b1"])
    expect(shown.find((row) => row.kind === "summary")).toMatchObject({
      id: "summary/turn/turn/a",
      of: "turn",
      target: "turn/a",
      steps: 2,
      toolNames: [],
    })
  })

  test("默认折叠状态每次是新对象：store 合并写不会漏到别的页签", () => {
    const first = createFold()
    const second = createFold()
    expect(first).not.toBe(second)
    expect(first.turnExceptions).not.toBe(second.turnExceptions)
    expect(first.callExceptions).not.toBe(second.callExceptions)
  })

  test("全部折叠把每一轮单独折起来，不动整体开关，也不藏轮次之外的行", () => {
    const everyTurn = ["turn/a", "turn/b"]
    // 最新一页可能从会话中间开始：最前面的几步还没有 turn 行，不属于任何已加载的轮次。
    const partial: Row[] = [
      { kind: "context", id: "context/x" },
      { kind: "step", id: "step/x" },
      { kind: "turn", id: "turn/a" },
      { kind: "step", id: "step/a1" },
      { kind: "turn", id: "turn/b" },
      { kind: "step", id: "step/b1" },
      // SAFETY: `visibleRows` reads only `kind`, `id` and the tool `name`.
    ] as unknown as Row[]

    const folded = toggleFold(createFold(), { kind: "all", turns: everyTurn })
    expect(folded).toEqual({ turns: "open", calls: "folded", turnExceptions: everyTurn, callExceptions: [] })
    expect(allTurnsFolded(folded, everyTurn)).toBe(true)
    expect(ids(visibleRows(partial, folded))).toEqual([
      "context/x",
      "step/x",
      "turn/a",
      "summary/turn/turn/a",
      "turn/b",
      "summary/turn/turn/b",
    ])

    const expanded = toggleFold(folded, { kind: "all", turns: everyTurn })
    expect(expanded).toEqual({ turns: "open", calls: "folded", turnExceptions: [], callExceptions: [] })
    expect(allTurnsFolded(expanded, everyTurn)).toBe(false)
    expect(ids(visibleRows(partial, expanded))).toEqual([
      "context/x",
      "step/x",
      "turn/a",
      "step/a1",
      "turn/b",
      "step/b1",
    ])
  })

  test("窗口从一轮中间开始时，要先把这一轮的开头读出来", () => {
    const row = (kind: Row["kind"], id = `${kind}/x`) => ({ kind, id }) as unknown as Row
    const header = (kind: "system" | "event") => row(kind, kind === "system" ? "system/x" : "request/earlier")
    // SAFETY: `leadingTurnNeedsParent` reads only `kind`; the ids above are the two headers it skips.
    expect(leadingTurnNeedsParent([])).toBe(false)
    expect(leadingTurnNeedsParent([header("system"), header("event"), row("turn")])).toBe(false)
    expect(leadingTurnNeedsParent([header("system"), row("summary"), row("turn")])).toBe(false)
    expect(leadingTurnNeedsParent([header("system"), row("event", "event/compaction"), row("turn")])).toBe(false)
    expect(leadingTurnNeedsParent([header("system"), row("tool"), row("step"), row("turn")])).toBe(true)
    expect(leadingTurnNeedsParent([header("system"), row("context"), row("turn")])).toBe(true)
    expect(leadingTurnNeedsParent([header("system"), row("step")])).toBe(true)
    expect(leadingTurnNeedsParent([header("system")])).toBe(false)
  })

  test("整体收着时全部折叠等于全部展开；逐轮开过之后又能把它们折回去", () => {
    const everyTurn = ["turn/a", "turn/b"]
    const globally = toggleFold(createFold(), { kind: "turns" })
    expect(allTurnsFolded(globally, everyTurn)).toBe(true)
    expect(toggleFold(globally, { kind: "all", turns: everyTurn })).toEqual({
      turns: "open",
      calls: "folded",
      turnExceptions: [],
      callExceptions: [],
    })

    const oneOpen = toggleFold(globally, { kind: "turn", id: "turn/a" })
    expect(allTurnsFolded(oneOpen, everyTurn)).toBe(false)
    expect(toggleFold(oneOpen, { kind: "all", turns: everyTurn })).toEqual({
      turns: "open",
      calls: "folded",
      turnExceptions: everyTurn,
      callExceptions: [],
    })
  })

  test("整体开关翻一面，并清掉这一面的个别例外", () => {
    const one = toggleFold(createFold(), { kind: "step", id: "step/a1" })
    expect(ids(visibleRows(rows, one))).toEqual([
      "turn/a",
      "step/a1",
      "tool/a1/x",
      "turn/b",
      "step/b1",
      "summary/calls/step/b1",
    ])
    const all = toggleFold(one, { kind: "calls" })
    expect(all).toMatchObject({ calls: "open", callExceptions: [] })
    expect(visibleRows(rows, all)).toHaveLength(rows.length)
    const folded = toggleFold(all, { kind: "step", id: "step/b1" })
    expect(ids(visibleRows(rows, folded))).not.toContain("tool/b1/x")
    expect(ids(visibleRows(rows, folded))).toContain("tool/a1/x")
    expect(ids(visibleRows(rows, folded))).toContain("summary/calls/step/b1")
  })

  test("收起的轮次只剩轮次行和摘要行；单独翻一个轮次和整体相反", () => {
    const all = toggleFold(createFold(), { kind: "turns" })
    expect(ids(visibleRows(rows, all))).toEqual(["turn/a", "summary/turn/turn/a", "turn/b", "summary/turn/turn/b"])
    const one = toggleFold(all, { kind: "turn", id: "turn/b" })
    expect(ids(visibleRows(rows, one))).toEqual([
      "turn/a",
      "summary/turn/turn/a",
      "turn/b",
      "step/b1",
      "summary/calls/step/b1",
    ])
  })

})

describe("turnSections", () => {
  const rows: Row[] = [
    { kind: "system", id: "system/x" },
    { kind: "event", id: "event/x" },
    { kind: "turn", id: "turn/a", index: 3 },
    { kind: "step", id: "step/a1" },
    { kind: "tool", id: "tool/a1/x", name: "read" },
    { kind: "turn", id: "turn/b", index: 4 },
    { kind: "context", id: "context/x" },
    // SAFETY: `turnSections` reads only `kind`, `id` and the turn row's `index`.
  ] as unknown as Row[]

  test("每行标出属于第几轮和是不是这一轮的第一行；第一条轮次行之前是「轮次之间」", () => {
    const sections = turnSections(rows)
    expect(sections.get("system/x")).toEqual({ turn: null, start: true, id: null })
    expect(sections.get("event/x")).toEqual({ turn: null, start: false, id: null })
    expect(sections.get("turn/a")).toEqual({ turn: 3, start: true, id: "turn/a" })
    expect(sections.get("step/a1")).toEqual({ turn: 3, start: false, id: "turn/a" })
    expect(sections.get("tool/a1/x")).toEqual({ turn: 3, start: false, id: "turn/a" })
    expect(sections.get("turn/b")).toEqual({ turn: 4, start: true, id: "turn/b" })
    expect(sections.get("context/x")).toEqual({ turn: 4, start: false, id: "turn/b" })
  })

  test("摘要行跟着它前面那轮走，不是任何一轮的第一行", () => {
    const shown = visibleRows(rows, toggleFold(createFold(), { kind: "turn", id: "turn/a" }))
    const sections = turnSections(shown)
    expect(sections.get("summary/turn/turn/a")).toEqual({ turn: 3, start: false, id: "turn/a" })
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
