// 主动压缩的工具判定、末尾消息保留选择与自定义摘要组装（纯逻辑，不碰 SDK，便于测试）。
//
// 严格隔离边界：只有通过 `compact_context` 工具排入的主动压缩才会在 `compaction` 钩子里生效；
// 用户手动 `/compact` 和官方到达硬阈值触发的自动压缩不会带有主动压缩令牌，原封不动走官方流程。
import type { ProactiveCompactionConfig } from "./config"

export const COMPACT_TOOL_NAME = "compact_context"

export const COMPACT_TOOL_DESCRIPTION =
  "Compact this session's context in place at the next step boundary, using the proactive compaction summary prompt configured by the user. " +
  "Call it only at a clean task boundary: a subtask is completed and verified, edits or findings are written, and the earlier raw context is no longer needed. " +
  "Do not call it mid-edit, mid-debug, or while you still rely on recent raw tool output. " +
  "The session continues from the checkpoint afterwards, so keep working once the tool returns. Refused when proactive compaction is disabled or in a subagent."

export const COMPACT_TOOL_INPUT = {
  type: "object",
  properties: {
    reason: {
      type: "string",
      description: "Brief note on why this is a clean task boundary for compaction.",
    },
    focus: {
      type: "string",
      description: "Optional extra instructions on specific facts, files, or constraints to emphasize in the summary.",
    },
  },
  additionalProperties: false,
} as const

export const MAX_FOCUS_CHARS = 1_000
/** 单条工具输入/输出序列化上限（参考 Google ADK _MAX_TOOL_CONTENT_CHARS = 2000，防止摘要输入膨胀）。 */
const MAX_TOOL_SEGMENT_CHARS = 2_000
/** 送入自定义摘要调用的对话转写总字符上限，避免超过模型输入窗口。 */
const MAX_TRANSCRIPT_CHARS = 120_000

export interface ProactiveCompactionToolPorts {
  readonly isEnabled: () => Promise<boolean>
  readonly session: () => Promise<{ readonly parentID?: string | null }>
  readonly markPending: (meta: { readonly focus?: string; readonly reason?: string }) => void
  readonly clearPending: () => void
  readonly compact: () => Promise<void>
}

export type ProactiveCompactionToolOutcome = {
  readonly content: string
  readonly metadata: {
    readonly outcome: "queued" | "disabled" | "subagent" | "unavailable" | "failed"
  }
}

const toolReply = (
  content: string,
  outcome: ProactiveCompactionToolOutcome["metadata"]["outcome"],
): ProactiveCompactionToolOutcome => ({
  content,
  metadata: { outcome },
})

function describeError(error: unknown): string {
  if (typeof error === "string") return error.slice(0, 300)
  const message = typeof error === "object" && error !== null && "message" in error ? error.message : undefined
  return typeof message === "string" && message !== "" ? message.slice(0, 300) : "unknown error"
}

function readOptionalText(input: unknown, key: string, max: number): string | undefined {
  if (typeof input !== "object" || input === null) return undefined
  const raw = (input as Record<string, unknown>)[key]
  if (typeof raw !== "string") return undefined
  const trimmed = raw.trim()
  return trimmed ? trimmed.slice(0, max) : undefined
}

/** 模型调用 `compact_context` 的四步判定：开关 → 非子会话 → 登记一次性令牌 → 以 delivery:"steer" 调官方 compact。 */
export async function requestProactiveCompaction(
  input: unknown,
  ports: ProactiveCompactionToolPorts,
): Promise<ProactiveCompactionToolOutcome> {
  let enabled = false
  try {
    enabled = await ports.isEnabled()
  } catch (error) {
    return toolReply(`Proactive compaction could not check configuration (${describeError(error)}).`, "unavailable")
  }

  if (!enabled) {
    return toolReply("Proactive compaction is disabled in Settings › Proactive compaction. Continue working normally.", "disabled")
  }

  let session: { readonly parentID?: string | null }
  try {
    session = await ports.session()
  } catch (error) {
    return toolReply(`Proactive compaction could not read session info (${describeError(error)}).`, "unavailable")
  }

  if (session.parentID) {
    return toolReply(
      "Proactive compaction is only available in top-level sessions, not subagents. Finish your part and report back.",
      "subagent",
    )
  }

  const focus = readOptionalText(input, "focus", MAX_FOCUS_CHARS)
  const reason = readOptionalText(input, "reason", 300)

  ports.markPending({ focus, reason })

  try {
    await ports.compact()
  } catch (error) {
    ports.clearPending()
    return toolReply(`Proactive compaction could not be queued (${describeError(error)}). Continue working normally.`, "failed")
  }

  return toolReply(
    "Proactive compaction is scheduled for the next step boundary. " +
      "Keep working as usual; from your next step the earlier conversation is replaced by a checkpoint summary plus the most recent messages.",
    "queued",
  )
}

