import { describe, expect, test } from "bun:test"
import type { SessionMessageInfo } from "@opencode/client/promise"
import { buildRows, headSummary, preview, type RequestRecord } from "./rows"

type Message = Record<string, unknown>

/** 消息夹具只写测试关心的字段；缺的字段界面代码不读。 */
function message(value: Message): SessionMessageInfo {
  // SAFETY: the fixture supplies every field `buildRows` reads for this message type.
  return value as unknown as SessionMessageInfo
}

const user = (id: string, text: string, created: number) =>
  message({ id, type: "user", text, time: { created } })

const assistant = (id: string, created: number, extra: Message = {}) =>
  message({
    id,
    type: "assistant",
    content: [],
    time: { created, firstToken: created + 400, streamed: created + 900, completed: created + 2_000 },
    tokens: { input: 100, output: 10, reasoning: 0, cache: { read: 50, write: 5 } },
    cost: 0.0012,
    ...extra,
  })

const tool = (id: string, name: string, state: Message, created: number) => ({
  type: "tool",
  id,
  name,
  state,
  time: { created, ran: created + 10, completed: created + 500 },
})

const record = (seq: number, created: number, count = 10): RequestRecord => ({
  seq,
  sessionID: "ses_1",
  agent: "build",
  model: { providerID: "p", id: "m" },
  created,
  head: "a".repeat(64),
  messages: { count, hash: "b".repeat(64), bytes: 1000 },
})

const kinds = (rows: ReturnType<typeof buildRows>) => rows.map((row) => `${row.kind}:${row.id}`)
const step = (rows: ReturnType<typeof buildRows>, id: string) =>
  rows.find((row) => row.id === `step/${id}`) as Extract<ReturnType<typeof buildRows>[number], { kind: "step" }>

describe("preview", () => {
  test("空白压成一个空格，太长截断", () => {
    expect(preview("  a\n\n b ")).toBe("a b")
    expect(preview("x".repeat(200))).toHaveLength(121)
  })
})

describe("buildRows", () => {
  test("用户消息开一个轮次，助手消息是一个步骤，工具片段各占一行并跟在步骤后面", () => {
    const rows = buildRows(
      [
        user("msg_1", "hello", 1_000),
        assistant("msg_2", 1_100, {
          content: [
            { type: "text", text: "I will read it" },
            tool("tool_1", "read", { status: "completed", input: { path: "src/a.ts" }, content: [] }, 1_500),
            tool("tool_2", "bash", { status: "error", input: { command: "ls" }, error: { message: "boom" } }, 1_600),
          ],
        }),
      ],
      [],
    )
    expect(kinds(rows)).toEqual([
      "turn:turn/msg_1",
      "boundary:boundary/msg_2",
      "step:step/msg_2",
      "tool:tool/msg_2/tool_1",
      "tool:tool/msg_2/tool_2",
    ])
    expect(rows[0]).toMatchObject({ kind: "turn", index: 1, text: "hello" })
    // 请求分隔行：有记录时用记录的时间和消息数，没有时用助手消息的时间。
    expect(rows[1]).toMatchObject({ kind: "boundary", stepID: "step/msg_2", created: 1_100, messages: undefined })
    expect(step(rows, "msg_2")).toMatchObject({
      firstToken: 400,
      duration: 2_000,
      tokens: 165,
      cost: 0.0012,
      text: "I will read it",
      toolCount: 2,
      request: undefined,
    })
    expect(rows[3]).toMatchObject({ kind: "tool", name: "read", status: "completed", duration: 490, text: "src/a.ts" })
    expect(rows[4]).toMatchObject({ kind: "tool", name: "bash", status: "error", text: "ls", error: "boom" })
  })

  test("还在跑的步骤和工具没有时长，流式中的工具没有参数", () => {
    const rows = buildRows(
      [
        user("msg_1", "go", 1_000),
        assistant("msg_2", 1_100, {
          content: [{ type: "tool", id: "tool_1", name: "write", state: { status: "streaming" }, time: { created: 1_200 } }],
          time: { created: 1_100, firstToken: 1_300 },
          tokens: undefined,
          cost: undefined,
        }),
      ],
      [],
    )
    expect(step(rows, "msg_2")).toMatchObject({ duration: undefined, tokens: undefined, text: "", toolCount: 1 })
    expect(rows[3]).toMatchObject({ status: "streaming", duration: undefined, text: "" })
  })

  test("请求记录归给创建时间不晚于它的下一条助手消息，认领过的不重复用", () => {
    const rows = buildRows(
      [user("msg_1", "hi", 900), assistant("msg_2", 1_000), user("msg_3", "again", 1_500), assistant("msg_4", 1_600)],
      [record(1, 950, 12), record(2, 1_550, 14), record(3, 1_700, 16)],
    )
    expect(step(rows, "msg_2").request?.seq).toBe(1)
    expect(step(rows, "msg_2").request?.messages.count).toBe(12)
    expect(rows.find((row) => row.kind === "boundary" && row.stepID === "step/msg_2")).toMatchObject({
      created: 950,
      messages: 12,
    })
    expect(step(rows, "msg_4").request?.seq).toBe(2)
  })

  test("比助手消息早、没被认领的请求（压缩、起标题）排在那一步前面；比所有消息都晚的排在最后", () => {
    const rows = buildRows([user("msg_1", "hi", 100), assistant("msg_2", 1_000)], [record(1, 90), record(2, 950), record(3, 2_000)])
    expect(kinds(rows)).toEqual([
      "event:request/1",
      "turn:turn/msg_1",
      "boundary:boundary/msg_2",
      "step:step/msg_2",
      "event:request/3",
    ])
    expect(step(rows, "msg_2").request?.seq).toBe(2)
  })

  test("其他消息各占一行，带类型和摘要", () => {
    const rows = buildRows(
      [message({ id: "msg_1", type: "compaction", summary: "summarized", time: { created: 1 } }), user("msg_2", "hi", 2)],
      [],
    )
    expect(rows[0]).toMatchObject({ kind: "event", label: "compaction", text: "summarized" })
    expect(rows[1]).toMatchObject({ kind: "turn", index: 1 })
  })

  test("没有消息也没有记录时是空表", () => {
    expect(buildRows([], [])).toEqual([])
  })

  test("比最早一条已加载消息还早的请求，两条以上合成一行并写明个数", () => {
    const rows = buildRows([user("msg_1", "hi", 1_000), assistant("msg_2", 1_100)], [record(1, 10), record(2, 20), record(3, 30)])
    expect(kinds(rows)).toEqual(["event:request/earlier", "turn:turn/msg_1", "boundary:boundary/msg_2", "step:step/msg_2"])
    expect(rows[0]).toMatchObject({ kind: "event", label: "request", text: "3" })
  })
})

describe("headSummary", () => {
  test("系统提示词按来源给出字数，工具数和选项照给", () => {
    const summary = headSummary({
      hash: "a".repeat(64),
      system: [
        { type: "text", text: "you are", metadata: { experimental: { instructions: { key: "core/instructions" } } } },
        { type: "text", text: "date" },
      ],
      tools: { read: {}, bash: {} },
      options: { maxTokens: 1 },
      bytes: 20,
      refs: 1,
      firstSeen: 1,
    })
    expect(summary).toEqual({
      sources: [
        { key: "core/instructions", chars: 7 },
        { key: "", chars: 4 },
      ],
      tools: 2,
      options: { maxTokens: 1 },
    })
  })
})
