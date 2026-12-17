import type { SessionMessageInfo } from "@opencode/client/promise"
import { resolveCost, type ModelPrice, type ModelPriceRef } from "@opencode/plugin/gui"

/** 压缩事件的触发方式：主动压缩、官方自动压缩、手动 `/compact`。 */
export type CompactionTrigger = "proactive" | "auto" | "manual"

/** 压缩行种类标签对应的文案键；账本与检查器头共用。 */
export function compactionKindKey(
  trigger: CompactionTrigger | undefined,
): "kind.compacted" | "kind.compacted.proactive" | "kind.compacted.auto" | "kind.compacted.manual" {
  if (trigger === "proactive") return "kind.compacted.proactive"
  if (trigger === "auto") return "kind.compacted.auto"
  if (trigger === "manual") return "kind.compacted.manual"
  return "kind.compacted"
}

const COMPACT_TOOL_NAME = "compact_context"
const PROACTIVE_COMPACTION_SOURCE = "proactive-compaction"
const COMPACT_TOOL_REFUSED = new Set(["disabled", "subagent", "unavailable", "failed"])

/**
 * 向前检查紧邻的上一个助手步骤是否发起了 `compact_context` 主动压缩。
 * 遇到用户消息、空闲或更早的压缩就停：那说明这次压缩发生在之后的独立时机（例如手动 `/compact`），
 * 不能归到早先的 `compact_context` 调用上。
 */
function precededByProactiveTool(messages: readonly SessionMessageInfo[], index: number): boolean {
  for (let i = index - 1; i >= 0; i--) {
    const prev = messages[i]!
    if (prev.type === "user" || prev.type === "idle" || prev.type === "compaction") return false
    if (prev.type !== "assistant") continue
    return prev.content.some((part) => {
      if (part.type !== "tool" || part.name !== COMPACT_TOOL_NAME) return false
      if (part.state.status !== "completed") return false
      const outcome = textOf(recordOf(part.state.metadata)?.outcome)
      return !COMPACT_TOOL_REFUSED.has(outcome)
    })
  }
  return false
}

/**
 * 判定一条压缩消息的触发方式（全部取自官方消息字段）：
 * 1. `metadata.source === "proactive-compaction"` → 主动压缩（精确标记）；
 * 2. `reason === "auto"` → 官方自动压缩（硬阈值兜底）；
 * 3. `reason === "manual"` 且紧邻前一个助手步骤发起了 `compact_context` → 主动压缩（兼容运行中或旧记录未落 metadata）；
 * 4. 其余 `reason === "manual"` → 手动压缩（`/compact` 等）。
 */
export function compactionTrigger(
  messages: readonly SessionMessageInfo[],
  index: number,
): CompactionTrigger | undefined {
  const message = messages[index]
  if (!message || message.type !== "compaction") return undefined
  if (textOf(recordOf(message.metadata)?.source) === PROACTIVE_COMPACTION_SOURCE) return "proactive"
  if (message.reason === "auto") return "auto"
  if (message.reason === "manual") return precededByProactiveTool(messages, index) ? "proactive" : "manual"
  return undefined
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
      /** 单行预览（搜索、摘要和旧调用方用）。 */
      readonly text: string
      /** 完整的用户消息正文，账本的用户卡片显示它。 */
      readonly body: string
      readonly messageID: string
      /** 这条消息附带的技能，正文很长，只记名字和字数。 */
      readonly skills: readonly { readonly name: string; readonly chars: number }[]
      /** 附带的文件数（图片、文档）。 */
      readonly files: number
    }
  | {
      /** 系统提示词行：官方接口当前给的系统提示词和工具定义；表里有步骤就在最前面出一行。 */
      readonly kind: "system"
      readonly id: string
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
      /** 助手正文的单行预览（标签、摘要和旧调用方用）。 */
      readonly text: string
      /** 完整的助手回复正文（text 片段），账本的「回复」卡片显示它。 */
      readonly reply: string
      /** 思考（reasoning 片段）的单行预览。 */
      readonly thinking: string
      /** 完整的思考文字（reasoning 片段），账本的「思考」卡片显示它。 */
      readonly reasoning: string
      /** 这一步的推理 token（思考）；官方没有报告时是 undefined。 */
      readonly reasoningTokens: number | undefined
      /** 这一步的可见输出 token（正文 + 工具调用参数）；官方没有报告时是 undefined。 */
      readonly outputTokens: number | undefined
      /** 这一步所有思考片段从开始到结束的毫秒数之和；没有计时就是 undefined。 */
      readonly reasoningDuration: number | undefined
      readonly toolCount: number
      /** 这一步是会话里按时间排的第几次模型请求，从 1 起；每一步就是一次请求。 */
      readonly requestNumber: number
      /**
       * 这条消息是同一步的第几次尝试。只有重试之后仍然失败的那一次才带（官方消息的 `retry.attempt`，
       * 实测都不小于 2）；第一次尝试和最终成功的那一次没有这个数。
       */
      readonly attempt: number | undefined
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
      /** 后台 subagent 调用启动的子会话 id（结果里写着时才有）。 */
      readonly child?: string
    }
  | {
      /**
       * 子调用行：子会话里的一次工具调用，缩进挂在父会话对应的那次 subagent 调用下面。
       * 行 id 带子会话的 id，在父会话的表里唯一。
       */
      readonly kind: "subtool"
      readonly id: string
      /** 挂在下面的是哪一次调用（父会话里那条调用行的 id）。 */
      readonly call: string
      /** 子会话的 id。 */
      readonly sessionID: string
      /** 这条工具调用所在的子会话消息。 */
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
      readonly label: Exclude<SessionMessageInfo["type"], "user" | "assistant">
      readonly created: number
      readonly text: string
      /** 压缩事件的触发方式；非压缩事件或旧记录缺字段时为 undefined。 */
      readonly compaction?: CompactionTrigger | undefined
    }
  | {
      /** 摘要行：一轮或一步的调用折起来后留在原地的占位。 */
      readonly kind: "summary"
      readonly id: string
      /** 折起来的是一轮、一步的调用、完整过程里多出来的行动，还是一次调用的子调用。 */
      readonly of: "turn" | "calls" | "more" | "subcalls"
      /** 被折叠的那一轮、那一步或那次调用的行 id。 */
      readonly target: string
      /** 折掉的步骤数（`of: "turn"` 时有，否则为 0）。 */
      readonly steps: number
      /** 折掉的工具调用名，按出现顺序（`of: "calls"`、`"subcalls"` 时有，否则为空数组）。 */
      readonly toolNames: readonly string[]
    }

