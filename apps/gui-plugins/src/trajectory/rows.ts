import type { SessionMessageInfo } from "@opencode/client/promise"

/** 自定义插件 `session-tracker` 记下的一次请求（`rpc.call` 的 `list` 里的一项）。 */
export type RequestRecord = {
  readonly seq: number
  readonly sessionID: string
  readonly agent: string
  readonly model: { readonly providerID: string; readonly id: string }
  readonly created: number
  /** 用的哪个头部版本，`head` 方法用它取全文。 */
  readonly head: string
  readonly messages: { readonly count: number; readonly hash: string; readonly bytes: number }
}

/** 带会话内序号的请求记录：`buildRows` 把排好序的全部记录依次编号，再随步骤行和事件行给出。 */
export type TrackedRequest = RequestRecord & {
  /** 会话内按时间排的第几个请求，从 1 起。 */
  readonly number: number
}

/** 一段发出去的内容里的文字（工具结果用）。形状不确定（字符串、`content` 字符串、`content` 片段数组），都认。 */

/** 一份请求头部（`rpc.call` 的 `head` 的返回）。 */
export type RequestHead = {
  readonly hash: string
  readonly system: readonly unknown[]
  readonly tools: Record<string, unknown>
  readonly options: Record<string, unknown>
  readonly bytes: number
  readonly refs: number
  readonly firstSeen: number
}

/**
 * 轨迹表的一行。表是平的，轮次靠 `turn` 行分组；`step` 和 `tool` 行各自带它要显示的数，
 * 界面不再回头读消息。每行的 `id` 在一个会话里唯一。
 */
export type Row =
  | {
      readonly kind: "turn"
      readonly id: string
      readonly index: number
      readonly created: number
      readonly text: string
      readonly messageID: string
      /** 这条消息附带的技能，正文很长，只记名字和字数。 */
      readonly skills: readonly { readonly name: string; readonly chars: number }[]
      /** 附带的文件数（图片、文档）。 */
      readonly files: number
    }
  | {
      /** 系统提示词行：这张表最前面出一行，点开看全文。后来变了由官方的系统消息行交代（那是上下文行）。 */
      readonly kind: "system"
      readonly id: string
      readonly hash: string
      readonly created: number
    }
  | {
      /**
       * 上下文行：不是用户打的、却进了模型消息列表的东西。官方 OpenCode 里这些都是会话消息：
       * 中途加载的下级 AGENTS.md、后台任务和子智能体的结果、提示词来源变化的通知、自动唤醒。
       */
      readonly kind: "context"
      readonly id: string
      readonly messageID: string
      readonly created: number
      /** 是哪一种，决定标签后面写什么。 */
      readonly source: ContextSource
      /** 来源的细节：路径、智能体名、唤醒名、变了的提示词来源；没有就为空。 */
      readonly detail: string
      readonly text: string
    }
  | {
      readonly kind: "step"
      readonly id: string
      readonly messageID: string
      readonly created: number
      /** 这一步是它所在轮次的第几步，从 1 起；第一条 `turn` 行之前的步骤也从 1 数。 */
      readonly step: number
      /** 首 token 的等待（毫秒），旧消息没有就是 undefined。 */
      readonly firstToken: number | undefined
      /** 这一步从发请求到工具跑完（或流结束）的时长。还在跑就是 undefined。 */
      readonly duration: number | undefined
      /** 这条助手消息从创建到流结束的毫秒数（`time.streamed` − 创建时间）；没有 `time.streamed` 就是 undefined。 */
      readonly replied: number | undefined
      readonly tokens: number | undefined
      readonly cost: number | undefined
      /** 失败时的错误文字。 */
      readonly error: string | undefined
      readonly text: string
      /** 思考（reasoning 片段）的文字预览。 */
      readonly thinking: string
      readonly toolCount: number
      /** 这次请求发了什么；插件没记、或对不上就是 undefined。 */
      readonly request: TrackedRequest | undefined
    }
  | {
      readonly kind: "tool"
      readonly id: string
      readonly messageID: string
      readonly toolID: string
      readonly name: string
      readonly status: "streaming" | "running" | "completed" | "error"
      readonly created: number
      /** 工具实际执行的时长；还没跑完就是 undefined。 */
      readonly duration: number | undefined
      /** 工具开始执行的时刻（毫秒时间戳）；没开始执行就是 undefined。 */
      readonly ran: number | undefined
      /** 工具执行结束的时刻（毫秒时间戳）；还没跑完就是 undefined。 */
      readonly completed: number | undefined
      readonly text: string
      /** 结果的预览；没跑完就是空。 */
      readonly result: string
      readonly error: string | undefined
    }
  | {
      /** 其他消息：压缩、切换模型、系统提示等，各占一行。 */
      readonly kind: "event"
      readonly id: string
      readonly messageID: string
      readonly label: Exclude<SessionMessageInfo["type"], "user" | "assistant"> | "request"
      readonly created: number
      readonly text: string
      readonly request: TrackedRequest | undefined
      /** 这一行代表了几条请求记录；重试时消息没变的记录合成一行。不出就是 1。 */
      readonly count?: number
    }
  | {
      /** 摘要行：一轮或一步的调用折起来后留在原地的占位。 */
      readonly kind: "summary"
      readonly id: string
      /** 折起来的是一轮还是一步的调用。 */
      readonly of: "turn" | "calls"
      /** 被折叠的那一轮或那一步的行 id。 */
      readonly target: string
      /** 折掉的步骤数（`of: "turn"` 时有，否则为 0）。 */
      readonly steps: number
      /** 折掉的工具调用名，按出现顺序（`of: "calls"` 时有，否则为空数组）。 */
      readonly toolNames: readonly string[]
    }

