import { describe, expect, test } from "bun:test"
import { applyConfigPatch, DEFAULT_CONFIG } from "./config"
import {
  appendReminderToMessages,
  createSessionCompactionState,
  detectCheckpointId,
  effectiveThreshold,
  estimateCurrentTokens,
  evaluateReminder,
  isShadowCloneRootSession,
  measureContextChars,
  officialCeiling,
  officialPrecomputeStart,
  readStepTokens,
  resetAfterCompaction,
  resolveInputWindow,
  shadowCloneThreshold,
  PROACTIVE_COMPACTION_TOKEN_TTL_MS,
  SHADOW_CLONE_COMPACT_CHOICES_PROMPT,
  SHADOW_CLONE_ROUTING_REMINDER_PROMPT,
  type MutableRequestMessage,
} from "./reminder"

const enabledConfig = (overrides: Record<string, unknown> = {}) =>
  applyConfigPatch(DEFAULT_CONFIG, { enabled: true, ...overrides })

/** 百万词元窗口：官方预写起点约 790k，不会干扰常规阈值测试。 */
const WIDE = 1_000_000

describe("proactive-compaction token accounting", () => {
  test("parses step usage into total and prompt tokens", () => {
    expect(readStepTokens({ input: 1000, output: 200, reasoning: 300, cache: { read: 5000, write: 500 } })).toEqual({
      tokens: 7000,
      prompt: 6500,
    })
    expect(readStepTokens({ input: 0, output: 0, cache: { read: 0, write: 0 } })).toBeUndefined()
    expect(readStepTokens(undefined)).toBeUndefined()
    expect(readStepTokens({ input: -5, output: "x" })).toBeUndefined()
  })

  test("resolves the effective input window like the official inputWindow", () => {
    expect(resolveInputWindow({ context: 200_000, input: 180_000 })).toBe(180_000)
    expect(resolveInputWindow({ context: 128_000 })).toBe(128_000)
    expect(resolveInputWindow({ input: 32_000 })).toBe(32_000)
    expect(resolveInputWindow({})).toBeUndefined()
    expect(resolveInputWindow(null)).toBeUndefined()
  })

  test("estimates current tokens from the measured anchor plus character delta", () => {
    const state = createSessionCompactionState()
    expect(estimateCurrentTokens(state, 40_000)).toEqual({ tokens: 10_000, estimated: true })
    state.measured = { tokens: 50_000, prompt: 48_000, baseChars: 100_000, at: 1 }
    expect(estimateCurrentTokens(state, 108_000)).toEqual({ tokens: 52_000, estimated: true })
    expect(estimateCurrentTokens(state, 90_000)).toEqual({ tokens: 50_000, estimated: false })
  })

  test("measures context characters and detects the official checkpoint", () => {
    expect(
      measureContextChars({
        system: [{ type: "text", text: "abcd" }],
        tools: { read: { description: "x" } },
        messages: [
          { role: "user", content: [{ type: "text", text: "hello" }] },
          { role: "assistant", content: [{ type: "tool-call", name: "read", input: { a: 1 } }] },
          { role: "tool", content: [{ type: "tool-result", name: "read", result: "out" }] },
          { role: "user", content: [{ type: "media", media: { source: { type: "base64", data: "zzzz" } } }] },
        ],
      }),
    ).toBeGreaterThan(20)

    expect(
      detectCheckpointId([{ id: "cmp_1", role: "user", content: [{ type: "text", text: "<conversation-checkpoint>\n..." }] }]),
    ).toBe("cmp_1")
    expect(detectCheckpointId([{ id: "u1", role: "user", content: [{ type: "text", text: "hello" }] }])).toBeUndefined()
    expect(detectCheckpointId([{ id: "u2", role: "user", content: "<conversation-checkpoint>plain" }])).toBe("u2")
  })
})

