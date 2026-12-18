/**
 * 上下文洞察 · AI 解读的纯逻辑：汇总快照、提示词、回复解析与校验。
 * 模型只读取代码生成的聚合快照；数字依据由快照渲染，模型不参与统计计算。
 */
import type { SessionStatsInfo } from "@opencode/client/promise"
import type {
  CostSummary,
  DayBucket,
  ModelRow,
  ProjectRow,
  RangeKey,
  SkillTrailSummary,
  ToolRow,
} from "./data"
import type { TokenComposition } from "./selectors"
import { dayKey } from "./format"

export const ANALYSIS_SEVERITIES = ["attention", "watch", "info"] as const
export type AnalysisSeverity = (typeof ANALYSIS_SEVERITIES)[number]

export const ANALYSIS_TARGETS = [
  "tool-health",
  "issue-sessions",
  "token-composition",
  "skills",
  "sessions-by-tokens",
  "none",
] as const
export type AnalysisTarget = (typeof ANALYSIS_TARGETS)[number]

export interface AnalysisModelChoice {
  providerID: string
  id: string
  variant?: string
}

export interface AnalysisModelOption {
  providerID: string
  id: string
  name: string
  variants: string[]
  isDefault: boolean
}

export interface AnalysisEvidence {
  id: string
  text: string
}

export interface AnalysisSnapshot {
  locale: string
  window: { range: RangeKey; label: string; from?: string; to: string; timezone: string }
  overview: {
    sessions: { total: number; subagents: number; archived: number }
    outcomes: { interrupted: number; failed: number }
    prompts: number
    steps: number
    tokens: { value: number; display: string }
    cost: { referenceUSD: number; actualUSD: number }
    tools: { calls: number; failed: number; failureRatePct: number }
    activeDays: number
    streak: number
  }
  daily: Array<{ date: string; tokens: number; costUSD: number }>
  tools: Array<{
    name: string
    calls: number
    failed: number
    failureRatePct: number
    durationP50ms?: number
    smallSample: boolean
  }>
  tokenPurposes: {
    source: "meter" | "billing"
    coverageStart?: string
    total: number
    purposes: Array<{ key: string; tokens: number; sharePct: number }>
  }
  projects: Array<{ name: string; sessions: number; tokens: number }>
  models: Array<{ label: string; steps: number; costUSD: number; costKind: string }>
  skills?: {
    available: number
    since?: string
    used: Array<{ name: string; loads: number; errors: number }>
    unused: string[]
  }
  evidence: AnalysisEvidence[]
  caveats: string[]
}

export interface AnalysisSnapshotInput {
  locale: string
  range: RangeKey
  rangeLabel: string
  fromMs?: number
  now: number
  timezone: string
  stats?: SessionStatsInfo
  sessionKpis: { top: number; subagents: number; archived: number }
  outcomes: { interrupted: number; failed: number }
  prompts: number
  steps: number
  tokensTotal: number
  tokensDisplay: string
  costSummary: CostSummary
  toolTotals?: { calls: number; failed: number }
  toolRows: readonly ToolRow[]
  days: readonly DayBucket[]
  composition: TokenComposition
  projects: readonly ProjectRow[]
  models: readonly ModelRow[]
  trail?: SkillTrailSummary
  evidence: readonly AnalysisEvidence[]
}

const round1 = (value: number) => Math.round(value * 10) / 10
const round2 = (value: number) => Math.round(value * 100) / 100
const pctOf = (part: number, whole: number) => (whole > 0 ? round1((part / whole) * 100) : 0)

