import { describe, expect, test } from "bun:test"
import { compressTimeline, fitTimeline, timelineSpans, turnStarts } from "./timeline"
import type { Row } from "./rows"

type StepRow = Extract<Row, { kind: "step" }>
type ToolRow = Extract<Row, { kind: "tool" }>

const turn = (id: string, created: number): Row => ({
  kind: "turn",
  id,
  index: 1,
  created,
  text: "",
  body: "",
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
  reply: "",
  thinking: "",
  reasoning: "",
  reasoningTokens: undefined,
  outputTokens: undefined,
  reasoningDuration: undefined,
  toolCount: 0,
  requestNumber: 1,
  attempt: undefined,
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

  test("步骤行：泳道 1 的消息条，起点是消息创建时刻，终点是起点加 replied；带首 token 和错误标记", () => {
    const rows = [
      step("step/m1", 1_000, { firstToken: 400, replied: 3_000 }),
      step("step/m2", 2_000, { error: "boom", replied: 1_000 }),
    ]
    expect(timelineSpans(rows)).toEqual([
      { rowID: "step/m1", lane: 1, kind: "message", start: 1_000, end: 4_000, ttft: 400, error: false },
      { rowID: "step/m2", lane: 1, kind: "message", start: 2_000, end: 3_000, ttft: undefined, error: true },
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
      { kind: "system", id: "system/prompt" },
      { kind: "event", id: "event/m1", messageID: "m1", label: "compaction", created: 200, text: "" },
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

describe("compressTimeline", () => {
  const spans = (items: [string, number, number][]) => items.map(([rowID, start, end]) => ({ rowID, lane: 1 as const, kind: "message" as const, start, end, ttft: undefined, error: false }))
  const placed = (list: ReturnType<typeof compressTimeline>) => list.items.map((item) => [item.span.rowID, item.start, item.end])

  test("没有空闲时显示坐标就是时间坐标", () => {
    const timeline = compressTimeline(spans([["a", 1_000, 3_000], ["b", 3_500, 4_000]]))
    expect(placed(timeline)).toEqual([["a", 0, 2_000], ["b", 2_500, 3_000]])
    expect(timeline.idles).toEqual([])
    expect(timeline.duration).toBe(3_000)
  })

  test("超过阈值的空档压成固定的宽度，并记成一段空闲；之后的条整体往前挪", () => {
    const timeline = compressTimeline(spans([["a", 1_000, 2_000], ["b", 62_000, 65_000], ["c", 3_000_000, 3_001_000]]))
    expect(placed(timeline)).toEqual([["a", 0, 1_000], ["b", 3_000, 6_000], ["c", 8_000, 9_000]])
    expect(timeline.idles).toEqual([{ start: 1_000, end: 3_000, time: 60_000 }, { start: 6_000, end: 8_000, time: 2_935_000 }])
    expect(timeline.duration).toBe(9_000)
  })

  test("空档按所有泳道上最晚的终点算：零长度的标记和重叠的条不把空档切碎；at 把时刻换算到显示坐标", () => {
    const list = spans([["a", 1_000, 5_000], ["b", 4_000, 4_500]]).map((span, index) => (index === 1 ? { ...span, lane: 2 as const, kind: "tool" as const } : span))
    const timeline = compressTimeline(list)
    expect(timeline.idles).toEqual([])
    expect(timeline.at(4_200)).toBe(3_200)
    const withIdle = compressTimeline([...list, ...spans([["c", 50_000, 51_000]])])
    expect(withIdle.idles).toEqual([{ start: 4_000, end: 6_000, time: 45_000 }])
    // 落在空档里的时刻（轮次分界）停在空闲段的末尾。
    expect(withIdle.at(5_000)).toBe(4_000)
    expect(withIdle.at(50_000)).toBe(6_000)
    expect(withIdle.at(10_000)).toBeGreaterThan(4_000)
    expect(withIdle.at(10_000)).toBeLessThan(6_000)
  })

  test("没有条时长度为零，at 恒为 0", () => {
    const timeline = compressTimeline([])
    expect(timeline.duration).toBe(0)
    expect(timeline.at(123)).toBe(0)
    expect(compressTimeline(spans([["a", 1_000, 1_000]])).duration).toBe(0)
  })
  test("fitTimeline：空闲段多时每段放宽，所有空闲带加起来约占忙的时间的一成半；没有空闲段时不变", () => {
    const shape = (value: ReturnType<typeof fitTimeline>) => ({ items: value.items, idles: value.idles, duration: value.duration })
    const quiet = spans([["a", 1_000, 2_000], ["b", 62_000, 65_000]])
    expect(shape(fitTimeline(quiet))).toEqual(shape(compressTimeline(quiet)))
    // 忙的时间 4 秒、空闲 1 段：4 × 0.15 = 0.6 秒，不到下限，仍是 2 秒。
    const short = spans([["a", 1_000, 3_000], ["b", 62_000, 65_000]])
    expect(shape(fitTimeline(short))).toEqual(shape(compressTimeline(short)))
    // 忙 200 秒、空闲 1 段：每段 30 秒。
    const long = spans([["a", 1_000, 101_000], ["b", 500_000, 600_000]])
    expect(fitTimeline(long).idles).toEqual([{ start: 100_000, end: 130_000, time: 399_000 }])
    expect(fitTimeline(long).duration).toBe(230_000)
  })
})

describe("turnStarts", () => {
  test("按出现顺序给出所有轮次行的创建时刻，其他行不算", () => {
    const rows: Row[] = [
      { kind: "system", id: "system/prompt" },
      turn("turn/m1", 1_000),
      context("context/m1", 1_050),
      step("step/m1", 1_100),
      turn("turn/m2", 2_000),
    ]
    expect(turnStarts(rows)).toEqual([1_000, 2_000])
    expect(turnStarts([])).toEqual([])
  })
})
