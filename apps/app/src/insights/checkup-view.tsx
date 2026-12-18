/**
 * 体检视图（默认视图）：事实条 + 按需 AI 解读 + 固定布局的健康与用量卡片。
 * 用量视图（原有可配置看板）仍在 route.tsx 中按 board 配置渲染。
 */
import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show } from "solid-js"
import type { SessionInfo } from "@opencode/client/promise"
import { BarChart, EmptyState, type BarChartDatum, type BarChartSeries } from "@/ui-kit"
import type { InsightsController } from "./controller"
import type { AnalysisModelChoice, AnalysisTarget } from "./analysis"
import type { ToolRow } from "./data"
import { compact, dayKey, dayShort, duration, money, stamp } from "./format"
import { FALLBACK_COLOR, METER_COLORS, TOKEN_COLORS, meterLabel } from "./palette"
import "./checkup.css"
import {
  IconAlert,
  IconArrowUpRight,
  IconChevronDown,
  IconClose,
  IconSearch,
  IconSpark,
  IconTokens,
} from "./icons"

const SESSION_PAGE_SIZE = 8
const SESSION_PAGE_STEP = 24

function formatShare(part: number, whole: number): string {
  if (!(whole > 0) || !(part > 0)) return "0%"

  const pct = (part / whole) * 100

  if (pct < 1) return "<1%"

  return `${Math.round(pct)}%`
}

function outcomeKey(outcome: SessionInfo["outcome"]): "insights.outcome.failed" | "insights.outcome.interrupted" | undefined {
  if (outcome === "failed") return "insights.outcome.failed"
  if (outcome === "interrupted") return "insights.outcome.interrupted"

  return undefined
}

interface CompositionRow {
  key: string
  label: string
  tokens: number
  color: string
  share: number
}