export function buildAnalysisSnapshot(input: AnalysisSnapshotInput): AnalysisSnapshot {
  const calls = input.toolTotals?.calls ?? 0
  const failed = input.toolTotals?.failed ?? 0
  const referenceUSD = Math.max(0, round2(input.costSummary.total - input.costSummary.actual))
  const composition = input.composition

  const purposes =
    composition.mode === "meter"
      ? (() => {
          const total = composition.purposesTotal
          const rows = [...composition.allPurposes]
            .sort((a, b) => b.tokens - a.tokens)
            .map((purpose) => ({
              key: purpose.key,
              tokens: purpose.tokens,
              sharePct: pctOf(purpose.tokens, total),
            }))

          return {
            source: "meter" as const,
            coverageStart: dayKey(composition.firstAt ?? composition.generatedAt),
            total,
            purposes: rows,
          }
        })()
      : (() => {
          const slices = composition.slices.filter((slice) => slice.value > 0)
          const total = slices.reduce((acc, slice) => acc + slice.value, 0)
          const rows = [...slices]
            .sort((a, b) => b.value - a.value)
            .map((slice) => ({
              key: slice.key,
              tokens: slice.value,
              sharePct: pctOf(slice.value, total),
            }))

          return { source: "billing" as const, total, purposes: rows }
        })()

  const coverageStart = "coverageStart" in purposes ? purposes.coverageStart : undefined

  const tools = [...input.toolRows]
    .filter((row) => row.calls > 0)
    .sort((a, b) => b.calls - a.calls || a.name.localeCompare(b.name))
    .slice(0, 24)
    .map((row) => ({
      name: row.name,
      calls: row.calls,
      failed: row.failed,
      failureRatePct: pctOf(row.failed, row.calls),
      ...(row.durationP50 !== undefined ? { durationP50ms: Math.round(row.durationP50) } : {}),
      smallSample: row.calls < 20,
    }))

  const trail = input.trail
  const skills =
    trail && trail.availableCount > 0
      ? {
          available: trail.availableCount,
          ...(trail.since !== undefined ? { since: dayKey(trail.since) } : {}),
          used: [...trail.skills]
            .sort((a, b) => b.total - a.total)
            .slice(0, 12)
            .map((skill) => ({ name: skill.name || skill.skillID, loads: skill.total, errors: skill.errors })),
          unused: trail.unused.slice(0, 60).map((skill) => skill.name || skill.id),
        }
      : undefined

  const caveats: string[] = [
    "Cost figures are reference-equivalent catalog estimates unless identified as actualUSD; actualUSD is the billed amount. Never call reference cost billed or spent.",
    "Tool durations may include network or human waiting time; do not assume slowness is a defect.",
    "Interrupted sessions may have been stopped by the user and are not necessarily failures.",
    "Tools with smallSample true have fewer than 20 calls; do not mark them attention based on failure rate alone.",
  ]

  if (composition.mode === "meter" && coverageStart) {
    caveats.push(`Token purpose shares are estimates and only cover records from ${coverageStart} onward.`)
  }
  if (trail?.since !== undefined) {
    caveats.push(`Skill tracking starts at ${dayKey(trail.since)}.`)
  }

  return {
    locale: input.locale,
    window: {
      range: input.range,
      label: input.rangeLabel,
      ...(input.fromMs !== undefined ? { from: new Date(input.fromMs).toISOString() } : {}),
      to: new Date(input.now).toISOString(),
      timezone: input.timezone,
    },
    overview: {
      sessions: {
        total: input.sessionKpis.top,
        subagents: input.sessionKpis.subagents,
        archived: input.sessionKpis.archived,
      },
      outcomes: { interrupted: input.outcomes.interrupted, failed: input.outcomes.failed },
      prompts: input.prompts,
      steps: input.steps,
      tokens: { value: input.tokensTotal, display: input.tokensDisplay },
      cost: { referenceUSD, actualUSD: round2(input.costSummary.actual) },
      tools: { calls, failed, failureRatePct: pctOf(failed, calls) },
      activeDays: input.stats?.activeDays ?? 0,
      streak: input.stats?.streak ?? 0,
    },
    daily: input.days.map((day) => ({ date: day.key, tokens: day.tokens, costUSD: round2(day.cost) })),
    tools,
    tokenPurposes: {
      source: purposes.source,
      ...(coverageStart ? { coverageStart } : {}),
      total: purposes.total,
      purposes: purposes.purposes,
    },
    projects: input.projects.slice(0, 8).map((project) => ({
      name: project.name,
      sessions: project.sessions,
      tokens: project.tokens,
    })),
    models: input.models.slice(0, 8).map((model) => ({
      label: model.label,
      steps: model.steps,
      costUSD: round2(model.cost),
      costKind: model.costKind,
    })),
    ...(skills ? { skills } : {}),
    evidence: input.evidence.map((item) => ({ ...item })),
    caveats,
  }
}

export function fingerprintSnapshot(snapshot: AnalysisSnapshot): string {
  const text = JSON.stringify(snapshot)
  let hash = 0x811c9dc5

  for (let index = 0; index < text.length; index++) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }

  return `${hash.toString(16).padStart(8, "0")}:${text.length}`
}

