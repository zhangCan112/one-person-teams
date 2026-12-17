import { describe, expect, test } from "bun:test"
import type { SessionMessageInfo } from "@opencode/client/promise"
import {
  buildRows,
  buildSubcalls,
  compactionKindKey,
  compactionTrigger,
  preview,
  stepKind,
  stepTitle,
  subcallTargets,
  type Row,
} from "./rows"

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

const tool = (id: string, name: string, state: Message, created: number, time: Message = {}) => ({
  type: "tool",
  id,
  name,
  state,
  time: { created, ran: created + 10, completed: created + 500, ...time },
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

describe("stepKind", () => {
  const stepOf = (content: Message[]) => step(buildRows([assistant("msg_1", 1_000, { content })]), "msg_1")
  const kindOf = (content: Message[]) => stepKind(stepOf(content))
  const titleOf = (content: Message[]) => stepTitle(stepOf(content))

  test("写了文字或有思考的步骤是「助手」，同时调了工具也算", () => {
    expect(kindOf([{ type: "text", text: "看完了" }])).toBe("assistant")
    expect(kindOf([{ type: "reasoning", text: "想一想" }])).toBe("assistant")
    expect(kindOf([{ type: "text", text: "我来读" }, tool("t", "read", { status: "pending" }, 1)])).toBe("assistant")
  })

  test("只调了工具的步骤是「工具」；什么都没有的步骤仍算「助手」", () => {
    expect(kindOf([tool("t1", "bash", { status: "pending" }, 1), tool("t2", "read", { status: "pending" }, 2)])).toBe("tool")
    expect(kindOf([])).toBe("assistant")
  })

  test("正文和标签同一条规则：写了字显示文字，只有思考显示思考，只调了工具才写「仅工具调用」", () => {
    expect(titleOf([{ type: "text", text: "看完了" }, { type: "reasoning", text: "想一想" }])).toBe("text")
    // 思考过又调了工具：标签是「助手」，正文就是思考，不能写成「仅工具调用」。
    expect(titleOf([{ type: "reasoning", text: "先读一下" }, tool("t", "read", { status: "pending" }, 1)])).toBe("thinking")
    expect(titleOf([tool("t", "read", { status: "pending" }, 1)])).toBe("tools")
    expect(titleOf([])).toBe("none")
  })
})

describe("buildSubcalls", () => {
  const subagent = (id: string, created: number, end: number) => tool(id, "subagent", { status: "completed", input: { agent: "explore", description: "look" } }, created, { ran: end - 5, completed: end })
  const child = (id: string, created: number, parentID = "ses_p") => ({ id, parentID, time: { created } })
  const messages = (childID: string, tools: Message[]) => [
    message({ id: `${childID}_u`, type: "user", text: "go", time: { created: 1 } }),
    message({ id: `${childID}_a`, type: "assistant", content: tools, time: { created: 2 } }),
  ]
  const calls = (rows: Row[]) => rows.filter((row) => row.kind === "subtool").map((row) => row.kind === "subtool" && [row.id, row.call])

  test("子会话归给结束时刻在它创建之前、最接近的那次 subagent 调用；子会话里的工具片段各成一行挂在它下面", () => {
    const parent = buildRows([
      assistant("msg_1", 1_000, { content: [subagent("c1", 1_100, 1_200), subagent("c2", 1_100, 5_000)] }),
    ])
    const rows = buildSubcalls(parent, "ses_p", [child("ses_a", 1_204), child("ses_b", 5_012)], (id) =>
      id === "ses_a" ? messages("ses_a", [tool("t1", "read", { status: "completed", input: { path: "a" }, content: [] }, 1_300)]) : messages("ses_b", [tool("t2", "grep", { status: "running", input: { pattern: "x" } }, 5_100, { completed: undefined })]),
    )
    expect(calls(rows)).toEqual([
      ["subtool/ses_a/ses_a_a/t1", "tool/msg_1/c1"],
      ["subtool/ses_b/ses_b_a/t2", "tool/msg_1/c2"],
    ])
    expect(rows[0]).toMatchObject({ kind: "subtool", sessionID: "ses_a", name: "read", text: "a", duration: 490, ran: 1_310, completed: 1_800 })
    expect(rows[1]).toMatchObject({ name: "grep", status: "running", text: "x", duration: undefined, result: "" })
  })

  test("调用的结果里写着子会话的 id 时直接认它；别的子会话再按时间配", () => {
    const parent = buildRows([
      assistant("msg_1", 1_000, {
        content: [
          tool("c1", "subagent", { status: "completed", input: { agent: "general" }, content: "The subagent is working in the background (sessionID: ses_a). You will receive its result." }, 1_100, {
            ran: 1_195,
            completed: 1_200,
          }),
          subagent("c2", 1_100, 5_000),
        ],
      }),
    ])
    // `ses_a` 创建得离哪次调用都很远：只因为结果里写着它的 id 才归给 c1；`ses_b` 按时间归给 c2。
    const rows = buildSubcalls(parent, "ses_p", [child("ses_a", 9_000), child("ses_b", 5_012)], (id) =>
      messages(id, [tool("t1", "read", { status: "completed", input: {} }, 1_300)]),
    )
    expect(calls(rows)).toEqual([
      ["subtool/ses_a/ses_a_a/t1", "tool/msg_1/c1"],
      ["subtool/ses_b/ses_b_a/t1", "tool/msg_1/c2"],
    ])
  })

  test("创建时刻离哪次调用都太远、或者父会话不是这个会话的子会话不出行；没结束的调用不参与", () => {
    const parent = buildRows([assistant("msg_1", 1_000, { content: [subagent("c1", 1_100, 1_200), tool("c2", "subagent", { status: "running" }, 1_100)] })])
    // 页面刚加载时会话清单里可能有一条 id 为空的记录：它不是一个子会话，不能拿空 id 去读消息。
    const rows = buildSubcalls(parent, "ses_p", [child("", 1_204), child("ses_far", 9_000), child("ses_other", 1_204, "ses_q")], (id) => messages(id, [tool("t1", "read", { status: "completed", input: {} }, 1_300)]))
    expect(rows).toEqual([])
    expect(subcallTargets(parent, "ses_p", [{ id: "", parentID: "ses_p", time: { created: 1_204 } }]).size).toBe(0)
  })
})

describe("buildRows", () => {
  test("用户消息开一个轮次，助手消息是一个步骤，工具片段各占一行并跟在步骤后面", () => {
    const rows = buildRows([
      user("msg_1", "hello", 1_000),
      assistant("msg_2", 1_100, {
        content: [
          { type: "text", text: "I will read it" },
          tool("tool_1", "read", { status: "completed", input: { path: "src/a.ts" }, content: [] }, 1_500),
          tool("tool_2", "bash", { status: "error", input: { command: "ls" }, error: { message: "boom" } }, 1_600),
        ],
      }),
    ])
    expect(kinds(rows)).toEqual([
      "system:system/prompt",
      "turn:turn/msg_1",
      "step:step/msg_2",
      "tool:tool/msg_2/tool_1",
      "tool:tool/msg_2/tool_2",
    ])
    expect(rows[0]).toEqual({ kind: "system", id: "system/prompt" })
    expect(rows[1]).toMatchObject({ kind: "turn", index: 1, text: "hello" })
    expect(rows[2]).toMatchObject({ kind: "step", thinking: "", step: 1 })
    expect(step(rows, "msg_2")).toMatchObject({
      requestNumber: 1,
      attempt: undefined,
      firstToken: 400,
      duration: 2_000,
      replied: 900,
      tokens: 165,
      cost: 0.0012,
      text: "I will read it",
      toolCount: 2,
    })
    expect(rows[3]).toMatchObject({
      kind: "tool",
      name: "read",
      status: "completed",
      duration: 490,
      ran: 1_510,
      completed: 2_000,
      text: "src/a.ts",
    })
    expect(rows[4]).toMatchObject({ kind: "tool", name: "bash", status: "error", text: "ls", error: "boom" })
  })

  test("还在跑的步骤和工具没有时长，流式中的工具没有参数", () => {
    const rows = buildRows([
      user("msg_1", "go", 1_000),
      assistant("msg_2", 1_100, {
        content: [{ type: "tool", id: "tool_1", name: "write", state: { status: "streaming" }, time: { created: 1_200 } }],
        time: { created: 1_100, firstToken: 1_300 },
        tokens: undefined,
        cost: undefined,
      }),
    ])
    expect(step(rows, "msg_2")).toMatchObject({ duration: undefined, replied: undefined, tokens: undefined, text: "", toolCount: 1 })
    expect(rows[3]).toMatchObject({ status: "streaming", duration: undefined, ran: undefined, completed: undefined, text: "" })
  })

  test("步骤行带它在轮次里的序号和会话里的请求号，第一条轮次行之前也从 1 数", () => {
    const rows = buildRows([assistant("msg_0", 100), user("msg_1", "hi", 1_000), assistant("msg_2", 1_100), assistant("msg_3", 1_200)])
    expect(step(rows, "msg_0")).toMatchObject({ step: 1, requestNumber: 1 })
    expect(step(rows, "msg_2")).toMatchObject({ step: 1, requestNumber: 2 })
    expect(step(rows, "msg_3")).toMatchObject({ step: 2, requestNumber: 3 })
  })

  test("留着重试记录的步骤带 attempt，没有 retry 的是 undefined", () => {
    const rows = buildRows([
      user("msg_1", "go", 1_000),
      assistant("msg_2", 1_100, { retry: { attempt: 3, at: 1_150, error: { type: "api_error", message: "rate limited" } } }),
      assistant("msg_3", 2_000),
    ])
    expect(step(rows, "msg_2")).toMatchObject({ requestNumber: 1, attempt: 3 })
    expect(step(rows, "msg_3")).toMatchObject({ requestNumber: 2, attempt: undefined })
  })

  test("有步骤时最前面是 id 为 system/prompt 的系统提示词行", () => {
    const rows = buildRows(
      [user("msg_1", "hi", 900), assistant("msg_2", 1_000), user("msg_3", "again", 1_500), assistant("msg_4", 1_600)],
    )
    expect(kinds(rows)).toEqual(["system:system/prompt", "turn:turn/msg_1", "step:step/msg_2", "turn:turn/msg_3", "step:step/msg_4"])
    expect(rows[0]).toEqual({ kind: "system", id: "system/prompt" })
  })

  test("只有用户消息、一个步骤都没有时没有系统提示词行", () => {
    const rows = buildRows([user("msg_1", "hi", 1_000), user("msg_2", "again", 2_000)])
    expect(kinds(rows)).toEqual(["turn:turn/msg_1", "turn:turn/msg_2"])
  })

  test("系统提示词行永远是第一行，即使已加载的页从会话中间开始", () => {
    const rows = buildRows([assistant("msg_5", 1_000), user("msg_6", "hi", 1_100), assistant("msg_7", 1_200)])
    expect(kinds(rows).slice(0, 3)).toEqual(["system:system/prompt", "step:step/msg_5", "turn:turn/msg_6"])
  })

  test("其他消息各占一行，带类型和摘要", () => {
    const rows = buildRows([message({ id: "msg_1", type: "compaction", summary: "summarized", time: { created: 1 } }), user("msg_2", "hi", 2)])
    expect(rows[0]).toMatchObject({ kind: "event", label: "compaction", text: "summarized" })
    expect(rows[1]).toMatchObject({ kind: "turn", index: 1 })
  })

  test("没有消息时是空表", () => {
    expect(buildRows([])).toEqual([])
  })

  test("思考的文字单独给出，没有正文的步骤拿它当标题", () => {
    const rows = buildRows(
      [assistant("msg_1", 1_000, { content: [{ type: "reasoning", text: "Let me look" }, { type: "tool", id: "t", name: "read", state: { status: "pending" }, time: { created: 1 } }] })],
    )
    expect(step(rows, "msg_1")).toMatchObject({ text: "", thinking: "Let me look", toolCount: 1 })
  })

  test("步骤行记下推理/输出 token 和思考片段时长；没有完成时刻的推理片段不计", () => {
    const rows = buildRows([
      assistant("msg_1", 1_000, {
        content: [
          { type: "reasoning", text: "a", time: { created: 1_100, completed: 1_400 } },
          { type: "reasoning", text: "b", time: { created: 1_500, completed: 1_600 } },
          { type: "reasoning", text: "c" },
          { type: "reasoning", text: "d", time: { created: 1_700 } },
        ],
      }),
    ])
    expect(step(rows, "msg_1")).toMatchObject({
      reasoningTokens: 0,
      outputTokens: 10,
      reasoningDuration: 400,
    })
  })

  test("用户正文、助手回复和思考的全文都保留下来，账本的卡片显示它们；预览照旧截断", () => {
    const long = "x".repeat(200)
    const rows = buildRows([
      user("msg_1", long, 1_000),
      assistant("msg_2", 1_100, { content: [{ type: "reasoning", text: long }, { type: "text", text: "done" }] }),
    ])
    expect(rows.find((row) => row.kind === "turn")).toMatchObject({ text: preview(long), body: long })
    expect(step(rows, "msg_2")).toMatchObject({ thinking: preview(long), reasoning: long, reply: "done", text: "done" })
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
    )
    expect(rows.filter((row) => row.kind === "tool").map((row) => row.kind === "tool" && row.result)).toEqual(["file body", "raw output"])
  })

  const synthetic = (id: string, text: string, extra: Message, created = 1_100) =>
    message({ id, type: "synthetic", text, time: { created }, ...extra })

  test("下级 AGENTS.md 的合成消息是一行上下文，写明路径，不再另出事件行", () => {
    const rows = buildRows(
      [user("msg_1", "hi", 1_000), synthetic("msg_2", "Instructions from: apps/x/AGENTS.md…", { metadata: { instruction: { paths: ["apps/x/AGENTS.md"] } } }), assistant("msg_3", 1_200)],
    )
    expect(kinds(rows)).toEqual(["system:system/prompt", "turn:turn/msg_1", "context:context/msg_2", "step:step/msg_3"])
    expect(rows[2]).toMatchObject({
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
    )
    expect(rows.map((row) => (row.kind === "context" ? [row.source, row.detail] : row.kind))).toEqual([
      ["background", ""],
      ["subagent", "general"],
      ["other", ""],
    ])
  })

  test("包在 <system-reminder> 里的话去掉标签再显示；正文只是提到这个标签的不动", () => {
    const rows = buildRows(
      [
        synthetic("msg_1", '<system-reminder>Note: The user opened the file "a.md".</system-reminder>\n', {}),
        synthetic("msg_2", "see <system-reminder> above", {}),
      ].concat([assistant("msg_3", 1_000)]),
    )
    const context = rows.filter((row) => row.kind === "context")
    expect(context.map((row) => row.kind === "context" && row.text)).toEqual(['Note: The user opened the file "a.md".', "see <system-reminder> above"])
  })

  test("系统消息写明哪些提示词来源变了；自动唤醒是上下文行，不开轮次", () => {
    const rows = buildRows(
      [
        user("msg_1", "hi", 1_000),
        message({ id: "msg_2", type: "system", text: "Today's date changed", description: "日期变了", time: { created: 1_050 }, metadata: { notice: "instructions", instructionSources: ["core/date"] } }),
        message({ id: "msg_3", type: "user", text: "【额度唤醒】…", time: { created: 1_100 }, metadata: { automation: { name: "额度唤醒", run: 3 } } }),
        assistant("msg_4", 1_200),
      ],
    )
    expect(rows.map((row) => row.kind)).toEqual(["system", "turn", "context", "context", "step"])
    expect(rows[2]).toMatchObject({ source: "notice", detail: "core/date" })
    expect(rows[3]).toMatchObject({ source: "automation", detail: "额度唤醒" })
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
    )
    expect(rows[0]).toMatchObject({ kind: "turn", skills: [{ name: "tdd", chars: 50 }], files: 2 })
  })
})

describe("compactionTrigger", () => {
  const compaction = (id: string, extra: Message = {}, created = 2_000) =>
    message({ id, type: "compaction", status: "completed", summary: "sum", time: { created }, ...extra })

  const proactiveStep = (id: string, state: Message = { status: "completed", input: {}, content: [], metadata: { outcome: "queued" } }) =>
    assistant(id, 1_500, { content: [tool("t_compact", "compact_context", state, 1_600)] })

  test("metadata.source 为 proactive-compaction 时精确判为主动压缩，reason=auto 判为自动压缩，其余 manual 判为手动压缩", () => {
    const rows = buildRows([
      compaction("c1", { reason: "manual", metadata: { source: "proactive-compaction", keepID: null } }, 1_000),
      compaction("c2", { reason: "auto", metadata: { keepID: "msg_0" } }, 2_000),
      compaction("c3", { reason: "manual" }, 3_000),
      compaction("c4", {}, 4_000),
    ])
    expect(rows.map((row) => (row.kind === "event" ? row.compaction : null))).toEqual([
      "proactive",
      "auto",
      "manual",
      undefined,
    ])
  })

  test("manual 压缩缺少 metadata 时，紧邻前一个助手步骤发起了 compact_context 仍归为主动压缩（允许中间夹系统消息）", () => {
    const rows = buildRows([
      user("u1", "build", 1_000),
      proactiveStep("a1"),
      message({ id: "sys1", type: "system", text: "notice", time: { created: 1_800 } }),
      compaction("c1", { reason: "manual" }, 2_000),
    ])
    const event = rows.find((row) => row.id === "event/c1")
    expect(event).toMatchObject({ kind: "event", label: "compaction", compaction: "proactive" })
  })

  test("compact_context 被拒绝或出错、或中间隔了用户消息/空闲/另一步/上一次压缩时，不误判为主动压缩", () => {
    const refused = [proactiveStep("a1", { status: "completed", input: {}, content: [], metadata: { outcome: "disabled" } }), compaction("c1", { reason: "manual" })]
    expect(compactionTrigger(refused, 1)).toBe("manual")

    const errored = [proactiveStep("a1", { status: "error", input: {}, error: { message: "boom" } }), compaction("c1", { reason: "manual" })]
    expect(compactionTrigger(errored, 1)).toBe("manual")

    const afterIdle = [proactiveStep("a1"), message({ id: "i1", type: "idle", outcome: "succeeded", time: { created: 1_900 } }), compaction("c1", { reason: "manual" })]
    expect(compactionTrigger(afterIdle, 2)).toBe("manual")

    const afterUser = [proactiveStep("a1"), user("u2", "compact now", 1_900), compaction("c1", { reason: "manual" })]
    expect(compactionTrigger(afterUser, 2)).toBe("manual")

    const afterOtherStep = [proactiveStep("a1"), assistant("a2", 1_800, { content: [tool("t2", "read", { status: "completed", input: {}, content: [] }, 1_850)] }), compaction("c1", { reason: "manual" })]
    expect(compactionTrigger(afterOtherStep, 2)).toBe("manual")

    // 主动压缩紧跟着用户手动再压一次：第二次不能继承第一次前面的 compact_context。
    const secondManual = [proactiveStep("a1"), compaction("c1", { reason: "manual" }, 2_000), compaction("c2", { reason: "manual" }, 3_000)]
    expect(compactionTrigger(secondManual, 1)).toBe("proactive")
    expect(compactionTrigger(secondManual, 2)).toBe("manual")
  })

  test("compactionKindKey 把三种触发方式与缺省态分别映射到对应标签键", () => {
    expect(compactionKindKey("proactive")).toBe("kind.compacted.proactive")
    expect(compactionKindKey("auto")).toBe("kind.compacted.auto")
    expect(compactionKindKey("manual")).toBe("kind.compacted.manual")
    expect(compactionKindKey(undefined)).toBe("kind.compacted")
  })
})
