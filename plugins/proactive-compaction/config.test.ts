import { describe, expect, test } from "bun:test"
import {
  addCustomPreset,
  DEFAULT_CONFIG,
  deleteCustomPreset,
  isCustomPresetId,
  LIMITS,
  normalizeConfig,
  sanitizeConfigResponse,
  updateCustomPreset,
} from "./config"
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
    const handoff = normalizeConfig({ summaryPreset: "handoff-skill" }, edited)
    expect(handoff.summaryPreset).toBe("handoff-skill")
    expect(handoff.summaryPrompt).toBe(findSummaryPreset("handoff-skill")!.prompt)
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
    expect(valid?.customReminderPresets).toEqual([])
    expect(valid?.customSummaryPresets).toEqual([])
  })

  test("named custom presets survive switching to built-in presets and can be selected back, updated, renamed, and deleted", () => {
    const added = addCustomPreset(DEFAULT_CONFIG, "summary", {
      name: "My Review Summary",
      prompt: "Summarize review decisions and open nits.",
    })
    expect(added.customSummaryPresets).toHaveLength(1)
    const saved = added.customSummaryPresets[0]!
    expect(isCustomPresetId(saved.id)).toBe(true)
    expect(added.summaryPreset).toBe(saved.id)
    expect(added.summaryPrompt).toBe("Summarize review decisions and open nits.")

    // Switch to a built-in preset — the saved custom preset stays intact
    const onBuiltIn = normalizeConfig({ summaryPreset: "handoff-skill" }, added)
    expect(onBuiltIn.summaryPreset).toBe("handoff-skill")
    expect(onBuiltIn.summaryPrompt).toBe(findSummaryPreset("handoff-skill")!.prompt)
    expect(onBuiltIn.customSummaryPresets).toEqual([saved])

    // Switch back to the saved custom preset — restores its exact prompt
    const backToCustom = normalizeConfig({ summaryPreset: saved.id }, onBuiltIn)
    expect(backToCustom.summaryPreset).toBe(saved.id)
    expect(backToCustom.summaryPrompt).toBe("Summarize review decisions and open nits.")

    // Update prompt & rename in place
    const updated = updateCustomPreset(backToCustom, "summary", saved.id, {
      name: "PR Review Summary",
      prompt: "Summarize PR comments and blockers.",
    })
    expect(updated.summaryPreset).toBe(saved.id)
    expect(updated.summaryPrompt).toBe("Summarize PR comments and blockers.")
    expect(updated.customSummaryPresets[0]?.name).toBe("PR Review Summary")

    // Add a second custom preset so we can test deleting both inactive and active presets
    const withTwo = addCustomPreset(updated, "summary", {
      name: "Second Summary",
      prompt: "Keep it ultra short.",
    })
    const second = withTwo.customSummaryPresets[1]!
    expect(withTwo.summaryPreset).toBe(second.id)

    // Deleting an inactive custom preset keeps the active selection unchanged
    const afterInactiveDelete = deleteCustomPreset(withTwo, "summary", saved.id)
    expect(afterInactiveDelete.customSummaryPresets).toEqual([second])
    expect(afterInactiveDelete.summaryPreset).toBe(second.id)
    expect(afterInactiveDelete.summaryPrompt).toBe("Keep it ultra short.")

    // Deleting the active custom preset falls back to the default built-in preset
    const afterActiveDelete = deleteCustomPreset(afterInactiveDelete, "summary", second.id)
    expect(afterActiveDelete.customSummaryPresets).toEqual([])
    expect(afterActiveDelete.summaryPreset).toBe(DEFAULT_CONFIG.summaryPreset)
    expect(afterActiveDelete.summaryPrompt).toBe(DEFAULT_CONFIG.summaryPrompt)
  })

  test("sanitizes invalid custom preset entries and keeps legacy unnamed custom payloads readable", () => {
    const cleaned = normalizeConfig({
      customReminderPresets: [
        { id: "not-prefixed", name: "Bad", prompt: "Bad" },
        { id: "custom:", name: "Empty suffix", prompt: "Bad" },
        { id: "custom:ok", name: "  Valid Name  ", prompt: "  Use {{usedPercent}}  " },
        { id: "custom:ok", name: "Duplicate", prompt: "Should be skipped" },
        { id: "custom:blank", name: "   ", prompt: "No name" },
      ],
      reminderPreset: "custom:ok",
      summaryPreset: "custom",
      summaryPrompt: "Legacy unnamed custom prompt",
    })
    expect(cleaned.customReminderPresets).toEqual([
      { id: "custom:ok", name: "Valid Name", prompt: "Use {{usedPercent}}" },
    ])
    expect(cleaned.reminderPreset).toBe("custom:ok")
    expect(cleaned.reminderPrompt).toBe("Use {{usedPercent}}")
    expect(cleaned.summaryPreset).toBe("custom")
    expect(cleaned.summaryPrompt).toBe("Legacy unnamed custom prompt")
  })
})