export const ANALYSIS_INSTRUCTIONS = `You are a careful usage analyst reviewing one time window of a single person's coding-agent dashboard (One Person Teams / OpenCode). You only have the aggregated snapshot supplied below. You cannot read conversations, files, repositories, tool outputs, or the internet, and you must not call any tools.

Your job: turn the snapshot into a short, evidence-grounded checkup with 0 to 4 diagnostic cards.

## What is in the snapshot
- window: the selected time range and timezone.
- overview: counts and totals for the window (sessions, outcomes, prompts, steps, tokens, cost, tool calls, active days).
- daily: per-day tokens and cost for the window.
- tools: tool usage rows (calls, failed, failureRatePct, durationP50ms, smallSample). durationP50ms may include network or human waiting time.
- tokenPurposes: how prompt tokens were spent. source "meter" has purposes and coverageStart; source "billing" has billing buckets instead. Meter shares are estimates, and meter data only exists from coverageStart onward.
- projects, models, skills: breakdowns and skill usage. skills.unused lists skills that were never loaded; skills.since is when tracking started.
- evidence: a catalog of pre-formatted evidence chips rendered from this snapshot. Each entry has an id and text. Cards may only cite ids from this catalog.
- caveats: any additional notes attached to the data.

## How to judge
- Be conservative and specific. A card is only worth showing if a reasonable person would change what they look at or do next.
- Severity:
  - "attention": likely malfunction or recurring failures that deserve looking into (for example a tool with a high failure rate on a meaningful number of calls, or failed sessions).
  - "watch": a notable outlier or risk that may be expected or benign and needs confirmation (for example a slow tool that might be waiting for user input, or interrupted sessions with no failures).
  - "info": a neutral observation or possible optimization, not a defect.
- Rules:
  - Never create a card just to fill space. Return "cards": [] when nothing meets the bar. There are no "things went well" cards; a clean window is simply reported in verdict.
  - Do not flag a tool with smallSample: true as "attention" based on failure rate.
  - Interrupted sessions may have been stopped by the user; do not treat them as failures. Failed sessions are stronger evidence than interrupted ones.
  - Cost figures are reference-equivalent values based on catalog prices unless identified as actualUSD; never call reference cost "billed" or "spent". Do not give budget advice.
  - For tokenPurposes with source "meter": shares are estimates and coverage may start mid-window. If coverageStart is after the window start, note the limitation only when you make a token card. Never mix billing buckets with purpose labels.
  - Missing or empty sections mean the data is unavailable, not zero. Do not speculate about missing data.
  - Tool durations may include waiting for the user or the network. Frame slow-tool cards as "check whether this is expected" rather than asserting a defect.
  - Combine related signals into one card instead of listing each metric separately (for example webfetch and patch failures belong to one tool-failures card). Cards must not repeat each other.
  - Sort cards by severity: attention, then watch, then info. At most 4 cards, at most 2 of them "attention".
  - Targets: choose where the dashboard shows the evidence:
    "tool-health" (failure and slow-tool card), "issue-sessions" (failed / interrupted session list), "token-composition" (token purpose card), "skills" (unused skills card), "sessions-by-tokens" (sessions sorted by tokens), or "none".
  - Evidence: cite 1 to 3 ids from the snapshot's evidence catalog. Never invent ids or write your own evidence text.
  - Numbers: any number you write in verdict, title or body must appear in the snapshot. Do not compute new totals, percentages, or deltas. Prefer plain language in the body and let evidence chips carry exact figures.
  - Tone: direct, calm, concrete. For unproven causes use hedged wording (for Chinese "可能", "先确认是否…"). Do not lecture, praise, or add generic productivity advice. Avoid emojis, markdown, links, and exclamation marks.

## Output
Reply with exactly one JSON object and nothing else (no code fence, no commentary), in the language given by "locale" (zh-CN -> Simplified Chinese, zh-TW / zh-Hant -> Traditional Chinese, otherwise English):

{
  "verdict": "1-2 sentences: overall assessment of this window and what to look at first. If cards is empty, say no notable issues were found; if the data is too sparse, say that.",
  "cards": [
    {
      "severity": "attention" | "watch" | "info",
      "title": "short headline (<= 22 Chinese characters or <= 8 English words)",
      "body": "1-2 sentences: what the data shows and what to check next",
      "evidence": ["evidence id", "..."],
      "target": "tool-health" | "issue-sessions" | "token-composition" | "skills" | "sessions-by-tokens" | "none"
    }
  ]
}`