/**
 * 一行的种类：账本的种类标签和筛选的 `kind:` 共用这一条规则。步骤行按 `stepKind` 分「助手」和「工具」，
 * 压缩事件自成一类，其余事件是一类；摘要行没有种类。
 */
export type RowKind = "user" | "assistant" | "tool" | "subtool" | "context" | "system" | "compaction" | "event"

export function rowKind(row: Row): RowKind | undefined {
  switch (row.kind) {
    case "turn":
      return "user"
    case "step":
      return stepKind(row) === "tool" ? "tool" : "assistant"
    case "tool":
    case "subtool":
      return row.kind
    case "context":
      return "context"
    case "system":
      return "system"
    case "event":
      return row.label === "compaction" ? "compaction" : "event"
    case "summary":
      return undefined
  }
}

export type StepRow = Extract<Row, { kind: "step" }>

/** 步骤行在账本里显示的正文是哪一种。 */
export type StepTitle = "text" | "thinking" | "tools" | "none"

/**
 * 步骤行的正文：写了字显示文字，只有思考显示思考，只调了工具才写「仅工具调用」。
 * 和种类标签（`stepKind`）是同一条规则：思考过又调了工具的步骤算「助手」，正文就是它的思考。
 */
export function stepTitle(row: StepRow): StepTitle {
  if (row.text) return "text"
  if (row.thinking) return "thinking"
  return row.toolCount > 0 ? "tools" : "none"
}

/**
 * 步骤行的种类标签：写了文字或有思考的是「助手」，只调了工具的是「工具」。
 * 两者都是助手消息、各占一行，但读者要一眼分得出哪一步在思考、哪一步只在调用。
 */