const PREVIEW = 120

/** 单行预览：空白压成一个空格，太长截断。 */
export function preview(text: string): string {
  const flat = text.replaceAll(/\s+/g, " ").trim()
  return flat.length > PREVIEW ? `${flat.slice(0, PREVIEW)}…` : flat
}

function totalTokens(tokens: { input: number; output: number; reasoning: number; cache: { read: number; write: number } }) {
  return tokens.input + tokens.output + tokens.reasoning + tokens.cache.read + tokens.cache.write
}

/** 工具参数里最能说明它在干什么的那一项；都没有就给整段参数。 */
export function toolText(input: Record<string, unknown> | undefined): string {
  if (!input) return ""
  for (const key of ["description", "command", "path", "file_path", "pattern", "query", "prompt", "url"]) {
    const value = input[key]
    if (typeof value === "string" && value.trim() !== "") return value
  }
  return JSON.stringify(input)
}

function errorText(error: { message?: string; data?: unknown } | undefined): string | undefined {
  if (!error) return undefined
  if (error.message) return error.message
  return typeof error.data === "string" ? error.data : JSON.stringify(error.data)
}

/** 内容片段里模型写的文字，拼成一段。 */
function partText(content: readonly { type: string; text?: string }[], type: string): string {
  return content
    .filter((part) => part.type === type && part.text)
    .map((part) => part.text)
    .join("\n")
}

function stepText(content: readonly { type: string; text?: string }[]): string {
  return partText(content, "text")
}

/** 一条发出去的消息里的文字。形状不确定（字符串、`content` 字符串、`content` 片段数组），都认。 */
export function messageText(message: unknown): string {
  if (typeof message === "string") return message
  if (typeof message !== "object" || message === null) return ""
  const record = message as { role?: unknown; content?: unknown }
  if (typeof record.content === "string") return record.content
  if (Array.isArray(record.content)) return stepText(record.content as { type: string; text?: string }[])
  return ""
}

function recordOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined
}

function textOf(value: unknown): string {
  return typeof value === "string" ? value : ""
}

export type ContextSource = "instruction" | "background" | "subagent" | "notice" | "automation" | "other"

/**
 * 一条上下文消息是哪一种、细节是什么。官方没有统一的类型字段，靠 `metadata` 里的标记认：
 * `instruction.paths`（下级 AGENTS.md）、`source`（后台任务、子智能体）、`notice` 加 `instructionSources`
 * （提示词来源变了）。都认不出时用官方给的 `description`。
 */
function contextSource(
  metadata: Record<string, unknown> | undefined,
  description: string | undefined,
): { source: ContextSource; detail: string } {
  const paths = recordOf(metadata?.instruction)?.paths
  if (Array.isArray(paths)) return { source: "instruction", detail: paths.map(textOf).filter(Boolean).join(", ") }
  const origin = textOf(metadata?.source)
  if (origin === "shell") return { source: "background", detail: "" }
  if (origin === "subagent") return { source: "subagent", detail: textOf(metadata?.agent) }
  const sources = metadata?.instructionSources
  if (textOf(metadata?.notice) === "instructions" && Array.isArray(sources)) {
    return { source: "notice", detail: sources.map(textOf).filter(Boolean).join(", ") }
  }
  return { source: "other", detail: description ?? "" }
}

