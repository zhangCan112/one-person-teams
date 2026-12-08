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
  snapshot: undefined,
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
    expect(rows[2]).toMatchObject({ kind: "step", thinking: "" })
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
      `system:system/${"a".repeat(64)}`,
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

  test("思考的文字单独给出，没有正文的步骤拿它当标题", () => {
    const rows = buildRows(
      [assistant("msg_1", 1_000, { content: [{ type: "reasoning", text: "Let me look" }, { type: "tool", id: "t", name: "read", state: { status: "pending" }, time: { created: 1 } }] })],
      [],
    )
    expect(step(rows, "msg_1")).toMatchObject({ text: "", thinking: "Let me look", toolCount: 1 })
  })

  test("工具行带结果预览；没跑完没有", () => {
    const rows = buildRows(
      [
        assistant("msg_1", 1_000, {
          content: [
            tool("t1", "read", { status: "completed", input: { path: "a" }, content: [{ type: "text", text: "file body" }] }, 1_100),
            tool("t2", "bash", { status: "completed", input: { command: "ls" }, content: "raw output" }, 1_200),
          ],
        }),
      ],
      [],
    )
    expect(rows.filter((row) => row.kind === "tool").map((row) => row.kind === "tool" && row.result)).toEqual(["file body", "raw output"])
  })

  test("头部变了就在那一步前面出一行系统提示词；没变不出", () => {
    const first = record(1, 950)
    const second = { ...record(2, 1_550), head: "c".repeat(64) }
    const third = record(3, 1_700)
    const rows = buildRows(
      [user("msg_1", "hi", 900), assistant("msg_2", 1_000), user("msg_3", "again", 1_500), assistant("msg_4", 1_600), assistant("msg_5", 1_650)],
      [first, second, third],
    )
    const systems = rows.flatMap((row) => (row.kind === "system" ? [`${row.id}@${rows.indexOf(row)}`] : []))
    expect(systems).toEqual([`system/${first.head}@1`, `system/${second.head}@5`])
    expect(rows[1]).toMatchObject({ kind: "system", created: 950 })
  })

  test("每一步比上一步多发出的消息各成一行上下文，助手消息、工具结果和会话里已有的用户消息不算", () => {
    const snap = [
      { role: "user", content: "hello" },
      { role: "assistant", content: [] },
      { role: "user", content: "<system-reminder>cwd</system-reminder>" },
      { role: "user", content: [{ type: "text", text: "time sampled" }] },
    ]
    const rows = buildRows([user("msg_1", "hello", 900), assistant("msg_2", 1_000), assistant("msg_3", 1_300)], [
      { ...record(1, 950, 2), snapshot: 7 },
      { ...record(2, 1_250, 4), snapshot: 7 },
    ], new Map([[7, snap]]))
    expect(kinds(rows)).toEqual([
      "turn:turn/msg_1",
      `system:system/${"a".repeat(64)}`,
      "boundary:boundary/msg_2",
      "step:step/msg_2",
      "context:context/2/2",
      "context:context/2/3",
      "boundary:boundary/msg_3",
      "step:step/msg_3",
    ])
    expect(rows[4]).toMatchObject({ kind: "context", text: "<system-reminder>cwd</system-reminder>" })
    expect(rows[5]).toMatchObject({ kind: "context", text: "time sampled" })
    expect(rows[2]).toMatchObject({ kind: "boundary", snapshot: 7 })
  })

  test("压缩后的第一条记录从头发起：摘要那条消息也成一行上下文", () => {
    const before = [{ role: "user", content: "hello" }, { role: "assistant", content: "x" }]
    const after = [{ role: "user", content: "<compacted-summary>so far</compacted-summary>" }]
    const compaction = message({ id: "msg_c", type: "compaction", summary: "so far", time: { created: 1_100 } })
    const rows = buildRows([user("msg_1", "hello", 900), assistant("msg_2", 1_000), compaction, assistant("msg_3", 1_300)], [
      { ...record(1, 950, 2), snapshot: 7 },
      { ...record(2, 1_250, 1), snapshot: 9 },
    ], new Map([[7, before], [9, after]]))
    expect(kinds(rows).filter((id) => id.includes("context") || id.includes("msg_c"))).toEqual([
      "event:event/msg_c",
      "context:context/2/0",
    ])
  })

  test("标了 instruction 的消息（中途加载的下级 AGENTS.md）一定成一行上下文，哪怕它带着 id", () => {
    const snap = [
      { role: "user", content: [{ type: "text", text: "hello" }], metadata: {} },
      { role: "user", id: "msg_x", content: [{ type: "text", text: "Instructions from: sub/AGENTS.md" }], metadata: { instruction: {} } },
    ]
    const rows = buildRows([user("msg_1", "hello", 900), assistant("msg_2", 1_000), assistant("msg_3", 1_300)], [
      { ...record(1, 950, 1), snapshot: 7 },
      { ...record(2, 1_250, 2), snapshot: 7 },
    ], new Map([[7, snap]]))
    expect(rows.filter((row) => row.kind === "context").map((row) => row.text)).toEqual(["Instructions from: sub/AGENTS.md"])
  })

  test("没有快照的旧记录不出上下文行", () => {
    const rows = buildRows([user("msg_1", "hello", 900), assistant("msg_2", 1_000)], [record(1, 950, 2)])
    expect(rows.some((row) => row.kind === "context")).toBe(false)
  })
})

describe("headSummary", () => {
  const head = {
    hash: "a".repeat(64),
    system: [
      { type: "text", text: "you are an agent" },
      {
        type: "text",
        text: "# Code Mode\ncatalog",
        metadata: {
          experimental: {
            instructions: [
              { key: "core/codemode", text: "# Code Mode\ncatalog" },
              { key: "core/instructions", text: "Instructions from: AGENTS.md" },
            ],
          },
        },
      },
    ],
    tools: { read: {}, bash: {} },
    options: { maxTokens: 1 },
    bytes: 20,
    refs: 1,
    firstSeen: 1,
  }

  test("按来源拆开：带来源清单的段每个来源一项，带全文；没有清单的段自成一项", () => {
    expect(headSummary(head)).toEqual({
      sources: [
        { key: "", chars: 16, text: "you are an agent" },
        { key: "core/codemode", chars: 19, text: "# Code Mode\ncatalog" },
        { key: "core/instructions", chars: 28, text: "Instructions from: AGENTS.md" },
      ],
      tools: 2,
      options: { maxTokens: 1 },
    })
  })

  test("来源清单形状不对时退回整段的文字，不抛错", () => {
    const odd = { ...head, system: [{ type: "text", text: "body", metadata: { experimental: { instructions: { key: "k" } } } }] }
    expect(headSummary(odd).sources).toEqual([{ key: "", chars: 4, text: "body" }])
  })
})
