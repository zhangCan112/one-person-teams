import { describe, expect, test } from "bun:test"
import type { SessionMessageInfo } from "@opencode/client/promise"
import {
  PARENT_ROWS,
  appendToken,
  applySuggestion,
  childRows,
  createFilterState,
  facetCounts,
  filterRows,
  indexRows,
  parseFilter,
  quickCounts,
  removeTokens,
  searchableParts,
  skillUses,
  suggest,
  tokenAt,
  tokenize,
  transitionFilter,
  type FacetField,
  type FilterIndex,
  type Term,
} from "./filter"
import { buildRows, buildSubcalls, withSubcalls } from "./rows"

type Message = Record<string, unknown>

// SAFETY: the fixtures below supply every field `buildRows`, `searchableParts` and `skillUses` read for each message type.
const message = (value: Message): SessionMessageInfo => value as unknown as SessionMessageInfo

const at = (id: string, created: number) => ({ id, time: { created } })

function user(id: string, created: number, text: string, skills?: { id: string; name: string }[]) {
  return message({ ...at(id, created), type: "user", text, skills })
}

function assistant(id: string, created: number, content: Message[]) {
  return message({ ...at(id, created), type: "assistant", content })
}

function text(value: string) {
  return { type: "text", text: value }
}

function tool(id: string, name: string, input: Message, content: string, extra: Message = {}) {
  return { type: "tool", id, name, time: { created: 1, ran: 2, completed: 3 }, state: { status: "completed", input, content }, ...extra }
}

function failed(id: string, name: string, input: Message) {
  return { type: "tool", id, name, time: { created: 1, ran: 2, completed: 3 }, state: { status: "error", input, error: { message: "boom" } } }
}

/**
 * 两个轮次的会话：第一轮用户 @ 了 tdd，模型随即调用它（算一次，用户点名）；
 * 第二轮用户 @ 了 writing-skills 没人调用，模型自己又调了一次 tdd（模型调用）。之后还有助手步骤、压缩、注入、自动唤醒和一次失败的调用。
 */
const messages = [
  user("msg_1", 1, "Fix the Login bug", [{ id: "tdd", name: "tdd" }]),
  assistant("msg_2", 2, [text("Reading the code"), { type: "reasoning", text: "Think about LOGIN" }, tool("tool_1", "grep", { pattern: "login" }, "src/login.ts")]),
  assistant("msg_3", 3, [tool("tool_2", "skill", { id: "tdd" }, "TDD guide")]),
  user("msg_4", 4, "second turn", [{ id: "writing-skills", name: "writing-skills" }]),
  assistant("msg_5", 5, [tool("tool_3", "skill", { id: "tdd" }, "ok")]),
  assistant("msg_6", 6, [text("Done")]),
  message({ ...at("msg_7", 7), type: "compaction", summary: "summary text", reason: "manual" }),
  message({
    ...at("msg_8", 8),
    type: "synthetic",
    text: "loaded AGENTS.md",
    description: "Loaded AGENTS.md",
    metadata: { instruction: { paths: ["a/AGENTS.md"] } },
  }),
  message({ ...at("msg_9", 9), type: "user", text: "wakeup", metadata: { automation: { name: "额度唤醒" } } }),
  message({ ...at("msg_10", 10), type: "model-switched", model: { id: "glm" } }),
  assistant("msg_11", 11, [failed("tool_4", "edit", { file_path: "b.ts" })]),
  message({ ...at("msg_12", 12), type: "compaction", summary: "auto summary", reason: "auto" }),
  message({ ...at("msg_13", 13), type: "skill", skill: "tdd", name: "tdd", text: "TDD body" }),
]

function index(list: readonly SessionMessageInfo[] = messages, rows = buildRows(list)): FilterIndex {
  return indexRows(rows, skillUses(list, PARENT_ROWS), searchableParts(list, PARENT_ROWS))
}

const ids = (index: FilterIndex, query: string) => filterRows(index, parseFilter(query))

describe("parseFilter", () => {
  test("已知字段的 `字段:值` 是分面条件，其余是文字；不分大小写", () => {
    expect(parseFilter("kind:compaction Tool:grep  error ")).toEqual([
      { field: "kind", value: "compaction" },
      { field: "tool", value: "grep" },
      { field: "text", value: "error" },
    ])
  })

  test("不认识的字段名和网址是文字，不是条件", () => {
    expect(parseFilter("foo:bar http://example.com")).toEqual([
      { field: "text", value: "foo:bar" },
      { field: "text", value: "http://example.com" },
    ])
  })

  test("引号里的空格不断词；分面的值可以不带（任意值），文字范围的值不能不带", () => {
    expect(parseFilter('"login bug" result:"not found" skill: user:')).toEqual([
      { field: "text", value: "login bug" },
      { field: "result", value: "not found" },
      { field: "skill", value: "" },
    ])
  })
})

