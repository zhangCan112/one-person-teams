import { describe, expect, test } from "bun:test"
import type { SessionMessageInfo } from "@opencode/client/promise"
import { decodePrompt, promptLoad, promptRevision, type PromptInfo, type PromptLoad, toolDefinition } from "./prompt"

/** 工具项的 `text` 在官方返回里是一段 JSON 字符串：`{ name, description, inputSchema }`。 */
const toolText = (name: string, description: string): string =>
  JSON.stringify({ name, description, inputSchema: { type: "object", properties: { path: { type: "string" } } } })

/** 本机实测的返回形状（数字和文本有删减，形状一致）。 */
const live = {
  sessionID: "ses_1",
  throughSeq: 3644,
  prompt: {
    source: "live",
    system: [
      { label: "Base harness prompt", source: "core/system", chars: 1808, tokens: 452, text: "You are an AI agent running in OpenCode." },
      { label: "Model identity", source: "plugin/identity", chars: 83, tokens: 21, text: "# Your Model\n- Name: GLM-5.4" },
      { label: "E:\\one-person-teams\\AGENTS.md", source: "core/instructions", chars: 1940, tokens: 485, text: "Instructions from: E:\\one-person-teams\\AGENTS.md" },
    ],
    tools: [
      { label: "edit", source: "tool/edit", chars: 1505, tokens: 430, text: toolText("edit", "Edit a file") },
      { label: "read", source: "tool/read", chars: 800, tokens: 200, text: toolText("read", "Read a file") },
    ],
  },
  window: {
    measured: 61387,
    limit: 1000000,
    compactionTrigger: 850000,
    reserve: 150000,
    lastOutput: 602,
    lastReasoning: 24,
    model: { id: "glm-5.4", providerID: "zhipuai-coding-plan", variant: "low" },
  },
}

/** 官方接口不带 `includeText` 时，每一段都没有 `text` 字段。 */
const noText = {
  ...live,
  prompt: {
    ...live.prompt,
    system: live.prompt.system.map(({ text: _text, ...part }) => part),
    tools: live.prompt.tools.map(({ text: _text, ...part }) => part),
  },
}

