import { ShadowCloneError, type ForkExecutionOutcome } from "./types"

export const MAX_FORK_TEXT_CHARS = 16_384

export function requiredText(value: unknown, field: string, maxLength: number): string {
  if (typeof value !== "string") throw new ShadowCloneError("SHADOW_CLONE_INVALID_ARGUMENT", `${field} must be a string`)
  const text = value.trim()
  if (text.length === 0) throw new ShadowCloneError("SHADOW_CLONE_INVALID_ARGUMENT", `${field} must be non-empty`)
  if (text.length > maxLength) {
    throw new ShadowCloneError(
      "SHADOW_CLONE_INVALID_ARGUMENT",
      `${field} exceeds ${maxLength} characters`,
    )
  }
  return text
}

export function lastAssistantText(messages: readonly unknown[]): string | undefined {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]
    if (!isRecord(message) || message.type !== "assistant" || !Array.isArray(message.content)) continue
    const texts = message.content.flatMap((part) => {
      if (!isRecord(part) || part.type !== "text" || typeof part.text !== "string" || part.text.length === 0) return []
      return [part.text]
    })
    const joined = texts.join("\n\n").trim()
    if (joined) return joined
  }
  return undefined
}

export function truncateChars(value: string, max: number): string {
  const chars = Array.from(value)
  return chars.length <= max ? value : `${chars.slice(0, max - 1).join("")}…`
}

export function forkFallbackText(outcome: ForkExecutionOutcome): string {
  if (outcome === "failed") return "Shadow clone fork failed before producing a text result."
  if (outcome === "interrupted") return "Shadow clone fork was interrupted before producing a text result."
  return "Shadow clone fork completed without a text response."
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}