describe("tokenize", () => {
  test("记下每个词在输入框里的位置，光标停在词尾也算在这个词里", () => {
    const value = 'login kind:"web fetch" skill:'
    expect(tokenize(value)).toEqual([
      { start: 0, end: 5, raw: "login", text: "login", field: undefined, value: "" },
      { start: 6, end: 22, raw: 'kind:"web fetch"', text: "kind:web fetch", field: "kind", value: "web fetch" },
      { start: 23, end: 29, raw: "skill:", text: "skill:", field: "skill", value: "" },
    ])
    expect(tokenAt(value, 22)?.raw).toBe('kind:"web fetch"')
    expect(tokenAt(value, 6)?.field).toBe("kind")
    expect(tokenAt("login  bug", 6)).toBeUndefined()
  })
})

describe("filterRows", () => {
  const fixture = index()

  test("part 按账本的内容类型筛：步骤行可有思考和回复，工具行和子调用行是行动", () => {
    expect(ids(fixture, "part:thinking")).toEqual(["step/msg_2"])
    expect(ids(fixture, "part:reply")).toEqual(["step/msg_2", "step/msg_6"])
    expect(ids(fixture, "part:action")).toEqual([
      "tool/msg_2/tool_1",
      "tool/msg_3/tool_2",
      "tool/msg_5/tool_3",
      "tool/msg_11/tool_4",
    ])
    expect(ids(fixture, "part:thinking part:reply")).toEqual(["step/msg_2", "step/msg_6"])
  })

  test("kind 照账本的种类标签：只调了工具的步骤行算工具，压缩自成一类", () => {
    expect(ids(fixture, "kind:compaction")).toEqual(["event/msg_7", "event/msg_12"])
    expect(ids(fixture, "kind:tool")).toEqual([
      "tool/msg_2/tool_1",
      "step/msg_3",
      "tool/msg_3/tool_2",
      "step/msg_5",
      "tool/msg_5/tool_3",
      "step/msg_11",
      "tool/msg_11/tool_4",
    ])
    expect(ids(fixture, "kind:assistant")).toEqual(["step/msg_2", "step/msg_6"])
    expect(ids(fixture, "kind:event")).toEqual(["event/msg_10", "event/msg_13"])
  })

  test("同一个分面的多个值取或", () => {
    expect(ids(fixture, "kind:user kind:context")).toEqual(["turn/msg_1", "turn/msg_4", "context/msg_8", "context/msg_9"])
  })

  test("不同分面、各段文字之间取与", () => {
    expect(ids(fixture, "kind:tool grep")).toEqual(["tool/msg_2/tool_1"])
    expect(ids(fixture, "login bug")).toEqual(["turn/msg_1"])
    expect(ids(fixture, "login")).toEqual(["turn/msg_1", "step/msg_2", "tool/msg_2/tool_1"])
  })

  test("文字范围：user、assistant、args、result、context 各搜各的", () => {
    expect(ids(fixture, "user:login")).toEqual(["turn/msg_1"])
    expect(ids(fixture, "assistant:login")).toEqual(["step/msg_2"])
    expect(ids(fixture, "args:login")).toEqual(["tool/msg_2/tool_1"])
    expect(ids(fixture, "result:src/login")).toEqual(["tool/msg_2/tool_1"])
    expect(ids(fixture, "context:agents")).toEqual(["context/msg_8"])
    // 自动唤醒的用户消息是上下文行。
    expect(ids(fixture, "user:wakeup")).toEqual([])
    expect(ids(fixture, "context:wakeup")).toEqual(["context/msg_9"])
  })

  test("tool、source、event、trigger、status 按值筛", () => {
    expect(ids(fixture, "tool:skill")).toEqual(["tool/msg_3/tool_2", "tool/msg_5/tool_3"])
    expect(ids(fixture, "source:instruction")).toEqual(["context/msg_8"])
    expect(ids(fixture, "source:automation")).toEqual(["context/msg_9"])
    expect(ids(fixture, "event:skill")).toEqual(["event/msg_13"])
    expect(ids(fixture, "trigger:auto")).toEqual(["event/msg_12"])
    expect(ids(fixture, "status:error")).toEqual(["tool/msg_11/tool_4"])
    expect(ids(fixture, "status:completed tool:skill")).toEqual(["tool/msg_3/tool_2", "tool/msg_5/tool_3"])
  })

  test("skill 记在发生调用的行上：同一轮里用户 @ 过、模型随即调用的算用户点名，记在调用行；没人认领的 @ 记在轮次行", () => {
    expect([...skillUses(messages, PARENT_ROWS)]).toEqual([
      ["tool/msg_3/tool_2", [{ name: "tdd", route: "user" }]],
      ["tool/msg_5/tool_3", [{ name: "tdd", route: "model" }]],
      ["event/msg_13", [{ name: "tdd", route: "model" }]],
      ["turn/msg_4", [{ name: "writing-skills", route: "user" }]],
    ])
    expect(ids(fixture, "skill:")).toEqual(["tool/msg_3/tool_2", "turn/msg_4", "tool/msg_5/tool_3", "event/msg_13"])
    expect(ids(fixture, "skill:tdd")).toEqual(["tool/msg_3/tool_2", "tool/msg_5/tool_3", "event/msg_13"])
    expect(ids(fixture, "skill:writing-skills")).toEqual(["turn/msg_4"])
  })

  test("上一轮没人认领的 @ 不跨轮认领", () => {
    const cross = [user("u_1", 1, "one", [{ id: "tdd", name: "tdd" }]), user("u_2", 2, "two"), assistant("a_1", 3, [tool("t_1", "skill", { id: "tdd" }, "ok")])]
    expect([...skillUses(cross, PARENT_ROWS)]).toEqual([
      ["turn/u_1", [{ name: "tdd", route: "user" }]],
      ["tool/a_1/t_1", [{ name: "tdd", route: "model" }]],
    ])
  })

  test("子调用行也筛得到：按种类、按工具名、按参数和结果", () => {
    const parent = [
      user("u_1", 1, "go"),
      assistant("a_1", 2, [tool("t_1", "subagent", { prompt: "look" }, "done (sessionID: ses_child)")]),
    ]
    const child = assistant("c_1", 11, [tool("ct_1", "grep", { pattern: "login" }, "found")])
    const base = buildRows(parent)
    const rows = withSubcalls(base, buildSubcalls(base, "ses_parent", [{ id: "ses_child", time: { created: 10 } }], () => [child]))
    const withChild = indexRows(
      rows,
      new Map(skillUses([child], childRows("ses_child"))),
      [...searchableParts(parent, PARENT_ROWS), ...searchableParts([child], childRows("ses_child"))],
    )
    expect(ids(withChild, "kind:subtool")).toEqual(["subtool/ses_child/c_1/ct_1"])
    expect(ids(withChild, "tool:grep")).toEqual(["subtool/ses_child/c_1/ct_1"])
    expect(ids(withChild, "result:found")).toEqual(["subtool/ses_child/c_1/ct_1"])
  })
})

