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
  /** 这次的消息在哪份快照里（插件的 `messages` 方法用它取）；插件没记或旧记录没有就是 undefined。 */
  readonly snapshot: number | undefined
}

/** 一份消息快照（`rpc.call` 的 `messages` 的返回）：某个会话某一刻发出的全部消息。 */
export type MessageSnapshot = {
  readonly count: number
  readonly hash: string
  readonly messages: readonly unknown[]
}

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
    }
  | {
      /** 请求分隔行：一步从这里开始，下面是助手消息行和工具调用行。点它等于点那一步。 */
      readonly kind: "boundary"
      readonly id: string
      readonly messageID: string
      /** 它属于哪一步（`step` 行的 id）。 */
      readonly stepID: string
      /** 请求发出的时间；插件没记时是助手消息创建的时间。 */
      readonly created: number
      /** 这次请求带了几条消息；插件没记就是 undefined。 */
      readonly messages: number | undefined
      /** 这次的请求头部是哪一份；插件没记就是 undefined。 */
      readonly head: string | undefined
      readonly snapshot: number | undefined
    }
  | {
      /** 系统提示词行：请求头部和上一步不一样时出一行，点开看全文。 */
      readonly kind: "system"
      readonly id: string
      readonly hash: string
      readonly created: number
      /** 是这张表里第一次出现的系统提示词，还是后来变过的。 */
      readonly first: boolean
    }
  | {
      /** 上下文行：这一步比上一步多发出的一条消息，多半是注入的内容。 */
      readonly kind: "context"
      readonly id: string
      /** 在快照里的序号，检查器按它取全文。 */
      readonly index: number
      readonly snapshot: number
      readonly created: number
      readonly text: string
    }
  | {
      readonly kind: "step"
      readonly id: string
      readonly messageID: string
      readonly created: number
      /** 首 token 的等待（毫秒），旧消息没有就是 undefined。 */
      readonly firstToken: number | undefined
      /** 这一步从发请求到工具跑完（或流结束）的时长。还在跑就是 undefined。 */
      readonly duration: number | undefined
      readonly tokens: number | undefined
      readonly cost: number | undefined
      /** 失败时的错误文字。 */
      readonly error: string | undefined
      readonly text: string
      /** 思考（reasoning 片段）的文字预览。 */
      readonly thinking: string
      readonly toolCount: number
      /** 这次请求发了什么；插件没记、或对不上就是 undefined。 */
      readonly request: RequestRecord | undefined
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
      readonly request: RequestRecord | undefined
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

function messageRole(message: unknown): string {
  return typeof message === "object" && message !== null && typeof (message as { role?: unknown }).role === "string"
    ? (message as { role: string }).role
    : ""
}

/** 这条消息是不是中途注入的说明（官方给它标 `metadata.instruction`，比如读到了下级的 AGENTS.md）。 */
function isInstruction(message: unknown): boolean {
  if (typeof message !== "object" || message === null) return false
  const metadata = (message as { metadata?: { instruction?: unknown } }).metadata
  return metadata !== null && typeof metadata === "object" && metadata.instruction !== undefined
}

function contextRow(request: RequestRecord, index: number, text: string): Row {
  if (request.snapshot === undefined) throw new Error("上下文行的记录必须带快照序号")
  return {
    kind: "context",
    id: `context/${request.seq}/${index}`,
    index,
    snapshot: request.snapshot,
    created: request.created,
    text,
  }
}

/**
 * 会话消息加请求记录 → 轨迹表的行，按时间先后排。
 *
 * - 一条用户消息开一个轮次，前面插一行 `turn`。
 * - 一条助手消息是一个步骤：先一行 `boundary`（请求分隔），再一行 `step`（助手消息），
 *   然后它里面的每个工具片段单独成一行。
 * - 请求记录对到步骤：每条记录归给创建时间不晚于它的下一条还没认领的助手消息。
 *   对不上的（压缩、起标题的请求，或者助手消息还没出来）变成一行 `request`。
 */
export function buildRows(
  messages: readonly SessionMessageInfo[],
  records: readonly RequestRecord[],
  snapshots: ReadonlyMap<number, readonly unknown[]> = new Map(),
): Row[] {
  const rows: Row[] = []
  const pending = [...records].sort((a, b) => a.created - b.created || a.seq - b.seq)
  const userTexts = new Set(messages.flatMap((message) => (message.type === "user" ? [preview(message.text)] : [])))
  let claimed = 0
  let turn = 0
  let lastHead: string | undefined
  let lastRecord: RequestRecord | undefined
  /** 到 `time` 为止有没有压缩过。 */
  const compacted = (time: number) => messages.some((message) => message.type === "compaction" && message.time.created <= time)

  // 比最早一条已加载消息还早的请求对不到任何一步（更早的消息还没加载）。两条以上合成一行，免得一排"其他请求"。
  const firstCreated = messages[0]?.time.created
  if (firstCreated !== undefined) {
    const before = claimed
    while (claimed < pending.length && pending[claimed]!.created < firstCreated) claimed++
    if (claimed - before > 1) {
      rows.push({
        kind: "event",
        id: "request/earlier",
        messageID: "",
        label: "request",
        created: pending[before]!.created,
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
    while (upto < pending.length && pending[upto]!.created <= created) upto++

    if (claimed < upto && message.type !== "assistant") {
      for (const record of pending.slice(claimed, upto)) {
        rows.push({
          kind: "event",
          id: `request/${record.seq}`,
          messageID: message.id,
          label: "request",
          created: record.created,
          text: "",
          request: record,
        })
      }
      claimed = upto
    }

    if (message.type === "user") {
      turn++
      rows.push({
        kind: "turn",
        id: `turn/${message.id}`,
        index: turn,
        created,
        text: preview(message.text),
        messageID: message.id,
      })
      continue
    }

    if (message.type === "assistant") {
      // 紧挨着这条消息的请求就是它的；比它更早、没被认领的是别的请求（压缩、起标题）。
      for (const other of pending.slice(claimed, Math.max(claimed, upto - 1))) {
        rows.push({
          kind: "event",
          id: `request/${other.seq}`,
          messageID: message.id,
          label: "request",
          created: other.created,
          text: "",
          request: other,
        })
      }
      const request = upto > claimed ? pending[upto - 1] : undefined
      claimed = upto
      const tools = message.content.filter((part) => part.type === "tool")
      const duration =
        message.time.completed !== undefined || message.time.streamed !== undefined
          ? (message.time.completed ?? message.time.streamed!) - created
          : undefined

      if (request) {
        if (request.head !== lastHead) {
          rows.push({
            kind: "system",
            id: `system/${request.head}`,
            hash: request.head,
            created: request.created,
            first: lastHead === undefined,
          })
          lastHead = request.head
        }
        // 同一份快照里接着上一步：多出来的几条就是这一步新收到的。中间压缩过：列表重写了，从头都算新的。
        const from =
          request.snapshot === undefined
            ? undefined
            : lastRecord?.snapshot === request.snapshot
              ? lastRecord.messages.count
              : lastRecord && !compacted(request.created)
                ? request.messages.count
                : 0
        const list = request.snapshot === undefined ? undefined : snapshots.get(request.snapshot)
        if (from !== undefined && list && request.snapshot !== undefined) {
          list.slice(from, request.messages.count).forEach((item, offset) => {
            const role = messageRole(item)
            const text = preview(messageText(item))
            // 标了 instruction 的是中途注入的说明（下级 AGENTS.md），一定列出。
            if (isInstruction(item)) {
              rows.push(contextRow(request, from + offset, text))
              return
            }
            if (role === "assistant" || role === "tool" || (role === "user" && userTexts.has(text))) return
            rows.push(contextRow(request, from + offset, text))
          })
        }
        lastRecord = request
      }

      rows.push({
        kind: "boundary",
        id: `boundary/${message.id}`,
        messageID: message.id,
        stepID: `step/${message.id}`,
        created: request?.created ?? created,
        messages: request?.messages.count,
        head: request?.head,
        snapshot: request?.snapshot,
      })

      rows.push({
        kind: "step",
        id: `step/${message.id}`,
        messageID: message.id,
        created,
        firstToken:
          message.time.firstToken !== undefined ? message.time.firstToken - created : undefined,
        duration,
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
          text: preview(toolText(input)),
          result: preview(messageText({ content: output })),
          error: state.status === "error" ? errorText(state.error) : undefined,
        })
      }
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

  for (const record of pending.slice(claimed)) {
    rows.push({
      kind: "event",
      id: `request/${record.seq}`,
      messageID: "",
      label: "request",
      created: record.created,
      text: "",
      request: record,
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
  const sources = head.system.flatMap((part) => {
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
    return [{ key: "", chars: text.length, text }]
  })
  return { sources, tools: Object.keys(head.tools).length, options: head.options }
}
