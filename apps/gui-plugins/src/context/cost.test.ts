import { describe, expect, test } from "bun:test"
import type { SessionInfo } from "@opencode/client/promise"
import { resolveSessionFamilyCost } from "./cost"

function session(id: string, extra: Partial<SessionInfo> = {}): SessionInfo {
  return {
    id,
    projectID: "proj_1",
    cost: 0,
    tokens: { input: 1_000_000, output: 200_000, reasoning: 300_000, cache: { read: 0, write: 0 } },
    time: { created: 1, updated: 2 },
    location: { directory: "/repo" } as SessionInfo["location"],
    ...extra,
  }
}

describe("resolveSessionFamilyCost", () => {
  const refPrice = { input: 1, output: 4, cacheRead: 0.1, cacheWrite: 0 }
  const priceOf = (ref: { providerID: string; modelID: string }) =>
    ref.providerID === "zhipuai-coding-plan" && ref.modelID === "glm-5.4" ? refPrice : undefined

  test("sums actual and reference members across a root session family without double-counting", () => {
    const root = session("ses_root", {
      cost: 0,
      model: { providerID: "zhipuai-coding-plan", id: "glm-5.4" },
    })
    const paidChild = session("ses_paid", {
      parentID: "ses_root",
      cost: 0.25,
      model: { providerID: "zhipuai-coding-plan", id: "glm-5.4" },
    })
    const unpricedChild = session("ses_plan", {
      parentID: "ses_root",
      cost: 0,
      model: { providerID: "opencode-go", id: "free" },
    })

    const result = resolveSessionFamilyCost({
      session: root,
      family: [root, paidChild, unpricedChild],
      priceOf,
    })

    // root: 1M*$1 + (0.2M+0.3M)*$4 = $3.00 reference; paidChild: $0.25 actual; unpricedChild: $0
    expect(result.actual).toBeCloseTo(0.25, 6)
    expect(result.reference).toBeCloseTo(3, 6)
    expect(result.total).toBeCloseTo(3.25, 6)
    expect(result.hasReference).toBe(true)
    expect(result.hasConfiguredModel).toBe(true)
  })

  test("counts only the child session itself when viewing a subagent session", () => {
    const root = session("ses_root", { cost: 1.5 })
    const child = session("ses_child", {
      parentID: "ses_root",
      cost: 0,
      model: { providerID: "zhipuai-coding-plan", id: "glm-5.4" },
    })

    const result = resolveSessionFamilyCost({
      session: child,
      family: [root, child],
      priceOf,
    })

    expect(result.actual).toBe(0)
    expect(result.reference).toBeCloseTo(3, 6)
    expect(result.total).toBeCloseTo(3, 6)
    expect(result.hasReference).toBe(true)
  })

  test("keeps unpriced plan models at zero without reference flag", () => {
    const s = session("ses_plan", { cost: 0, model: { providerID: "opencode-go", id: "free" } })
    const result = resolveSessionFamilyCost({ session: s, family: [s], priceOf })

    expect(result).toEqual({
      total: 0,
      actual: 0,
      reference: 0,
      hasReference: false,
      hasConfiguredModel: false,
    })
  })
})