describe("quickCounts", () => {
  const fixture = index()

  test("每种 kind 的行数、技能调用的行数，以及其中用户点名和模型调用各多少", () => {
    expect(quickCounts(fixture, [])).toEqual({
      all: 18,
      kinds: { user: 2, assistant: 2, tool: 7, subtool: 0, context: 2, system: 1, compaction: 2, event: 2 },
      parts: { thinking: 1, reply: 2, action: 4 },
      skills: 4,
      mentioned: 2,
      called: 2,
    })
  })

  test("种类和技能自己的条件不算进芯片的数，文字照算", () => {
    expect(quickCounts(fixture, parseFilter("kind:compaction")).kinds.user).toBe(2)
    expect(quickCounts(fixture, parseFilter("login")).all).toBe(3)
  })
})

describe("facetCounts", () => {
  const fixture = index()

  test("每个值的行数，多的在前", () => {
    expect(facetCounts(fixture, [], "tool" as FacetField)).toEqual([
      { value: "skill", count: 2 },
      { value: "edit", count: 1 },
      { value: "grep", count: 1 },
    ])
    expect(facetCounts(fixture, [], "skill" as FacetField)).toEqual([{ value: "tdd", count: 3 }, { value: "writing-skills", count: 1 }])
  })

  test("不算这个分面自己的条件，算别的条件", () => {
    expect(facetCounts(fixture, parseFilter("kind:compaction"), "kind" as FacetField).map((entry) => entry.value)).toEqual([
      "tool",
      "assistant",
      "compaction",
      "context",
      "event",
      "user",
      "system",
    ])
    expect(facetCounts(fixture, parseFilter("skill:tdd"), "skill" as FacetField)).toEqual([
      { value: "tdd", count: 3 },
      { value: "writing-skills", count: 1 },
    ])
  })
})