/**
 * 会话消息加请求记录 → 轨迹表的行，按时间先后排。
 *
 * - 一条用户消息开一个轮次，前面插一行 `turn`。
 * - 一条助手消息是一个步骤：一行 `step`（助手消息），然后它里面的每个工具片段单独成一行。
 *   步骤带它在轮次里的序号和它那次请求（带会话内的请求号）。
 * - 表的最前面出一行 `system`（初始系统提示词）。
 * - 请求记录按时间排好依次编号（第 1 个是 1），再对到步骤：每条记录归给创建时间不晚于它的
 *   下一条还没认领的助手消息。对不上的（压缩、起标题的请求，或者助手消息还没出来）变成一行
 *   `request` 事件行；消息没变的连续记录（限流重试）合成一行。
 */
export function buildRows(messages: readonly SessionMessageInfo[], records: readonly RequestRecord[]): Row[] {
  const rows: Row[] = []
  const pending = [...records].sort((a, b) => a.created - b.created || a.seq - b.seq)
  // 请求号跟着排好序的记录走：后面分给它的步骤行或事件行的都是带号的。
  const tracked: readonly TrackedRequest[] = pending.map((record, index) => ({ ...record, number: index + 1 }))
  let claimed = 0
  let turn = 0
  let stepInTurn = 0

  // 比最早一条已加载消息还早的请求对不到任何一步（更早的消息还没加载）。两条以上合成一行，免得一排"其他请求"。
  const firstCreated = messages[0]?.time.created
  if (firstCreated !== undefined) {
    const before = claimed
    while (claimed < tracked.length && tracked[claimed]!.created < firstCreated) claimed++
    if (claimed - before > 1) {
      rows.push({
        kind: "event",
        id: "request/earlier",
        messageID: "",
        label: "request",
        created: tracked[before]!.created,
        text: String(claimed - before),
        request: undefined,
      })
    } else {
      claimed = before
    }
  }

  for (const message of messages) {
    const created = message.time.created

    // 这条消息之前发出去、却没有对应助手消息的请求。助手消息认领其中最晚的一条。
    let upto = claimed
    while (upto < tracked.length && tracked[upto]!.created <= created) upto++

    if (claimed < upto && message.type !== "assistant") {
      rows.push(...requestEvents(tracked.slice(claimed, upto), message.id))
      claimed = upto
    }

    if (message.type === "user") {
      // 自动唤醒（定时任务）是系统替用户发的，不算一轮。
      const automation = recordOf(recordOf(message.metadata)?.automation)
      if (automation) {
        rows.push({
          kind: "context",
          id: `context/${message.id}`,
          messageID: message.id,
          created,
          source: "automation",
          detail: textOf(automation.name),
          text: preview(message.text),
        })
        continue
      }
      turn++
      stepInTurn = 0
      rows.push({
        kind: "turn",
        id: `turn/${message.id}`,
        index: turn,
        created,
        text: preview(message.text),
        messageID: message.id,
        skills: (message.skills ?? []).map((skill) => ({ name: skill.name, chars: (skill.text ?? "").length })),
        files: message.files?.length ?? 0,
      })
      continue
    }

    if (message.type === "assistant") {
      // 紧挨着这条消息的请求就是它的；比它更早、没被认领的是别的请求（压缩、起标题）。
      rows.push(...requestEvents(tracked.slice(claimed, Math.max(claimed, upto - 1)), message.id))
      const request = upto > claimed ? tracked[upto - 1] : undefined
      claimed = upto
      const tools = message.content.filter((part) => part.type === "tool")
      const duration =
        message.time.completed !== undefined || message.time.streamed !== undefined
          ? (message.time.completed ?? message.time.streamed!) - created
          : undefined
      const replied = message.time.streamed !== undefined ? message.time.streamed - created : undefined

      stepInTurn++
      rows.push({
        kind: "step",
        id: `step/${message.id}`,
        messageID: message.id,
        created,
        step: stepInTurn,
        firstToken:
          message.time.firstToken !== undefined ? message.time.firstToken - created : undefined,
        duration,
        replied,
        tokens: message.tokens ? totalTokens(message.tokens) : undefined,
        cost: message.cost,
        error: errorText(message.error),
        /** 没写文字只调了工具时为空，界面拿思考的文字当标题。 */
        text: preview(stepText(message.content)),
        thinking: preview(partText(message.content, "reasoning")),
        toolCount: tools.length,
        request,
      })

      for (const tool of tools) {
        const state = tool.state
        const input = state.status === "streaming" ? undefined : state.input
        const output = state.status === "completed" || state.status === "error" ? state.content : undefined
        rows.push({
          kind: "tool",
          id: `tool/${message.id}/${tool.id}`,
          messageID: message.id,
          toolID: tool.id,
          name: tool.name,
          status: state.status,
          created: tool.time.created,
          duration:
            tool.time.completed !== undefined ? tool.time.completed - (tool.time.ran ?? tool.time.created) : undefined,
          ran: tool.time.ran,
          completed: tool.time.completed,
          text: preview(toolText(input)),
          result: preview(messageText({ content: output })),
          error: state.status === "error" ? errorText(state.error) : undefined,
        })
      }
      continue
    }

    if (message.type === "synthetic" || message.type === "system") {
      const metadata = recordOf(message.metadata)
      const source = contextSource(metadata, message.description)
      rows.push({
        kind: "context",
        id: `context/${message.id}`,
        messageID: message.id,
        created,
        source: source.source,
        detail: source.detail,
        text: preview(message.text || message.description || ""),
      })
      continue
    }

    rows.push({
      kind: "event",
      id: `event/${message.id}`,
      messageID: message.id,
      label: message.type,
      created,
      text: preview(eventText(message)),
      request: undefined,
    })
  }

  rows.push(...requestEvents(tracked.slice(claimed), ""))

  // 系统提示词是整张表的表头：取最早一条请求记录的头部，永远排在第一行。
  // 不用"第一条对得上助手消息的请求"——已加载的页可能从会话中间开始，那时它会在很下面，甚至这一页里没有。
  const first = tracked[0]
  if (first) rows.unshift({ kind: "system", id: `system/${first.head}`, hash: first.head, created: first.created })

  return rows
}

