import { describe, expect, test } from "bun:test"
import {
  calculateReferenceCost,
  extractOfficialPrice,
  hasPositivePrice,
  modelPriceKey,
  resolveCost,
  type ModelPrice,
  type TokenUsage,
} from "../src/gui/pricing.js"

const sampleTokens: TokenUsage = {
  input: 1_000_000,
  output: 500_000,
  reasoning: 250_000,
  cache: { read: 2_000_000, write: 1_000_000 },
}

const samplePrice: ModelPrice = {
  input: 1,
  output: 4,
  cacheRead: 0.1,
  cacheWrite: 0.5,
}

describe("gui pricing helpers", () => {
  test("formats canonical model price keys", () => {
    expect(modelPriceKey({ providerID: "zhipuai-coding-plan", modelID: "glm-5.4" })).toBe("zhipuai-coding-plan/glm-5.4")
  })

  test("checks whether a price has at least one positive finite rate", () => {
    expect(hasPositivePrice(undefined)).toBe(false)
    expect(hasPositivePrice({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 })).toBe(false)
    expect(hasPositivePrice({ input: -1, output: Number.NaN, cacheRead: Number.POSITIVE_INFINITY, cacheWrite: 0 })).toBe(
      false,
    )
    expect(hasPositivePrice({ input: 0, output: 0, cacheRead: 0.05, cacheWrite: 0 })).toBe(true)
  })

  test("extracts official base-tier catalog pricing and ignores zero-cost entries", () => {
    expect(extractOfficialPrice(undefined)).toBeUndefined()
    expect(extractOfficialPrice([])).toBeUndefined()
    expect(extractOfficialPrice([{ input: 0, output: 0, cache: { read: 0, write: 0 } }])).toBeUndefined()

    expect(
      extractOfficialPrice([
        { tier: { type: "context", size: 200_000 }, input: 6, output: 30, cache: { read: 0.6, write: 7.5 } },
        { input: 3, output: 15, cache: { read: 0.3, write: 3.75 } },
      ]),
    ).toEqual({ input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 })

    expect(extractOfficialPrice({ input: 0.5, output: 2, cache: { read: 0.1, write: 0 } })).toEqual({
      input: 0.5,
      output: 2,
      cacheRead: 0.1,
      cacheWrite: 0,
    })
  })

  test("bills reasoning tokens at the output rate", () => {
    // 1M * $1 + (0.5M + 0.25M) * $4 + 2M * $0.1 + 1M * $0.5 = 1 + 3 + 0.2 + 0.5 = 4.7
    expect(calculateReferenceCost(sampleTokens, samplePrice)).toBeCloseTo(4.7, 10)
    expect(calculateReferenceCost(undefined, samplePrice)).toBe(0)
    expect(calculateReferenceCost(sampleTokens, undefined)).toBe(0)
  })

  test("resolves actual, reference, plan, and none in priority order without double-counting", () => {
    // 1. Official cost > 0 always wins, even when a reference price is provided.
    expect(resolveCost({ officialCost: 0.42, tokens: sampleTokens, price: samplePrice })).toEqual({
      kind: "actual",
      amount: 0.42,
    })
    expect(resolveCost({ officialCost: 0.001, tokens: undefined, price: undefined })).toEqual({
      kind: "actual",
      amount: 0.001,
    })

    // 2. Official cost === 0 with tokens and a configured reference price -> reference.
    const ref = resolveCost({ officialCost: 0, tokens: sampleTokens, price: samplePrice })
    expect(ref.kind).toBe("reference")
    expect(ref.amount).toBeCloseTo(4.7, 10)

    // 3. Official cost === 0 with tokens and no active reference price -> plan.
    expect(resolveCost({ officialCost: 0, tokens: sampleTokens, price: undefined })).toEqual({
      kind: "plan",
      amount: 0,
    })
    expect(
      resolveCost({
        officialCost: 0,
        tokens: sampleTokens,
        price: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      }),
    ).toEqual({
      kind: "plan",
      amount: 0,
    })

    // 4. Zero official cost and zero tokens -> none, even when a reference price is configured.
    const zero: TokenUsage = { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }
    expect(resolveCost({ officialCost: 0, tokens: zero, price: samplePrice })).toEqual({
      kind: "none",
      amount: 0,
    })
    expect(resolveCost({ officialCost: undefined, tokens: undefined, price: samplePrice })).toEqual({
      kind: "none",
      amount: 0,
    })
  })
})
