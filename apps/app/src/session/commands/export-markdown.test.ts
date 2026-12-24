import { describe, expect, test } from "bun:test"
import type {
  SessionInfo,
  SessionMessageAssistant,
  SessionMessageAssistantTool,
  SessionMessageInfo,
  SessionMessageShell,
  SessionMessageUser,
} from "@opencode/client/promise"
import { renderSessionMarkdown } from "./export-markdown"

const timeFormat = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "medium" })
const formatTime = (ms: number) => timeFormat.format(ms)

const created = Date.UTC(2026, 11, 24, 9, 30, 5)
const updated = Date.UTC(2026, 11, 24, 9, 31, 0)

const info: SessionInfo = {
  id: "ses_1",
  projectID: "global",
  title: "Fix the export",
  location: { directory: "/workspace" },
  cost: 0,
  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  time: { created, updated },
}

const user = (text: string, id = "msg_user"): SessionMessageUser => ({
  id,
  type: "user",
  text,
  time: { created: 1 },
})

const shell = (command: string, output: string | undefined, status: SessionMessageShell["status"]): SessionMessageShell => ({
  id: "msg_shell",
  type: "shell",
  shellID: "sh_1",
  command,
  status,
  time: { created: 2 },
  output: output === undefined ? undefined : { output, cursor: 1, size: output.length, truncated: false },
})

const assistant = (content: SessionMessageAssistant["content"]): SessionMessageAssistant => ({
  id: "msg_assistant",
  type: "assistant",
  agent: "build",
  model: { id: "model", providerID: "provider" },
  content,
  time: { created: 3 },
})

const completedTool: SessionMessageAssistantTool = {
  type: "tool",
  id: "tool_1",
  name: "read",
  time: { created: 4 },
  state: {
    status: "completed",
    input: { path: "README.md" },
    content: [
      { type: "text", text: "file text" },
      { type: "file", uri: "file:///tmp/shot.png", mime: "image/png", name: "shot.png" },
    ],
  },
}

const errorTool: SessionMessageAssistantTool = {
  type: "tool",
  id: "tool_2",
  name: "bash",
  time: { created: 5 },
  state: {
    status: "error",
    input: { command: "false" },
    error: { type: "tool", message: "exit code 1" },
  },
}

const streamingTool: SessionMessageAssistantTool = {
  type: "tool",
  id: "tool_3",
  name: "write",
  time: { created: 6 },
  state: { status: "streaming", input: '{"path":"a.ts"' },
}

describe("renderSessionMarkdown", () => {
  test("writes the header metadata and renders user, shell and assistant content with separators", () => {
    const messages: SessionMessageInfo[] = [
      user("Keep **this** text as written"),
      shell("ls -la", "README.md\nsrc", "exited"),
      assistant([
        { type: "text", text: "Here is the answer." },
        { type: "reasoning", text: "Checked the files." },
        completedTool,
        errorTool,
        streamingTool,
      ]),
    ]

    expect(renderSessionMarkdown({ info, messages }, "en-US")).toBe(
      [
        "# Fix the export",
        "",
        "**Session ID:** ses_1",
        `**Created:** ${formatTime(created)}`,
        `**Updated:** ${formatTime(updated)}`,
        "",
        "---",
        "",
        "## User",
        "",
        "Keep **this** text as written",
        "",
        "---",
        "",
        "## Shell",
        "",
        "```",
        "$ ls -la",
        "README.md",
        "src",
        "```",
        "",
        "---",
        "",
        "## Assistant",
        "",
        "Here is the answer.",
        "",
        "_Thinking:_",
        "",
        "Checked the files.",
        "",
        "**Tool: read**",
        "",
        "**Input:**",
        "```json",
        "{",
        '  "path": "README.md"',
        "}",
        "```",
        "",
        "file text",
        "shot.png",
        "",
        "**Tool: bash**",
        "",
        "**Input:**",
        "```json",
        "{",
        '  "command": "false"',
        "}",
        "```",
        "",
        "exit code 1",
        "",
        "**Tool: write**",
        "",
        "**Input:**",
        "```json",
        '{"path":"a.ts"',
        "```",
        "",
        "",
        "",
      ].join("\n"),
    )
  })

  test("writes only the header and separator for an empty session", () => {
    expect(renderSessionMarkdown({ info, messages: [] }, "en-US")).toBe(
      [
        "# Fix the export",
        "",
        "**Session ID:** ses_1",
        `**Created:** ${formatTime(created)}`,
        `**Updated:** ${formatTime(updated)}`,
        "",
        "---",
        "",
        "",
        "",
      ].join("\n"),
    )
  })

  test("renders running messages with empty output and skips messages that carry no transcript content", () => {
    const messages: SessionMessageInfo[] = [
      { id: "msg_model", type: "model-switched", model: { id: "m", providerID: "p" }, time: { created: 1 } },
      { id: "msg_idle", type: "idle", outcome: "succeeded", time: { created: 2 } },
      assistant([]),
      shell("sleep 60", undefined, "running"),
      assistant([
        { type: "text", text: "Working" },
        {
          type: "tool",
          id: "tool_running",
          name: "bash",
          time: { created: 1 },
          state: { status: "running", input: { command: "sleep 60" }, metadata: {} },
        },
      ]),
    ]

    expect(renderSessionMarkdown({ info, messages }, "en-US")).toContain(
      [
        "## Shell",
        "",
        "```",
        "$ sleep 60",
        "",
        "```",
        "",
        "---",
        "",
        "## Assistant",
        "",
        "Working",
        "",
        "**Tool: bash**",
        "",
        "**Input:**",
        "```json",
        "{",
        '  "command": "sleep 60"',
        "}",
        "```",
        "",
        "",
      ].join("\n"),
    )
    expect(renderSessionMarkdown({ info, messages }, "en-US")).not.toContain("msg_idle")
  })

  test("falls back to a session label when the session has no title", () => {
    const child: SessionInfo = { ...info, title: undefined, parentID: "ses_parent" }

    expect(renderSessionMarkdown({ info: child, messages: [] }, "en-US")).toStartWith("# Child session\n\n")
  })
})