describe("effective threshold stays ahead of the official background summary", () => {
  test("mirrors the official ceiling and precompute start formulas", () => {
    expect(officialCeiling(200_000)).toBe(170_000)
    expect(officialCeiling(128_000)).toBe(108_800)
    expect(officialCeiling(64_000)).toBe(48_000)
    // 200k window: lead is capped at 60k -> 110k; 128k window: half the room (54.4k) is smaller -> 54.4k
    expect(officialPrecomputeStart(200_000, 0)).toBe(110_000)
    expect(officialPrecomputeStart(128_000, 0)).toBe(54_400)
    expect(officialPrecomputeStart(200_000, 20_000)).toBe(110_000)
  })

  test("caps a water level that would land after the official precomputed summary exists", () => {
    const capped = effectiveThreshold(
      { thresholdMode: "percent", thresholdPercent: 65, thresholdTokens: 100_000 },
      200_000,
      undefined,
    )
    expect(capped?.capped).toBe(true)
    expect(capped?.requested).toBe(130_000)
    // 110k precompute start minus a 10k margin
    expect(capped?.tokens).toBe(100_000)

    const notCapped = effectiveThreshold(
      { thresholdMode: "percent", thresholdPercent: 40, thresholdTokens: 100_000 },
      200_000,
      undefined,
    )
    expect(notCapped).toEqual({ requested: 80_000, tokens: 80_000, capped: false })
  })

  test("keeps the cap above a floor and follows the token mode when the window is unknown", () => {
    // 32k window: ceiling 16k, precompute start 8k, minus the 4k minimum margin
    const tiny = effectiveThreshold(
      { thresholdMode: "tokens", thresholdPercent: 65, thresholdTokens: 50_000 },
      32_000,
      undefined,
    )
    expect(tiny?.tokens).toBe(4_000)
    expect(tiny?.capped).toBe(true)

    const unknown = effectiveThreshold(
      { thresholdMode: "tokens", thresholdPercent: 65, thresholdTokens: 80_000 },
      undefined,
      undefined,
    )
    expect(unknown).toEqual({ requested: 80_000, tokens: 80_000, capped: false })

    expect(
      effectiveThreshold({ thresholdMode: "percent", thresholdPercent: 60, thresholdTokens: 1 }, undefined, undefined),
    ).toBeUndefined()
  })
})

