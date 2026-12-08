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
    expect(kinds(rows)).toEqual(["turn:turn/msg_1", "step:step/msg_2", "tool:tool/msg_2/tool_1", "tool:tool/msg_2/tool_2"])
    expect(rows[0]).toMatchObject({ kind: "turn", index: 1, text: "hello" })
    expect(rows[1]).toMatchObject({ kind: "step", thinking: "", step: 1 })
    expect(step(rows, "msg_2")).toMatchObject({
      firstToken: 400,
      duration: 2_000,
      replied: 900,
      tokens: 165,
      cost: 0.0012,
      text: "I will read it",
      toolCount: 2,
      request: undefined,
    })
    expect(rows[2]).toMatchObject({
      kind: "tool",
      name: "read",
      status: "completed",
      duration: 490,
      ran: 1_510,
      completed: 2_000,
      text: "src/a.ts",
    })
    expect(rows[3]).toMatchObject({ kind: "tool", name: "bash", status: "error", text: "ls", error: "boom" })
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
    expect(step(rows, "msg_2")).toMatchObject({ duration: undefined, replied: undefined, tokens: undefined, text: "", toolCount: 1 })
    expect(rows[2]).toMatchObject({ status: "streaming", duration: undefined, ran: undefined, completed: undefined, text: "" })
  })

  test("请求记录归给创建时间不晚于它的下一条助手消息，认领过的不重复用", () => {
    const rows = buildRows(
      [user("msg_1", "hi", 900), assistant("msg_2", 1_000), user("msg_3", "again", 1_500), assistant("msg_4", 1_600)],
      [record(1, 950, 12), record(2, 1_550, 14), record(3, 1_700, 16)],
    )
    expect(step(rows, "msg_2").request?.seq).toBe(1)
    expect(step(rows, "msg_2").request?.messages.count).toBe(12)
    expect(step(rows, "msg_4").request?.seq).toBe(2)
  })

  test("步骤行带它在轮次里的序号，第一条轮次行之前也从 1 数", () => {
    const rows = buildRows(
      [assistant("msg_0", 100), user("msg_1", "hi", 1_000), assistant("msg_2", 1_100), assistant("msg_3", 1_200)],
      [],
    )
    expect(step(rows, "msg_0")?.step).toBe(1)
    expect(step(rows, "msg_2")?.step).toBe(1)
    expect(step(rows, "msg_3")?.step).toBe(2)
  })

  test("请求号按时间排序依次分配（从 1 起），分给步骤行和事件行", () => {
    const rows = buildRows(
      [user("msg_1", "hi", 1_000), assistant("msg_2", 1_100), user("msg_3", "go", 1_500), assistant("msg_4", 1_600)],
      [record(3, 1_550, 12), record(1, 50), record(2, 1_050, 14)],
    )
    expect(step(rows, "msg_2")?.request).toMatchObject({ seq: 2, number: 2 })
    expect(step(rows, "msg_4")?.request).toMatchObject({ seq: 3, number: 3 })
    expect(rows.find((row) => row.id === "request/1")).toMatchObject({ kind: "event", request: { seq: 1, number: 1 } })
  })

  test("比助手消息早、没被认领的请求（压缩、起标题）排在那一步前面；比所有消息都晚的排在最后", () => {
    const rows = buildRows([user("msg_1", "hi", 100), assistant("msg_2", 1_000)], [record(1, 90), record(2, 950), record(3, 2_000)])
    expect(kinds(rows)).toEqual([
      `system:system/${"a".repeat(64)}`,
      "event:request/1",
      "turn:turn/msg_1",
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
    expect(kinds(rows)).toEqual([
      `system:system/${"a".repeat(64)}`,
      "event:request/earlier",
      "turn:turn/msg_1",
      "step:step/msg_2",
    ])
    expect(rows[1]).toMatchObject({ kind: "event", label: "request", text: "3" })
  })

  test("限流重试：消息没变的连续请求合成一行，写明重试了几次；消息变了的另起一行", () => {
    const retry = { ...record(2, 1_020), messages: { count: 10, hash: "e".repeat(64), bytes: 1000 } }
    const again = { ...record(3, 1_040), messages: { count: 10, hash: "e".repeat(64), bytes: 1000 } }
    const rows = buildRows(
      [user("msg_1", "hi", 1_000), assistant("msg_2", 1_100)],
      [{ ...record(1, 1_010), messages: { count: 10, hash: "e".repeat(64), bytes: 1000 } }, retry, again, { ...record(4, 1_050), messages: { count: 10, hash: "e".repeat(64), bytes: 1000 } }],
    )
    expect(kinds(rows).filter((id) => id.includes("request"))).toEqual(["event:request/1"])
    expect(rows.find((row) => "label" in row && row.label === "request")).toMatchObject({ kind: "event", label: "request", count: 3 })
    expect(step(rows, "msg_2").request?.seq).toBe(4)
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

  test("系统提示词行只在最前面出一行初始的；后来变了由官方的系统消息行交代", () => {
    const first = record(1, 950)
    const second = { ...record(2, 1_550), head: "c".repeat(64) }
    const third = record(3, 1_700)
    const rows = buildRows(
      [user("msg_1", "hi", 900), assistant("msg_2", 1_000), user("msg_3", "again", 1_500), assistant("msg_4", 1_600), assistant("msg_5", 1_650)],
      [first, second, third],
    )
    const systems = rows.flatMap((row) => (row.kind === "system" ? [`${row.id}@${rows.indexOf(row)}`] : []))
    expect(systems).toEqual([`system/${first.head}@0`])
    expect(rows[0]).toMatchObject({ kind: "system", created: 950 })
  })

  test("系统提示词行永远是第一行，即使已加载的页从会话中间开始", () => {
    const rows = buildRows(
      [assistant("msg_5", 1_000), user("msg_6", "hi", 1_100), assistant("msg_7", 1_200)],
      [record(5, 950), record(6, 1_150)],
    )
    expect(rows[0]).toMatchObject({ kind: "system", created: 950 })
    expect(kinds(rows).slice(0, 3)).toEqual([
      `system:system/${"a".repeat(64)}`,
      "step:step/msg_5",
      "turn:turn/msg_6",
    ])
  })

  const synthetic = (id: string, text: string, extra: Message, created = 1_100) =>
    message({ id, type: "synthetic", text, time: { created }, ...extra })

  test("下级 AGENTS.md 的合成消息是一行上下文，写明路径，不再另出事件行", () => {
    const rows = buildRows(
      [user("msg_1", "hi", 1_000), synthetic("msg_2", "Instructions from: apps/x/AGENTS.md…", { metadata: { instruction: { paths: ["apps/x/AGENTS.md"] } } }), assistant("msg_3", 1_200)],
      [],
    )
    expect(kinds(rows)).toEqual(["turn:turn/msg_1", "context:context/msg_2", "step:step/msg_3"])
    expect(rows[1]).toMatchObject({
      kind: "context",
      messageID: "msg_2",
      source: "instruction",
      detail: "apps/x/AGENTS.md",
      text: "Instructions from: apps/x/AGENTS.md…",
    })
  })

  test("后台任务和子智能体的结果各标明来源", () => {
    const rows = buildRows(
      [
        synthetic("msg_1", "<background-result kind=\"shell\">done</background-result>", { metadata: { source: "shell" } }),
        synthetic("msg_2", "<background-result kind=\"subagent\">report</background-result>", { metadata: { source: "subagent", agent: "general" } }),
        synthetic("msg_3", "moved to background", {}),
      ],
      [],
    )
    expect(rows.map((row) => (row.kind === "context" ? [row.source, row.detail] : row.kind))).toEqual([
      ["background", ""],
      ["subagent", "general"],
      ["other", ""],
    ])
  })

  test("系统消息写明哪些提示词来源变了；自动唤醒是上下文行，不开轮次", () => {
    const rows = buildRows(
      [
        user("msg_1", "hi", 1_000),
        message({ id: "msg_2", type: "system", text: "Today's date changed", description: "日期变了", time: { created: 1_050 }, metadata: { notice: "instructions", instructionSources: ["core/date"] } }),
        message({ id: "msg_3", type: "user", text: "【额度唤醒】…", time: { created: 1_100 }, metadata: { automation: { name: "额度唤醒", run: 3 } } }),
        assistant("msg_4", 1_200),
      ],
      [],
    )
    expect(rows.map((row) => row.kind)).toEqual(["turn", "context", "context", "step"])
    expect(rows[1]).toMatchObject({ source: "notice", detail: "core/date" })
    expect(rows[2]).toMatchObject({ source: "automation", detail: "额度唤醒" })
  })

  test("用户消息带的技能和附件记在轮次行上", () => {
    const rows = buildRows(
      [
        message({
          id: "msg_1",
          type: "user",
          text: "do it",
          time: { created: 1_000 },
          skills: [{ name: "tdd", description: "d", text: "x".repeat(50) }],
          files: [{ id: "f1", name: "a.png", mime: "image/png", source: { type: "file", path: "a.png" } }, { id: "f2", name: "b.png", mime: "image/png", source: { type: "file", path: "b.png" } }],
        }),
      ],
      [],
    )
    expect(rows[0]).toMatchObject({ kind: "turn", skills: [{ name: "tdd", chars: 50 }], files: 2 })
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
        { key: "part-1", chars: 16, text: "you are an agent" },
        { key: "core/codemode", chars: 19, text: "# Code Mode\ncatalog" },
        { key: "core/instructions", chars: 28, text: "Instructions from: AGENTS.md" },
      ],
      tools: 2,
      options: { maxTokens: 1 },
    })
  })

  test("来源清单形状不对时退回整段的文字，不抛错", () => {
    const odd = { ...head, system: [{ type: "text", text: "body", metadata: { experimental: { instructions: { key: "k" } } } }] }
    expect(headSummary(odd).sources).toEqual([{ key: "part-1", chars: 4, text: "body" }])
  })

  test("没有清单的段按内容起名：运行规则、模型信息、工作区提示；认不出的按序号", () => {
    const plain = (text: string) => ({ type: "text", text })
    const summary = headSummary({
      ...head,
      system: [plain("You are an AI agent running in OpenCode"), plain("# Your Model\n- Name: x"), plain("When you create a worktree, `execute` moves the session"), plain("mystery")],
    })
    expect(summary.sources.map((source) => source.key)).toEqual(["core/harness", "core/model", "core/worktree", "part-4"])
  })
})