export function stepKind(row: StepRow): "assistant" | "tool" {
  return stepTitle(row) === "tools" ? "tool" : "assistant"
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

/**
 * 这一步的思考耗时：每个 reasoning 片段带 `time.created` / `time.completed`，
 * 把所有有时刻的片段时长相加。老消息或中断的片段没有完成时刻，就不计；一个都没有就是 undefined。
 */
function reasoningMillis(content: readonly unknown[]): number | undefined {
  let total = 0
  let seen = false
  for (const part of content) {
    if (typeof part !== "object" || part === null) continue
    const record = part as { type?: unknown; time?: { created?: unknown; completed?: unknown } }
    if (record.type !== "reasoning" || !record.time) continue
    const created = record.time.created
    const completed = record.time.completed
    if (typeof created !== "number" || typeof completed !== "number") continue
    total += Math.max(0, completed - created)
    seen = true
  }
  return seen ? total : undefined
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

/**
 * 包在 `<system-reminder>` 标签里的话只留里面的话（别的项目里有这种合成消息：没有 metadata，
 * 正文是「用户打开了某个文件」之类的提醒）；只是提到这个标签的正文原样返回。
 */
function unwrapReminder(text: string): string {
  return text.replace(/^\s*<system-reminder>\s*([\s\S]*?)\s*<\/system-reminder>\s*/, "$1")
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
 * 会话消息 → 轨迹表的行，按时间先后排。
 *
 * - 一条用户消息开一个轮次，前面插一行 `turn`。
 * - 一条助手消息是一个步骤：一行 `step`（助手消息），然后它里面的每个工具片段单独成一行。
 *   每一步就是一次模型请求：步骤带它在轮次里的序号和会话里按时间排的请求号；
 *   留着重试记录的消息还带它是第几次尝试。
 * - 表里有至少一个步骤时，最前面放一行 `system`（官方接口当前给的系统提示词和工具定义）。
 */
export function buildRows(
  messages: readonly SessionMessageInfo[],
  priceOf?: (model: ModelPriceRef) => ModelPrice | undefined,
): Row[] {
  const rows: Row[] = []
  let requests = 0
  let turn = 0
  let stepInTurn = 0

  for (let index = 0; index < messages.length; index++) {
    const message = messages[index]!
    const created = message.time.created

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
        body: message.text,
        messageID: message.id,
        skills: (message.skills ?? []).map((skill) => ({ name: skill.name, chars: (skill.text ?? "").length })),
        files: message.files?.length ?? 0,
      })
      continue
    }

    if (message.type === "assistant") {
      requests++
      const tools = message.content.filter((part) => part.type === "tool")
      const duration =
        message.time.completed !== undefined || message.time.streamed !== undefined
          ? (message.time.completed ?? message.time.streamed!) - created
          : undefined
      const replied = message.time.streamed !== undefined ? message.time.streamed - created : undefined

      const price = message.model ? priceOf?.({ providerID: message.model.providerID, modelID: message.model.id }) : undefined
      const resolved = resolveCost({ officialCost: message.cost, tokens: message.tokens, price })
      const stepCost = resolved.kind === "actual" || resolved.kind === "reference" ? resolved.amount : message.cost

      stepInTurn++
      const reply = stepText(message.content)
      const reasoning = partText(message.content, "reasoning")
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
        cost: stepCost,
        error: errorText(message.error),
        text: preview(reply),
        reply,
        thinking: preview(reasoning),
        reasoning,
        reasoningTokens: message.tokens?.reasoning,
        outputTokens: message.tokens?.output,
        reasoningDuration: reasoningMillis(message.content),
        toolCount: tools.length,
        requestNumber: requests,
        attempt: message.retry?.attempt,
      })

      for (const tool of tools) {
        rows.push({
          kind: "tool",
          id: `tool/${message.id}/${tool.id}`,
          messageID: message.id,
          toolID: tool.id,
          ...toolFields(tool),
          // 后台 subagent 调用的结果里写着它启动的子会话（「sessionID: ses_…」），配对子调用时直接认。
          ...(tool.name === "subagent" && subagentSession(tool) ? { child: subagentSession(tool) } : {}),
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
        text: preview(unwrapReminder(message.text) || message.description || ""),
      })
      continue
    }

    const compaction = message.type === "compaction" ? compactionTrigger(messages, index) : undefined
    rows.push({
      kind: "event",
      id: `event/${message.id}`,
      messageID: message.id,
      label: message.type,
      created,
      text: preview(eventText(message)),
      ...(compaction !== undefined ? { compaction } : {}),
    })
  }

  // 系统提示词行是整张表的表头，代表官方接口当前给的系统提示词和工具定义；一个步骤都没有就不放。
  if (requests > 0) rows.unshift({ kind: "system", id: "system/prompt" })

  return rows
}

/** 一个工具片段在表里要显示的数：调用行和子调用行共用。 */
function toolFields(tool: ToolPart) {
  const state = tool.state
  const input = state.status === "streaming" ? undefined : state.input
  const output = state.status === "completed" || state.status === "error" ? state.content : undefined
  return {
    name: tool.name,
    status: state.status,
    created: tool.time.created,
    /** 工具实际执行的时长；还没跑完就是 undefined。 */
    duration: tool.time.completed !== undefined ? tool.time.completed - (tool.time.ran ?? tool.time.created) : undefined,
    /** 工具开始执行的时刻（毫秒时间戳）；没开始执行就是 undefined。 */
    ran: tool.time.ran,
    /** 工具执行结束的时刻（毫秒时间戳）；还没跑完就是 undefined。 */
    completed: tool.time.completed,
    text: preview(toolText(input)),
    /** 结果的预览；没跑完就是空。 */
    result: preview(messageText({ content: output })),
    error: state.status === "error" ? errorText(state.error) : undefined,
  }
}

