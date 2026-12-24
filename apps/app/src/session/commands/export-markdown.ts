import type {
  SessionInfo,
  SessionMessageAssistant,
  SessionMessageAssistantTool,
  SessionMessageInfo,
  SessionMessageShell,
  SessionMessageUser,
} from "@opencode/client/promise"
import { sessionLabel } from "@/session/title"

export type SessionMarkdownInput = {
  readonly info: SessionInfo
  readonly messages: readonly SessionMessageInfo[]
}

type ToolState = SessionMessageAssistantTool["state"]

const TIME_FORMAT: Intl.DateTimeFormatOptions = { dateStyle: "medium", timeStyle: "medium" }

/**
 * Renders `{ info, messages }` as the Markdown transcript, matching the shape the TUI exports: a header with the
 * title and session metadata, then one section per user, shell and assistant message separated by `---`.
 * Labels are part of the file contract; timestamps use the app's locale.
 */
export function renderSessionMarkdown(data: SessionMarkdownInput, locale: string): string {
  const time = new Intl.DateTimeFormat(locale, TIME_FORMAT)
  const title = data.info.title && data.info.title.length > 0 ? data.info.title : sessionLabel(data.info)
  const header = `# ${title}\n\n**Session ID:** ${data.info.id}\n**Created:** ${time.format(data.info.time.created)}\n**Updated:** ${time.format(data.info.time.updated)}\n\n---\n\n`
  const blocks = data.messages
    .map(messageMarkdown)
    .filter((block): block is string => block !== undefined)

  return `${header}${blocks.join("\n\n---\n\n")}\n`
}

function messageMarkdown(message: SessionMessageInfo): string | undefined {
  if (message.type === "user") return userMarkdown(message)
  if (message.type === "shell") return shellMarkdown(message)
  if (message.type === "assistant") return assistantMarkdown(message)

  return undefined
}

function userMarkdown(message: SessionMessageUser): string {
  return `## User\n\n${message.text}`
}

function shellMarkdown(message: SessionMessageShell): string {
  return `## Shell\n\n\`\`\`\n$ ${message.command}\n${message.output?.output ?? ""}\n\`\`\``
}

function assistantMarkdown(message: SessionMessageAssistant): string | undefined {
  if (message.content.length === 0) return undefined

  const content = message.content.map((item) => {
    if (item.type === "text") return item.text
    if (item.type === "reasoning") return `_Thinking:_\n\n${item.text}`

    return toolMarkdown(item)
  })

  return `## Assistant\n\n${content.join("\n\n")}`
}

function toolMarkdown(tool: SessionMessageAssistantTool): string {
  const input =
    typeof tool.state.input === "string" ? tool.state.input : (JSON.stringify(tool.state.input, null, 2) ?? "")

  return `**Tool: ${tool.name}**\n\n**Input:**\n\`\`\`json\n${input}\n\`\`\`\n\n${toolOutput(tool.state)}`
}

function toolOutput(state: ToolState): string {
  if (state.status === "error") return state.error.message
  if (state.status === "streaming" || state.status === "running") return ""

  return state.content
    .map((entry) => (entry.type === "text" ? entry.text : (entry.name ?? entry.uri)))
    .join("\n")
}