describe("decodePrompt", () => {
  test("正常的返回整理成界面要的形状", () => {
    expect(decodePrompt(live)).toEqual({
      source: "live",
      throughSeq: 3644,
      system: [
        { source: "core/system", label: "Base harness prompt", chars: 1808, tokens: 452, text: "You are an AI agent running in OpenCode." },
        { source: "plugin/identity", label: "Model identity", chars: 83, tokens: 21, text: "# Your Model\n- Name: GLM-5.4" },
        { source: "core/instructions", label: "E:\\one-person-teams\\AGENTS.md", chars: 1940, tokens: 485, text: "Instructions from: E:\\one-person-teams\\AGENTS.md" },
      ],
      tools: [
        { name: "edit", description: "Edit a file", schema: { type: "object", properties: { path: { type: "string" } } }, chars: 1505, tokens: 430 },
        { name: "read", description: "Read a file", schema: { type: "object", properties: { path: { type: "string" } } }, chars: 800, tokens: 200 },
      ],
      model: { id: "glm-5.4", providerID: "zhipuai-coding-plan", variant: "low" },
      window: { measured: 61387, limit: 1000000, compactionTrigger: 850000, reserve: 150000 },
    })
  })

  test("没带 text 时系统提示词没有全文，工具只剩计数", () => {
    const prompt = decodePrompt(noText)
    expect(prompt?.system).toHaveLength(3)
    for (const part of prompt?.system ?? []) expect(part.text).toBeUndefined()
    const edit = toolDefinition(prompt, "edit")
    expect(edit?.name).toBe("edit")
    expect(edit?.description).toBe("")
    expect(edit?.schema).toBeUndefined()
    expect(edit?.chars).toBe(1505)
    expect(edit?.tokens).toBe(430)
  })

  test("顶层形状不对就整体不认", () => {
    expect(decodePrompt(undefined)).toBeUndefined()
    expect(decodePrompt("junk")).toBeUndefined()
    expect(decodePrompt(42)).toBeUndefined()
    expect(decodePrompt([live])).toBeUndefined()
    expect(decodePrompt({ window: live.window })).toBeUndefined()
    expect(decodePrompt({ prompt: live.prompt })).toBeUndefined()
    expect(decodePrompt({ ...live, prompt: "x" })).toBeUndefined()
    expect(decodePrompt({ ...live, window: "x" })).toBeUndefined()
  })

  test("窗口上限不对只影响它自己：系统提示词和工具照常，上限记为未知", () => {
    const limit = (value: unknown): PromptInfo | undefined => decodePrompt({ ...live, window: { ...live.window, limit: value } })
    expect(limit("1000000")?.window.limit).toBeUndefined()
    expect(limit(-1)?.window.limit).toBeUndefined()
    expect(limit(Number.POSITIVE_INFINITY)?.window.limit).toBeUndefined()
    expect(limit(Number.NaN)?.window.limit).toBeUndefined()
    expect(limit(undefined)?.window.limit).toBeUndefined()
    expect(limit("1000000")?.system).toHaveLength(3)
    expect(limit("1000000")?.tools).toHaveLength(2)
    // 0 是官方给的「没有上限」，照实保留，由界面换成说明文字。
    expect(limit(0)?.window.limit).toBe(0)
  })

  test("一条坏数据不弄垮整表", () => {
    // `source` 不是字符串的系统提示词段丢掉，其余留下。
    const badSystem = { label: "broken", source: 123, chars: 1, tokens: 1, text: "x" }
    const prompt = decodePrompt({ ...live, prompt: { ...live.prompt, system: [live.prompt.system[0], badSystem, live.prompt.system[2]] } })
    expect(prompt?.system.map((part) => part.source)).toEqual(["core/system", "core/instructions"])

    // 两项都是空串的丢掉；只空一项的留下。
    const empties = decodePrompt({
      ...live,
      prompt: { ...live.prompt, system: [{ label: "", source: "" }, { label: "", source: "core/date", chars: 0, tokens: 0 }] },
    })
    expect(empties?.system.map((part) => part.source)).toEqual(["core/date"])

    // `text` 不是 JSON 的工具留下，但描述为空、Schema 是 undefined；其余工具不受影响。
    const badTools = decodePrompt({
      ...live,
      prompt: { ...live.prompt, tools: [{ label: "edit", source: "tool/edit", chars: 1, tokens: 1, text: "not json {" }, live.prompt.tools[1]] },
    })
    expect(badTools?.tools.map((tool) => tool.name)).toEqual(["edit", "read"])
    expect(badTools?.tools[0]?.description).toBe("")
    expect(badTools?.tools[0]?.schema).toBeUndefined()
    expect(badTools?.tools[1]?.description).toBe("Read a file")

    // 没有名字的工具项丢掉，不管是一空串还是别的形状。
    const unnamed = decodePrompt({ ...live, prompt: { ...live.prompt, tools: [{ label: "", source: "tool/x", chars: 1, tokens: 1 }, 42] } })
    expect(unnamed?.tools).toEqual([])
  })

  test("工具的 text 解析不出来就只剩空描述", () => {
    const prompt = decodePrompt({
      ...live,
      prompt: {
        ...live.prompt,
        tools: [
          { label: "array", source: "tool/a", chars: 1, tokens: 1, text: "[1,2]" },
          { label: "bare", source: "tool/b", chars: 1, tokens: 1, text: JSON.stringify({ name: "bare" }) },
          { label: "typed", source: "tool/c", chars: 1, tokens: 1, text: JSON.stringify({ name: "typed", description: 5, inputSchema: { type: "string" } }) },
        ],
      },
    })
    expect(prompt?.tools[0]).toEqual({ name: "array", description: "", schema: undefined, chars: 1, tokens: 1 })
    expect(prompt?.tools[1]).toEqual({ name: "bare", description: "", schema: undefined, chars: 1, tokens: 1 })
    expect(prompt?.tools[2]).toEqual({ name: "typed", description: "", schema: { type: "string" }, chars: 1, tokens: 1 })
  })

  test("source 是别的值时当 estimated，缺的字段按默认值", () => {
    const source = (value: unknown): "live" | "estimated" | undefined =>
      decodePrompt({ ...live, prompt: { ...live.prompt, source: value } })?.source
    expect(source("live")).toBe("live")
    expect(source("estimated")).toBe("estimated")
    expect(source("guess")).toBe("estimated")
    expect(source(42)).toBe("estimated")
    expect(source(undefined)).toBe("estimated")

    const seq = (value: unknown): number | undefined => decodePrompt({ ...live, throughSeq: value })?.throughSeq
    expect(seq(3644)).toBe(3644)
    expect(seq(undefined)).toBe(0)
    expect(seq(-1)).toBe(0)
    expect(seq(1.5)).toBe(0)
    expect(seq("x")).toBe(0)

    const window = (value: Record<string, unknown>): PromptInfo | undefined =>
      decodePrompt({ ...live, window: { ...live.window, ...value } })
    expect(window({ measured: undefined })?.window.measured).toBe(0)
    expect(window({ measured: Number.NaN })?.window.measured).toBe(0)
    expect(window({ measured: "61k" })?.window.measured).toBe(0)
    expect(window({ compactionTrigger: undefined })?.window.compactionTrigger).toBeUndefined()
    expect(window({ compactionTrigger: -5 })?.window.compactionTrigger).toBeUndefined()
    expect(window({ reserve: "150k" })?.window.reserve).toBeUndefined()
    expect(window({ model: undefined })?.model).toBeUndefined()
    expect(window({ model: { id: "m" } })?.model).toBeUndefined()
    expect(window({ model: { id: "m", providerID: "p" } })?.model).toEqual({ id: "m", providerID: "p", variant: undefined })
    expect(window({ model: { id: "m", providerID: "p", variant: 5 } })?.model).toEqual({ id: "m", providerID: "p", variant: undefined })

    // `system`、`tools` 不是数组时当空数组。
    const lists = decodePrompt({ ...live, prompt: { source: "live", system: "nope", tools: null } })
    expect(lists?.system).toEqual([])
    expect(lists?.tools).toEqual([])
  })

  test("坏项里的计数退到 0，字符串计数不乱来", () => {
    const prompt = decodePrompt({
      ...live,
      prompt: {
        ...live.prompt,
        system: [
          { label: "date", source: "core/date", chars: "29", tokens: undefined },
          { label: "env", source: "core/environment", chars: 380, tokens: 95 },
        ],
      },
    })
    expect(prompt?.system[0]).toEqual({ source: "core/date", label: "date", chars: 0, tokens: 0, text: undefined })
    expect(prompt?.system[1]).toEqual({ source: "core/environment", label: "env", chars: 380, tokens: 95, text: undefined })
  })
})