describe("suggest", () => {
  const fixture = index()

  test("光标在空处或正在写字段名：按前缀列字段；不是一个字段的开头就不列", () => {
    expect(suggest(fixture, "", 0, []).map((item) => item.field)).toEqual([
      "kind",
      "part",
      "tool",
      "skill",
      "source",
      "event",
      "trigger",
      "status",
      "user",
      "assistant",
      "args",
      "result",
      "context",
    ])
    expect(suggest(fixture, "", 0, [])[7]).toEqual({ field: "status", count: 4 })
    expect(suggest(fixture, "gr sk", 5, []).map((item) => item.field)).toEqual(["skill"])
    expect(suggest(fixture, "error", 5, [])).toEqual([])
    expect(suggest(fixture, "foo:bar", 7, [])).toEqual([])
    expect(suggest(fixture, "kind:compaction ", 17, []).map((item) => item.field)).toContain("trigger")
  })

  test("写字段值时列这个分面的值和行数，按前缀过滤，不算这个分面自己的条件", () => {
    expect(suggest(fixture, "kind:co", 7, [])).toEqual([
      { field: "kind", value: "compaction", count: 2 },
      { field: "kind", value: "context", count: 2 },
    ])
    expect(suggest(fixture, "skill:", 6, parseFilter("skill:tdd"))).toEqual([
      { field: "skill", value: "tdd", count: 3 },
      { field: "skill", value: "writing-skills", count: 1 },
    ])
    expect(suggest(fixture, "grep tool:", 9, [])).toEqual([
      { field: "tool", value: "skill", count: 2 },
      { field: "tool", value: "edit", count: 1 },
      { field: "tool", value: "grep", count: 1 },
    ])
    expect(suggest(fixture, "result:err", 10, [])).toEqual([])
  })
})

describe("applySuggestion", () => {
  test("字段名补上冒号留着接着写；值补上后带一个空格，光标跟在后面；有空格的值加引号", () => {
    expect(applySuggestion("", 0, { field: "skill", count: 4 })).toEqual({ value: "skill:", caret: 6 })
    expect(applySuggestion("kind:co", 7, { field: "kind", value: "compaction", count: 2 })).toEqual({
      value: "kind:compaction ",
      caret: 16,
    })
    expect(applySuggestion("tool:", 5, { field: "tool", value: "web fetch", count: 1 })).toEqual({
      value: 'tool:"web fetch" ',
      caret: 17,
    })
  })

  test("只换掉光标所在的词", () => {
    expect(applySuggestion("grep kind:co ", 12, { field: "kind", value: "compaction", count: 2 })).toEqual({
      value: "grep kind:compaction  ",
      caret: 21,
    })
  })
})

describe("removeTokens / appendToken", () => {
  test("芯片点了再点：去掉这个字段的全部条件，其余的词留着", () => {
    expect(removeTokens("login kind:tool trigger:auto", ["kind"])).toBe("login trigger:auto")
    expect(removeTokens("kind:tool kind:user", ["kind", "skill"])).toBe("")
  })

  test("芯片点一下：在末尾加一个条件", () => {
    expect(appendToken("", "kind:user")).toBe("kind:user")
    expect(appendToken("login ", "kind:user")).toBe("login kind:user")
  })
})

describe("transitionFilter", () => {
  const terms: readonly Term[] = [{ field: "kind", value: "compaction" }]

  test("有条件就开着，换了一个查询揭示第一条命中；同一个查询再来一次不动；没有条件就关", () => {
    const first = transitionFilter(createFilterState(), { type: "query.changed", value: "kind:compaction", terms })
    expect(first.state).toEqual({ status: "on", value: "kind:compaction", terms })
    expect(first.effects).toEqual(["reveal-first"])
    expect(transitionFilter(first.state, { type: "query.changed", value: "kind:compaction", terms })).toEqual({
      state: first.state,
      effects: [],
    })
    const cleared = transitionFilter(first.state, { type: "query.changed", value: "   ", terms: [] })
    expect(cleared.state.status).toBe("off")
    expect(cleared.effects).toEqual([])
  })

  test("销毁后关着", () => {
    const ready = transitionFilter(createFilterState(), { type: "query.changed", value: "kind:compaction", terms }).state
    expect(transitionFilter(ready, { type: "disposed" }).state.status).toBe("off")
  })
})