export interface CompactionMessageLike {
  readonly id?: string
  readonly role: string
  readonly content: unknown
}

function extractMessageText(message: CompactionMessageLike): string {
  if (typeof message.content === "string") return message.content
  if (!Array.isArray(message.content)) return ""
  return message.content
    .map((part) => (part !== null && typeof part === "object" && typeof (part as { text?: unknown }).text === "string" ? (part as { text: string }).text : ""))
    .join("")
}

function isCheckpointMessage(message: CompactionMessageLike): boolean {
  return message.role === "user" && extractMessageText(message).includes("<conversation-checkpoint>")
}

/**
 * 按用户配置的 `keepRecentMessages` 计算官方 `metadata.keepID`：
 * - 返回某条消息 ID 表示从该消息起到末尾原样保留进官方的 `<recent-context>`；
 * - 返回 undefined 表示显式覆盖官方默认 `keepID`，压缩后不附加 `<recent-context>`；
 * - 永远至少留出前面 1 条非检查点消息被摘要覆盖（会话很短时自动收缩保留条数，避免把全部对话照抄成尾巴）。
 */
export function selectKeepMessageId(
  messages: readonly CompactionMessageLike[],
  keepRecentMessages: number,
): string | undefined {
  if (keepRecentMessages <= 0) return undefined

  // 收集带唯一 ID 的非检查点消息（同一 ID 可能拆成多条模型消息，保持首次出现顺序）
  const ids: string[] = []
  const seen = new Set<string>()

  for (const msg of messages) {
    if (!msg.id || seen.has(msg.id)) continue
    if (isCheckpointMessage(msg)) continue
    seen.add(msg.id)
    ids.push(msg.id)
  }

  if (ids.length <= 1) return undefined

  // 至少留出最前面的 1 条消息进入摘要主体，不把整个会话都当尾巴保留
  const effectiveKeep = Math.min(keepRecentMessages, ids.length - 1)
  return ids[ids.length - effectiveKeep]
}

const REMINDER_BLOCK_RE = /<system-reminder>[\s\S]*?<\/system-reminder>/g

function stripReminders(text: string): string {
  return text.replace(REMINDER_BLOCK_RE, "").trim()
}

function clipText(value: string, maxChars = MAX_TOOL_SEGMENT_CHARS): string {
  if (value.length <= maxChars) return value
  const half = Math.floor(maxChars / 2)
  const omitted = value.length - maxChars
  return `${value.slice(0, half)}\n[… ${omitted} characters omitted …]\n${value.slice(-half)}`
}

