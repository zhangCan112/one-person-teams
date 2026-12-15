import type { MinimalConfig } from "@opt-harness/plugin-harness-modes/minimal-config"
import type { Accessor } from "solid-js"
import type {
  AgentPart,
  AttachmentMentionPart,
  ComposerStore,
  FileAttachmentPart,
  ImageAttachmentPart,
  PathAttachmentPart,
  Prompt,
  SkillPart,
  SessionPart,
} from "./state"

export type ComposerMinimalToolSource = "official" | "plugin" | "mcp"

export type ComposerMinimalTool = {
  readonly name: string
  readonly permission: string
  readonly description: string
  readonly source: ComposerMinimalToolSource
  readonly namespace?: string
  readonly mcpServer?: string
  readonly mcpTitle?: string
}

export type ComposerMinimalSkill = {
  readonly id: string
  readonly name: string
  readonly description?: string
  readonly path?: string
  readonly content?: string
}

export type ComposerMinimalControl = {
  readonly active: Accessor<boolean>
  readonly editable: Accessor<boolean>
  readonly config: Accessor<MinimalConfig>
  readonly onChange: (config: MinimalConfig) => void
  readonly tools: {
    readonly list: Accessor<readonly ComposerMinimalTool[]>
    readonly loading: Accessor<boolean>
    readonly failed: Accessor<boolean>
    readonly reload: () => void
  }
  readonly skills: Accessor<readonly ComposerMinimalSkill[]>
}

export type ComposerFilePart = FileAttachmentPart

export type ComposerAgentPart = AgentPart

export type ComposerSkillPart = SkillPart

export type ComposerSessionPart = SessionPart

export type ComposerAttachmentMentionPart = AttachmentMentionPart

export type ComposerAttachment = ImageAttachmentPart | PathAttachmentPart

export type ComposerPrompt = Prompt

export type ComposerComment = ComposerStore["context"]["items"][number]

export type ComposerPersistedState = ComposerStore

export type ComposerHistoryEntry = {
  prompt: ComposerPrompt
  metadata?: unknown
}

export type ComposerHistory = {
  entries: (mode: "normal" | "shell") => ComposerHistoryEntry[]
  add: (prompt: ComposerPrompt, mode: "normal" | "shell") => void
  // oxlint-disable-next-line anti-slop/no-unknown-returns -- the editor carries host-owned history metadata without interpreting it
  capture?: () => unknown
  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- restore receives the same opaque value supplied by this host's capture or entries
  restore?: (metadata: unknown) => void
}

export type ComposerOption = {
  id: string
  label: string
  providerID?: string
}

export type ComposerSuggestion = {
  id: string
  kind: "agent" | "attachment" | "command" | "file" | "reference" | "resource" | "skill" | "session" | "history"
  label: string
  title?: string
  trigger?: string
  description?: string
  path?: string
  keybind?: string[]
  recent?: boolean
  history?: ComposerHistoryEntry
  attachment?: ComposerAttachment
  mention?:
    | ComposerFilePart
    | ComposerAgentPart
    | ComposerSkillPart
    | ComposerSessionPart
    | ComposerAttachmentMentionPart
}
