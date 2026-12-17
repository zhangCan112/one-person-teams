import { describe, expect, test } from "bun:test"
import {
  allTurnsFolded,
  createFold,
  FOLLOW_THRESHOLD,
  leadingTurnNeedsParent,
  PREVIEW_CALLS,
  setCallsMode,
  toggleFold,
  toggleSelection,
  turnRows,
  turnSections,
  visibleRows,
  transitionFollow,
  type FollowState,
  type Selection,
} from "./machine"
import type { Row } from "./rows"

describe("turnRows", () => {
  // SAFETY: `turnRows` reads only `kind` and the turn row's `index`.
  const rows: Row[] = [
    { kind: "system", id: "system/prompt" },
    { kind: "event", id: "event/x" },
    { kind: "turn", id: "turn/a", index: 1 },
    { kind: "context", id: "context/a" },
    { kind: "step", id: "step/a1" },
    { kind: "tool", id: "tool/a1/x" },
    { kind: "turn", id: "turn/b", index: 2 },
    { kind: "step", id: "step/b1" },
  ] as unknown as Row[]
  const ids = (list: readonly { id: string }[]) => list.map((row) => row.id)

  test("一轮的行从它的轮次行起，到下一轮的轮次行之前", () => {
    expect(ids(turnRows(rows, 1))).toEqual(["turn/a", "context/a", "step/a1", "tool/a1/x"])
    expect(ids(turnRows(rows, 2))).toEqual(["turn/b", "step/b1"])
  })

  test("轮次之间的行不属于任何一轮；没有这一轮、或者表是空的时是空数组", () => {
    expect(turnRows(rows, 3)).toEqual([])
    expect(turnRows([], 1)).toEqual([])
  })
})

