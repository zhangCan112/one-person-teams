import { describe, expect, test } from "bun:test"
import {
  analysisPrompt,
  buildAnalysisSnapshot,
  fingerprintSnapshot,
  parseAnalysisResult,
  type AnalysisSnapshot,
  type AnalysisSnapshotInput,
} from "./analysis"

const evidence = [
  { id: "tool:webfetch:failures", text: "webfetch 18% failure rate · 45 / 257" },
  { id: "outcomes", text: "Problem sessions 6 · 4 interrupted · 2 failed" },
  { id: "purpose:tools", text: "Tool calls 73% · 4.96B" },
]

const input: AnalysisSnapshotInput = {
  locale: "en",
  range: "7d",
  rangeLabel: "7 days",
  fromMs: Date.UTC(2026, 11, 10),
  now: Date.UTC(2026, 11, 17),
  timezone: "UTC",
  stats: { activeDays: 8, streak: 8 } as AnalysisSnapshotInput["stats"],
  sessionKpis: { top: 165, subagents: 94, archived: 76 },
  outcomes: { interrupted: 4, failed: 2 },
  prompts: 563,
  steps: 18500,
  tokensTotal: 4_880_000_000,
  tokensDisplay: "4.88B",
  costSummary: { total: 20.34, actual: 0.935, reference: 19.405 },
  toolTotals: { calls: 34200, failed: 434 },
  toolRows: [
    { name: "webfetch", calls: 257, failed: 45, durationP50: 1700 },
    { name: "tiny", calls: 5, failed: 2 },
  ],
  days: [{ key: "2026-12-17", tokens: 800, cost: 4.34 }],
  composition: {
    mode: "meter",
    purposes: [{ key: "tools", tokens: 4_960_000_000 }],
    allPurposes: [
      { key: "tools", tokens: 4_960_000_000 },
      { key: "reasoning", tokens: 1_360_000_000 },
    ],
    purposesTotal: 6_800_000_000,
    maxPurposeTokens: 4_960_000_000,
    firstAt: Date.UTC(2026, 11, 10),
    generatedAt: Date.UTC(2026, 11, 17),
    slices: [],
    total: 4_880_000_000,
  },
  projects: [{ id: "p1", name: "one-person-teams", sessions: 51, tokens: 2_350_000_000, cost: 1 }],
  models: [{ label: "deepseek-v4", steps: 4110, cost: 12.17, costKind: "reference" }],
  trail: {
    generatedAt: 1,
    availableCount: 26,
    unused: [{ id: "a", name: "Report" }],
    skills: [{ skillID: "s1", name: "manual", total: 10, errors: 0, sessionIDs: [] }],
    since: Date.UTC(2026, 11, 10),
  },
  evidence,
}

describe("buildAnalysisSnapshot", () => {
  test("separates reference and billed cost, marks small samples, and records coverage", () => {
    const snapshot = buildAnalysisSnapshot(input)

    expect(snapshot.overview.cost).toEqual({ referenceUSD: 19.41, actualUSD: 0.94 })
    expect(snapshot.overview.tools.failureRatePct).toBe(1.3)
    expect(snapshot.tools.find((tool) => tool.name === "webfetch")).toMatchObject({
      failureRatePct: 17.5,
      durationP50ms: 1700,
      smallSample: false,
    })
    expect(snapshot.tools.find((tool) => tool.name === "tiny")).toMatchObject({ smallSample: true, failureRatePct: 40 })
    expect(snapshot.tokenPurposes).toMatchObject({
      source: "meter",
      coverageStart: "2026-12-10",
      total: 6_800_000_000,
    })
    expect(snapshot.tokenPurposes.purposes[0]).toEqual({ key: "tools", tokens: 4_960_000_000, sharePct: 72.9 })
    expect(snapshot.caveats.some((line) => line.includes("2026-12-10"))).toBe(true)
    expect(snapshot.skills?.unused).toEqual(["Report"])
  })

  test("billing fallback becomes a billing snapshot with no coverageStart", () => {
    const snapshot = buildAnalysisSnapshot({
      ...input,
      composition: {
        mode: "billing",
        purposes: [],
        allPurposes: [],
        purposesTotal: 0,
        maxPurposeTokens: 1,
        generatedAt: 0,
        slices: [
          { key: "cacheRead", value: 900 },
          { key: "input", value: 100 },
        ],
        total: 1000,
      },
    })

    expect(snapshot.tokenPurposes.source).toBe("billing")
    expect("coverageStart" in snapshot.tokenPurposes).toBe(false)
    expect(snapshot.tokenPurposes.purposes).toEqual([
      { key: "cacheRead", tokens: 900, sharePct: 90 },
      { key: "input", tokens: 100, sharePct: 10 },
    ])
  })
})

