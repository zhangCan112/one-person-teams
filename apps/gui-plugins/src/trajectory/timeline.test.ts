import { describe, expect, test } from "bun:test"
import { timelineSpans, turnStarts } from "./timeline"
import type { Row, TrackedRequest } from "./rows"

type StepRow = Extract<Row, { kind: "step" }>
type ToolRow = Extract<Row, { kind: "tool" }>

const turn = (id: string, created: number): Row => ({
  kind: "turn",
  id,
  index: 1,
  created,
  text: "",
  messageID: "m",
  skills: [],
  files: 0,
})

const context = (id: string, created: number): Row => ({
  kind: "context",
  id,
  messageID: "m",
  created,
  source: "other",
  detail: "",
  text: "",
})

const step = (id: string, created: number, extra: Partial<StepRow> = {}): Row => ({
  kind: "step",
  id,
  messageID: "m",
  created,
  step: 1,
  firstToken: undefined,
  duration: undefined,
  replied: undefined,
  tokens: undefined,
  cost: undefined,
  error: undefined,
  text: "",
  thinking: "",
  toolCount: 0,
  request: undefined,
  ...extra,
})

const tool = (id: string, created: number, extra: Partial<ToolRow> = {}): Row => ({
  kind: "tool",
  id,
  messageID: "m",
  toolID: "t",
  name: "read",
  status: "completed",
  created,
  duration: undefined,
  ran: undefined,
  completed: undefined,
  text: "",
  result: "",
  error: undefined,
  ...extra,
})

const tracked = (created: number): TrackedRequest => ({
  seq: 1,
  sessionID: "ses_1",
  agent: "build",
  model: { providerID: "p", id: "m" },
  created,
  head: "h",
  messages: { count: 1, hash: "x", bytes: 1 },
  number: 1,
})

const range = (spans: { start: number; end: number }[]) => spans.map((span) => [span.start, span.end])

describe("timelineSpans", () => {
  test("轮次行：泳道 0 的用户条，起止都是创建时刻，无首 token、无错误", () => {
    expect(timelineSpans([turn("turn/m1", 1_000)])).toEqual([
      { rowID: "turn/m1", lane: 0, kind: "user", start: 1_000, end: 1_000, ttft: undefined, error: false },
    ])
  })

  test("上下文行：泳道 0 的上下文条，起止都是创建时刻", () => {
    expect(timelineSpans([context("context/m1", 1_050)])).toEqual([
      { rowID: "context/m1", lane: 0, kind: "context", start: 1_050, end: 1_050, ttft: undefined, error: false },
    ])
  })

  test("步骤行：泳道 1 的消息条，起点优先用请求创建时间，终点是起点加 replied；带首 token 和错误标记", () => {
    const rows = [
      step("step/m1", 1_000, { firstToken: 400, replied: 3_000, request: tracked(900) }),
      step("step/m2", 2_000, { error: "boom", replied: 1_000 }),
    ]
    expect(timelineSpans(rows)).toEqual([
      { rowID: "step/m1", lane: 1, kind: "message", start: 900, end: 3_900, ttft: 400, error: false },
      { rowID: "step/m2", lane: 1, kind: "message", start: 2_000, end: 3_000, ttft: undefined, error: true },
    ])
  })

  test("步骤行没有 request 时用消息的创建时间", () => {
    expect(range(timelineSpans([step("step/m1", 1_200, { replied: 500 })]))).toEqual([
      [1_200, 1_700],
    ])
  })

  test("步骤行没有 replied 时退到 duration；两个都没有时长度为零", () => {
    expect(range(timelineSpans([step("step/m1", 1_000, { duration: 800 })]))).toEqual([[1_000, 1_800]])
    expect(range(timelineSpans([step("step/m2", 1_000)]))).toEqual([[1_000, 1_000]])
  })

  test("工具行：泳道 2 的工具条，起点优先用 ran，终点用 completed；带错误标记", () => {
    const rows = [
      tool("tool/m1/t1", 1_500, { ran: 1_510, completed: 2_000 }),
      tool("tool/m1/t2", 1_600, { ran: 1_650, completed: 1_700, error: "boom" }),
    ]
    expect(timelineSpans(rows)).toEqual([
      { rowID: "tool/m1/t1", lane: 2, kind: "tool", start: 1_510, end: 2_000, ttft: undefined, error: false },
      { rowID: "tool/m1/t2", lane: 2, kind: "tool", start: 1_650, end: 1_700, ttft: undefined, error: true },
    ])
  })

  test("工具行没有 completed 时退到起点加 duration；ran 也没有时从创建时刻起算，长度为零", () => {
    expect(range(timelineSpans([tool("tool/m1/t1", 1_500, { ran: 1_510, duration: 490 })]))).toEqual([[1_510, 2_000]])
    expect(range(timelineSpans([tool("tool/m1/t2", 1_600)]))).toEqual([[1_600, 1_600]])
  })

  test("系统、事件、摘要行不产生条；空表也没有条", () => {
    const rows: Row[] = [
      { kind: "system", id: "system/h", hash: "h", created: 100 },
      { kind: "event", id: "event/m1", messageID: "m1", label: "compaction", created: 200, text: "", request: undefined },
      { kind: "summary", id: "summary/turn", of: "turn", target: "turn/m1", steps: 2, toolNames: [] },
    ]
    expect(timelineSpans(rows)).toEqual([])
    expect(timelineSpans([])).toEqual([])
  })

  test("结果按起点从小到大排，起点相同的保持原来的先后", () => {
    const rows = [step("step/m1", 1_000, { replied: 100 }), tool("tool/m1/t1", 900, { ran: 900, completed: 1_100 }), turn("turn/m1", 1_000)]
    expect(timelineSpans(rows).map((span) => span.rowID)).toEqual(["tool/m1/t1", "step/m1", "turn/m1"])
  })
})

describe("turnStarts", () => {
  test("按出现顺序给出所有轮次行的创建时刻，其他行不算", () => {
    const rows: Row[] = [
      { kind: "system", id: "system/h", hash: "h", created: 10 },
      turn("turn/m1", 1_000),
      context("context/m1", 1_050),
      step("step/m1", 1_100),
      turn("turn/m2", 2_000),
    ]
    expect(turnStarts(rows)).toEqual([1_000, 2_000])
    expect(turnStarts([])).toEqual([])
  })
})
