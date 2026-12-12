/**
 * Identifies a model within its provider for reference-price lookups.
 *
 * @example
 * ```ts
 * const model: ModelPriceRef = { providerID: "zhipuai-coding-plan", modelID: "glm-5.4" }
 * ```
 */
export interface ModelPriceRef {
  /** The provider's id, e.g. `zhipuai-coding-plan`. */
  readonly providerID: string
  /** The model's id within its provider, e.g. `glm-5.4`. */
  readonly modelID: string
}

/**
 * Unit prices for one model, in USD per one million tokens.
 * Reasoning tokens are billed at the `output` rate.
 *
 * @example
 * ```ts
 * const price: ModelPrice = { input: 0.6, output: 2.2, cacheRead: 0.11, cacheWrite: 0 }
 * ```
 */
export interface ModelPrice {
  /** USD per one million uncached input tokens. */
  readonly input: number
  /** USD per one million output tokens; also applied to reasoning tokens. */
  readonly output: number
  /** USD per one million cache-read tokens. */
  readonly cacheRead: number
  /** USD per one million cache-write tokens. */
  readonly cacheWrite: number
}

/**
 * Token counts used to compute a reference USD cost. Reasoning tokens are billed at `ModelPrice.output`.
 *
 * @example
 * ```ts
 * const tokens: TokenUsage = { input: 1_000, output: 500, reasoning: 200, cache: { read: 4_000, write: 0 } }
 * ```
 */
export interface TokenUsage {
  /** Uncached input tokens. */
  readonly input: number
  /** Non-reasoning output tokens. */
  readonly output: number
  /** Reasoning tokens, billed at `ModelPrice.output`. */
  readonly reasoning: number
  /** Prompt cache token counts. */
  readonly cache: {
    /** Tokens read from prompt cache. */
    readonly read: number
    /** Tokens written to prompt cache. */
    readonly write: number
  }
}

/**
 * One tier entry from official OpenCode's model catalog (`ModelInfo.cost`).
 */
export interface CatalogModelCost {
  /** Optional context-size tier metadata; the base tier omits this field. */
  readonly tier?: unknown
  /** USD per one million uncached input tokens. */
  readonly input: number
  /** USD per one million output tokens. */
  readonly output: number
  /** Prompt cache unit prices in USD per one million tokens. */
  readonly cache: {
    /** USD per one million cache-read tokens. */
    readonly read: number
    /** USD per one million cache-write tokens. */
    readonly write: number
  }
}

/**
 * Resolved cost for a session, step, or model aggregate, evaluated in priority order:
 * - `actual`: official OpenCode reported a positive USD cost (`officialCost > 0`).
 * - `reference`: official cost is zero or absent, tokens were consumed, and the model has a configured reference price.
 * - `plan`: official cost is zero or absent, tokens were consumed, and no active reference price applies.
 * - `none`: no positive official cost and no tokens consumed yet.
 *
 * @example
 * ```ts
 * const cost = resolveCost({ officialCost: 0, tokens, price: ctx.pricing.get(model) })
 * if (cost.kind === "reference") showReference(cost.amount)
 * ```
 */
export type ResolvedCost =
  | {
      /** Official OpenCode reported a positive USD cost. */
      readonly kind: "actual"
      /** The official USD cost. */
      readonly amount: number
    }
  | {
      /** Computed from token usage and the user's configured reference unit prices. */
      readonly kind: "reference"
      /** The reference USD cost. */
      readonly amount: number
    }
  | {
      /** Tokens were consumed with zero official cost and no active reference price. */
      readonly kind: "plan"
      /** Always zero; surfaces may display a plan label or keep their default display. */
      readonly amount: 0
    }
  | {
      /** No positive official cost and no token usage recorded yet. */
      readonly kind: "none"
      /** Always zero; surfaces hide cost when nothing has been used. */
      readonly amount: 0
    }

/**
 * Optional server scope when checking whether a model already has official catalog pricing.
 */
export interface PricingLookupOptions {
  /** The server's `ServerRef.id`. When given, checks that server's catalog; defaults to checking connected servers. */
  readonly server?: string
  /** A workspace directory on `server` whose model catalog to check; defaults to the server's default location. */
  readonly directory?: string
}

/**
 * Read-only access to active model reference unit prices.
 * Official catalog unit prices take precedence over user-configured entries (Settings › Model pricing) so official
 * pricing always wins and subscription models with catalog unit prices (e.g. `opencode-go`, whose server-reported
 * cost is zero) still resolve reference costs accurately.
 * Reads return undefined or an empty record before the app interface mounts. All methods are reactive.
 *
 * @example
 * ```ts
 * const price = ctx.pricing.get(
 *   { providerID: "zhipuai-coding-plan", modelID: "glm-5.4" },
 *   { server: session.server.id, directory: session.directory },
 * )
 * ```
 */
export interface Pricing {
  /**
   * Returns the active reference unit prices for `model`, in USD per one million tokens.
   * Prefers the model's official catalog unit price when positive (superseding any stored user entry), then falls
   * back to the user's configured reference price. Returns undefined when neither has a positive rate or before the
   * app interface mounts. Reactive.
   *
   * @param model - The provider and model ids to look up.
   * @param options - Optional server and workspace directory whose catalog to check for official pricing.
   * @returns The active reference unit prices, or undefined.
   */
  get(model: ModelPriceRef, options?: PricingLookupOptions): ModelPrice | undefined
  /**
   * Returns every active reference price, keyed by `${providerID}/${modelID}`.
   * Official catalog unit prices take precedence over stored user entries for the same model. Empty before the app
   * interface mounts. Reactive.
   *
   * @param options - Optional server and workspace directory whose catalog to check for official pricing.
   * @returns A read-only map of `${providerID}/${modelID}` to unit prices.
   */
  all(options?: PricingLookupOptions): Readonly<Record<string, ModelPrice>>
}