type ToolPart = Extract<SessionMessageInfo, { type: "assistant" }>["content"][number] & { type: "tool" }

/** 配对子会话时要看的一个会话：它的 id、父会话和创建时刻。 */
export type SubSession = {
  readonly id: string
  readonly parentID?: string | undefined | undefined
  readonly time: { readonly created: number }
}

/** 后台子会话在调用「结束」（其实是把孩子启动起来）之后多久之内创建，就算这次调用的。 */
const SUBCALL_WINDOW = 2_000

/** 后台 subagent 调用的结果里写的子会话 id：「…(sessionID: ses_…)…」。没写就是 undefined。 */
function subagentSession(tool: ToolPart): string | undefined {
  if (tool.state.status !== "completed") return undefined
  return /\bsessionID:\s*(ses_\w+)/.exec(messageText({ content: tool.state.content }))?.[1]
}

/**
 * `rows` 里哪几次 subagent 调用挂着子会话：子会话 id → 父会话里那条调用行的 id。
 * 后台调用的结果里写着子会话的 id，直接认；没写的（别的执行方式）按时间配：一个子会话归给结束时刻在
 * 它创建之前、最接近的那次调用（实测孩子在调用结束后十几毫秒创建）。离哪次调用都太远的、
 * 父会话不是这个会话的不算。
 */
export function subcallTargets(
  rows: readonly Row[],
  sessionID: string,
  children: readonly SubSession[],
): ReadonlyMap<string, string> {
  const calls = rows.flatMap((row) => (row.kind === "tool" && row.name === "subagent" ? [row] : []))
  const targets = new Map<string, string>()
  const timed: typeof calls = []
  for (const call of calls) {
    if (call.child) targets.set(call.child, call.id)
    else if (call.child === undefined && call.completed !== undefined) timed.push(call)
  }
  for (const child of children) {
    // 页面刚加载时清单里可能有一条 id 为空的记录：那不是一个会话，不能拿空 id 去读消息。
    if (!child.id || child.parentID !== sessionID || targets.has(child.id)) continue
    let call: Extract<Row, { kind: "tool" }> | undefined
    for (const candidate of timed) {
      const gap = child.time.created - candidate.completed!
      if (gap < -50 || gap > SUBCALL_WINDOW) continue
      if (call === undefined || gap < child.time.created - call.completed!) call = candidate
    }
    if (call !== undefined) targets.set(child.id, call.id)
  }
  return targets
}

/**
 * 子会话里的工具调用，缩进挂在父会话里对应的那次 subagent 调用下面（DSH 的 `subtool` 行）。
 * 哪个子会话归哪次调用见 `subcallTargets`；`messagesOf` 给出一个子会话已加载的消息，还没加载到就当空的。
 */
export function buildSubcalls(
  rows: readonly Row[],
  sessionID: string,
  children: readonly SubSession[],
  messagesOf: (childID: string) => readonly SessionMessageInfo[],
): Row[] {
  const targets = subcallTargets(rows, sessionID, children)
  const result: Row[] = []
  for (const [childID, call] of targets) {
    for (const message of messagesOf(childID)) {
      if (message.type !== "assistant") continue
      for (const tool of message.content) {
        if (tool.type !== "tool") continue
        result.push({
          kind: "subtool",
          id: `subtool/${childID}/${message.id}/${tool.id}`,
          /** 挂在下面的是哪一次调用（父会话里那条调用行的 id）。 */
          call,
          sessionID: childID,
          messageID: message.id,
          toolID: tool.id,
          ...toolFields(tool),
        })
      }
    }
  }
  return result
}

/**
 * 把子调用行（`buildSubcalls` 给的）插在各自挂的那条调用行后面，按子会话创建的先后。
 * 找不到调用行的不插：`visibleRows` 只认紧跟在调用行后面的子调用行。
 */
export function withSubcalls(rows: readonly Row[], subtools: readonly Row[]): Row[] {
  if (subtools.length === 0) return [...rows]
  const byCall = new Map<string, Row[]>()
  for (const row of subtools) {
    if (row.kind !== "subtool") continue
    const list = byCall.get(row.call)
    if (list) list.push(row)
    else byCall.set(row.call, [row])
  }
  return rows.flatMap((row) => {
    const nested = row.kind === "tool" ? byCall.get(row.id) : undefined
    return nested ? [row, ...nested] : [row]
  })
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
