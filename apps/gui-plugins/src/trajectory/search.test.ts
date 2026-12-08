import { describe, expect, test } from "bun:test"
import type { SessionMessageInfo } from "@opencode/client/promise"
import {
  createSearchState,
  findMatches,
  normalizeQuery,
  searchableParts,
  transitionSearch,
  type SearchEvent,
} from "./search"

type Message = Record<string, unknown>

// SAFETY: the fixture supplies every field `searchableParts` reads for this message type.
const message = (value: Message): SessionMessageInfo => value as unknown as SessionMessageInfo

describe("normalizeQuery", () => {
  test("去掉首尾空白、不分词、不分大小写", () => {
    expect(normalizeQuery("  Foo  Bar ")).toBe("foo  bar")
  })
})

describe("searchableParts", () => {
  const messages = [
    message({ id: "msg_1", type: "user", text: "Fix the Login bug", skills: [{ name: "tdd", text: "x" }], files: [{ id: "f" }] }),
    message({
      id: "msg_2",
      type: "assistant",
      content: [
        { type: "text", text: "Reading the code" },
        { type: "reasoning", text: "Think about LOGIN" },
        {
          type: "tool",
          id: "tool_1",
          name: "grep",
          state: { status: "completed", input: { pattern: "login" }, content: "src/login.ts" },
        },
      ],
    }),
    message({ id: "msg_3", type: "synthetic", text: "loaded AGENTS.md", description: "Loaded AGENTS.md", metadata: { instruction: { paths: ["a/AGENTS.md"] } } }),
    message({ id: "msg_4", type: "compaction", summary: "summary text", time: { created: 1 } }),
    message({ id: "msg_aut_1", type: "user", text: "wakeup", metadata: { automation: { name: "额度唤醒" } } }),
  ]

  test("每样能搜的东西各成一段，带它所在行的 id，文字都转成小写", () => {
    expect(searchableParts(messages)).toEqual([
      { rowID: "turn/msg_1", lower: "fix the login bug tdd" },
      { rowID: "step/msg_2", lower: "reading the code" },
      { rowID: "step/msg_2", lower: "think about login" },
      { rowID: "tool/msg_2/tool_1", lower: "grep login src/login.ts" },
      { rowID: "context/msg_3", lower: "loaded agents.md loaded agents.md a/agents.md" },
      { rowID: "event/msg_4", lower: "summary text" },
      { rowID: "context/msg_aut_1", lower: "wakeup 额度唤醒" },
    ])
  })

  test("没有文字的片段不成段", () => {
    expect(searchableParts([message({ id: "msg_1", type: "assistant", content: [{ type: "text", text: "" }, { type: "tool", id: "t", name: "ls", state: { status: "streaming" } }] })])).toEqual([])
  })
})

describe("findMatches", () => {
  const parts = [
    { rowID: "a", lower: "one two one" },
    { rowID: "b", lower: "three" },
    { rowID: "c", lower: "one two" },
  ]

  test("空串没有命中；命中的行按出现顺序，同一行只记一次", () => {
    expect(findMatches(parts, "")).toEqual([])
    expect(findMatches(parts, "one")).toEqual(["a", "c"])
    expect(findMatches(parts, "two")).toEqual(["a", "c"])
    // 不分词："two one" 是一个整串，只命中连着出现的那一段。
    expect(findMatches(parts, "two one")).toEqual(["a"])
  })
})

describe("transitionSearch", () => {
  const open = () => transitionSearch(createSearchState(), { type: "open" })

  test("打开时聚焦输入框；已经打开再打开只聚焦；关掉时收起", () => {
    const first = open()
    expect(first.state).toMatchObject({ status: "open", value: "", query: "", rowIDs: [], active: 0 })
    expect(first.effects).toEqual([{ type: "focus-input" }])
    expect(transitionSearch(first.state, { type: "open" })).toEqual({ state: first.state, effects: [{ type: "focus-input" }] })
    const closed = transitionSearch(first.state, { type: "close" })
    expect(closed.state.status).toBe("closed")
    expect(closed.effects).toEqual([{ type: "blur-input" }])
  })

  test("关着的时候输入、移动都不起作用", () => {
    const state = createSearchState()
    const input: SearchEvent = { type: "query.changed", value: "x", rowIDs: ["a"] }
    expect(transitionSearch(state, input)).toEqual({ state, effects: [] })
    expect(transitionSearch(state, { type: "move", delta: 1 })).toEqual({ state, effects: [] })
  })

  test("输入后跳到第一个命中并揭示它；只差空白或大小写时结果和当前位置都不变", () => {
    const first = transitionSearch(open().state, { type: "query.changed", value: "one", rowIDs: ["a", "b"] })
    expect(first.state).toMatchObject({ value: "one", query: "one", rowIDs: ["a", "b"], active: 0 })
    expect(first.effects).toEqual([{ type: "reveal", rowID: "a" }])
    const same = transitionSearch(first.state, { type: "query.changed", value: " ONE ", rowIDs: ["a", "b"] })
    expect(same.state).toMatchObject({ value: " ONE ", active: 0 })
    expect(same.effects).toEqual([])
    const none = transitionSearch(first.state, { type: "query.changed", value: "zzz", rowIDs: [] })
    expect(none.state).toMatchObject({ query: "zzz", rowIDs: [], active: 0 })
    expect(none.effects).toEqual([])
  })

  test("上下移动首尾相接；没有命中时不动", () => {
    const ready = transitionSearch(open().state, { type: "query.changed", value: "x", rowIDs: ["a", "b", "c"] }).state
    expect(transitionSearch(ready, { type: "move", delta: 1 })).toMatchObject({ state: { active: 1 }, effects: [{ type: "reveal", rowID: "b" }] })
    expect(transitionSearch(ready, { type: "move", delta: -1 })).toMatchObject({ state: { active: 2 }, effects: [{ type: "reveal", rowID: "c" }] })
    const empty = transitionSearch(open().state, { type: "query.changed", value: "zzz", rowIDs: [] }).state
    expect(transitionSearch(empty, { type: "move", delta: 1 })).toMatchObject({ state: empty, effects: [] })
  })

  test("列表变了（新消息、加载更早）：当前位置那一行还在就保持，不在了退到第一个", () => {
    const ready = transitionSearch(open().state, { type: "query.changed", value: "x", rowIDs: ["a", "b", "c"] })
    const moved = transitionSearch(ready.state, { type: "move", delta: 1 }).state
    const kept = transitionSearch(moved, { type: "results.changed", rowIDs: ["z", "b", "c"] })
    expect(kept.state).toMatchObject({ rowIDs: ["z", "b", "c"], active: 1 })
    expect(kept.effects).toEqual([])
    const lost = transitionSearch(moved, { type: "results.changed", rowIDs: ["a", "c"] })
    expect(lost.state).toMatchObject({ rowIDs: ["a", "c"], active: 0 })
    expect(lost.effects).toEqual([{ type: "reveal", rowID: "a" }])
    expect(transitionSearch(moved, { type: "results.changed", rowIDs: ["a", "b", "c"] })).toEqual({ state: moved, effects: [] })
  })

  test("销毁后不再变化", () => {
    const ready = transitionSearch(open().state, { type: "query.changed", value: "x", rowIDs: ["a"] }).state
    const gone = transitionSearch(ready, { type: "disposed" })
    expect(gone.state.status).toBe("closed")
    expect(transitionSearch(gone.state, { type: "move", delta: 1 })).toEqual({ state: gone.state, effects: [] })
  })
})