export function analysisPrompt(snapshot: AnalysisSnapshot, retry = false): string {
  const reminder = retry
    ? "Your previous reply could not be validated as the required JSON object. Reply again with only the JSON object.\n\n"
    : ""

  return `${ANALYSIS_INSTRUCTIONS}\n\n${reminder}Snapshot:\n${JSON.stringify(snapshot)}\n\nProduce the checkup JSON now.`
}

export interface AnalysisCard {
  severity: AnalysisSeverity
  title: string
  body: string
  evidence: string[]
  target: AnalysisTarget
}

export interface AnalysisResult {
  verdict: string
  cards: AnalysisCard[]
  /** 本次结果引用的证据文案，来自生成时的快照；旧结果过期后仍能正确显示。 */
  evidence: Record<string, string>
}

export type ParseAnalysisResult = { ok: true; result: AnalysisResult } | { ok: false; reason: string }

const SEVERITY_RANK: Record<AnalysisSeverity, number> = { attention: 0, watch: 1, info: 2 }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function isOneOf<T extends string>(value: unknown, options: readonly T[]): value is T {
  return typeof value === "string" && (options as readonly string[]).includes(value)
}

function numberTokens(text: string): string[] {
  return [...text.matchAll(/\d+/g)].map((match) => match[0])
}

/** 宽容截取 JSON 对象，严格校验结构、白名单、证据 id 与数字出处。 */
export function parseAnalysisResult(text: string, snapshot: AnalysisSnapshot): ParseAnalysisResult {
  const start = text.indexOf("{")
  const end = text.lastIndexOf("}")

  if (start === -1 || end < start) return { ok: false, reason: "no JSON object" }

  let parsed: unknown
  try {
    parsed = JSON.parse(text.slice(start, end + 1))
  } catch (error) {
    return { ok: false, reason: `invalid JSON: ${error instanceof Error ? error.message : String(error)}` }
  }

  if (!isRecord(parsed)) return { ok: false, reason: "reply is not a JSON object" }

  const verdict = typeof parsed.verdict === "string" ? parsed.verdict.trim() : ""
  if (!verdict || verdict.length > 600) return { ok: false, reason: "verdict missing or too long" }

  if (!Array.isArray(parsed.cards)) return { ok: false, reason: "cards is not an array" }
  if (parsed.cards.length > 4) return { ok: false, reason: "more than 4 cards" }

  const allowedIds = new Set(snapshot.evidence.map((item) => item.id))
  const cards: AnalysisCard[] = []

  for (const raw of parsed.cards) {
    if (!isRecord(raw)) return { ok: false, reason: "card is not an object" }
    if (!isOneOf(raw.severity, ANALYSIS_SEVERITIES)) return { ok: false, reason: "invalid severity" }
    if (!isOneOf(raw.target, ANALYSIS_TARGETS)) return { ok: false, reason: "invalid target" }

    const title = typeof raw.title === "string" ? raw.title.trim() : ""
    const body = typeof raw.body === "string" ? raw.body.trim() : ""
    if (!title || title.length > 120) return { ok: false, reason: "invalid title" }
    if (!body || body.length > 500) return { ok: false, reason: "invalid body" }
    if (!Array.isArray(raw.evidence)) return { ok: false, reason: "evidence is not an array" }

    const evidence = [...new Set(raw.evidence.filter((id): id is string => typeof id === "string" && allowedIds.has(id)))].slice(
      0,
      3,
    )

    if (evidence.length === 0) continue

    cards.push({ severity: raw.severity, title, body, evidence, target: raw.target })
  }

  cards.sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity])

  // 数字出处校验：正文里出现的每个整数串都必须能在快照里找到。
  const snapshotDigits = new Set(numberTokens(JSON.stringify(snapshot)))
  const allText = [verdict, ...cards.flatMap((card) => [card.title, card.body])].join("\n")
  for (const token of numberTokens(allText)) {
    if (!snapshotDigits.has(token)) return { ok: false, reason: `number ${token} is not in snapshot` }
  }

  return {
    ok: true,
    result: {
      verdict,
      cards,
      evidence: Object.fromEntries(snapshot.evidence.map((item) => [item.id, item.text])),
    },
  }
}
