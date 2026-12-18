import { ShadowCloneError } from "./types"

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
