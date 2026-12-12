import {
  extractOfficialPrice,
  hasPositivePrice,
  modelPriceKey,
  type CatalogModelCost,
  type ModelPrice,
  type ModelPriceRef,
} from "@opencode/plugin/gui"

/** Stored form of a model's reference prices in `settings.v3` (USD per 1M tokens). Omitted fields are unset (blank). */
export type StoredModelPrice = {
  input?: number
  output?: number
  cacheRead?: number
  cacheWrite?: number
}

/** One model entry as reported by `data.location.model.list()` or `useModels().list()`. */
export type CatalogPricingModel = {
  readonly id: string
  readonly providerID: string
  readonly status?: string
  readonly cost?: readonly CatalogModelCost[] | CatalogModelCost
}

/** Display status of one model row on Settings › Model pricing. */
export type ModelPricingRowStatus = "official" | "superseded" | "reference" | "unpriced"

export type PriceField = "input" | "output" | "cacheRead" | "cacheWrite"

const DECIMAL_PATTERN = /^(?:\d+(?:\.\d*)?|\.\d+)$/

function finiteNonNegative(value: number | undefined): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined
}

/** Keeps only valid non-negative fields; returns undefined when every field is blank so the stored entry can be removed. */
export function cleanStoredPrice(entry: StoredModelPrice | undefined): StoredModelPrice | undefined {
  if (!entry) return undefined
  const input = finiteNonNegative(entry.input)
  const output = finiteNonNegative(entry.output)
  const cacheRead = finiteNonNegative(entry.cacheRead)
  const cacheWrite = finiteNonNegative(entry.cacheWrite)

  if (input === undefined && output === undefined && cacheRead === undefined && cacheWrite === undefined) {
    return undefined
  }

  return {
    ...(input !== undefined ? { input } : {}),
    ...(output !== undefined ? { output } : {}),
    ...(cacheRead !== undefined ? { cacheRead } : {}),
    ...(cacheWrite !== undefined ? { cacheWrite } : {}),
  }
}

/** Normalizes a stored reference entry to a full `ModelPrice` (blank fields default to 0); undefined unless at least one rate is > 0. */
export function normalizeStoredPrice(entry: StoredModelPrice | undefined): ModelPrice | undefined {
  const cleaned = cleanStoredPrice(entry)

  if (!cleaned) return undefined
  const candidate: ModelPrice = {
    input: cleaned.input ?? 0,
    output: cleaned.output ?? 0,
    cacheRead: cleaned.cacheRead ?? 0,
    cacheWrite: cleaned.cacheWrite ?? 0,
  }

  return hasPositivePrice(candidate) ? candidate : undefined
}

/** Parses one user-entered price cell (USD per 1M tokens). Blank clears the field; invalid text is rejected. */
export function parsePriceInput(
  raw: string,
): { readonly valid: true; readonly value: number | undefined } | { readonly valid: false } {
  const trimmed = raw.trim()

  if (trimmed === "") return { valid: true, value: undefined }

  if (!DECIMAL_PATTERN.test(trimmed)) return { valid: false }
  const value = Number(trimmed)

  if (!Number.isFinite(value) || value < 0) return { valid: false }

  return { valid: true, value }
}

/** Formats a unit price (USD per 1M tokens) for inputs and read-only displays without floating-point noise. */
export function formatUnitPrice(value: number | undefined): string {
  const clean = finiteNonNegative(value)

  if (clean === undefined) return ""

  if (clean === 0) return "0"

  return Number(clean.toPrecision(10)).toString()
}

/** Splits a stored `${providerID}/${modelID}` key on its first slash (preserving slashes inside model IDs). */
export function parseModelPriceKey(key: string): ModelPriceRef | undefined {
  const slash = key.indexOf("/")

  if (slash <= 0 || slash === key.length - 1) return undefined

  return { providerID: key.slice(0, slash), modelID: key.slice(slash + 1) }
}

/** Map of `${providerID}/${modelID}` to official catalog unit prices for active models carrying a positive price. */
export function officialPriceMap(
  catalog: readonly CatalogPricingModel[] | undefined,
): ReadonlyMap<string, ModelPrice> {
  const map = new Map<string, ModelPrice>()

  if (!catalog) return map
  for (const model of catalog) {
    if (model.status === "deprecated") continue
    const official = extractOfficialPrice(model.cost)

    if (official) {
      map.set(modelPriceKey({ providerID: model.providerID, modelID: model.id }), official)
    }
  }

  return map
}

/**
 * Returns the active reference unit price for `ref`: the official catalog unit price when available (superseding any
 * stored user entry and enabling reference estimation when the server bills zero, e.g. subscription plans like
 * `opencode-go`), otherwise the user's configured reference price, or undefined if neither applies.
 */
export function resolveActiveReferencePrice(
  rawPrices: Readonly<Record<string, StoredModelPrice | undefined>> | undefined,
  officialPrices: ReadonlyMap<string, ModelPrice>,
  ref: ModelPriceRef,
): ModelPrice | undefined {
  const key = modelPriceKey(ref)
  const official = officialPrices.get(key)

  if (official) return official

  return normalizeStoredPrice(rawPrices?.[key])
}

/**
 * Returns all active reference prices keyed by `${providerID}/${modelID}`, combining user-configured reference prices
 * with official catalog unit prices (official catalog prices take precedence over stored user entries).
 */
export function activeReferencePrices(
  rawPrices: Readonly<Record<string, StoredModelPrice | undefined>> | undefined,
  officialPrices: ReadonlyMap<string, ModelPrice>,
): Record<string, ModelPrice> {
  const out: Record<string, ModelPrice> = {}

  if (rawPrices) {
    for (const [key, entry] of Object.entries(rawPrices)) {
      const normalized = normalizeStoredPrice(entry)

      if (normalized) out[key] = normalized
    }
  }

  for (const [key, official] of officialPrices) {
    out[key] = official
  }

  return out
}

/** Classifies a model row on Settings › Model pricing into official, superseded, reference, or unpriced. */
export function classifyModelPricingRow(
  official: ModelPrice | undefined,
  saved: StoredModelPrice | undefined,
): ModelPricingRowStatus {
  if (official) return cleanStoredPrice(saved) ? "superseded" : "official"

  return normalizeStoredPrice(saved) ? "reference" : "unpriced"
}