export function CheckupView(props: { controller: InsightsController }) {
  const c = props.controller
  const language = c.language
  const view = c.view
  const analysis = c.analysis

  const [metric, setMetric] = createSignal<"tokens" | "cost">("tokens")
  const [showAllPurposes, setShowAllPurposes] = createSignal(false)
  const [showAllSkills, setShowAllSkills] = createSignal(false)
  const [issuesOnly, setIssuesOnly] = createSignal(false)
  const [menuOpen, setMenuOpen] = createSignal(false)
  const [pageSize, setPageSize] = createSignal(SESSION_PAGE_SIZE)

  let factRightEl: HTMLDivElement | undefined

  const onPointerDown = (event: PointerEvent) => {
    if (!menuOpen()) return
    const target = event.target

    if (target instanceof Node && factRightEl?.contains(target)) return
    setMenuOpen(false)
  }

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape" && menuOpen()) setMenuOpen(false)
  }

  onMount(() => {
    document.addEventListener("pointerdown", onPointerDown)
    document.addEventListener("keydown", onKeyDown)
  })
  onCleanup(() => {
    document.removeEventListener("pointerdown", onPointerDown)
    document.removeEventListener("keydown", onKeyDown)
  })

  // ---------- fact bar ----------

  const rangeLabel = () => language.t(`insights.range.${c.prefs.range()}`)
  const toolTotals = () => view.totals()
  const toolCalls = () => toolTotals()?.calls ?? 0
  const toolFailed = () => toolTotals()?.failed ?? 0
  const toolFailureRate = () => formatShare(toolFailed(), toolCalls())
  const issueTotal = () => view.interrupted() + view.failedSessions()
  const cost = () => view.costSummary()

  const factbarText = () =>
    language.t("insights.checkup.factbar", {
      sessions: view.top().length.toLocaleString(language.intl()),
      tokens: compact(view.tokensTotal()),
      rate: toolCalls() > 0 ? toolFailureRate() : "0%",
      cost: money(cost().total),
    })

  const choice = () => analysis.choice()
  const modelOptions = () => analysis.models()

  const modelOf = (choiceValue: AnalysisModelChoice | undefined) =>
    choiceValue
      ? modelOptions().find((model) => model.providerID === choiceValue.providerID && model.id === choiceValue.id)
      : undefined

  const modelLabel = (value: AnalysisModelChoice | undefined, style: "trigger" | "stamp"): string => {
    if (!value) return ""

    const option = modelOf(value)
    const hasVariants = (option?.variants.length ?? 0) > 0 || value.variant !== undefined

    if (!hasVariants) return value.id

    const effort = value.variant ?? language.t("insights.checkup.ai.defaultVariant")

    return style === "trigger"
      ? language.t("insights.checkup.ai.triggerLabel", { model: value.id, variant: effort })
      : language.t("insights.checkup.ai.modelEffort", { model: value.id, effort })
  }

  const analysisState = () => analysis.state()
  const analyzingState = () => {
    const state = analysisState()

    return state.status === "analyzing" ? state : undefined
  }
  const errorState = () => {
    const state = analysisState()

    return state.status === "error" ? state : undefined
  }
  const readyState = () => {
    const state = analysisState()

    return state.status === "ready" ? state : undefined
  }
  const analyzing = () => analyzingState() !== undefined
  const ready = () => readyState() !== undefined
  const stale = () => analysis.stale()
  const selectionChanged = () => {
    const state = analysisState()
    const current = choice()

    if (state.status !== "ready" || !current) return false

    return (
      current.providerID !== state.model.providerID ||
      current.id !== state.model.id ||
      (current.variant ?? undefined) !== (state.model.variant ?? undefined)
    )
  }

  const note = (): { text: string; changed: boolean } => {
    const state = analysisState()

    if (state.status === "analyzing") {
      return { text: language.t("insights.checkup.ai.privacy"), changed: false }
    }

    if (state.status === "ready") {
      if (selectionChanged()) {
        return { text: language.t("insights.checkup.ai.selectionChanged"), changed: true }
      }

      return {
        text: stale()
          ? language.t("insights.checkup.ai.lastStale", { time: stamp(state.analyzedAt) })
          : language.t("insights.checkup.ai.last", { time: stamp(state.analyzedAt) }),
        changed: false,
      }
    }

    if (!choice()) return { text: language.t("insights.checkup.ai.noModel"), changed: false }

    return { text: language.t("insights.checkup.ai.privacy"), changed: false }
  }

  const startAnalysis = () => {
    if (analyzing() || !choice()) return
    setMenuOpen(false)
    analysis.start()
  }

  const selectModel = (providerID: string, id: string) => {
    analysis.setModel(providerID, id)
  }

  const selectVariant = (variant: string | undefined) => {
    analysis.setVariant(variant)
  }

  const actionLabel = (target: AnalysisTarget): string => {
    if (target === "tool-health") return language.t("insights.checkup.ai.action.tool-health")
    if (target === "issue-sessions") return language.t("insights.checkup.ai.action.issue-sessions")
    if (target === "token-composition") return language.t("insights.checkup.ai.action.token-composition")
    if (target === "skills") return language.t("insights.checkup.ai.action.skills")
    if (target === "sessions-by-tokens") return language.t("insights.checkup.ai.action.sessions-by-tokens")

    return ""
  }

  const flashSection = (id: string) => {
    const element = document.getElementById(id)

    if (!element) return

    element.scrollIntoView({ behavior: "smooth", block: "start" })
    element.classList.remove("chk-flash")
    void element.offsetWidth
    element.classList.add("chk-flash")
  }

  const openIssuesInSessions = () => {
    setIssuesOnly(true)
    setPageSize(SESSION_PAGE_SIZE)
    queueMicrotask(() => flashSection("chk-sessions"))
  }

  const sortByTokensAndScroll = () => {
    setIssuesOnly(false)
    c.state.set("sort", "tokens")
    setPageSize(SESSION_PAGE_SIZE)
    queueMicrotask(() => flashSection("chk-sessions"))
  }

  const onTarget = (target: AnalysisTarget) => {
    if (target === "none") return
    if (target === "issue-sessions") {
      openIssuesInSessions()
      return
    }
    if (target === "sessions-by-tokens") {
      sortByTokensAndScroll()
      return
    }
    if (target === "tool-health") {
      flashSection("chk-tools")
      return
    }
    if (target === "token-composition") {
      flashSection("chk-composition")
      return
    }
    flashSection("chk-skills")
  }

  // ---------- KPI strip ----------

  const sessionsSub = () => {
    const parts: string[] = []
    const children = view.children()
    const archived = view.archived()

    if (children > 0) parts.push(language.plural("insights.kpi.subagents", children))
    if (archived > 0) parts.push(language.plural("insights.kpi.archived", archived))

    return parts.length > 0 ? parts.join(" · ") : undefined
  }

  const prompts = () => c.stats.data()?.prompts ?? 0
  const steps = () => c.stats.data()?.steps ?? 0

  // ---------- token composition ----------

  const composition = () => view.checkupComposition()

  const compositionRows = createMemo<CompositionRow[]>(() => {
    const value = composition()

    if (value.mode === "meter") {
      const total = value.purposesTotal

      return [...value.allPurposes]
        .filter((purpose) => purpose.tokens > 0)
        .sort((a, b) => b.tokens - a.tokens)
        .map((purpose) => ({
          key: purpose.key,
          label: meterLabel(purpose.key, language.t),
          tokens: purpose.tokens,
          color: METER_COLORS[purpose.key] ?? FALLBACK_COLOR,
          share: total > 0 ? purpose.tokens / total : 0,
        }))
    }

    const total = value.total

    return value.slices
      .filter((slice) => slice.value > 0)
      .sort((a, b) => b.value - a.value)
      .map((slice) => ({
        key: slice.key,
        label: language.t(`insights.token.${slice.key}`),
        tokens: slice.value,
        color: TOKEN_COLORS[slice.key],
        share: total > 0 ? slice.value / total : 0,
      }))
  })

  const compositionView = createMemo(() => {
    const rows = compositionRows()

    if (rows.length <= 5 || showAllPurposes()) {
      return { shown: rows, hasMore: rows.length > 5, grouped: false }
    }

    const head = rows.slice(0, 4)
    const tail = rows.slice(4)
    const tailTokens = tail.reduce((acc, row) => acc + row.tokens, 0)
    const tailShare = tail.reduce((acc, row) => acc + row.share, 0)
    const other: CompositionRow = {
      key: "other",
      label: language.plural("insights.checkup.tokens.other", tail.length, { count: String(tail.length) }),
      tokens: tailTokens,
      color: "var(--v2-border-border-strong)",
      share: tailShare,
    }

    return { shown: [...head, other], hasMore: true, grouped: true }
  })

  const compositionTitle = () =>
    language.t(composition().mode === "meter" ? "insights.section.meter" : "insights.section.tokens")

  const compositionNote = () => {
    const value = composition()

    if (value.mode !== "meter") return undefined

    return language.t("insights.meter.note", { date: dayKey(value.firstAt ?? value.generatedAt) })
  }

  const topTwoText = () => {
    const rows = compositionRows()
    const total = composition().mode === "meter" ? composition().purposesTotal : composition().total

    if (rows.length < 2 || !(total > 0)) return undefined

    return language.t("insights.checkup.tokens.top2", {
      first: rows[0]!.label,
      second: rows[1]!.label,
      pct: formatShare(rows[0]!.tokens + rows[1]!.tokens, total),
    })
  }

  // ---------- daily usage ----------

  const days = () => view.checkupDays()

  const dayData = (): BarChartDatum[] =>
    days().map((day) => ({
      key: day.key,
      label: dayShort(day.key),
      values: { value: metric() === "tokens" ? day.tokens : day.cost },
      title: `${day.key} · ${metric() === "tokens" ? compact(day.tokens) : money(day.cost)}`,
    }))

  const daySeries = (): BarChartSeries[] => [
    { key: "value", label: language.t(metric() === "tokens" ? "insights.config.metric.tokens" : "insights.config.metric.cost") },
  ]

  const hasDailyData = () =>
    days().some((day) => (metric() === "tokens" ? day.tokens > 0 : day.cost > 0))

  const dailyStats = createMemo(() => {
    const list = days()
    const values = list.map((day) => (metric() === "tokens" ? day.tokens : day.cost))
    const total = values.reduce((acc, value) => acc + value, 0)
    let peakIndex = -1

    for (let index = 0; index < values.length; index++) {
      if (peakIndex === -1 || values[index]! > values[peakIndex]!) peakIndex = index
    }

    return {
      average: list.length > 0 ? total / list.length : 0,
      peakDay: peakIndex >= 0 ? list[peakIndex]!.key : undefined,
      peakValue: peakIndex >= 0 ? values[peakIndex]! : 0,
    }
  })

  // ---------- tool health ----------

  const toolsWithCalls = () => view.allTools().filter((tool) => tool.calls > 0)

  const failureRows = createMemo<ToolRow[]>(() =>
    [...toolsWithCalls()]
      .filter((tool) => tool.failed > 0)
      .sort((a, b) => b.failed / b.calls - a.failed / a.calls || b.failed - a.failed)
      .slice(0, 5),
  )

  const failureMaxRate = () => {
    const rows = failureRows()

    return rows.reduce((max, row) => Math.max(max, row.failed / row.calls), 0)
  }

  const otherToolsText = createMemo(() => {
    const shown = failureRows()
    const rest = toolsWithCalls().filter((tool) => !shown.includes(tool))

    if (rest.length === 0) return undefined

    const maxRate = rest.reduce((max, tool) => Math.max(max, tool.failed / tool.calls), 0)

    return language.plural("insights.checkup.tools.otherNote", rest.length, {
      count: String(rest.length),
      rate: formatShare(maxRate * 100, 100),
    })
  })

  const slowRows = createMemo<ToolRow[]>(() =>
    [...toolsWithCalls()]
      .filter((tool) => tool.durationP50 !== undefined)
      .sort((a, b) => (b.durationP50 ?? 0) - (a.durationP50 ?? 0))
      .slice(0, 4),
  )

  // ---------- issues / skills / sessions ----------

  const issues = () => view.checkupIssues()
  const unusedSkills = () => view.checkupUnusedSkills()
  const skillTrail = () => view.trail()

  const skillChips = () => (showAllSkills() ? unusedSkills() : unusedSkills().slice(0, 8))

  const baseSessions = () => view.checkupSessions()

  const issueSession = (session: SessionInfo) => session.outcome === "failed" || session.outcome === "interrupted"

  const shownSessions = () => {
    const list = issuesOnly() ? baseSessions().filter(issueSession) : baseSessions()

    return list
  }

  const pagedSessions = () => shownSessions().slice(0, pageSize())

  const rangeTotal = () => view.top().length

  const displayedCount = () => {
    if (issuesOnly()) return issues().length || shownSessions().length
    if (c.state.ui.search.trim()) return shownSessions().length

    return rangeTotal()
  }

  createEffect(
    on(
      () => [c.state.ui.search, c.state.ui.sort, c.state.ui.skill, issuesOnly()] as const,
      () => setPageSize(SESSION_PAGE_SIZE),
      { defer: true },
    ),
  )

  const mixSegments = (session: SessionInfo) => {
    const purposes = view.meterBySession()?.get(session.id)

    if (!purposes) return undefined

    const total = purposes.reduce((acc, purpose) => acc + purpose.tokens, 0)

    if (!(total > 0)) return undefined

    return [...purposes]
      .filter((purpose) => purpose.tokens > 0)
      .sort((a, b) => b.tokens - a.tokens)
      .slice(0, 4)
      .map((purpose) => ({
        key: purpose.key,
        color: METER_COLORS[purpose.key] ?? FALLBACK_COLOR,
        width: (purpose.tokens / total) * 100,
      }))
  }

  const resolveCost = (session: SessionInfo) => view.sessionCostOf(session)

  const costText = (session: SessionInfo): string | undefined => {
    const resolved = resolveCost(session)

    if (!(resolved.amount > 0)) return undefined

    return language.t("insights.cost.reference", { amount: money(resolved.amount) })
  }

  return (
    <div class="chk-root">
      <section class="chk-factbar" aria-live="off">
        <div class="chk-factbar-left">
          <span class="chk-factbar-icon" aria-hidden="true">
            <IconTokens size={15} />
          </span>
          <div class="chk-factbar-copy">
            <div class="chk-factbar-eyebrow">
              {language.t("insights.checkup.overview", {
                range: rangeLabel(),
                time: stamp(c.stats.updatedAt()),
              })}
            </div>
            <div class="chk-factbar-text">{factbarText()}</div>
          </div>
        </div>
        <div class="chk-factbar-right" ref={factRightEl}>
          <div class="chk-ai-controls">
            <button
              type="button"
              class="chk-ai-btn"
              classList={{ "chk-ai-btn-secondary": ready() }}
              disabled={analyzing() || !choice()}
              onClick={startAnalysis}
            >
              <Show
                when={analyzing()}
                fallback={
                  <>
                    <IconSpark size={14} />
                    {language.t(ready() ? "insights.checkup.ai.reanalyze" : "insights.checkup.ai.button")}
                  </>
                }
              >
                <span class="chk-spinner" aria-hidden="true" />
                {language.t("insights.checkup.ai.analyzing")}
              </Show>
            </button>
            <button
              type="button"
              class="chk-ai-config-btn"
              aria-haspopup="dialog"
              aria-expanded={menuOpen()}
              aria-label={language.t("insights.checkup.ai.config")}
              title={language.t("insights.checkup.ai.config")}
              disabled={analyzing() || modelOptions().length === 0}
              onClick={() => setMenuOpen((value) => !value)}
            >
              <span class="chk-ai-config-label">{modelLabel(choice(), "trigger")}</span>
              <IconChevronDown size={12} />
            </button>
          </div>
          <div class="chk-ai-note" classList={{ "chk-ai-note-changed": note().changed }}>
            {note().text}
          </div>
          <Show when={menuOpen()}>
            <div class="chk-ai-pop" role="dialog" aria-label={language.t("insights.checkup.ai.config")}>
              <div class="chk-ai-pop-head">
                <span>{language.t("insights.checkup.ai.config")}</span>
                <span>{language.t("insights.checkup.ai.server")}</span>
              </div>
              <div class="chk-ai-pop-field">
                <span class="chk-ai-pop-label">{language.t("insights.checkup.ai.model")}</span>
                <div class="chk-model-list">
                  <For each={modelOptions()}>
                    {(model) => {
                      const selected = () =>
                        choice()?.providerID === model.providerID && choice()?.id === model.id

                      return (
                        <button
                          type="button"
                          class="chk-model-option"
                          aria-pressed={selected()}
                          onClick={() => selectModel(model.providerID, model.id)}
                        >
                          <span class="chk-model-option-name">{model.id}</span>
                          <span class="chk-model-option-meta">
                            {model.isDefault
                              ? `${language.t("insights.checkup.ai.defaultModel")} · ${model.providerID}`
                              : model.providerID}
                            {selected() ? " ✓" : ""}
                          </span>
                        </button>
                      )
                    }}
                  </For>
                </div>
              </div>
              <div class="chk-ai-pop-field">
                <span class="chk-ai-pop-label">{language.t("insights.checkup.ai.effort")}</span>
                <Show
                  when={(modelOf(choice())?.variants.length ?? 0) > 0}
                  fallback={
                    <div class="chk-variant-empty">{language.t("insights.checkup.ai.effortUnsupported")}</div>
                  }
                >
                  <div class="chk-variant-row">
                    <button
                      type="button"
                      class="chk-variant-btn"
                      aria-pressed={!choice()?.variant}
                      onClick={() => selectVariant(undefined)}
                    >
                      {language.t("insights.checkup.ai.defaultVariant")}
                    </button>
                    <For each={modelOf(choice())?.variants ?? []}>
                      {(variant) => (
                        <button
                          type="button"
                          class="chk-variant-btn"
                          aria-pressed={choice()?.variant === variant}
                          onClick={() => selectVariant(variant)}
                        >
                          {variant}
                        </button>
                      )}
                    </For>
                  </div>
                </Show>
              </div>
              <div class="chk-ai-pop-foot">{language.t("insights.checkup.ai.popoverFoot")}</div>
            </div>
          </Show>
        </div>
      </section>

      {/* AI 解读区：idle 不渲染；analyzing 骨架；ready 结论+卡片；error 错误重试 */}
      <Show when={analysisState().status !== "idle"}>
        <section class="chk-ai-section" aria-live="polite">
          <Show when={analyzingState()}>
            {(state) => (
              <>
                <div class="chk-ai-head">
                  <span class="chk-ai-badge">
                    <IconSpark size={11} />
                    {language.t("insights.checkup.ai.badge")}
                  </span>
                  <span class="chk-ai-stamp">
                    {language.t("insights.checkup.ai.building", { range: state().rangeLabel })}
                    {" · "}
                    {modelLabel(state().model, "stamp")}
                  </span>
                  <div class="chk-ai-actions">
                    <button type="button" class="chk-link-btn" onClick={() => analysis.cancel()}>
                      {language.t("insights.checkup.ai.cancel")}
                    </button>
                  </div>
                </div>
                <div class="chk-findings-grid" aria-hidden="true">
                  <For each={[0, 1, 2, 3]}>
                    {(index) => (
                      <div class="chk-ai-skeleton" style={{ "animation-delay": `${index * 0.16}s` }} />
                    )}
                  </For>
                </div>
              </>
            )}
          </Show>

          <Show when={errorState()}>
            {(state) => (
              <div class="chk-ai-error" role="alert">
                <span class="chk-ai-error-icon" aria-hidden="true">
                  <IconAlert size={15} />
                </span>
                <div class="chk-ai-error-body">
                  <div class="chk-ai-error-title">{language.t("insights.checkup.ai.error")}</div>
                  <div class="chk-ai-error-detail">{state().reason}</div>
                </div>
                <div class="chk-ai-actions">
                  <button type="button" class="chk-pill-btn" onClick={startAnalysis}>
                    {language.t("insights.checkup.ai.retry")}
                  </button>
                  <button type="button" class="chk-link-btn" onClick={() => analysis.collapse()}>
                    {language.t("insights.checkup.ai.collapse")}
                  </button>
                </div>
              </div>
            )}
          </Show>

          <Show when={readyState()}>
            {(state) => (
              <>
                <Show when={stale()}>
                  <div class="chk-ai-stale" role="status">
                    <span>
                      {language.t("insights.checkup.ai.stale", {
                        range: rangeLabel(),
                        rangeOld: state().rangeLabel,
                        time: stamp(state().analyzedAt),
                      })}
                    </span>
                    <button type="button" class="chk-link-btn chk-stale-action" onClick={startAnalysis}>
                      {language.t("insights.checkup.ai.reanalyzeNow")}
                    </button>
                  </div>
                </Show>
                <div class="chk-ai-head">
                  <span class="chk-ai-badge">
                    <IconSpark size={11} />
                    {language.t("insights.checkup.ai.badge")}
                  </span>
                  <span class="chk-ai-stamp">
                    {language.t("insights.checkup.ai.source", {
                      range: state().rangeLabel,
                      time: stamp(state().analyzedAt),
                      model: modelLabel(state().model, "stamp"),
                    })}
                  </span>
                  <div class="chk-ai-actions">
                    <button type="button" class="chk-link-btn" onClick={() => analysis.collapse()}>
                      {language.t("insights.checkup.ai.collapse")}
                    </button>
                  </div>
                </div>
                <p class="chk-ai-verdict">{state().result.verdict}</p>
                <Show when={state().result.cards.length > 0}>
                  <div class="chk-findings-grid">
                    <For each={state().result.cards}>
                      {(card) => {
                        const basis = () =>
                          card.evidence
                            .map((id) => state().result.evidence[id])
                            .filter((text): text is string => Boolean(text))

                        return (
                          <article class="chk-finding-card" data-tone={card.severity}>
                            <span class="chk-sev" data-tone={card.severity}>
                              {language.t(`insights.checkup.severity.${card.severity}`)}
                            </span>
                            <h3 class="chk-finding-title">{card.title}</h3>
                            <p class="chk-finding-body">{card.body}</p>
                            <Show when={basis().length > 0}>
                              <div class="chk-basis">
                                <span class="chk-basis-label">{language.t("insights.checkup.ai.evidence")}</span>
                                <For each={basis()}>{(text) => <span class="chk-basis-chip">{text}</span>}</For>
                              </div>
                            </Show>
                            <Show when={card.target !== "none"}>
                              <button
                                type="button"
                                class="chk-link-btn chk-finding-action"
                                onClick={() => onTarget(card.target)}
                              >
                                {actionLabel(card.target)}
                                <span class="chk-arr" aria-hidden="true">
                                  →
                                </span>
                              </button>
                            </Show>
                          </article>
                        )
                      }}
                    </For>
                  </div>
                </Show>
                <p class="chk-ai-foot">{language.t("insights.checkup.ai.foot")}</p>
              </>
            )}
          </Show>
        </section>
      </Show>

      {/* KPI 条 */}
      <section class="chk-kpi-strip" aria-label={language.t("insights.checkup.overview", { range: rangeLabel(), time: "" })}>
        <div class="chk-kpi">
          <div class="chk-kpi-label">{language.t("insights.kpi.tokens")}</div>
          <div class="chk-kpi-value">{compact(view.tokensTotal())}</div>
          <div class="chk-kpi-sub">
            {language.t("insights.kpi.tokens.sub", {
              prompts: language.plural("insights.kpi.prompts", prompts(), { value: compact(prompts()) }),
              steps: language.plural("insights.kpi.steps", steps(), { value: compact(steps()) }),
            })}
          </div>
        </div>
        <div class="chk-kpi">
          <div class="chk-kpi-label">{language.t("insights.kpi.sessions")}</div>
          <div class="chk-kpi-value">{view.top().length.toLocaleString(language.intl())}</div>
          <Show when={sessionsSub()}>
            {(sub) => <div class="chk-kpi-sub">{sub()}</div>}
          </Show>
        </div>
        <div class="chk-kpi">
          <div class="chk-kpi-label">
            <Show when={issueTotal() > 0}>
              <span class="chk-dot chk-dot-danger" aria-hidden="true" />
            </Show>
            {language.t("insights.checkup.kpi.issues")}
          </div>
          <div class="chk-kpi-value">{issueTotal()}</div>
          <div class="chk-kpi-sub">
            {language.t("insights.checkup.kpi.issuesSub", {
              interrupted: String(view.interrupted()),
              failed: String(view.failedSessions()),
            })}
          </div>
        </div>
        <div class="chk-kpi">
          <div class="chk-kpi-label">
            <Show when={toolFailed() > 0}>
              <span class="chk-dot chk-dot-warning" aria-hidden="true" />
            </Show>
            {language.t("insights.kpi.tools")}
          </div>
          <div class="chk-kpi-value">{compact(toolCalls())}</div>
          <div class="chk-kpi-sub">
            {language.t("insights.checkup.kpi.toolsSub", {
              failed: compact(toolFailed()),
              rate: toolFailureRate(),
            })}
          </div>
        </div>
        <div class="chk-kpi">
          <div class="chk-kpi-label">{language.t("insights.checkup.kpi.cost")}</div>
          <div class="chk-kpi-value">{money(cost().total)}</div>
          <Show when={cost().total > 0}>
            <div class="chk-kpi-sub">
              {language.t("insights.checkup.kpi.costSub", { actual: money(cost().actual) })}
            </div>
          </Show>
        </div>
      </section>

      <div class="chk-grid">
        {/* 词元去向 / 构成 */}
        <section class="ins-card chk-card chk-col-5" id="chk-composition">
          <div class="ins-card-head chk-card-head">
            <h2 class="ins-card-title">{compositionTitle()}</h2>
            <Show when={compositionNote()}>
              {(noteText) => (
                <span class="ins-card-note" title={noteText()}>
                  {noteText()}
                </span>
              )}
            </Show>
          </div>
          <Show
            when={compositionRows().length > 0}
            fallback={<EmptyState text={language.t("insights.state.empty")} />}
          >
            <div class="chk-stack-bar" aria-hidden="true">
              <For each={compositionRows()}>
                {(row) => (
                  <span
                    title={`${row.label} · ${formatShare(row.tokens, composition().mode === "meter" ? composition().purposesTotal : composition().total)} · ${compact(row.tokens)}`}
                    style={{ width: `${Math.max(0.6, row.share * 100)}%`, background: row.color }}
                  />
                )}
              </For>
            </div>
            <div class="chk-comp-rows">
              <For each={compositionView().shown}>
                {(row) => (
                  <div class="chk-comp-row" classList={{ "chk-comp-row-muted": row.key === "other" }}>
                    <span class="chk-dot" style={{ background: row.color }} aria-hidden="true" />
                    <span class="chk-comp-name">{row.label}</span>
                    <span class="chk-comp-tokens">{compact(row.tokens)}</span>
                    <span class="chk-comp-pct">
                      {formatShare(
                        row.tokens,
                        composition().mode === "meter" ? composition().purposesTotal : composition().total,
                      )}
                    </span>
                  </div>
                )}
              </For>
            </div>
            <div class="chk-insight-line">
              <span class="chk-insight-text">{topTwoText()}</span>
              <button type="button" class="chk-link-btn" onClick={sortByTokensAndScroll}>
                {language.t("insights.checkup.tokens.topSessions")}
                <span class="chk-arr" aria-hidden="true">
                  →
                </span>
              </button>
            </div>
            <Show when={compositionView().hasMore}>
              <div class="chk-sub-link">
                <button type="button" class="chk-link-btn chk-link-muted" onClick={() => setShowAllPurposes((v) => !v)}>
                  {language.t(
                    showAllPurposes() ? "insights.checkup.tokens.collapse" : "insights.checkup.tokens.showAll",
                  )}
                </button>
              </div>
            </Show>
          </Show>
        </section>

        {/* 每日用量 */}
        <section class="ins-card chk-card chk-col-7" id="chk-daily">
          <div class="ins-card-head chk-card-head">
            <h2 class="ins-card-title">{language.t("insights.section.daily")}</h2>
            <span class="ins-card-note" title={language.t("insights.section.daily.note")}>
              {language.t("insights.section.daily.note")}
            </span>
            <div class="chk-mini-seg" role="group" aria-label={language.t("insights.config.metric")}>
              <button
                type="button"
                aria-pressed={metric() === "tokens"}
                onClick={() => setMetric("tokens")}
              >
                {language.t("insights.config.metric.tokens")}
              </button>
              <button type="button" aria-pressed={metric() === "cost"} onClick={() => setMetric("cost")}>
                {language.t("insights.config.metric.cost")}
              </button>
            </div>
          </div>
          <Show
            when={hasDailyData()}
            fallback={<EmptyState text={language.t("insights.state.empty")} />}
          >
            <div class="chk-daily-chart">
              <BarChart
                data={dayData()}
                series={daySeries()}
                ariaLabel={language.t("insights.section.daily")}
                emptyText={language.t("insights.state.empty")}
                formatValue={(value) =>
                  metric() === "tokens" ? compact(value) : value <= 0 ? "$0" : money(value)
                }
              />
            </div>
            <div class="chk-daily-foot">
              <span>
                {language.t("insights.checkup.daily.foot", {
                  avg:
                    metric() === "tokens"
                      ? compact(dailyStats().average)
                      : money(dailyStats().average),
                })}
              </span>
              <Show when={dailyStats().peakDay}>
                {(day) => (
                  <span>
                    {language.t("insights.checkup.daily.peak", {
                      day: dayShort(day()),
                      value:
                        metric() === "tokens"
                          ? compact(dailyStats().peakValue)
                          : money(dailyStats().peakValue),
                    })}
                  </span>
                )}
              </Show>
              <span class="chk-daily-foot-note">
                {language.t(
                  metric() === "tokens"
                    ? "insights.checkup.daily.tokensNote"
                    : "insights.checkup.daily.referenceNote",
                )}
              </span>
            </div>
          </Show>
        </section>

        {/* 工具健康 */}
        <section class="ins-card chk-card chk-col-7" id="chk-tools">
          <div class="ins-card-head chk-card-head">
            <h2 class="ins-card-title">{language.t("insights.checkup.tools.title")}</h2>
            <span class="ins-card-note">{language.t("insights.checkup.tools.note")}</span>
          </div>
          <div class="chk-health-cols">
            <div class="chk-health-col">
              <h3>{language.t("insights.checkup.tools.failures")}</h3>
              <Show
                when={failureRows().length > 0}
                fallback={<div class="chk-health-empty">{language.t("insights.state.empty")}</div>}
              >
                <For each={failureRows()}>
                  {(tool) => (
                    <div class="chk-tool-row">
                      <span class="chk-tool-name">{tool.name}</span>
                      <span
                        class="chk-tool-flag"
                        classList={{ "chk-tool-flag-hot": tool.failed / tool.calls >= 0.1 }}
                      >
                        {formatShare(tool.failed, tool.calls)}
                      </span>
                      <span class="chk-tool-sub">
                        <span>
                          {language.t("insights.checkup.tools.failedCalls", {
                            failed: compact(tool.failed),
                            calls: compact(tool.calls),
                          })}
                        </span>
                        <span class="chk-tool-track">
                          <i
                            style={{
                              width: `${Math.min(100, (tool.failed / tool.calls / Math.max(0.01, failureMaxRate())) * 100)}%`,
                            }}
                          />
                        </span>
                      </span>
                    </div>
                  )}
                </For>
              </Show>
              <Show when={otherToolsText()}>
                {(text) => <div class="chk-health-note">{text()}</div>}
              </Show>
            </div>
            <div class="chk-health-col">
              <h3>{language.t("insights.checkup.tools.slow")}</h3>
              <Show
                when={slowRows().length > 0}
                fallback={<div class="chk-health-empty">{language.t("insights.state.empty")}</div>}
              >
                <For each={slowRows()}>
                  {(tool, index) => (
                    <div class="chk-tool-row">
                      <span class="chk-tool-name">{tool.name}</span>
                      <span class="chk-tool-flag" classList={{ "chk-tool-flag-hot": index() === 0 }}>
                        {duration(tool.durationP50 ?? 0)}
                      </span>
                      <span class="chk-tool-sub">
                        {tool.failed > 0 ? language.plural("insights.tools.failed", tool.failed) : "\u00a0"}
                      </span>
                    </div>
                  )}
                </For>
              </Show>
              <div class="chk-health-note">{language.t("insights.checkup.tools.slowNote")}</div>
            </div>
          </div>
        </section>

        {/* 异常会话 */}
        <section class="ins-card chk-card chk-col-5" id="chk-issues">
          <div class="ins-card-head chk-card-head">
            <h2 class="ins-card-title">{language.t("insights.section.issues")}</h2>
            <span class="chk-count-badge">{issues().length}</span>
            <span class="ins-card-note">{language.t("insights.checkup.issues.note")}</span>
          </div>
          <Show
            when={issues().length > 0}
            fallback={<EmptyState text={language.t("insights.state.empty")} />}
          >
            <div class="chk-issue-list">
              <For each={issues()}>
                {(session) => {
                  const chip = outcomeKey(session.outcome)

                  return (
                    <button type="button" class="chk-issue-row" onClick={openIssuesInSessions}>
                      <span class="chk-issue-title">{session.title || session.id}</span>
                      <Show when={chip}>
                        {(key) => (
                          <span
                            class={`ins-chip chk-issue-chip ${session.outcome === "failed" ? "ins-chip-failed" : "ins-chip-interrupted"}`}
                          >
                            {language.t(key())}
                          </span>
                        )}
                      </Show>
                      <span class="chk-issue-time">{stamp(session.time.updated)}</span>
                    </button>
                  )
                }}
              </For>
            </div>
          </Show>
        </section>

        {/* 从未触发的技能 */}
        <section class="ins-card chk-card chk-col-12" id="chk-skills">
          <div class="ins-card-head chk-card-head">
            <h2 class="ins-card-title">{language.t("insights.section.unused")}</h2>
            <Show when={skillTrail() && skillTrail()!.availableCount > 0 && unusedSkills().length > 0}>
              <span class="chk-count-badge">{unusedSkills().length}</span>
            </Show>
            <span class="ins-card-note">{language.t("insights.checkup.skills.note")}</span>
          </div>
          <Show
            when={skillTrail() && skillTrail()!.availableCount > 0 && unusedSkills().length > 0}
            fallback={<EmptyState text={language.t("insights.unused.empty")} />}
          >
            <div class="chk-skills-wide">
              <div class="chk-skills-left">
                <div class="chk-skills-headline">
                  {language.plural("insights.checkup.skills.headline", unusedSkills().length, {
                    count: String(unusedSkills().length),
                  })}
                </div>
                <p class="chk-skills-why">{language.t("insights.checkup.skills.why")}</p>
              </div>
              <div class="chk-skills-right">
                <div class="chk-chips">
                  <For each={skillChips()}>
                    {(skill) => <span class="chk-skill-chip">{skill.name || skill.id}</span>}
                  </For>
                </div>
                <Show when={unusedSkills().length > 8}>
                  <div class="chk-sub-link">
                    <button
                      type="button"
                      class="chk-link-btn chk-link-muted"
                      onClick={() => setShowAllSkills((v) => !v)}
                    >
                      {language.t(
                        showAllSkills() ? "insights.checkup.collapse" : "insights.checkup.skills.showAll",
                      )}
                    </button>
                  </div>
                </Show>
              </div>
            </div>
          </Show>
        </section>

        {/* 会话 */}
        <section class="ins-card chk-card chk-col-12" id="chk-sessions">
          <div class="chk-session-toolbar">
            <div class="chk-session-heading">
              <h2 class="ins-card-title">{language.t("insights.section.sessions")}</h2>
              <span class="chk-count-badge">{displayedCount()}</span>
              <Show when={issuesOnly()}>
                <span class="chk-filter-chip">
                  {language.t("insights.checkup.sessions.filterIssues")}
                  <button
                    type="button"
                    aria-label={language.t("insights.checkup.sessions.clearFilter")}
                    onClick={() => setIssuesOnly(false)}
                  >
                    <IconClose size={9} />
                  </button>
                </span>
              </Show>
              <Show when={view.hasTokenMeter() === false}>
                <span class="ins-chip" title={language.t("insights.sessions.no-meter.tip")}>
                  {language.t("insights.sessions.no-meter")}
                </span>
              </Show>
            </div>
            <div class="chk-session-spacer" />
            <label class="chk-search-field">
              <IconSearch size={13} />
              <input
                type="search"
                placeholder={language.t("insights.sessions.search")}
                aria-label={language.t("insights.sessions.search")}
                value={c.state.ui.search}
                onInput={(event) => c.state.set("search", event.currentTarget.value)}
                spellcheck={false}
                autocomplete="off"
              />
              <Show when={c.state.ui.search}>
                <button
                  type="button"
                  class="chk-search-clear"
                  aria-label={language.t("common.clear")}
                  title={language.t("common.clear")}
                  onClick={() => c.state.set("search", "")}
                >
                  <IconClose size={10} />
                </button>
              </Show>
            </label>
            <div class="chk-mini-seg" role="group" aria-label={language.t("insights.config.sort")}>
              <For each={["recent", "tokens", "cost"] as const}>
                {(mode) => (
                  <button
                    type="button"
                    aria-pressed={c.state.ui.sort === mode}
                    onClick={() => c.state.set("sort", mode)}
                  >
                    {language.t(`insights.sort.${mode}`)}
                  </button>
                )}
              </For>
            </div>
          </div>

          <Show
            when={pagedSessions().length > 0}
            fallback={<EmptyState text={language.t("insights.sessions.empty")} />}
          >
            <div class="chk-session-list">
              <For each={pagedSessions()}>
                {(session) => {
                  const chip = outcomeKey(session.outcome)
                  const total = () => view.totalTokensOf(session.tokens)
                  const segments = () => mixSegments(session)
                  const sessionCost = () => costText(session)

                  return (
                    <button
                      type="button"
                      class="chk-session-row"
                      onClick={() => c.openSession(session.id)}
                    >
                      <span class="chk-session-main">
                        <span class="chk-session-title" title={session.title || session.id}>
                          {session.title || session.id}
                        </span>
                        <span class="chk-session-meta">
                          <Show when={session.time.archived !== undefined}>
                            <span class="chk-project-tag">{language.t("insights.sessions.archived")}</span>
                          </Show>
                          <span class="chk-project-tag">{view.projectOf(session.projectID)}</span>
                          <span>{stamp(session.time.updated)}</span>
                        </span>
                      </span>
                      <span class="chk-session-usage">
                        <Show when={segments()}>
                          {(parts) => (
                            <span class="chk-mini-mix" aria-hidden="true">
                              <For each={parts()}>
                                {(part) => <span style={{ width: `${part.width}%`, background: part.color }} />}
                              </For>
                            </span>
                          )}
                        </Show>
                        <span class="chk-session-tokens">
                          {total() > 0
                            ? language.t("insights.checkup.sessions.tokens", { tokens: compact(total()) })
                            : "—"}
                        </span>
                      </span>
                      <span class="chk-session-end">
                        <Show when={chip} fallback={<Show when={sessionCost()}>{(text) => <span>{text()}</span>}</Show>}>
                          {(key) => (
                            <span
                              class={`ins-chip chk-issue-chip ${session.outcome === "failed" ? "ins-chip-failed" : "ins-chip-interrupted"}`}
                            >
                              {language.t(key())}
                            </span>
                          )}
                        </Show>
                      </span>
                      <span class="chk-session-arrow" aria-hidden="true">
                        <IconArrowUpRight size={12} />
                      </span>
                    </button>
                  )
                }}
              </For>
            </div>
          </Show>

          <div class="chk-sessions-foot">
            <span>
              {issuesOnly()
                ? language.t("insights.checkup.sessions.filtered", {
                    count: String(shownSessions().length),
                    total: String(rangeTotal()),
                  })
                : language.t("insights.checkup.sessions.loaded", {
                    shown: String(Math.min(pagedSessions().length, shownSessions().length)),
                    total: String(shownSessions().length),
                  })}
            </span>
            <Show when={pagedSessions().length < shownSessions().length}>
              <button
                type="button"
                class="chk-pill-btn"
                onClick={() => setPageSize((value) => value + SESSION_PAGE_STEP)}
              >
                {language.t("common.loadMore")}
              </button>
            </Show>
            <Show when={issuesOnly()}>
              <button type="button" class="chk-pill-btn" onClick={() => setIssuesOnly(false)}>
                {language.t("insights.checkup.sessions.clearFilter")}
              </button>
            </Show>
          </div>
        </section>
      </div>
    </div>
  )
}
