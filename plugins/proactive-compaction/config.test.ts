import { describe, expect, test } from "bun:test"
import { DEFAULT_CONFIG, LIMITS, normalizeConfig, sanitizeConfigResponse } from "./config"
import { findReminderPreset, findSummaryPreset } from "./presets"

describe("proactive-compaction config", () => {
  test("defaults to disabled with documented safe defaults", () => {
    expect(DEFAULT_CONFIG.enabled).toBe(false)
    expect(DEFAULT_CONFIG.thresholdMode).toBe("percent")
    expect(DEFAULT_CONFIG.thresholdPercent).toBe(65)
    expect(DEFAULT_CONFIG.thresholdTokens).toBe(100_000)
    expect(DEFAULT_CONFIG.cooldownSteps).toBe(5)
    expect(DEFAULT_CONFIG.keepRecentMessages).toBe(4)
    expect(DEFAULT_CONFIG.reminderPreset).toBe("balanced")
    expect(DEFAULT_CONFIG.summaryPreset).toBe("five-point")
  })

  test("clamps numeric fields into allowed ranges and rejects non-finite values", () => {
    const low = normalizeConfig({
      enabled: true,
      thresholdPercent: 5,
      thresholdTokens: 100,
      cooldownSteps: 0,
      keepRecentMessages: -3,
    })
    expect(low.enabled).toBe(true)
    expect(low.thresholdPercent).toBe(LIMITS.thresholdPercent.min)
    expect(low.thresholdTokens).toBe(LIMITS.thresholdTokens.min)
    expect(low.cooldownSteps).toBe(LIMITS.cooldownSteps.min)
    expect(low.keepRecentMessages).toBe(LIMITS.keepRecentMessages.min)

    const high = normalizeConfig({
      thresholdPercent: 99,
      thresholdTokens: 9_999_999,
      cooldownSteps: 999,
      keepRecentMessages: 120,
    })
    expect(high.thresholdPercent).toBe(LIMITS.thresholdPercent.max)
    expect(high.thresholdTokens).toBe(LIMITS.thresholdTokens.max)
    expect(high.cooldownSteps).toBe(LIMITS.cooldownSteps.max)
    expect(high.keepRecentMessages).toBe(LIMITS.keepRecentMessages.max)

    const invalid = normalizeConfig({
      thresholdPercent: "not-a-number",
      thresholdTokens: Number.NaN,
      cooldownSteps: Number.POSITIVE_INFINITY,
      keepRecentMessages: null,
    })
    expect(invalid.thresholdPercent).toBe(DEFAULT_CONFIG.thresholdPercent)
    expect(invalid.thresholdTokens).toBe(DEFAULT_CONFIG.thresholdTokens)
    expect(invalid.cooldownSteps).toBe(DEFAULT_CONFIG.cooldownSteps)
    expect(invalid.keepRecentMessages).toBe(DEFAULT_CONFIG.keepRecentMessages)
  })

  test("switching preset updates prompt automatically and custom text marks preset as custom", () => {
    const switched = normalizeConfig({ reminderPreset: "strict-rubric", summaryPreset: "zh-ark" })
    expect(switched.reminderPreset).toBe("strict-rubric")
    expect(switched.reminderPrompt).toBe(findReminderPreset("strict-rubric")!.prompt)
    expect(switched.summaryPreset).toBe("zh-ark")
    expect(switched.summaryPrompt).toBe(findSummaryPreset("zh-ark")!.prompt)

    const edited = normalizeConfig({ reminderPrompt: "Custom reminder {{usedPercent}}" }, switched)
    expect(edited.reminderPreset).toBe("custom")
    expect(edited.reminderPrompt).toBe("Custom reminder {{usedPercent}}")
    expect(edited.summaryPreset).toBe("zh-ark")
  })

  test("empty or blank prompt falls back rather than saving empty string", () => {
    const next = normalizeConfig({ reminderPrompt: "   ", summaryPrompt: "" })
    expect(next.reminderPrompt).toBe(DEFAULT_CONFIG.reminderPrompt)
    expect(next.summaryPrompt).toBe(DEFAULT_CONFIG.summaryPrompt)
  })

  test("sanitizeConfigResponse rejects malformed payloads", () => {
    expect(sanitizeConfigResponse(null)).toBeUndefined()
    expect(sanitizeConfigResponse({})).toBeUndefined()
    expect(sanitizeConfigResponse({ enabled: "yes" })).toBeUndefined()

    const valid = sanitizeConfigResponse({ enabled: true, thresholdMode: "tokens", thresholdTokens: 80_000 })
    expect(valid?.enabled).toBe(true)
    expect(valid?.thresholdMode).toBe("tokens")
    expect(valid?.thresholdTokens).toBe(80_000)
  })
})