describe("parseAnalysisResult", () => {
  const snapshot: AnalysisSnapshot = buildAnalysisSnapshot(input)

  test("reads JSON inside prose, sorts by severity, and resolves evidence text", () => {
    const reply = `Here you go:\n${JSON.stringify({
      verdict: "Mostly steady; look at webfetch first.",
      cards: [
        { severity: "info", title: "Tool calls dominate", body: "73% of tokens.", evidence: ["purpose:tools"], target: "token-composition" },
        {
          severity: "attention",
          title: "webfetch failing",
          body: "18% failure rate.",
          evidence: ["tool:webfetch:failures", "invented:id"],
          target: "tool-health",
        },
      ],
    })}`

    const parsed = parseAnalysisResult(reply, snapshot)

    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.result.cards.map((card) => card.severity)).toEqual(["attention", "info"])
    expect(parsed.result.cards[0]?.evidence).toEqual(["tool:webfetch:failures"])
    expect(parsed.result.evidence["tool:webfetch:failures"]).toBe("webfetch 18% failure rate · 45 / 257")
  })

  test("empty cards is a valid clean result", () => {
    const parsed = parseAnalysisResult(JSON.stringify({ verdict: "No notable issues.", cards: [] }), snapshot)

    expect(parsed).toMatchObject({ ok: true, result: { verdict: "No notable issues.", cards: [] } })
  })

  test("drops a card whose evidence ids are all unknown", () => {
    const parsed = parseAnalysisResult(
      JSON.stringify({
        verdict: "Fine.",
        cards: [{ severity: "watch", title: "T", body: "B", evidence: ["nope"], target: "none" }],
      }),
      snapshot,
    )

    expect(parsed.ok).toBe(true)
    if (parsed.ok) expect(parsed.result.cards).toEqual([])
  })

  test.each([
    ["non JSON", "not json"],
    ["invalid target", JSON.stringify({ verdict: "V", cards: [{ severity: "info", title: "T", body: "B", evidence: ["outcomes"], target: "made-up" }] })],
    ["more than 4 cards", JSON.stringify({ verdict: "V", cards: Array.from({ length: 5 }, () => ({ severity: "info", title: "T", body: "B", evidence: ["outcomes"], target: "none" })) })],
    ["invented number", JSON.stringify({ verdict: "V", cards: [{ severity: "info", title: "T", body: "99% failed", evidence: ["outcomes"], target: "none" }] })],
  ])("rejects %s", (_name, reply) => {
    expect(parseAnalysisResult(reply, snapshot).ok).toBe(false)
  })
})

describe("analysisPrompt and fingerprint", () => {
  test("embeds snapshot and retry hint; fingerprint is stable and content-sensitive", () => {
    const snapshot = buildAnalysisSnapshot(input)
    const first = analysisPrompt(snapshot)
    const retry = analysisPrompt(snapshot, true)

    expect(first).toContain('"webfetch"')
    expect(retry).toContain("previous reply could not be validated")
    expect(fingerprintSnapshot(snapshot)).toBe(fingerprintSnapshot(buildAnalysisSnapshot(input)))
    expect(fingerprintSnapshot(snapshot)).not.toBe(
      fingerprintSnapshot(buildAnalysisSnapshot({ ...input, tokensTotal: input.tokensTotal + 1 })),
    )
  })
})