describe("promptLoad", () => {
  const other = { ...live, sessionID: "ses_2", window: { ...live.window, measured: 1 } }
  /** 读到的提示词；不是 ready 时是 undefined。 */
  const infoOf = (load: PromptLoad) => (load.status === "ready" ? load.info : undefined)

  test("这个会话的返回体读到了就是 ready", () => {
    const load = promptLoad(live, undefined, "ses_1")
    expect(load.status).toBe("ready")
    expect(infoOf(load)).toEqual(decodePrompt(live))
  })

  test("别的会话的返回体绝不当成这个会话的：换了会话后还在读", () => {
    // `createLatest` 的 `latest` 在换会话后的重读期间还留着上一个会话的返回体。
    expect(promptLoad(other, undefined, "ses_1")).toEqual({ status: "loading" })
    expect(promptLoad(other, new Error("boom"), "ses_1")).toEqual({ status: "failed" })
  })

  test("没有返回体时：读失败是 failed，否则还在读", () => {
    expect(promptLoad(undefined, undefined, "ses_1")).toEqual({ status: "loading" })
    expect(promptLoad(undefined, new Error("boom"), "ses_1")).toEqual({ status: "failed" })
    // 不是对象的返回体和没有一样。
    expect(promptLoad("junk", undefined, "ses_1")).toEqual({ status: "loading" })
    expect(promptLoad(null, new Error("boom"), "ses_1")).toEqual({ status: "failed" })
  })

  test("会话还没有 id 时谁的返回体都不算", () => {
    expect(promptLoad(live, undefined, undefined)).toEqual({ status: "loading" })
    expect(promptLoad(live, new Error("boom"), undefined)).toEqual({ status: "failed" })
  })

  test("这个会话读到过一次，之后的重读失败仍留着上一次读到的", () => {
    const load = promptLoad(live, new Error("boom"), "ses_1")
    expect(load.status).toBe("ready")
    expect(infoOf(load)).toEqual(decodePrompt(live))
  })

  test("返回体是这个会话的但形状不对，按读不到处理，不一直转圈", () => {
    expect(promptLoad({ sessionID: "ses_1" }, undefined, "ses_1")).toEqual({ status: "failed" })
  })
})

describe("promptRevision", () => {
  const user = { id: "msg_1", type: "user", time: { created: 1 } } as unknown as SessionMessageInfo
  const assistant = (streamed?: number, completed?: number) =>
    ({ id: "msg_2", type: "assistant", time: { created: 2, streamed, completed } }) as unknown as SessionMessageInfo

  test("没有消息时是空串；最后一条不是助手消息时只看它的 id", () => {
    expect(promptRevision(undefined)).toBe("")
    expect(promptRevision(user)).toBe("msg_1")
  })

  test("助手消息流完才换依据：流式途中不变，补上 streamed、completed 各变一次", () => {
    const streaming = promptRevision(assistant())
    expect(streaming).toBe(promptRevision(assistant()))
    expect(promptRevision(assistant(5))).not.toBe(streaming)
    expect(promptRevision(assistant(5, 9))).not.toBe(promptRevision(assistant(5)))
    // 两个时刻都定了之后，后面的更新不再换依据。
    expect(promptRevision(assistant(5, 9))).toBe(promptRevision(assistant(5, 9)))
  })
})

describe("toolDefinition", () => {
  const prompt = decodePrompt(live)

  test("按名字找定义，找不到返回 undefined", () => {
    expect(toolDefinition(prompt, "edit")).toEqual({
      name: "edit",
      description: "Edit a file",
      schema: { type: "object", properties: { path: { type: "string" } } },
      chars: 1505,
      tokens: 430,
    })
    expect(toolDefinition(prompt, "read")?.name).toBe("read")
    expect(toolDefinition(prompt, "write")).toBeUndefined()
  })

  test("没有提示词就返回 undefined", () => {
    expect(toolDefinition(undefined, "edit")).toBeUndefined()
  })
})
