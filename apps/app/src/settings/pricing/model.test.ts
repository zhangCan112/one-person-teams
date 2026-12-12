import { describe, expect, test } from "bun:test"
import {
  activeReferencePrices,
  classifyModelPricingRow,
  cleanStoredPrice,
  formatUnitPrice,
  normalizeStoredPrice,
  officialPriceMap,
  parseModelPriceKey,
  parsePriceInput,
  resolveActiveReferencePrice,
} from "./model"

describe("model pricing helpers", () => {
  test("parses blank and non-negative decimal inputs while rejecting invalid strings", () => {
    expect(parsePriceInput("")).toEqual({ valid: true, value: undefined })
    expect(parsePriceInput("   ")).toEqual({ valid: true, value: undefined })
    expect(parsePriceInput("0")).toEqual({ valid: true, value: 0 })
    expect(parsePriceInput("0.6")).toEqual({ valid: true, value: 0.6 })
    expect(parsePriceInput(".25")).toEqual({ valid: true, value: 0.25 })
    expect(parsePriceInput("15.")).toEqual({ valid: true, value: 15 })
    expect(parsePriceInput("-1")).toEqual({ valid: false })
    expect(parsePriceInput("1e5")).toEqual({ valid: false })
    expect(parsePriceInput("abc")).toEqual({ valid: false })
    expect(parsePriceInput("1.2.3")).toEqual({ valid: false })
  })

  test("formats unit prices cleanly without floating-point artifacts", () => {
    expect(formatUnitPrice(undefined)).toBe("")
    expect(formatUnitPrice(-1)).toBe("")
    expect(formatUnitPrice(0)).toBe("0")
    expect(formatUnitPrice(0.1 + 0.2)).toBe("0.3")
    expect(formatUnitPrice(0.075)).toBe("0.075")
    expect(formatUnitPrice(15)).toBe("15")
  })

  test("cleans and normalizes stored reference price entries", () => {
    expect(cleanStoredPrice(undefined)).toBeUndefined()
    expect(cleanStoredPrice({})).toBeUndefined()
    expect(cleanStoredPrice({ input: -2, output: Number.NaN })).toBeUndefined()
    expect(cleanStoredPrice({ input: 0.6, output: 2.2 })).toEqual({ input: 0.6, output: 2.2 })

    expect(normalizeStoredPrice({ input: 0, output: 0 })).toBeUndefined()
    expect(normalizeStoredPrice({ input: 0.6, output: 2.2 })).toEqual({
      input: 0.6,
      output: 2.2,
      cacheRead: 0,
      cacheWrite: 0,
    })
  })

  test("splits stored keys on the first slash so nested model IDs stay intact", () => {
    expect(parseModelPriceKey("openrouter/anthropic/claude-3.5-sonnet")).toEqual({
      providerID: "openrouter",
      modelID: "anthropic/claude-3.5-sonnet",
    })
    expect(parseModelPriceKey("invalid")).toBeUndefined()
    expect(parseModelPriceKey("/model")).toBeUndefined()
    expect(parseModelPriceKey("provider/")).toBeUndefined()
  })

  test("prefers official catalog unit prices over saved entries and supports zero-billed subscription models", () => {
    const officialPrices = officialPriceMap([
      {
        providerID: "anthropic",
        id: "claude-sonnet-4",
        status: "active",
        cost: [{ input: 3, output: 15, cache: { read: 0.3, write: 3.75 } }],
      },
      {
        providerID: "opencode-go",
        id: "glm-5.3-flash",
        status: "active",
        cost: [{ input: 0.15, output: 0.5, cache: { read: 0.03, write: 0 } }],
      },
      {
        providerID: "zhipuai-coding-plan",
        id: "glm-5.4",
        status: "active",
        cost: [{ input: 0, output: 0, cache: { read: 0, write: 0 } }],
      },
      {
        providerID: "legacy",
        id: "old",
        status: "deprecated",
        cost: [{ input: 1, output: 2, cache: { read: 0, write: 0 } }],
      },
    ])

    expect(officialPrices.get("anthropic/claude-sonnet-4")).toEqual({
      input: 3,
      output: 15,
      cacheRead: 0.3,
      cacheWrite: 3.75,
    })
    expect(officialPrices.get("opencode-go/glm-5.3-flash")).toEqual({
      input: 0.15,
      output: 0.5,
      cacheRead: 0.03,
      cacheWrite: 0,
    })
    expect(officialPrices.has("zhipuai-coding-plan/glm-5.4")).toBe(false)
    expect(officialPrices.has("legacy/old")).toBe(false)

    const stored = {
      "anthropic/claude-sonnet-4": { input: 2, output: 10 },
      "zhipuai-coding-plan/glm-5.4": { input: 0.6, output: 2.2, cacheRead: 0.11 },
      "empty/zero": { input: 0, output: 0 },
    }

    // Superseded by official catalog price -> official catalog price wins over the stale user entry.
    expect(
      resolveActiveReferencePrice(stored, officialPrices, { providerID: "anthropic", modelID: "claude-sonnet-4" }),
    ).toEqual({ input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 })

    // Subscription model with official catalog pricing and no saved entry -> falls back to catalog unit price.
    expect(
      resolveActiveReferencePrice(stored, officialPrices, { providerID: "opencode-go", modelID: "glm-5.3-flash" }),
    ).toEqual({ input: 0.15, output: 0.5, cacheRead: 0.03, cacheWrite: 0 })

    // No official price -> active reference price returned with blank fields normalized to 0.
    expect(
      resolveActiveReferencePrice(stored, officialPrices, { providerID: "zhipuai-coding-plan", modelID: "glm-5.4" }),
    ).toEqual({ input: 0.6, output: 2.2, cacheRead: 0.11, cacheWrite: 0 })

    expect(activeReferencePrices(stored, officialPrices)).toEqual({
      "anthropic/claude-sonnet-4": { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
      "opencode-go/glm-5.3-flash": { input: 0.15, output: 0.5, cacheRead: 0.03, cacheWrite: 0 },
      "zhipuai-coding-plan/glm-5.4": { input: 0.6, output: 2.2, cacheRead: 0.11, cacheWrite: 0 },
    })
  })

  test("classifies rows into official, superseded, reference, and unpriced", () => {
    const official = { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 }
    expect(classifyModelPricingRow(official, undefined)).toBe("official")
    expect(classifyModelPricingRow(official, { input: 2 })).toBe("superseded")
    expect(classifyModelPricingRow(undefined, { input: 0.6 })).toBe("reference")
    expect(classifyModelPricingRow(undefined, { input: 0 })).toBe("unpriced")
    expect(classifyModelPricingRow(undefined, undefined)).toBe("unpriced")
  })
})
