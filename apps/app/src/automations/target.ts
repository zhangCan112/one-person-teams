import type { AutomationInfo, ModelInfo } from "@opencode/client/promise"

/** A model a subagent target names: "providerID/modelID", or "providerID/modelID#variant" to include a variant. */
export type TargetModel = {
  providerID: string
  modelID: string
  variant?: string
}

/** Why a target's model can't start a run: the server pauses the automation instead of opening a child. */
export type TargetModelIssue =
  | { type: "format"; model: string }
  | { type: "unavailable"; model: string }
  | { type: "noVariants"; model: string; variant: string }
  | { type: "variant"; model: string; variant: string; available: string[] }

/** The model a prompt action's target names for its subagent, when it names one at all. */
export function targetModel(row: AutomationInfo): string | undefined {
  if (row.action.type !== "prompt") return

  const to = row.action.to

  return to.session ? undefined : to.model
}

/**
 * Splits a model reference the way the server's schema accepts it: the first "/" ends the provider, so a model ID
 * keeps later slashes, and an optional "#variant" follows. Returns undefined for a shape the server would reject.
 */
export function parseTargetModel(input: string): TargetModel | undefined {
  const providerEnd = input.indexOf("/")

  if (providerEnd <= 0) return

  const providerID = input.slice(0, providerEnd)

  if (providerID.includes("#")) return

  const variantStart = input.indexOf("#", providerEnd + 1)
  const modelID = input.slice(providerEnd + 1, variantStart === -1 ? undefined : variantStart)
  const variant = variantStart === -1 ? undefined : input.slice(variantStart + 1)

  if (!modelID) return

  if (variant !== undefined && (!variant || variant.includes("#"))) return

  return variant === undefined ? { providerID, modelID } : { providerID, modelID, variant }
}

/**
 * Checks a target's model against the folder's model catalog, which lists the enabled chat models the server
 * resolves there. A catalog that has not loaded (undefined) says nothing, so missing data never reports an issue.
 */
export function checkTargetModel(
  model: string | undefined,
  catalog: readonly ModelInfo[] | undefined,
): TargetModelIssue | undefined {
  if (!model) return

  const ref = parseTargetModel(model)

  if (!ref) return { type: "format", model }

  if (!catalog) return

  const key = `${ref.providerID}/${ref.modelID}`
  const entry = catalog.find((item) => item.providerID === ref.providerID && item.id === ref.modelID && item.enabled)

  if (!entry) return { type: "unavailable", model: key }

  if (ref.variant !== undefined && !entry.variants.some((variant) => variant.id === ref.variant))
    return entry.variants.length
      ? { type: "variant", model: key, variant: ref.variant, available: entry.variants.map((variant) => variant.id) }
      : { type: "noVariants", model: key, variant: ref.variant }
}
