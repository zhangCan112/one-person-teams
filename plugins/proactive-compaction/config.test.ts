import { describe, expect, test } from "bun:test"
import {
  addCustomPreset,
  applyConfigPatch,
  CONFIG_FIELD_KEYS,
  CONFIG_JSON_SCHEMA,
  DEFAULT_CONFIG,
  deleteCustomPreset,
  isCustomPresetId,
  LIMITS,
  parseStoredConfig,
  promptPresetOptions,
  promptPresetSourceNote,
  promptSlot,
  resetPromptPreset,
  sameConfig,
  sanitizeConfigResponse,
  selectPromptPreset,
  updateCustomPreset,
  type ProactiveCompactionConfig,
} from "./config"
import { findReminderPreset, findSummaryPreset } from "./presets"

describe("proactive-compaction config", () => {
  test("defaults to disabled with documented safe defaults", () => {
    expect(DEFAULT_CONFIG.enabled).toBe(false)
    expect(DEFAULT_CONFIG.thresholdMode).toBe("percent")
    expect(DEFAULT_CONFIG.thresholdPercent).toBe(65)
    expect(DEFAULT_CONFIG.thresholdTokens).toBe(100_000)
    expect(DEFAULT_CONFIG.shadowCloneThresholdMode).toBe("percent")
    expect(DEFAULT_CONFIG.shadowCloneThresholdPercent).toBe(20)
    expect(DEFAULT_CONFIG.shadowCloneThresholdTokens).toBe(200_000)
    expect(DEFAULT_CONFIG.cooldownSteps).toBe(5)
    expect(DEFAULT_CONFIG.keepRecentMessages).toBe(4)
    expect(DEFAULT_CONFIG.reminderPreset).toBe("balanced")
    expect(DEFAULT_CONFIG.summaryPreset).toBe("five-point")
    expect(CONFIG_FIELD_KEYS).toEqual(Object.keys(DEFAULT_CONFIG) as (keyof ProactiveCompactionConfig)[])
  })

  test("clamps numeric fields into allowed ranges and rejects non-finite values", () => {
    const low = parseStoredConfig({
      enabled: true,
      thresholdPercent: 5,
      thresholdTokens: 100,
      shadowCloneThresholdPercent: 1,
      shadowCloneThresholdTokens: 100,
      cooldownSteps: 0,
      keepRecentMessages: -3,
    })
    expect(low.enabled).toBe(true)
    expect(low.thresholdPercent).toBe(LIMITS.thresholdPercent.min)
    expect(low.thresholdTokens).toBe(LIMITS.thresholdTokens.min)
    expect(low.shadowCloneThresholdPercent).toBe(LIMITS.shadowCloneThresholdPercent.min)
    expect(low.shadowCloneThresholdTokens).toBe(LIMITS.shadowCloneThresholdTokens.min)
    expect(low.cooldownSteps).toBe(LIMITS.cooldownSteps.min)
    expect(low.keepRecentMessages).toBe(LIMITS.keepRecentMessages.min)

    const high = parseStoredConfig({
      thresholdPercent: 99,
      thresholdTokens: 9_999_999,
      shadowCloneThresholdPercent: 99,
      shadowCloneThresholdTokens: 9_999_999,
      cooldownSteps: 999,
      keepRecentMessages: 120,
    })
    expect(high.thresholdPercent).toBe(LIMITS.thresholdPercent.max)
    expect(high.thresholdTokens).toBe(LIMITS.thresholdTokens.max)
    expect(high.shadowCloneThresholdPercent).toBe(LIMITS.shadowCloneThresholdPercent.max)
    expect(high.shadowCloneThresholdTokens).toBe(LIMITS.shadowCloneThresholdTokens.max)
    expect(high.cooldownSteps).toBe(LIMITS.cooldownSteps.max)
    expect(high.keepRecentMessages).toBe(LIMITS.keepRecentMessages.max)

    const invalid = parseStoredConfig({
      thresholdPercent: "not-a-number",
      thresholdTokens: Number.NaN,
      shadowCloneThresholdPercent: "not-a-number",
      shadowCloneThresholdTokens: Number.NaN,
      cooldownSteps: Number.POSITIVE_INFINITY,
      keepRecentMessages: null,
    })
    expect(invalid.thresholdPercent).toBe(DEFAULT_CONFIG.thresholdPercent)
    expect(invalid.thresholdTokens).toBe(DEFAULT_CONFIG.thresholdTokens)
    expect(invalid.shadowCloneThresholdPercent).toBe(DEFAULT_CONFIG.shadowCloneThresholdPercent)
    expect(invalid.shadowCloneThresholdTokens).toBe(DEFAULT_CONFIG.shadowCloneThresholdTokens)
    expect(invalid.cooldownSteps).toBe(DEFAULT_CONFIG.cooldownSteps)
    expect(invalid.keepRecentMessages).toBe(DEFAULT_CONFIG.keepRecentMessages)
  })

  test("switching preset updates prompt automatically and custom text marks preset as custom", () => {
    const switched = parseStoredConfig({ reminderPreset: "strict-rubric", summaryPreset: "zh-ark" })
    expect(switched.reminderPreset).toBe("strict-rubric")
    expect(switched.reminderPrompt).toBe(findReminderPreset("strict-rubric")!.prompt)
    expect(switched.summaryPreset).toBe("zh-ark")
    expect(switched.summaryPrompt).toBe(findSummaryPreset("zh-ark")!.prompt)

    const edited = applyConfigPatch(switched, { reminderPrompt: "Custom reminder {{usedPercent}}" })
    expect(edited.reminderPreset).toBe("custom")
    expect(edited.reminderPrompt).toBe("Custom reminder {{usedPercent}}")
    const handoff = applyConfigPatch(edited, { summaryPreset: "handoff-skill" })
    expect(handoff.summaryPreset).toBe("handoff-skill")
    expect(handoff.summaryPrompt).toBe(findSummaryPreset("handoff-skill")!.prompt)
  })

  test("empty or blank prompt falls back rather than saving empty string", () => {
    const next = parseStoredConfig({ reminderPrompt: "   ", summaryPrompt: "" })
    expect(next.reminderPrompt).toBe(DEFAULT_CONFIG.reminderPrompt)
    expect(next.summaryPrompt).toBe(DEFAULT_CONFIG.summaryPrompt)
  })

  test("patch keeps the base config while a stored snapshot fills missing fields with defaults", () => {
    const configured = addCustomPreset(
      applyConfigPatch(DEFAULT_CONFIG, {
        enabled: true,
        thresholdMode: "tokens",
        thresholdTokens: 42_000,
        cooldownSteps: 9,
        keepRecentMessages: 7,
      }),
      "reminder",
      { name: "My Reminder", prompt: "Use {{usedPercent}} carefully" },
    )
    const reminderId = configured.customReminderPresets[0]!.id

    const patched = applyConfigPatch(configured, { thresholdPercent: 30 })
    expect(patched).toMatchObject({
      enabled: true,
      thresholdMode: "tokens",
      thresholdPercent: 30,
      thresholdTokens: 42_000,
      cooldownSteps: 9,
      keepRecentMessages: 7,
      reminderPreset: reminderId,
      reminderPrompt: "Use {{usedPercent}} carefully",
    })
    expect(patched.customReminderPresets).toEqual(configured.customReminderPresets)

    const snapshot = parseStoredConfig({ enabled: true, thresholdPercent: 30 })
    expect(snapshot).toMatchObject({
      enabled: true,
      thresholdMode: DEFAULT_CONFIG.thresholdMode,
      thresholdPercent: 30,
      thresholdTokens: DEFAULT_CONFIG.thresholdTokens,
      cooldownSteps: DEFAULT_CONFIG.cooldownSteps,
      keepRecentMessages: DEFAULT_CONFIG.keepRecentMessages,
      reminderPreset: DEFAULT_CONFIG.reminderPreset,
      reminderPrompt: DEFAULT_CONFIG.reminderPrompt,
    })
    expect(snapshot.customReminderPresets).toEqual([])
    expect(sameConfig(snapshot, applyConfigPatch(DEFAULT_CONFIG, { enabled: true, thresholdPercent: 30 }))).toBe(true)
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
    const onBuiltIn = applyConfigPatch(added, { summaryPreset: "handoff-skill" })
    expect(onBuiltIn.summaryPreset).toBe("handoff-skill")
    expect(onBuiltIn.summaryPrompt).toBe(findSummaryPreset("handoff-skill")!.prompt)
    expect(onBuiltIn.customSummaryPresets).toEqual([saved])

    // Switch back to the saved custom preset — restores its exact prompt
    const backToCustom = applyConfigPatch(onBuiltIn, { summaryPreset: saved.id })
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

  test("reminder and summary presets share kind-driven add, update, delete, option and source-note behavior", () => {
    const optionLabels = {
      customGroup: "Custom",
      builtInGroup: "Built-in",
      custom: "Unnamed custom",
      builtIn: (kind: string, id: string) => `builtin:${kind}:${id}`,
    }
    const sourceLabels = {
      custom: (name: string) => `custom:${name}`,
      builtIn: (source: string) => `source:${source}`,
      fallback: "fallback",
    }

    for (const kind of ["reminder", "summary"] as const) {
      const defaults = promptSlot(DEFAULT_CONFIG, kind)
      expect(defaults.preset).toBe(defaults.defaultPreset)
      expect(defaults.isDefaultPreset).toBe(true)
      expect(defaults.placeholders.length > 0).toBe(kind === "reminder")

      const added = addCustomPreset(DEFAULT_CONFIG, kind, {
        name: `${kind} custom`,
        prompt: `${kind} prompt`,
      })
      const custom = promptSlot(added, kind).customPresets[0]!
      expect(promptSlot(added, kind)).toMatchObject({
        preset: custom.id,
        prompt: `${kind} prompt`,
        activeCustomPreset: custom,
        isDefaultPreset: false,
        isLegacyCustom: false,
        canCreateCustom: true,
      })
      expect(promptPresetOptions(added, kind, optionLabels)[0]).toEqual({
        value: custom.id,
        label: `${kind} custom`,
        group: "Custom",
      })
      expect(
        promptPresetOptions(added, kind, optionLabels).some(
          (option) => option.group === "Built-in" && option.label.startsWith(`builtin:${kind}:`),
        ),
      ).toBe(true)
      expect(promptPresetSourceNote(added, kind, sourceLabels)).toBe(`custom:${kind} custom`)

      const backToDefault = resetPromptPreset(added, kind)
      expect(promptSlot(backToDefault, kind)).toMatchObject({
        preset: defaults.defaultPreset,
        prompt: defaults.prompt,
        isDefaultPreset: true,
      })
      expect(promptSlot(backToDefault, kind).customPresets).toEqual([custom])
      expect(promptPresetSourceNote(backToDefault, kind, sourceLabels)).toContain("source:")

      const selected = selectPromptPreset(backToDefault, kind, custom.id)
      expect(promptSlot(selected, kind).prompt).toBe(`${kind} prompt`)

      const updated = updateCustomPreset(selected, kind, custom.id, {
        name: `${kind} renamed`,
        prompt: `${kind} updated`,
      })
      expect(promptSlot(updated, kind)).toMatchObject({
        prompt: `${kind} updated`,
        activeCustomPreset: { id: custom.id, name: `${kind} renamed`, prompt: `${kind} updated` },
      })

      const withTwo = addCustomPreset(updated, kind, { name: `${kind} second`, prompt: "second prompt" })
      const second = promptSlot(withTwo, kind).customPresets[1]!
      expect(promptSlot(withTwo, kind).preset).toBe(second.id)

      const afterInactiveDelete = deleteCustomPreset(withTwo, kind, custom.id)
      expect(promptSlot(afterInactiveDelete, kind).customPresets).toEqual([second])
      expect(promptSlot(afterInactiveDelete, kind).preset).toBe(second.id)

      const afterActiveDelete = deleteCustomPreset(afterInactiveDelete, kind, second.id)
      expect(promptSlot(afterActiveDelete, kind)).toMatchObject({
        preset: defaults.defaultPreset,
        prompt: defaults.prompt,
        customPresets: [],
        isDefaultPreset: true,
      })

      const legacy = parseStoredConfig(
        kind === "reminder"
          ? { enabled: true, reminderPreset: "custom", reminderPrompt: "legacy prompt" }
          : { enabled: true, summaryPreset: "custom", summaryPrompt: "legacy prompt" },
      )
      expect(promptPresetOptions(legacy, kind, optionLabels)[0]).toMatchObject({ value: "custom", group: "" })
      expect(promptPresetSourceNote(legacy, kind, sourceLabels)).toBe("fallback")
    }
  })

  test("config field contract drives schema and comparison without silently omitting fields", () => {
    expect(CONFIG_FIELD_KEYS).toEqual(Object.keys(DEFAULT_CONFIG) as (keyof ProactiveCompactionConfig)[])
    expect(Object.keys(CONFIG_JSON_SCHEMA.properties)).toEqual(CONFIG_FIELD_KEYS)
    expect(CONFIG_JSON_SCHEMA.required).toEqual(CONFIG_FIELD_KEYS)
    expect(CONFIG_JSON_SCHEMA.additionalProperties).toBe(false)
    expect(sameConfig(DEFAULT_CONFIG, { ...DEFAULT_CONFIG })).toBe(true)
    expect(sameConfig(DEFAULT_CONFIG, parseStoredConfig(DEFAULT_CONFIG))).toBe(true)

    const changedValue = (value: unknown): unknown => {
      if (typeof value === "boolean") return !value
      if (typeof value === "number") return value + 1
      if (typeof value === "string") return `${value}-changed`
      if (Array.isArray(value)) return [...value, { id: "custom:changed", name: "changed", prompt: "changed" }]
      throw new Error("add a changed-value case for the new config field")
    }

    for (const key of CONFIG_FIELD_KEYS) {
      const changed = { ...DEFAULT_CONFIG, [key]: changedValue(DEFAULT_CONFIG[key]) } as ProactiveCompactionConfig
      expect(sameConfig(DEFAULT_CONFIG, changed)).toBe(false)
    }

    const withPreset = addCustomPreset(DEFAULT_CONFIG, "reminder", { name: "Name", prompt: "Prompt" })
    const renamed = updateCustomPreset(withPreset, "reminder", withPreset.customReminderPresets[0]!.id, {
      name: "Renamed",
    })
    expect(sameConfig(withPreset, renamed)).toBe(false)
    expect(sameConfig(withPreset, parseStoredConfig(withPreset))).toBe(true)
  })

  test("sanitizes invalid custom preset entries and keeps legacy unnamed custom payloads readable", () => {
    const cleaned = parseStoredConfig({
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