const TOKENS_PER_MILLION = 1_000_000

function positive(value: number | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0
}

/**
 * Canonical lookup key for a model's price table entry: `${providerID}/${modelID}`.
 *
 * @param model - The provider and model ids.
 * @returns The combined key string.
 *
 * @example
 * ```ts
 * const key = modelPriceKey({ providerID: "zhipuai-coding-plan", modelID: "glm-5.4" })
 * ```
 */
export function modelPriceKey(model: ModelPriceRef): string {
  return `${model.providerID}/${model.modelID}`
}

/**
 * Whether `price` carries at least one finite positive unit rate.
 *
 * @param price - Candidate unit prices, or undefined.
 * @returns True when at least one of `input`, `output`, `cacheRead`, or `cacheWrite` is strictly positive.
 *
 * @example
 * ```ts
 * if (hasPositivePrice(rate)) compute(rate)
 * ```
 */
export function hasPositivePrice(price: ModelPrice | undefined): price is ModelPrice {
  if (!price) return false

  return (
    positive(price.input) > 0 ||
    positive(price.output) > 0 ||
    positive(price.cacheRead) > 0 ||
    positive(price.cacheWrite) > 0
  )
}

/**
 * Extracts the official unit prices from a model catalog's `cost` field (either the raw `ModelCost[]` tier list from
 * `ModelInfo` or a single normalized cost object). Prefers the base tier (where `tier` is omitted) and returns
 * undefined when every rate is zero or absent.
 *
 * @param costs - The model's catalog `cost` array or single cost entry, or undefined.
 * @returns Normalized official unit prices in USD per 1M tokens, or undefined when the catalog has no official price.
 *
 * @example
 * ```ts
 * const official = extractOfficialPrice(model.cost)
 * ```
 */
export function extractOfficialPrice(
  costs: readonly CatalogModelCost[] | CatalogModelCost | undefined,
): ModelPrice | undefined {
  if (!costs) return undefined

  const toPrice = (entry: CatalogModelCost | undefined): ModelPrice | undefined => {
    if (!entry) return undefined
    const candidate: ModelPrice = {
      input: positive(entry.input),
      output: positive(entry.output),
      cacheRead: positive(entry.cache?.read),
      cacheWrite: positive(entry.cache?.write),
    }

    return hasPositivePrice(candidate) ? candidate : undefined
  }

  if (!Array.isArray(costs)) return toPrice(costs as CatalogModelCost)

  const base = costs.find((item) => item.tier === undefined) ?? costs[0]
  const basePrice = toPrice(base)

  if (basePrice) return basePrice

  for (const item of costs) {
    const priced = toPrice(item)

    if (priced) return priced
  }

  return undefined
}

/**
 * Computes reference USD cost from token usage and unit prices (USD per 1M tokens).
 * Reasoning tokens are billed at `price.output`. Non-finite or negative values count as zero.
 *
 * @param tokens - Token usage counts, or undefined.
 * @param price - Unit prices in USD per 1M tokens, or undefined.
 * @returns The computed reference cost in USD, or 0 when `tokens` or `price` is absent.
 *
 * @example
 * ```ts
 * const usd = calculateReferenceCost(session.tokens, price)
 * ```
 */
export function calculateReferenceCost(tokens: TokenUsage | undefined, price: ModelPrice | undefined): number {
  if (!tokens || !price) return 0

  const input = positive(tokens.input)
  const output = positive(tokens.output) + positive(tokens.reasoning)
  const cacheRead = positive(tokens.cache?.read)
  const cacheWrite = positive(tokens.cache?.write)

  return (
    (input * positive(price.input) +
      output * positive(price.output) +
      cacheRead * positive(price.cacheRead) +
      cacheWrite * positive(price.cacheWrite)) /
    TOKENS_PER_MILLION
  )
}

/**
 * Resolves the display cost for one session, step, or model aggregate under the unified pricing rules:
 * 1. Positive official cost (`officialCost > 0`) → `actual`.
 * 2. Zero/absent official cost with no token usage → `none`.
 * 3. Zero/absent official cost with token usage and a positive reference price → `reference`.
 * 4. Zero/absent official cost with token usage and no reference price → `plan`.
 *
 * A single item is never counted as both actual and reference.
 *
 * @param input - Official cost, token usage, and optional active reference price.
 * @returns The resolved cost classification and USD amount.
 *
 * @example
 * ```ts
 * const resolved = resolveCost({ officialCost: session.cost, tokens: session.tokens, price })
 * ```
 */
export function resolveCost(input: {
  /** Official USD cost reported by official OpenCode; zero or undefined when unreported. */
  readonly officialCost: number | undefined
  /** Token usage counts for the session, step, or model aggregate. */
  readonly tokens: TokenUsage | undefined
  /** Active user-configured reference price for the model, or undefined when none applies. */
  readonly price: ModelPrice | undefined
}): ResolvedCost {
  const actual = positive(input.officialCost)

  if (actual > 0) return { kind: "actual", amount: actual }

  const totalTokens = input.tokens
    ? positive(input.tokens.input) +
      positive(input.tokens.output) +
      positive(input.tokens.reasoning) +
      positive(input.tokens.cache?.read) +
      positive(input.tokens.cache?.write)
    : 0

  if (totalTokens <= 0) return { kind: "none", amount: 0 }

  if (hasPositivePrice(input.price)) {
    return { kind: "reference", amount: calculateReferenceCost(input.tokens, input.price) }
  }

  return { kind: "plan", amount: 0 }
}