/**
 * 没对上任何一步的请求记录 → 事件行。限流重试时每次尝试都发一次请求、消息一字不变，
 * 这样的连续记录合成一行，`count` 写明合了几条。
 */
function requestEvents(records: readonly TrackedRequest[], messageID: string): Row[] {
  const rows: Extract<Row, { kind: "event" }>[] = []
  for (const record of records) {
    const previous = rows.at(-1)
    const last = previous?.request
    if (previous && last && last.messages.hash === record.messages.hash) {
      rows[rows.length - 1] = { ...previous, count: (previous.count ?? 1) + 1 }
      continue
    }
    rows.push({
      kind: "event",
      id: `request/${record.seq}`,
      messageID,
      label: "request",
      created: record.created,
      text: "",
      request: record,
      count: 1,
    })
  }
  return rows
}

/** 其他消息的单行摘要。 */
function eventText(message: Exclude<SessionMessageInfo, { type: "user" | "assistant" }>): string {
  switch (message.type) {
    case "compaction":
      return message.status === "failed" ? (errorText(message.error) ?? "") : message.summary
    case "idle":
      return message.error ? (errorText(message.error) ?? "") : message.outcome
    case "shell":
      return message.command
    case "skill":
    case "synthetic":
    case "system":
      return message.text
    case "model-switched":
      return message.model.id
    case "agent-switched":
      return message.agent
    case "location-switched":
      return ""
  }
}

type Source = { key: string; chars: number; text: string }

/**
 * 请求头部的系统提示词，按来源拆开。一段文字可以带一份来源清单
 * （`metadata.experimental.instructions`，`{ key, text }` 的数组：运行规则、项目 `AGENTS.md`、日期、环境各一项），
 * 清单里每项一个来源；没有清单的段自成一项。清单形状不对时退回整段文字。
 */
export function headSummary(head: RequestHead): { sources: Source[]; tools: number; options: Record<string, unknown> } {
  const sources = head.system.flatMap((part, index) => {
    const item = part as { text?: unknown; metadata?: { experimental?: { instructions?: unknown } } }
    const list = item.metadata?.experimental?.instructions
    if (Array.isArray(list)) {
      const named = list.flatMap((entry) => {
        const source = entry as { key?: unknown; text?: unknown } | null
        return typeof source?.key === "string" && typeof source.text === "string" ? [{ key: source.key, chars: source.text.length, text: source.text }] : []
      })
      if (named.length > 0) return named
    }
    const text = typeof item.text === "string" ? item.text : ""
    return [{ key: unnamedSource(text, index), chars: text.length, text }]
  })
  return { sources, tools: Object.keys(head.tools).length, options: head.options }
}

/**
 * 没有来源清单的段官方不给名字，按内容认：运行规则、模型信息、工作区提示。认不出的按序号叫 `part-N`。
 */
function unnamedSource(text: string, index: number): string {
  if (text.startsWith("You are an AI agent")) return "core/harness"
  if (text.startsWith("# Your Model")) return "core/model"
  if (text.includes("`execute`") && text.includes("worktree")) return "core/worktree"
  return `part-${index + 1}`
}