function stringifyToolValue(value: unknown): string {
  if (typeof value === "string") return value
  if (value === null || value === undefined) return ""
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

function serializeOneMessage(message: CompactionMessageLike): string {
  if (message.role === "system") return ""

  if (typeof message.content === "string") {
    const cleaned = stripReminders(message.content)
    if (!cleaned) return ""
    return `[${message.role === "user" ? "User" : "Assistant"}]: ${cleaned}`
  }

  if (!Array.isArray(message.content)) return ""

  const lines: string[] = []
  for (const part of message.content) {
    if (part === null || typeof part !== "object") continue
    const p = part as Record<string, unknown>

    if (p.type === "text" && typeof p.text === "string") {
      const cleaned = stripReminders(p.text)
      if (cleaned) lines.push(`[${message.role === "user" ? "User" : "Assistant"}]: ${cleaned}`)
    } else if (p.type === "tool-call") {
      const name = typeof p.name === "string" ? p.name : "tool"
      const input = clipText(stringifyToolValue(p.input))
      lines.push(`[Assistant tool call]: ${name}(${input})`)
    } else if (p.type === "tool-result") {
      const name = typeof p.name === "string" ? p.name : "tool"
      const res = p.result !== null && typeof p.result === "object" ? (p.result as Record<string, unknown>) : undefined
      const label = res?.type === "error" ? `Tool error (${name})` : `Tool result (${name})`
      const body = clipText(stringifyToolValue(res && "value" in res ? res.value : p.result))
      lines.push(`[${label}]: ${body}`)
    } else if (p.type === "media") {
      lines.push("[Media attachment omitted]")
    }
  }

  return lines.join("\n")
}

/**
 * 把待压缩消息序列化成干净文本供自定义摘要提示词使用：
 * - 剥离 `<system-reminder>` 块，避免水位提醒漏进摘要；
 * - 截断超长工具输入/输出；
 * - 如果有 `keepID`，优先把 `keepID` 之前的消息作为主要摘要对象，并在末尾注明最近消息将被原样保留；
 * - 超过总字符预算时从较早消息裁剪，永远保留最早的检查点（如有）和最近段落。
 */
export function serializeTranscriptForSummary(
  messages: readonly CompactionMessageLike[],
  keepID: string,
  maxChars = MAX_TRANSCRIPT_CHARS,
): string {
  const splitIndex = keepID ? messages.findIndex((m) => m.id === keepID) : -1
  const mainSlice = splitIndex > 0 ? messages.slice(0, splitIndex) : messages
  const tailSlice = splitIndex > 0 ? messages.slice(splitIndex) : []

  const mainBlocks = mainSlice.map(serializeOneMessage).filter(Boolean)
  const tailBlocks = tailSlice.map(serializeOneMessage).filter(Boolean)

  // 若总长度超出预算，从头部的较早块裁剪（但若第一块是旧检查点则尽量保留）
  const hasLeadingCheckpoint = mainSlice.length > 0 && isCheckpointMessage(mainSlice[0]!)
  let keptMain = mainBlocks
  let omitted = 0

  const joinBlocks = (blocks: readonly string[]) => blocks.join("\n\n")
  if (joinBlocks(keptMain).length > maxChars && keptMain.length > 1) {
    const lead = hasLeadingCheckpoint ? keptMain[0]! : undefined
    const rest = hasLeadingCheckpoint ? keptMain.slice(1) : keptMain
    const budget = Math.max(4_000, maxChars - (lead ? lead.length + 64 : 0))
    const picked: string[] = []
    let used = 0

    for (let i = rest.length - 1; i >= 0; i--) {
      const block = rest[i]!
      if (picked.length > 0 && used + block.length + 2 > budget) {
        omitted = i + 1
        break
      }
      picked.push(block)
      used += block.length + 2
    }
    picked.reverse()
    const notice = omitted > 0 ? [`[${omitted} older messages omitted to fit summary budget]`] : []
    keptMain = [...(lead ? [lead] : []), ...notice, ...picked]
  }

  const sections: string[] = []
  if (keptMain.length > 0) sections.push(joinBlocks(keptMain))
  if (tailBlocks.length > 0) {
    const tailPreview = clipText(joinBlocks(tailBlocks), 8_000)
    sections.push(
      `[Note: the following ${tailBlocks.length} most recent message(s) will also be kept verbatim beside your summary; reference them for continuity without copying them word-for-word.]\n${tailPreview}`,
    )
  }

  return sections.join("\n\n")
}

/** 组装发送给摘要生成接口的完整 prompt（用户选定/自定义的总结提示词 + 可选 focus + 对话转写）。 */
export function buildSoftSummaryPrompt(
  config: Pick<ProactiveCompactionConfig, "summaryPrompt">,
  transcript: string,
  focus?: string,
): string {
  const parts = [config.summaryPrompt.trim()]

  if (focus && focus.trim()) {
    parts.push(`Additional focus requested by the agent at this checkpoint:\n${focus.trim()}`)
  }

  parts.push(`Conversation to summarize:\n\n${transcript}`)
  return parts.join("\n\n")
}
