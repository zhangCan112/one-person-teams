import { describe, expect, test } from "bun:test"
import type { AnalysisModelChoice, AnalysisResult } from "./analysis"
import { createAnalysisState, isAnalysisStale, transitionAnalysis, type AnalysisState } from "./analysis-machine"

const model: AnalysisModelChoice = { providerID: "opencode-go", id: "deepseek-v4.1", variant: "high" }
const result: AnalysisResult = { verdict: "Looks fine.", cards: [], evidence: {} }

function start(attempt = 1, snapshotKey = "snap-1"): AnalysisState {
  return transitionAnalysis(createAnalysisState(), {
    type: "start",
    attempt,
    snapshotKey,
    model,
    rangeLabel: "7 days",
  })
}

describe("analysis state machine", () => {
  test("start enters analyzing and keeps the model and range label", () => {
    expect(start()).toEqual({
      status: "analyzing",
      attempt: 1,
      snapshotKey: "snap-1",
      model,
      rangeLabel: "7 days",
    })
  })

  test("succeed only accepts the current attempt and keeps the snapshot metadata", () => {
    const analyzing = start(2)
    expect(transitionAnalysis(analyzing, { type: "succeed", attempt: 1, result, analyzedAt: 10 })).toBe(analyzing)

    const ready = transitionAnalysis(analyzing, { type: "succeed", attempt: 2, result, analyzedAt: 20 })

    expect(ready).toEqual({
      status: "ready",
      attempt: 2,
      snapshotKey: "snap-1",
      model,
      rangeLabel: "7 days",
      result,
      analyzedAt: 20,
    })
  })

  test("fail only accepts the current attempt; cancel only leaves analyzing", () => {
    const analyzing = start(2)
    expect(transitionAnalysis(analyzing, { type: "fail", attempt: 1, reason: "late" })).toBe(analyzing)
    expect(transitionAnalysis(analyzing, { type: "fail", attempt: 2, reason: "timeout" })).toMatchObject({
      status: "error",
      reason: "timeout",
    })
    expect(transitionAnalysis(analyzing, { type: "cancel" })).toEqual({ status: "idle" })

    const ready = transitionAnalysis(analyzing, { type: "succeed", attempt: 2, result, analyzedAt: 20 })
    expect(transitionAnalysis(ready, { type: "cancel" })).toBe(ready)
    expect(transitionAnalysis(ready, { type: "reset" })).toEqual({ status: "idle" })
    expect(transitionAnalysis({ status: "idle" }, { type: "reset" })).toEqual({ status: "idle" })
  })

  test("stale only for ready results whose snapshot key differs", () => {
    const ready = transitionAnalysis(start(), { type: "succeed", attempt: 1, result, analyzedAt: 20 })

    expect(isAnalysisStale(ready, "snap-1")).toBe(false)
    expect(isAnalysisStale(ready, "snap-2")).toBe(true)
    expect(isAnalysisStale(start(), "snap-2")).toBe(false)
    expect(isAnalysisStale({ status: "idle" }, "snap-2")).toBe(false)
  })
})
