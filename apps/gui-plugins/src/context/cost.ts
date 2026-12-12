import type { SessionInfo } from "@opencode/client/promise"
import { resolveCost, type ModelPrice, type ModelPriceRef } from "@opencode/plugin/gui"

export type SessionFamilyCost = {
  /** Total USD cost across the session (and its subagents when viewing a root session): `actual + reference`. */
  readonly total: number
  /** Sum of official positive USD costs. */
  readonly actual: number
  /** Sum of reference USD costs computed from configured prices for zero-cost sessions. */
  readonly reference: number
  /** True when at least one member contributed a reference-priced amount. */
  readonly hasReference: boolean
  /** True when the session's current model has an active reference price configured. */
  readonly hasConfiguredModel: boolean
}

/**
 * Resolves the USD cost shown by the Context header indicator, matching `data.session.cost(id)`:
 * a child session counts itself; a root session sums its family (root + subagents), resolving each member once under
 * the unified cost rules so no member is counted as both actual and reference.
 */
export function resolveSessionFamilyCost(input: {
  readonly session: SessionInfo | undefined
  readonly family: readonly (SessionInfo | undefined)[]
  readonly fallbackModel?: { readonly providerID: string; readonly id: string }
  readonly priceOf: (model: ModelPriceRef) => ModelPrice | undefined
}): SessionFamilyCost {
  const { session, family, fallbackModel, priceOf } = input

  if (!session) {
    const hasConfiguredModel =
      fallbackModel !== undefined &&
      priceOf({ providerID: fallbackModel.providerID, modelID: fallbackModel.id }) !== undefined

    return { total: 0, actual: 0, reference: 0, hasReference: false, hasConfiguredModel }
  }

  const rawMembers = session.parentID ? [session] : family.length > 0 ? family : [session]
  const seen = new Set<string>()
  let actual = 0
  let reference = 0
  let hasReference = false

  for (const member of rawMembers) {
    if (!member || seen.has(member.id)) continue
    seen.add(member.id)
    const modelRef = member.model ?? (member.id === session.id ? fallbackModel : undefined)
    const price = modelRef ? priceOf({ providerID: modelRef.providerID, modelID: modelRef.id }) : undefined
    const resolved = resolveCost({ officialCost: member.cost, tokens: member.tokens, price })

    if (resolved.kind === "actual") actual += resolved.amount
    else if (resolved.kind === "reference") {
      reference += resolved.amount
      hasReference = true
    }
  }

  const primaryModel = session.model ?? fallbackModel
  const hasConfiguredModel =
    primaryModel !== undefined &&
    priceOf({ providerID: primaryModel.providerID, modelID: primaryModel.id }) !== undefined

  return {
    total: actual + reference,
    actual,
    reference,
    hasReference,
    hasConfiguredModel,
  }
}