describe("toggleSelection", () => {
  const row = (id: string): Selection => ({ kind: "row", id })
  const request = (id: string): Selection => ({ kind: "request", id })

  test("没选中、选中的是别的行、或者选中的是别的会话的，都换成新的", () => {
    expect(toggleSelection(undefined, "s1", row("step/a"))).toEqual({ key: "s1", selection: row("step/a") })
    expect(toggleSelection({ key: "s1", selection: row("step/a") }, "s1", row("step/b"))).toEqual({ key: "s1", selection: row("step/b") })
    expect(toggleSelection({ key: "s0", selection: row("step/a") }, "s1", row("step/a"))).toEqual({ key: "s1", selection: row("step/a") })
  })

  test("再点同一个选中的行就取消选中：再点一下回到什么都没选", () => {
    expect(toggleSelection({ key: "s1", selection: row("step/a") }, "s1", row("step/a"))).toBeUndefined()
    expect(toggleSelection({ key: "s1", selection: request("step/a") }, "s1", request("step/a"))).toBeUndefined()
  })

  test("同一行换看法不算再点：记录和请求互相切换", () => {
    expect(toggleSelection({ key: "s1", selection: request("step/a") }, "s1", row("step/a"))).toEqual({ key: "s1", selection: row("step/a") })
    expect(toggleSelection({ key: "s1", selection: row("step/a") }, "s1", request("step/a"))).toEqual({ key: "s1", selection: request("step/a") })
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

  test("默认：轮次正文打开，完整过程先露每步的行动，子调用展开", () => {
    expect(createFold()).toEqual({
      turns: "open",
      calls: "open",
      subcalls: "open",
      turnExceptions: [],
      callExceptions: [],
      callExpanded: [],
      subcallExceptions: [],
    })
    expect(ids(visibleRows(rows, createFold()))).toEqual([
      "turn/a",
      "step/a1",
      "tool/a1/x",
      "turn/b",
      "step/b1",
      "tool/b1/x",
    ])
  })

  test("只看思考：每一步的行动收成一条摘要行，toolNames 是这一步的全部工具名", () => {
    const quiet = toggleFold(createFold(), { kind: "calls" })
    expect(quiet).toMatchObject({ calls: "folded", callExceptions: [], callExpanded: [] })
    const shown = visibleRows(rows, quiet)
    expect(ids(shown)).toEqual([
      "turn/a",
      "step/a1",
      "summary/calls/step/a1",
      "turn/b",
      "step/b1",
      "summary/calls/step/b1",
    ])
    const summary = (id: string) => shown.find((row) => row.id === id)
    expect(summary("summary/calls/step/a1")).toMatchObject({ of: "calls", target: "step/a1", steps: 0, toolNames: ["read"] })
    expect(summary("summary/calls/step/b1")).toMatchObject({ of: "calls", target: "step/b1", steps: 0, toolNames: ["bash"] })
  })

  test("完整过程：一步超过三条行动时先露前三条，其余收成「还有 N 次行动」摘要，点开列出全部", () => {
    const names = ["read", "grep", "shell", "edit", "write"]
    const many: Row[] = [
      { kind: "turn", id: "turn/a" },
      { kind: "step", id: "step/a1" },
      ...names.map((name, index) => ({ kind: "tool", id: `tool/a1/${index}`, messageID: "a1", name })),
      // SAFETY: `visibleRows` reads only `kind`, `id`, the tool `messageID` and `name`.
    ] as unknown as Row[]
    const shown = visibleRows(many, createFold())
    expect(ids(shown)).toEqual([
      "turn/a",
      "step/a1",
      "tool/a1/0",
      "tool/a1/1",
      "tool/a1/2",
      "summary/more/step/a1",
    ])
    expect(shown.find((row) => row.id === "summary/more/step/a1")).toMatchObject({
      kind: "summary",
      of: "more",
      target: "step/a1",
      steps: names.length - PREVIEW_CALLS,
      toolNames: ["edit", "write"],
    })
    const expanded = visibleRows(many, toggleFold(createFold(), { kind: "more", id: "step/a1" }))
    expect(ids(expanded)).toEqual(["turn/a", "step/a1", ...names.map((_, index) => `tool/a1/${index}`)])
  })

  test("完整过程里双击一步可以收起它的全部行动，再双击回到先露前几条", () => {
    const folded = toggleFold(createFold(), { kind: "step", id: "step/a1" })
    expect(ids(visibleRows(rows, folded))).toEqual([
      "turn/a",
      "step/a1",
      "summary/calls/step/a1",
      "turn/b",
      "step/b1",
      "tool/b1/x",
    ])
    const reopened = toggleFold(folded, { kind: "step", id: "step/a1" })
    expect(ids(visibleRows(rows, reopened))).toEqual([
      "turn/a",
      "step/a1",
      "tool/a1/x",
      "turn/b",
      "step/b1",
      "tool/b1/x",
    ])
  })

  test("只看思考里单独展开一步，切回完整过程会清掉单步的展开", () => {
    const quiet = toggleFold(createFold(), { kind: "calls" })
    const oneOpen = toggleFold(quiet, { kind: "step", id: "step/a1" })
    expect(ids(visibleRows(rows, oneOpen))).toEqual([
      "turn/a",
      "step/a1",
      "tool/a1/x",
      "turn/b",
      "step/b1",
      "summary/calls/step/b1",
    ])
    expect(setCallsMode(oneOpen, "open")).toMatchObject({ calls: "open", callExceptions: [], callExpanded: [] })
    expect(setCallsMode(createFold(), "open")).toEqual(createFold())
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
    expect(first.callExpanded).not.toBe(second.callExpanded)
    expect(first.subcallExceptions).not.toBe(second.subcallExceptions)
  })

  test("子调用默认展开，缩进挂在对应的那次调用下面；那次调用被收起时跟着一起藏", () => {
    const calls: readonly Row[] = [
      { kind: "subtool", id: "subtool/s/m/t1", call: "tool/a1/x", name: "read" },
      { kind: "subtool", id: "subtool/s/m/t2", call: "tool/a1/x", name: "grep" },
      // SAFETY: `visibleRows` reads only `kind`, `id`, `call` and the tool `name` of a subcall row.
    ] as unknown as Row[]
    const nested = (base: readonly Row[], extra: readonly Row[]) => [...base, ...extra]
    const open = createFold()
    expect(ids(visibleRows(nested(rows, calls), open))).toEqual([
      "turn/a",
      "step/a1",
      "tool/a1/x",
      "subtool/s/m/t1",
      "subtool/s/m/t2",
      "turn/b",
      "step/b1",
      "tool/b1/x",
    ])
    const oneStep = toggleFold(open, { kind: "step", id: "step/a1" })
    expect(ids(visibleRows(nested(rows, calls), oneStep))).toEqual([
      "turn/a",
      "step/a1",
      "summary/calls/step/a1",
      "turn/b",
      "step/b1",
      "tool/b1/x",
    ])
  })

  test("收起子调用后每次调用下面留一条摘要；单独翻一次调用和整体相反", () => {
    const calls: readonly Row[] = [
      { kind: "subtool", id: "subtool/s/m/t1", call: "tool/a1/x", name: "read" },
      { kind: "subtool", id: "subtool/s/m/t2", call: "tool/a1/x", name: "grep" },
      { kind: "subtool", id: "subtool/s/m/t3", call: "tool/b1/x", name: "write" },
      // SAFETY: `visibleRows` reads only `kind`, `id`, `call` and the tool `name` of a subcall row.
    ] as unknown as Row[]
    const nested = (base: readonly Row[], extra: readonly Row[]) => [...base, ...extra]
    const open = createFold()
    const folded = toggleFold(open, { kind: "subcalls" })
    expect(folded).toMatchObject({ subcalls: "folded", subcallExceptions: [] })
    const shown = visibleRows(nested(rows, calls), folded)
    expect(ids(shown)).toEqual([
      "turn/a",
      "step/a1",
      "tool/a1/x",
      "summary/subcalls/tool/a1/x",
      "turn/b",
      "step/b1",
      "tool/b1/x",
      "summary/subcalls/tool/b1/x",
    ])
    expect(shown[3]).toMatchObject({ of: "subcalls", target: "tool/a1/x", steps: 0, toolNames: ["read", "grep"] })

    const one = toggleFold(folded, { kind: "call", id: "tool/b1/x" })
    expect(ids(visibleRows(nested(rows, calls), one))).toEqual([
      "turn/a",
      "step/a1",
      "tool/a1/x",
      "summary/subcalls/tool/a1/x",
      "turn/b",
      "step/b1",
      "tool/b1/x",
      "subtool/s/m/t3",
    ])
    expect(toggleFold(one, { kind: "subcalls" })).toMatchObject({ subcalls: "open", subcallExceptions: [] })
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
    expect(folded).toEqual({
      turns: "open",
      calls: "open",
      subcalls: "open",
      turnExceptions: everyTurn,
      callExceptions: [],
      callExpanded: [],
      subcallExceptions: [],
    })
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
    expect(expanded).toEqual({
      turns: "open",
      calls: "open",
      subcalls: "open",
      turnExceptions: [],
      callExceptions: [],
      callExpanded: [],
      subcallExceptions: [],
    })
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
      calls: "open",
      subcalls: "open",
      turnExceptions: [],
      callExceptions: [],
      callExpanded: [],
      subcallExceptions: [],
    })

    const oneOpen = toggleFold(globally, { kind: "turn", id: "turn/a" })
    expect(allTurnsFolded(oneOpen, everyTurn)).toBe(false)
    expect(toggleFold(oneOpen, { kind: "all", turns: everyTurn })).toEqual({
      turns: "open",
      calls: "open",
      subcalls: "open",
      turnExceptions: everyTurn,
      callExceptions: [],
      callExpanded: [],
      subcallExceptions: [],
    })
  })

  test("整体开关翻一面，并清掉这一面的个别例外", () => {
    const one = toggleFold(createFold(), { kind: "step", id: "step/a1" })
    expect(ids(visibleRows(rows, one))).toEqual([
      "turn/a",
      "step/a1",
      "summary/calls/step/a1",
      "turn/b",
      "step/b1",
      "tool/b1/x",
    ])
    const all = toggleFold(one, { kind: "calls" })
    expect(all).toMatchObject({ calls: "folded", callExceptions: [] })
    expect(ids(visibleRows(rows, all))).toEqual([
      "turn/a",
      "step/a1",
      "summary/calls/step/a1",
      "turn/b",
      "step/b1",
      "summary/calls/step/b1",
    ])
    const reopened = toggleFold(all, { kind: "step", id: "step/b1" })
    expect(ids(visibleRows(rows, reopened))).toContain("tool/b1/x")
    expect(ids(visibleRows(rows, reopened))).not.toContain("tool/a1/x")
    expect(ids(visibleRows(rows, reopened))).toContain("summary/calls/step/a1")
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
      "tool/b1/x",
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