describe("proactive-compaction evaluation", () => {
  test("never nudges when disabled", () => {
    const state = createSessionCompactionState()
    const decision = evaluateReminder({
      config: DEFAULT_CONFIG,
      state,
      usedTokens: 180_000,
      limitTokens: WIDE,
    })
    expect(decision).toEqual({ action: "skip", reason: "disabled" })
    expect(state.step).toBe(0)
  })

  test("nudges non-root sessions at the compaction threshold like any other session", () => {
    const state = createSessionCompactionState()
    const decision = evaluateReminder({
      config: enabledConfig(),
      state,
      usedTokens: 700_000,
      limitTokens: WIDE,
    })
    expect(decision.action).toBe("nudge")
    if (decision.action === "nudge") {
      expect(decision.text).toContain("compact_context")
      expect(decision.text).not.toContain("subagent_fork")
    }
  })

  test("does not guess window size in percent mode when limit is unknown", () => {
    const state = createSessionCompactionState()
    const decision = evaluateReminder({
      config: enabledConfig({ thresholdMode: "percent", thresholdPercent: 60 }),
      state,
      usedTokens: 190_000,
      limitTokens: undefined,
    })
    expect(decision).toEqual({ action: "skip", reason: "unknown-window" })
  })

  test("triggers in tokens mode even when model window is unknown", () => {
    const state = createSessionCompactionState()
    const decision = evaluateReminder({
      config: enabledConfig({ thresholdMode: "tokens", thresholdTokens: 80_000 }),
      state,
      usedTokens: 85_000,
      limitTokens: undefined,
    })
    expect(decision.action).toBe("nudge")
    if (decision.action === "nudge") {
      expect(decision.text).toContain("85k")
      expect(decision.text).toContain("80k tokens")
    }
  })

  test("triggers once on crossing threshold, then respects cooldownSteps", () => {
    const state = createSessionCompactionState()
    const config = enabledConfig({ thresholdPercent: 65, cooldownSteps: 3 })

    // Below threshold
    expect(evaluateReminder({ config, state, usedTokens: 600_000, limitTokens: WIDE })).toEqual({
      action: "skip",
      reason: "below-threshold",
    })

    // First crossing at step 2 -> immediate nudge
    const first = evaluateReminder({ config, state, usedTokens: 650_000, limitTokens: WIDE })
    expect(first.action).toBe("nudge")
    if (first.action === "nudge") {
      expect(first.text).toContain("65%")
      expect(first.text).toContain("650k")
      expect(first.text).toContain("1M")
      expect(first.text).toContain("350k")
    }

    // Steps 3 and 4 -> cooldown
    expect(evaluateReminder({ config, state, usedTokens: 660_000, limitTokens: WIDE })).toEqual({
      action: "skip",
      reason: "cooldown",
    })
    expect(evaluateReminder({ config, state, usedTokens: 670_000, limitTokens: WIDE })).toEqual({
      action: "skip",
      reason: "cooldown",
    })

    // Step 5 (5 - 2 = 3 >= cooldownSteps) -> nudges again
    const second = evaluateReminder({ config, state, usedTokens: 680_000, limitTokens: WIDE })
    expect(second.action).toBe("nudge")
    expect(state.nudgeCount).toBe(2)
  })

  test("labels a capped threshold and nudges at the capped level", () => {
    const state = createSessionCompactionState()
    const config = enabledConfig({ thresholdPercent: 70 })
    const decision = evaluateReminder({ config, state, usedTokens: 101_000, limitTokens: 200_000 })
    expect(decision.action).toBe("nudge")
    if (decision.action === "nudge") {
      expect(decision.metrics.thresholdLabel).toBe("50% (capped)")
      expect(decision.text).toContain("50% (capped)")
    }
  })

  test("stays silent while proactive compaction is pending, expires stale token, and resets with grace step after compaction", () => {
    const state = createSessionCompactionState()
    const config = enabledConfig({ thresholdPercent: 60, cooldownSteps: 1 })

    state.pendingProactiveCompaction = { createdAt: 1_000 }
    expect(
      evaluateReminder({ config, state, usedTokens: 700_000, limitTokens: WIDE, now: 2_000 }),
    ).toEqual({ action: "skip", reason: "proactive-compaction-pending" })

    // Expired token clears automatically and allows nudging again
    const afterExpiry = evaluateReminder({
      config,
      state,
      usedTokens: 700_000,
      limitTokens: WIDE,
      now: 1_000 + PROACTIVE_COMPACTION_TOKEN_TTL_MS + 1,
    })
    expect(afterExpiry.action).toBe("nudge")
    expect(state.pendingProactiveCompaction).toBeUndefined()

    // Reset after compaction leaves 1 grace step before re-evaluating
    resetAfterCompaction(state)
    expect(evaluateReminder({ config, state, usedTokens: 700_000, limitTokens: WIDE })).toEqual({
      action: "skip",
      reason: "post-compaction-grace",
    })
    expect(evaluateReminder({ config, state, usedTokens: 700_000, limitTokens: WIDE }).action).toBe(
      "nudge",
    )
  })

  test("resolves the shadow clone threshold in percent or fixed token mode", () => {
    expect(shadowCloneThreshold(enabledConfig(), WIDE)).toBe(200_000)
    expect(
      shadowCloneThreshold(enabledConfig({ shadowCloneThresholdMode: "percent", shadowCloneThresholdPercent: 20 }), 1_000_000),
    ).toBe(200_000)
    expect(
      shadowCloneThreshold(enabledConfig({ shadowCloneThresholdMode: "tokens", shadowCloneThresholdTokens: 123_456 }), undefined),
    ).toBe(123_456)
    expect(
      shadowCloneThreshold(enabledConfig({ shadowCloneThresholdMode: "percent" }), undefined),
    ).toBeUndefined()
  })

  test("recognizes only the shadow clone root session metadata, not fork members or disabled trees", () => {
    expect(isShadowCloneRootSession("ses_root", { shadowClone: { enabled: true, rootSessionID: "ses_root" } })).toBe(true)
    expect(isShadowCloneRootSession("ses_fork", { shadowClone: { enabled: true, rootSessionID: "ses_root" } })).toBe(false)
    expect(isShadowCloneRootSession("ses_root", { shadowClone: { enabled: false, rootSessionID: "ses_root" } })).toBe(false)
    expect(isShadowCloneRootSession("ses_root", {})).toBe(false)
    expect(isShadowCloneRootSession("ses_root", undefined)).toBe(false)
  })

  test("nudges shadow clone root at the 20% default with routing guidance before the compaction threshold", () => {
    const state = createSessionCompactionState()
    const config = enabledConfig()
    const decision = evaluateReminder({
      config,
      state,
      usedTokens: 200_000,
      limitTokens: WIDE,
      shadowCloneRoot: true,
    })
    expect(decision.action).toBe("nudge")
    if (decision.action === "nudge") {
      expect(SHADOW_CLONE_ROUTING_REMINDER_PROMPT).toContain("{{usedTokens}}")
      expect(decision.text).toContain("Shadow clone mode is on")
      expect(decision.text).toContain("ex-ante context isolation")
      expect(decision.text).toContain("planning, orchestration, integration, and verification role")
      expect(decision.text).toContain("next separable chunk")
      expect(decision.text).toContain("subagent_fork")
      expect(decision.text).toContain("fresh subagent")
      expect(decision.text).toContain("Small or tightly coupled steps can stay inline")
      expect(decision.text).toContain("natural task boundary")
      expect(decision.text).not.toContain("{{")
      expect(decision.text).toContain("200k")
      expect(decision.text).toContain("1M")
      expect(decision.text).toContain("800k")
      expect(decision.text).toContain("20%")
      expect(decision.text).not.toContain("compact_context")
      expect(decision.text).not.toContain(SHADOW_CLONE_COMPACT_CHOICES_PROMPT)
    }
    expect(SHADOW_CLONE_ROUTING_REMINDER_PROMPT).not.toMatch(/\b(do not|don't|never|cannot|can't|not|only)\b/i)
    expect(SHADOW_CLONE_ROUTING_REMINDER_PROMPT).not.toContain("Finish the current")
    expect(SHADOW_CLONE_ROUTING_REMINDER_PROMPT).not.toContain("clear file set")
  })

  test("does not nudge fork members or non-shadow-clone sessions at the shadow threshold", () => {
    const config = enabledConfig()
    expect(
      evaluateReminder({
        config,
        state: createSessionCompactionState(),
        usedTokens: 200_000,
        limitTokens: WIDE,
        shadowCloneRoot: false,
      }),
    ).toEqual({ action: "skip", reason: "below-threshold" })
    expect(
      evaluateReminder({
        config,
        state: createSessionCompactionState(),
        usedTokens: 200_000,
        limitTokens: WIDE,
      }),
    ).toEqual({ action: "skip", reason: "below-threshold" })
  })

  test("supports absolute token threshold for the shadow clone reminder and shared cooldown", () => {
    const state = createSessionCompactionState()
    const config = enabledConfig({
      thresholdPercent: 80,
      shadowCloneThresholdMode: "tokens",
      shadowCloneThresholdTokens: 90_000,
      cooldownSteps: 3,
    })
    const first = evaluateReminder({
      config,
      state,
      usedTokens: 95_000,
      limitTokens: WIDE,
      shadowCloneRoot: true,
    })
    expect(first.action).toBe("nudge")
    expect(evaluateReminder({ config, state, usedTokens: 96_000, limitTokens: WIDE, shadowCloneRoot: true })).toEqual({
      action: "skip",
      reason: "cooldown",
    })
    expect(evaluateReminder({ config, state, usedTokens: 97_000, limitTokens: WIDE, shadowCloneRoot: true }).action).toBe(
      "skip",
    )
    expect(evaluateReminder({ config, state, usedTokens: 98_000, limitTokens: WIDE, shadowCloneRoot: true }).action).toBe(
      "nudge",
    )
  })

  test("at the compaction threshold, root sessions get the compact and fork asymmetry guidance", () => {
    const state = createSessionCompactionState()
    const config = enabledConfig({ thresholdPercent: 65 })
    const decision = evaluateReminder({
      config,
      state,
      usedTokens: 650_000,
      limitTokens: WIDE,
      shadowCloneRoot: true,
    })
    expect(decision.action).toBe("nudge")
    if (decision.action === "nudge") {
      expect(decision.text).toContain("compact_context")
      expect(decision.text).toContain(SHADOW_CLONE_COMPACT_CHOICES_PROMPT)
      expect(decision.text).toContain("subagent_fork")
      expect(decision.text).toContain("planning, orchestration, integration, and verification")
      expect(decision.text).toContain("compact_context reduces context already in the main conversation")
      expect(decision.text).toContain("subagent_fork preserves the conversation prefix")
      expect(decision.text).toContain("fresh subagent")
      expect(decision.text).toContain("small steps can stay inline")
      expect(decision.text).toContain("Compact when current history is the burden")
    }
    expect(SHADOW_CLONE_COMPACT_CHOICES_PROMPT).not.toContain("two context-engineering options")
    expect(SHADOW_CLONE_COMPACT_CHOICES_PROMPT).not.toContain("implementation, multi-file edits, debugging")
    expect(SHADOW_CLONE_COMPACT_CHOICES_PROMPT).not.toContain("clear file set")
    expect(SHADOW_CLONE_COMPACT_CHOICES_PROMPT).not.toMatch(/\b(do not|don't|never|cannot|can't|not|only)\b/i)
    const forkMember = evaluateReminder({
      config,
      state: createSessionCompactionState(),
      usedTokens: 650_000,
      limitTokens: WIDE,
      shadowCloneRoot: false,
    })
    expect(forkMember.action).toBe("nudge")
    if (forkMember.action === "nudge") {
      expect(forkMember.text).toContain("compact_context")
      expect(forkMember.text).not.toContain("subagent_fork")
    }
  })

  test("appends reminder at message tail without mutating earlier messages", () => {
    const userTail: MutableRequestMessage[] = [
      { id: "m1", role: "user", content: [{ type: "text", text: "first" }] },
      { id: "m2", role: "user", content: [{ type: "text", text: "latest" }] },
    ]
    appendReminderToMessages(userTail, "<system-reminder>hi</system-reminder>")
    expect(userTail).toHaveLength(2)
    expect(userTail[0]!.content).toEqual([{ type: "text", text: "first" }])
    expect(userTail[1]!.content).toEqual([
      { type: "text", text: "latest" },
      { type: "text", text: "<system-reminder>hi</system-reminder>" },
    ])

    const stringTail: MutableRequestMessage[] = [{ id: "m3", role: "user", content: "plain" }]
    appendReminderToMessages(stringTail, "<system-reminder>x</system-reminder>")
    expect(stringTail[0]!.content).toEqual([
      { type: "text", text: "plain" },
      { type: "text", text: "<system-reminder>x</system-reminder>" },
    ])

    const toolTail: MutableRequestMessage[] = [
      { id: "m1", role: "assistant", content: [{ type: "tool-call", name: "read", input: {} }] },
      { role: "tool", content: [{ type: "tool-result", name: "read", result: { type: "text", value: "ok" } }] },
    ]
    appendReminderToMessages(toolTail, "<system-reminder>tail</system-reminder>")
    expect(toolTail).toHaveLength(3)
    expect(toolTail[2]).toEqual({
      role: "user",
      content: [{ type: "text", text: "<system-reminder>tail</system-reminder>" }],
    })
  })
})
