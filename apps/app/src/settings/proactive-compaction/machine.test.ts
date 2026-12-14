import { describe, expect, test } from "bun:test"
import { addCustomPreset, applyConfigPatch, DEFAULT_CONFIG, updateCustomPreset } from "opencode-proactive-compaction/config"
import {
  createProactiveCompactionPageState,
  initialLoadEffect,
  selectDisplayedConfig,
  selectSaving,
  transitionProactiveCompactionPage,
} from "./machine"

describe("proactive-compaction settings machine", () => {
  test("loads config, handles failure into unavailable, and recovers on retry", () => {
    const init = createProactiveCompactionPageState("srv-a")
    expect(init.status).toBe("loading")
    expect(initialLoadEffect(init)).toHaveLength(1)

    const failed = transitionProactiveCompactionPage(init, {
      type: "load.failed",
      attempt: 1,
      message: "rpc not registered",
    })
    expect(failed.state.status).toBe("unavailable")

    const retried = transitionProactiveCompactionPage(failed.state, { type: "retry.requested" })
    expect(retried.state.status).toBe("loading")
    expect(retried.effects[0]?.type).toBe("load")

    // Stale attempt 1 result is ignored
    const stale = transitionProactiveCompactionPage(retried.state, {
      type: "load.succeeded",
      attempt: 1,
      config: DEFAULT_CONFIG,
    })
    expect(stale.state).toBe(retried.state)

    const ready = transitionProactiveCompactionPage(retried.state, {
      type: "load.succeeded",
      attempt: 2,
      config: DEFAULT_CONFIG,
    })
    expect(ready.state.status).toBe("ready")
    expect(selectDisplayedConfig(ready.state)).toEqual(DEFAULT_CONFIG)
  })

  test("serializes optimistic saves, drains queued update, and rolls back on failure", () => {
    const init = createProactiveCompactionPageState("srv-a")
    const ready = transitionProactiveCompactionPage(init, {
      type: "load.succeeded",
      attempt: 1,
      config: DEFAULT_CONFIG,
    }).state

    const firstNext = applyConfigPatch(DEFAULT_CONFIG, { enabled: true, thresholdPercent: 70 })
    const secondNext = applyConfigPatch(DEFAULT_CONFIG, { enabled: true, thresholdPercent: 55 })

    const s1 = transitionProactiveCompactionPage(ready, { type: "save.requested", next: firstNext })
    expect(selectSaving(s1.state)).toBe(true)
    expect(selectDisplayedConfig(s1.state)?.thresholdPercent).toBe(70)
    expect(s1.effects).toHaveLength(1)

    // Queued while first save is in flight
    const s2 = transitionProactiveCompactionPage(s1.state, { type: "save.requested", next: secondNext })
    expect(s2.effects).toHaveLength(0)
    expect(selectDisplayedConfig(s2.state)?.thresholdPercent).toBe(55)

    // First save succeeds -> immediately flushes queued second save
    const s3 = transitionProactiveCompactionPage(s2.state, {
      type: "save.succeeded",
      attempt: 2,
      config: firstNext,
    })
    expect(s3.effects).toHaveLength(1)
    expect(s3.effects[0]?.type).toBe("save")

    // Second save fails -> rolls back to confirmed (firstNext) and emits error toast
    const s4 = transitionProactiveCompactionPage(s3.state, {
      type: "save.failed",
      attempt: 3,
      message: "disk full",
    })
    expect(selectSaving(s4.state)).toBe(false)
    expect(selectDisplayedConfig(s4.state)?.thresholdPercent).toBe(70)
    expect(s4.effects).toEqual([{ type: "notify.error", failure: { kind: "failed", message: "disk full" } }])
  })

  test("switching server discards previous server state and starts a fresh load", () => {
    const init = createProactiveCompactionPageState("srv-a")
    const readyA = transitionProactiveCompactionPage(init, {
      type: "load.succeeded",
      attempt: 1,
      config: applyConfigPatch(DEFAULT_CONFIG, { enabled: true }),
    }).state

    const switched = transitionProactiveCompactionPage(readyA, { type: "server.synced", serverKey: "srv-b" })
    expect(switched.state.status).toBe("loading")
    expect(switched.state.serverKey).toBe("srv-b")
    expect(switched.effects[0]?.type).toBe("load")
  })

  test("renaming a custom preset emits a save effect even when active prompt text is unchanged", () => {
    const withCustom = addCustomPreset(applyConfigPatch(DEFAULT_CONFIG, { enabled: true }), "summary", {
      name: "Draft One",
      prompt: "Custom summary instructions",
    })
    const presetId = withCustom.customSummaryPresets[0]!.id
    const ready = transitionProactiveCompactionPage(createProactiveCompactionPageState("srv-a"), {
      type: "load.succeeded",
      attempt: 1,
      config: withCustom,
    }).state

    const renamed = updateCustomPreset(withCustom, "summary", presetId, { name: "Release Notes" })
    const saved = transitionProactiveCompactionPage(ready, { type: "save.requested", next: renamed })
    expect(selectSaving(saved.state)).toBe(true)
    expect(saved.effects).toHaveLength(1)
    expect(saved.effects[0]?.type).toBe("save")
    expect(selectDisplayedConfig(saved.state)?.customSummaryPresets[0]?.name).toBe("Release Notes")
  })
})
