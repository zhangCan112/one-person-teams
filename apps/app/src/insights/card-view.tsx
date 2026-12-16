import { createEffect, createMemo, createSignal, For, on, Show, type JSX } from "solid-js"
import type { SessionInfo } from "@opencode/client/promise"
import {
  BarChart,
  DataTable,
  DonutChart,
  EmptyState,
  Heatmap,
  MiniDonut,
  RankingList,
  Stat,
  type BarChartDatum,
  type BarChartSeries,
  type DonutSlice,
  type RankingFlagTone,
  type TableColumn,
} from "@/ui-kit"
import type { InsightsController } from "./controller"
import { compact, dayKey, dayShort, duration, money, stamp } from "./format"
import type {
  DayBucket,
  ModelRow,
  ProjectRow,
  SkillTrailRow,
  TokenMeterPurpose,
  TokenSlice,
  ToolRow,
} from "./data"
import {
  defaultSessionDisplay,
  type BoardCard,
  type CardOf,
  type SessionDisplay,
  type SessionGroupBy,
} from "./cards"
import {
  IconActive,
  IconArrowUpRight,
  IconClose,
  IconCost,
  IconInterrupted,
  IconSearch,
  IconSessions,
  IconTokens,
  IconTools,
} from "./icons"

// 计费桶五色：只给无插件数据时的回落「词元构成」卡（donutSlices），深浅色自适应。
// 缓存读取=蓝（token 主色，与每日柱的词元柱同源，大头永远是它）；
// 输入=琥珀（全额新鲜输入）、输出=绿（生成）、推理=紫（writer 的思考色）、
// 缓存写入=粉（一次性、罕见）。
const TOKEN_COLORS: Record<TokenSlice["key"], string> = {
  input: "var(--v2-state-fg-warning)",
  output: "var(--v2-state-fg-success)",
  reasoning: "var(--v2-agent-writer-solid)",
  cacheRead: "var(--v2-text-text-accent)",
  cacheWrite: "var(--v2-agent-plan-solid)",
}

// 词元去向的用途固定色：每类一色，跨卡一致（去向卡、会话卡迷你环同一份）。
// 静态 600 档在深浅两色都可读；category 色是数据色，不随主题翻转（avatar 同例）。
const METER_COLORS: Record<string, string> = {
  tools: "var(--v2-blue-600)",
  system: "var(--v2-green-600)",
  tool: "var(--v2-yellow-600)",
  history: "var(--v2-purple-600)",
  output: "var(--v2-orange-600)",
  reasoning: "var(--v2-cyan-600)",
  user: "var(--v2-pink-600)",
  injected: "var(--v2-grey-600)",
  skill: "var(--v2-blue-400)",
}

const FALLBACK_COLOR = "var(--v2-border-border-strong)"

// token-meter 插件上报的用途 key 是不可信的字符串：认识的九种给 insights.meter.* 的本地化文案，
// 其余（插件新加的桶）显示原始 key，与会话迷你环的切片标签同规则。
const METER_PURPOSES = ["tools", "system", "tool", "history", "output", "reasoning", "user", "injected", "skill"] as const

type MeterPurpose = (typeof METER_PURPOSES)[number]

function isMeterPurpose(key: string): key is MeterPurpose {
  return (METER_PURPOSES as readonly string[]).includes(key)
}

function meterLabel(key: string, t: (key: `insights.meter.${MeterPurpose}`) => string): string {
  return isMeterPurpose(key) ? t(`insights.meter.${key}`) : key
}

/** 结局徽章：字典里只有失败/中断两种结局的文案，其余结局（成功/未知）不画徽章。 */
function outcomeChip(outcome: SessionInfo["outcome"]): "insights.outcome.failed" | "insights.outcome.interrupted" | undefined {
  if (outcome === "failed") return "insights.outcome.failed"
  if (outcome === "interrupted") return "insights.outcome.interrupted"
  return undefined
}

const BAR_SERIES: readonly BarChartSeries[] = [
  { key: "tokens" },
  { key: "cost", minMax: Number.EPSILON },
]

/** 会话列表首屏条数：默认 topN 为全部，首屏先渲染一批，其余按需展开。 */
const SESSION_PAGE_SIZE = 12
const SESSION_PAGE_STEP = 24

interface CompositionSegment {
  key: string
  label: string
  value: number
  color: string
}

/**
 * 卡片呈现模块：把 controller 的派生数据翻译成各卡片的 ui-kit 视图。
 * route 只负责页面外壳与编辑交互；这里负责卡片内部的所有视图分支与颜色映射。
 */
export function createCardRenderer(controller: InsightsController) {
  const language = controller.language
  const view = controller.view

  const promptsCount = createMemo(() => controller.stats.data()?.prompts ?? 0)
  const stepsCount = createMemo(() => controller.stats.data()?.steps ?? 0)

  const emptyText = () => language.t("insights.state.empty")

  const donutSlices = (): DonutSlice[] =>
    view.slices().map((s) => ({ label: language.t(`insights.token.${s.key}`), value: s.value, color: TOKEN_COLORS[s.key] }))

  const dayData = (): BarChartDatum[] =>
    view.days().map((day) => ({
      key: day.key,
      label: dayShort(day.key),
      values: { tokens: day.tokens, cost: day.cost },
      title: `${day.key} · ${compact(day.tokens)} · ${money(day.cost)}`,
    }))

  const issueColumns = (): TableColumn<SessionInfo>[] => [
    {
      key: "title",
      header: language.t("insights.config.column.session"),
      cell: (session) => <span class="ins-issue-title">{session.title || session.id}</span>,
    },
    {
      key: "outcome",
      header: language.t("insights.config.column.outcome"),
      align: "end",
      cell: (session) => {
        const key = outcomeChip(session.outcome)

        return key ? <span class={`ins-chip ins-chip-${session.outcome}`}>{language.t(key)}</span> : <span />
      },
    },
    {
      key: "time",
      header: language.t("insights.config.column.updated"),
      align: "end",
      cell: (session) => <span class="ins-s-time">{stamp(session.time.updated)}</span>,
    },
  ]

  const issueLabel = (session: SessionInfo): string => {
    const outcome = outcomeChip(session.outcome)

    return [session.title || session.id, outcome ? language.t(outcome) : "", stamp(session.time.updated)]
      .filter(Boolean)
      .join(", ")
  }

  function RankingTable<T>(props: {
    rows: readonly T[]
    name: (row: T) => string
    value: (row: T) => string
    detail?: (row: T) => string | undefined
    onRowActivate?: (row: T) => void
    rowActive?: (row: T) => boolean
  }) {
    return (
      <DataTable
        rows={props.rows}
        columns={[
          { key: "name", header: language.t("insights.config.column.name"), cell: props.name },
          { key: "value", header: language.t("insights.config.column.value"), align: "end", cell: props.value },
          {
            key: "detail",
            header: language.t("insights.config.column.details"),
            align: "end",
            cell: (row) => props.detail?.(row) ?? "",
          },
        ]}
        onRowActivate={props.onRowActivate}
        rowActive={props.rowActive}
        empty={emptyText()}
      />
    )
  }

  function RankingBars<T>(props: {
    items: readonly T[]
    label: (item: T) => string
    numeric: (item: T) => number
    display: (item: T) => string
    ariaLabel: string
  }) {
    const data = (): BarChartDatum[] =>
      props.items.map((item) => {
        const label = props.label(item)

        return {
          key: label,
          label,
          values: { value: props.numeric(item) },
          title: `${label} · ${props.display(item)}`,
          display: props.display(item),
        }
      })

    return (
      <BarChart
        data={data()}
        series={[{ key: "value", label: props.ariaLabel }]}
        height={196}
        showAxis={false}
        ariaLabel={props.ariaLabel}
        emptyText={emptyText()}
      />
    )
  }

  function CompositionBar(props: {
    segments: readonly CompositionSegment[]
    total: number
    ariaLabel: string
  }) {
    const visible = () => props.segments.filter((segment) => segment.value > 0)
    const safeTotal = () => Math.max(1, props.total)

    return (
      <Show when={visible().length > 0}>
        <div class="ins-comp-bar" role="img" aria-label={props.ariaLabel}>
          <For each={visible()}>
            {(segment) => (
              <span
                class="ins-comp-seg"
                style={{
                  width: `${Math.max(1.5, (segment.value / safeTotal()) * 100)}%`,
                  background: segment.color,
                }}
                title={`${segment.label} · ${compact(segment.value)}`}
              />
            )}
          </For>
        </div>
      </Show>
    )
  }

  const sessionGroupLabel = (key: string, groupBy: SessionGroupBy): string => {
    if (!key) return "—"
    if (groupBy === "project") return view.projectOf(key)
    if (groupBy === "outcome") {
      const chip = outcomeChip(key as SessionInfo["outcome"])

      return chip ? language.t(chip) : key
    }

    return key
  }

  function SessionCard(props: { session: SessionInfo; display: SessionDisplay; index: number }) {
    const resolvedCost = createMemo(() => view.sessionCostOf(props.session))
    const session = () => props.session
    const display = () => props.display
    const outcome = createMemo(() => (display().outcome ? outcomeChip(session().outcome) : undefined))
    const ring = createMemo(() => {
      if (!display().ring) return undefined

      const purposes = view.meterBySession()?.get(session().id)

      if (!purposes) return undefined

      const slices = sessionSlices(purposes, language)

      if (slices.length === 0) return undefined

      const composition = sessionRingTitle(purposes, language)
      const title = display().tokens
        ? `${language.t("insights.config.column.tokens")} ${compact(view.totalTokensOf(session().tokens))} · ${composition}`
        : composition

      return { slices, title, tint: slices[0]?.color }
    })
    const tokensFallback = () => display().tokens && ring() === undefined

    return (
      <button
        type="button"
        class="ins-session"
        data-outcome={outcome() ? session().outcome : undefined}
        style={{ "--ins-tint": ring()?.tint, "animation-delay": `${Math.min(props.index, 11) * 16}ms` }}
        onClick={() => controller.openSession(session().id)}
      >
        <Show when={ring()}>
          {(mix) => (
            <MiniDonut
              slices={mix().slices}
              center={
                display().tokens ? (
                  <span class="ins-s-dial">
                    <span class="ins-s-dial-value">{compact(view.totalTokensOf(session().tokens))}</span>
                    <span class="ins-s-dial-label">{language.t("insights.config.column.tokens")}</span>
                  </span>
                ) : null
              }
              title={mix().title}
              formatValue={compact}
            />
          )}
        </Show>
        <span class="ins-session-body">
          <Show when={display().title}>
            <span class="ins-s-title" title={session().title || session().id}>
              {session().title || session().id}
            </span>
          </Show>
          <Show when={display().archived || display().project || display().time}>
            <span class="ins-s-meta">
              <Show when={display().archived && session().time.archived !== undefined}>
                <span class="ins-chip ins-chip-archived">{language.t("insights.sessions.archived")}</span>
              </Show>
              <Show when={display().project}>
                <span class="ins-chip ins-chip-project">{view.projectOf(session().projectID)}</span>
              </Show>
              <Show when={display().time}>
                <span class="ins-s-time">{stamp(session().time.updated)}</span>
              </Show>
            </span>
          </Show>
          <Show when={display().cost || outcome() || tokensFallback()}>
            <span class="ins-s-foot">
              <Show when={display().cost}>
                <span
                  class="ins-s-metric ins-s-cost"
                  title={
                    resolvedCost().kind === "reference"
                      ? language.t("insights.cost.reference.tip")
                      : language.t("insights.kpi.cost")
                  }
                >
                  <span class="ins-s-metric-label">{language.t("insights.config.column.cost")}</span>
                  <span class="ins-s-metric-value">
                    {resolvedCost().kind === "reference"
                      ? language.t("insights.cost.reference", { amount: money(resolvedCost().amount) })
                      : money(resolvedCost().amount)}
                  </span>
                </span>
              </Show>
              <Show when={tokensFallback()}>
                <span class="ins-s-metric ins-s-tokens" title={language.t("insights.kpi.tokens")}>
                  <span class="ins-s-metric-label">{language.t("insights.config.column.tokens")}</span>
                  <span class="ins-s-metric-value">{compact(view.totalTokensOf(session().tokens))}</span>
                </span>
              </Show>
              <Show when={outcome()} keyed>
                {(key) => (
                  <span class={`ins-chip ins-s-chip ins-chip-${session().outcome}`}>{language.t(key)}</span>
                )}
              </Show>
            </span>
          </Show>
        </span>
        <span class="ins-s-open" aria-hidden="true">
          <IconArrowUpRight size={14} />
        </span>
      </button>
    )
  }

  function SessionSection(props: { card: CardOf<"session-list"> }) {
    const [limit, setLimit] = createSignal(SESSION_PAGE_SIZE)
    const display = () => props.card.params.display ?? defaultSessionDisplay()
    const groupBy = () => props.card.params.groupBy ?? "none"

    createEffect(
      on(
        () => [
          controller.state.ui.search,
          controller.state.ui.sort,
          controller.state.ui.skill,
          props.card.params.groupBy,
          props.card.params.topN,
        ],
        () => setLimit(SESSION_PAGE_SIZE),
        { defer: true },
      ),
    )

    const total = () => view.cards().length
    const shown = () => view.cards().slice(0, limit())
    const hasMore = () => limit() < total()
    const listClass = () => `ins-cards ${props.card.style === "list" ? "ins-cards-list" : ""}`.trim()

    const displayGroups = createMemo(() => {
      let remaining = limit()
      const groups: Array<{ key: string; sessions: SessionInfo[] }> = []

      for (const group of view.sessionGroups()) {
        if (remaining <= 0) break
        const visible = group.sessions.slice(0, remaining)

        if (visible.length > 0) {
          groups.push({ key: group.key, sessions: visible })
          remaining -= visible.length
        }
      }

      return groups
    })

    return (
      <section class="ins-card ins-sessions">
        <div class="ins-toolbar">
          <div class="ins-sessions-heading">
            <h2 class="ins-card-title">{language.t("insights.section.sessions")}</h2>
            <span class="ins-count">{String(total())}</span>
            <Show when={view.hasTokenMeter() === false}>
              <span class="ins-chip ins-chip-info" title={language.t("insights.sessions.no-meter.tip")}>
                {language.t("insights.sessions.no-meter")}
              </span>
            </Show>
          </div>
          <div class="ins-spacer" />
          <label class="ins-search-field">
            <span class="ins-search-icon" aria-hidden="true">
              <IconSearch size={15} />
            </span>
            <input
              type="search"
              class="ins-search"
              placeholder={language.t("insights.sessions.search")}
              aria-label={language.t("insights.sessions.search")}
              value={controller.state.ui.search}
              onInput={(e) => controller.state.set("search", e.currentTarget.value)}
              spellcheck={false}
              autocomplete="off"
            />
            <Show when={controller.state.ui.search}>
              <button
                type="button"
                class="ins-search-clear"
                aria-label={language.t("common.clear")}
                title={language.t("common.clear")}
                onClick={() => controller.state.set("search", "")}
              >
                <IconClose size={12} />
              </button>
            </Show>
          </label>
          <Show when={view.activeSkill()}>
            {(s) => (
              <span class="ins-chip ins-chip-filter">
                <span class="ins-chip-text">{s().name || s().skillID}</span>
                <button
                  type="button"
                  class="ins-chip-clear"
                  onClick={() => controller.setSkillFilter(undefined)}
                  aria-label={language.t("insights.skills.filter.clear")}
                >
                  <IconClose size={11} />
                </button>
              </span>
            )}
          </Show>
          <div class="ins-ranges" role="group" aria-label={language.t("insights.config.sort")}>
            <For each={["recent", "tokens", "cost"] as const}>
              {(mode) => (
                <button
                  type="button"
                  class={`ins-range ${controller.state.ui.sort === mode ? "ins-range-active" : ""}`}
                  aria-pressed={controller.state.ui.sort === mode}
                  onClick={() => controller.state.set("sort", mode)}
                >
                  {language.t(`insights.sort.${mode}`)}
                </button>
              )}
            </For>
          </div>
        </div>
        <Show when={total() > 0} fallback={<EmptyState text={language.t("insights.sessions.empty")} />}>
          <Show
            when={groupBy() !== "none"}
            fallback={
              <div class={listClass()}>
                <For each={shown()}>
                  {(s, index) => <SessionCard session={s} display={display()} index={index()} />}
                </For>
              </div>
            }
          >
            <div class="ins-session-groups">
              <For each={displayGroups()}>
                {(group) => (
                  <section class="ins-session-group">
                    <h3 class="ins-session-group-title">
                      <span>{sessionGroupLabel(group.key, groupBy())}</span>
                      <span class="ins-count">{group.sessions.length}</span>
                    </h3>
                    <div class={listClass()}>
                      <For each={group.sessions}>
                        {(s, index) => <SessionCard session={s} display={display()} index={index()} />}
                      </For>
                    </div>
                  </section>
                )}
              </For>
            </div>
          </Show>
        </Show>
        <Show when={hasMore()}>
          <div class="ins-sessions-more">
            <span class="ins-sessions-progress">
              {`${Math.min(limit(), total())} / ${total()}`}
            </span>
            <button
              type="button"
              class="ins-load-more"
              onClick={() => setLimit((value) => value + SESSION_PAGE_STEP)}
            >
              {language.t("common.loadMore")}
            </button>
          </div>
        </Show>
      </section>
    )
  }

  const renderCard = (card: BoardCard): JSX.Element => {
    const statLayout = card.style === "inline" ? ("inline" as const) : ("stacked" as const)

    switch (card.id) {
      case "kpi-sessions":
        return (
          <Stat
            layout={statLayout}
            label={language.t("insights.kpi.sessions")}
            value={view.top().length.toLocaleString(language.intl())}
            sub={sessionsSub(controller)}
            icon={<IconSessions size={15} />}
          />
        )
      case "kpi-tokens":
        return (
          <Stat
            layout={statLayout}
            label={language.t("insights.kpi.tokens")}
            value={compact(view.tokensTotal())}
            sub={language.t("insights.kpi.tokens.sub", {
              prompts: language.plural("insights.kpi.prompts", promptsCount(), { value: compact(promptsCount()) }),
              steps: language.plural("insights.kpi.steps", stepsCount(), { value: compact(stepsCount()) }),
            })}
            icon={<IconTokens size={15} />}
          />
        )
      case "kpi-cost":
        return (
          <Stat
            layout={statLayout}
            label={language.t("insights.kpi.cost")}
            value={money(view.costSummary().total)}
            sub={costSub(controller)}
            icon={<IconCost size={15} />}
          />
        )
      case "kpi-interrupted": {
        const interrupted = view.interrupted()
        return (
          <Stat
            layout={statLayout}
            label={language.t("insights.kpi.interrupted")}
            value={String(interrupted)}
            sub={view.failedSessions() > 0 ? language.plural("insights.kpi.failed", view.failedSessions()) : undefined}
            icon={<IconInterrupted size={15} />}
            tone={interrupted > 0 || view.failedSessions() > 0 ? "danger" : "neutral"}
          />
        )
      }
      case "kpi-tools": {
        const failed = view.totals()?.failed ?? 0
        return (
          <Stat
            layout={statLayout}
            label={language.t("insights.kpi.tools")}
            value={compact(view.totals()?.calls ?? 0)}
            sub={failed > 0 ? language.plural("insights.kpi.tools.failed", failed) : undefined}
            icon={<IconTools size={15} />}
            tone={failed > 0 ? "warning" : "neutral"}
          />
        )
      }
      case "kpi-active":
        return (
          <Stat
            layout={statLayout}
            label={language.t("insights.kpi.active")}
            value={String(view.active().activeDays)}
            sub={view.active().streak > 0 ? language.plural("insights.kpi.active.streak", view.active().streak) : undefined}
            icon={<IconActive size={15} />}
          />
        )
      case "daily-usage": {
        const days = view.days()
        const metric = card.params.metric
        const hasData = days.some((day) => day.tokens > 0 || day.cost > 0)
        const title = language.t("insights.section.daily")
        const note = language.t("insights.section.daily.note")
        const wrap = (children: JSX.Element) => (
          <Section fill title={title} note={note}>
            {children}
          </Section>
        )

        if (!hasData) return wrap(<EmptyState text={emptyText()} />)

        if (card.style === "rows") {
          const numeric = (day: (typeof days)[number]) => (metric === "cost" ? day.cost : day.tokens)
          const max = Math.max(1, ...days.map(numeric))

          return wrap(
            <RankingList
              items={days}
              label={(day) => dayShort(day.key)}
              ratio={(day) => numeric(day) / max}
              value={(day) => (metric === "cost" ? money(day.cost) : compact(day.tokens))}
              empty={emptyText()}
              tones
            />,
          )
        }

        if (card.style === "table") {
          const columns: TableColumn<DayBucket>[] = [
            {
              key: "date",
              header: language.t("insights.config.column.date"),
              cell: (day) => dayShort(day.key),
            },
          ]

          if (metric === "both" || metric === "tokens") {
            columns.push({
              key: "tokens",
              header: language.t("insights.config.column.tokens"),
              align: "end",
              cell: (day) => compact(day.tokens),
            })
          }
          if (metric === "both" || metric === "cost") {
            columns.push({
              key: "cost",
              header: language.t("insights.config.column.cost"),
              align: "end",
              cell: (day) => money(day.cost),
            })
          }

          return wrap(<DataTable rows={days} columns={columns} empty={emptyText()} />)
        }

        const series: BarChartSeries[] =
          metric === "tokens"
            ? [{ ...BAR_SERIES[0]!, label: language.t("insights.config.metric.tokens") }]
            : metric === "cost"
              ? [{ ...BAR_SERIES[1]!, label: language.t("insights.config.metric.cost") }]
              : [
                  { ...BAR_SERIES[0]!, label: language.t("insights.config.metric.tokens") },
                  { ...BAR_SERIES[1]!, label: language.t("insights.config.metric.cost") },
                ]

        return wrap(
          <BarChart
            data={dayData()}
            series={series}
            ariaLabel={title}
            emptyText={emptyText()}
            formatValue={(value, key) => (key === "cost" ? (value <= 0 ? "$0" : money(value)) : compact(value))}
          />,
        )
      }
      case "activity-heatmap": {
        const activity = view.heat()
        const hasData = activity.some((entry) => entry.steps > 0)
        const title = language.t("insights.section.heatmap")
        const wrap = (children: JSX.Element) => (
          <Section fill title={title}>
            {children}
          </Section>
        )

        if (!hasData) return wrap(<EmptyState text={emptyText()} />)

        if (card.style === "bars") {
          const recent = activity.slice(-(card.params.weeks ?? 16) * 7)

          return wrap(
            <BarChart
              data={recent.map((entry) => ({
                key: entry.date,
                label: dayShort(entry.date),
                values: { steps: entry.steps },
                title: `${entry.date} · ${entry.steps}`,
                display: compact(entry.steps),
              }))}
              series={[{ key: "steps", label: title }]}
              ariaLabel={title}
              emptyText={emptyText()}
              formatValue={(value) => compact(value)}
            />,
          )
        }

        const totalSteps = activity.reduce((acc, entry) => acc + entry.steps, 0)
        const active = view.active()

        return wrap(
          <div class="ins-heat-wrap">
            <div class="ins-heat-summary">
              <Show when={totalSteps > 0}>
                <span class="ins-heat-pill">
                  {language.plural("insights.kpi.steps", totalSteps, { value: compact(totalSteps) })}
                </span>
              </Show>
              <Show when={active.streak > 0}>
                <span class="ins-heat-pill ins-heat-pill-accent">
                  {language.plural("insights.kpi.active.streak", active.streak)}
                </span>
              </Show>
            </div>
            <Heatmap
              activity={activity}
              weeks={card.params.weeks ?? 16}
              locale={language.intl()}
              less={language.t("insights.heat.less")}
              more={language.t("insights.heat.more")}
              ariaLabel={title}
            />
          </div>,
        )
      }
      case "token-composition": {
        const composition = view.tokenComposition()
        const params = card.params
        const showRows = card.style === "rows" || (card.style === "auto" && composition.mode === "meter")
        const billingSlices = donutSlices()
        const title = language.t(
          composition.mode === "meter" ? "insights.section.meter" : "insights.section.tokens",
        )
        const note =
          composition.mode === "meter"
            ? language.t("insights.meter.note", {
                date: dayKey(composition.firstAt ?? composition.generatedAt),
              })
            : undefined
        const wrap = (children: JSX.Element) => (
          <Section fill title={title} note={note}>
            {children}
          </Section>
        )

        const meterSegments: CompositionSegment[] =
          composition.mode === "meter"
            ? composition.allPurposes.map((purpose) => ({
                key: purpose.key,
                label: meterLabel(purpose.key, language.t),
                value: purpose.tokens,
                color: METER_COLORS[purpose.key] ?? FALLBACK_COLOR,
              }))
            : billingSlices.map((slice, index) => ({
                key: `${slice.label}-${index}`,
                label: slice.label,
                value: slice.value,
                color: slice.color ?? FALLBACK_COLOR,
              }))
        const compositionTotal = composition.mode === "meter" ? composition.purposesTotal : composition.total

        if (showRows) {
          const items =
            composition.mode === "meter"
              ? composition.purposes.map((purpose) => ({
                  key: purpose.key,
                  label: meterLabel(purpose.key, language.t),
                  value: purpose.tokens,
                  color: METER_COLORS[purpose.key] ?? FALLBACK_COLOR,
                  ratio: purpose.tokens / composition.maxPurposeTokens,
                  flag:
                    composition.purposesTotal > 0 && purpose.tokens > 0
                      ? `${Math.round((purpose.tokens / composition.purposesTotal) * 100)}%`
                      : undefined,
                }))
              : billingSlices
                  .filter((slice) => slice.value > 0)
                  .slice(0, params.topN)
                  .map((slice) => ({
                    key: slice.label,
                    label: slice.label,
                    value: slice.value,
                    color: slice.color ?? FALLBACK_COLOR,
                    ratio: slice.value / Math.max(1, ...billingSlices.map((item) => item.value)),
                    flag:
                      composition.total > 0 && slice.value > 0
                        ? `${Math.round((slice.value / composition.total) * 100)}%`
                        : undefined,
                  }))

          if (!items.some((item) => item.value > 0)) return wrap(<EmptyState text={emptyText()} />)

          return wrap(
            <div class="ins-comp">
              <CompositionBar segments={meterSegments} total={compositionTotal} ariaLabel={title} />
              <RankingList
                items={items}
                label={(item) => item.label}
                ratio={(item) => item.ratio}
                value={(item) => compact(item.value)}
                flag={(item) => item.flag}
                tone={(item) => item.color}
                empty={emptyText()}
              />
            </div>,
          )
        }

        const slices: DonutSlice[] =
          composition.mode === "meter"
            ? composition.allPurposes.map((purpose) => ({
                label: meterLabel(purpose.key, language.t),
                value: purpose.tokens,
                color: METER_COLORS[purpose.key] ?? FALLBACK_COLOR,
              }))
            : billingSlices

        if (!slices.some((slice) => slice.value > 0)) return wrap(<EmptyState text={emptyText()} />)

        const total = composition.mode === "meter" ? composition.purposesTotal : composition.total

        return wrap(
          <DonutChart
            slices={slices}
            center={<span>{compact(total)}</span>}
            formatValue={compact}
            ariaLabel={title}
          />,
        )
      }
      case "tool-ranking": {
        const rows = view.tools()
        const title = language.t("insights.section.tools")
        const flag = (tool: ToolRow) =>
          tool.failed > 0 && tool.calls > 0
            ? language.t("insights.tools.rate", { rate: String(Math.round((tool.failed / tool.calls) * 100)) })
            : undefined
        const metric = card.params.metric
        const numeric = (tool: ToolRow) =>
          metric === "calls" ? tool.calls : metric === "failed" ? tool.failed : tool.calls > 0 ? tool.failed / tool.calls : 0
        const display = (tool: ToolRow) =>
          metric === "failureRate" ? `${Math.round(numeric(tool) * 100)}%` : compact(numeric(tool))
        const rowValue = (tool: ToolRow) =>
          metric === "calls" ? `×${compact(tool.calls)}` : display(tool)
        const rowRatio = (tool: ToolRow) => numeric(tool) / maxOf(rows, numeric)
        const flagTone = (tool: ToolRow): RankingFlagTone | undefined =>
          tool.failed > 0 ? "warning" : undefined

        return (
          <Section title={title} fill={card.style === "bars"}>
            {card.style === "table" ? (
              <RankingTable
                rows={rows}
                name={(tool) => tool.name}
                value={(tool) => `×${compact(tool.calls)}`}
                detail={flag}
              />
            ) : card.style === "bars" ? (
              <RankingBars
                items={rows}
                label={(tool) => tool.name}
                numeric={numeric}
                display={display}
                ariaLabel={title}
              />
            ) : (
              <RankingList
                items={rows}
                label={(tool) => tool.name}
                ratio={rowRatio}
                value={rowValue}
                flag={flag}
                flagTone={flagTone}
                empty={emptyText()}
                tones
              />
            )}
          </Section>
        )
      }
      case "project-ranking": {
        const rows = view.projects()
        const title = language.t("insights.section.projects")
        const metric = card.params.metric
        const numeric = (project: ProjectRow) =>
          metric === "sessions" ? project.sessions : metric === "cost" ? project.cost : project.tokens
        const display = (project: ProjectRow) =>
          metric === "sessions" ? String(project.sessions) : metric === "cost" ? money(project.cost) : compact(project.tokens)
        const rowRatio = (project: ProjectRow) => numeric(project) / maxOf(rows, numeric)
        const flag = (project: ProjectRow) => language.plural("insights.project.sessions", project.sessions)

        return (
          <Section title={title} fill={card.style === "bars"}>
            {card.style === "table" ? (
              <RankingTable
                rows={rows}
                name={(project) => project.name}
                value={(project) =>
                  metric === "sessions"
                    ? String(project.sessions)
                    : metric === "cost"
                      ? money(project.cost)
                      : compact(project.tokens)
                }
                detail={flag}
              />
            ) : card.style === "bars" ? (
              <RankingBars
                items={rows}
                label={(project) => project.name}
                numeric={numeric}
                display={display}
                ariaLabel={title}
              />
            ) : (
              <RankingList
                items={rows}
                label={(project) => project.name}
                ratio={rowRatio}
                value={display}
                flag={flag}
                empty={emptyText()}
                tones
                toneOffset={1}
              />
            )}
          </Section>
        )
      }
      case "model-ranking": {
        const rows = view.models()
        const title = language.t("insights.section.models")
        const metric = card.params.metric
        const numeric = (model: ModelRow) => (metric === "cost" ? model.cost : model.steps)
        const display = (model: ModelRow) => (metric === "cost" ? money(model.cost) : compact(model.steps))
        const flag = (model: ModelRow) =>
          model.costKind === "reference"
            ? language.t("insights.cost.reference", { amount: money(model.cost) })
            : model.cost > 0
              ? money(model.cost)
              : undefined
        const value = (model: ModelRow) =>
          metric === "cost" ? (model.cost > 0 ? money(model.cost) : "—") : compact(model.steps)

        return (
          <Section title={title} fill={card.style === "bars"}>
            {card.style === "table" ? (
              <RankingTable
                rows={rows}
                name={(model) => model.label}
                value={value}
                detail={flag}
              />
            ) : card.style === "bars" ? (
              <RankingBars
                items={rows}
                label={(model) => model.label}
                numeric={numeric}
                display={display}
                ariaLabel={title}
              />
            ) : (
              <RankingList
                items={rows}
                label={(model) => model.label}
                ratio={(model) => numeric(model) / maxOf(rows, numeric)}
                value={value}
                flag={flag}
                empty={emptyText()}
                tones
                toneOffset={2}
              />
            )}
          </Section>
        )
      }
      case "skill-ranking": {
        const rows = view.skillRanking()
        const title = language.t("insights.section.skills")
        const metric = card.params.metric
        const numeric = (skill: SkillTrailRow) =>
          metric === "errors" ? skill.errors : metric === "failureRate" ? (skill.total > 0 ? skill.errors / skill.total : 0) : skill.total
        const display = (skill: SkillTrailRow) =>
          metric === "failureRate" ? `${Math.round(numeric(skill) * 100)}%` : compact(numeric(skill))
        const rowValue = (skill: SkillTrailRow) =>
          metric === "loads" ? `×${compact(skill.total)}` : display(skill)
        const flag = (skill: SkillTrailRow) =>
          skill.errors > 0 ? language.plural("insights.tools.failed", skill.errors) : undefined
        const flagTone = (skill: SkillTrailRow): RankingFlagTone | undefined =>
          skill.errors > 0 ? "warning" : undefined

        return (
          <Section title={title} note={skillsNote(controller)} fill={card.style === "bars"}>
            <Show when={view.trail()} fallback={<SkillTotals language={language} view={view} />}>
              <Show when={rows.length > 0} fallback={<EmptyState text={language.t("insights.skills.empty")} />}>
                {card.style === "table" ? (
                  <RankingTable
                    rows={rows}
                    name={(skill) => skill.name || skill.skillID}
                    value={(skill) => `×${compact(skill.total)}`}
                    detail={flag}
                    onRowActivate={(skill) =>
                      controller.setSkillFilter(view.activeSkill()?.skillID === skill.skillID ? undefined : skill.skillID)
                    }
                    rowActive={(skill) => view.activeSkill()?.skillID === skill.skillID}
                  />
                ) : card.style === "bars" ? (
                  <RankingBars
                    items={rows}
                    label={(skill) => skill.name || skill.skillID}
                    numeric={numeric}
                    display={display}
                    ariaLabel={title}
                  />
                ) : (
                  <RankingList
                    items={rows}
                    label={(skill) => skill.name || skill.skillID}
                    ratio={(skill) => numeric(skill) / maxOf(rows, numeric)}
                    value={rowValue}
                    flag={flag}
                    flagTone={flagTone}
                    empty={emptyText()}
                    onSelect={(skill) =>
                      controller.setSkillFilter(view.activeSkill()?.skillID === skill.skillID ? undefined : skill.skillID)
                    }
                    active={(skill) => view.activeSkill()?.skillID === skill.skillID}
                    tones
                    toneOffset={3}
                  />
                )}
              </Show>
              <SkillTotals language={language} view={view} />
            </Show>
          </Section>
        )
      }
      case "issue-sessions":
        return (
          <Section title={language.t("insights.section.issues")}>
            <DataTable
              rows={view.issues()}
              columns={issueColumns()}
              onRowActivate={(s) => controller.openSession(s.id)}
              rowTitle={(s) => s.title ?? s.id}
              rowLabel={(s) => issueLabel(s)}
              empty={emptyText()}
              showHeader={card.style === "table"}
              class="ins-issues-table"
            />
          </Section>
        )
      case "slow-tools": {
        const rows = view.slowTools()
        const title = language.t("insights.section.slow")
        const note = language.t("insights.section.slow.note")
        const flag = (tool: ToolRow) =>
          tool.failed > 0 ? language.plural("insights.tools.failed", tool.failed) : undefined
        const flagTone = (tool: ToolRow): RankingFlagTone | undefined =>
          tool.failed > 0 ? "warning" : undefined

        return (
          <Section title={title} note={note}>
            {card.style === "table" ? (
              <RankingTable
                rows={rows}
                name={(tool) => tool.name}
                value={(tool) => duration(tool.durationP50 ?? 0)}
                detail={flag}
              />
            ) : (
              <RankingList
                items={rows}
                label={(tool) => tool.name}
                ratio={(tool) => (tool.durationP50 ?? 0) / maxOf(rows, (x) => x.durationP50 ?? 0)}
                value={(tool) => duration(tool.durationP50 ?? 0)}
                flag={flag}
                flagTone={flagTone}
                empty={emptyText()}
                tones
                toneOffset={4}
              />
            )}
          </Section>
        )
      }
      case "unused-skills": {
        const rows = view.unusedSkills()
        const title = language.t("insights.section.unused")
        const empty = language.t("insights.unused.empty")
        const hasList = view.trail() !== undefined && view.trail()!.availableCount > 0

        if (card.style === "chips") {
          return (
            <Section title={title}>
              <Show when={hasList && rows.length > 0} fallback={<EmptyState text={empty} />}>
                <div class="ins-unused">
                  <For each={rows}>
                    {(skill) => (
                      <span class="ins-chip ins-chip-skill" title={skill.id}>
                        <span class="ins-chip-dot" aria-hidden="true" />
                        {skill.name || skill.id}
                      </span>
                    )}
                  </For>
                </div>
              </Show>
            </Section>
          )
        }

        const columns: TableColumn<(typeof rows)[number]>[] = [
          {
            key: "skill",
            header: language.t("insights.config.column.skill"),
            cell: (skill) => skill.name || skill.id,
          },
        ]

        if (card.style === "table") {
          columns.push({
            key: "id",
            header: language.t("insights.config.column.id"),
            align: "end",
            cell: (skill) => skill.id,
          })
        }

        return (
          <Section title={title}>
            <DataTable rows={hasList ? rows : []} columns={columns} showHeader={card.style === "table"} empty={empty} />
          </Section>
        )
      }
      case "session-list":
        return <SessionSection card={card} />
    }
  }

  return renderCard
}

/** 会话卡迷你环的切片：按用途构成画（「词元去向」同一色系），非零、按 tokens 降序，
 *  标签走 insights.meter.* 本地化文案（环的悬停明细直接展示）。
 *  没有用途明细的会话不渲染环（缺数据 ≠ 零值），渲染条件在调用处的 Show 上。 */
function sessionSlices(
  purposes: TokenMeterPurpose[] | undefined,
  language: InsightsController["language"],
): DonutSlice[] {
  return (purposes ?? [])
    .filter((p) => p.tokens > 0)
    .sort((a, b) => b.tokens - a.tokens)
    .map((p) => ({ label: meterLabel(p.key, language.t), value: p.tokens, color: METER_COLORS[p.key] ?? FALLBACK_COLOR }))
}

/** 迷你环的无障碍名称：用途构成摘要（top 3 桶各带百分比），标签复用 insights.meter.*。 */
function sessionRingTitle(
  purposes: readonly TokenMeterPurpose[],
  language: InsightsController["language"],
): string {
  const total = purposes.reduce((acc, p) => acc + p.tokens, 0)

  if (total <= 0) return ""

  return [...purposes]
    .sort((a, b) => b.tokens - a.tokens)
    .slice(0, 3)
    .map((p) => `${meterLabel(p.key, language.t)} ${Math.round((p.tokens / total) * 100)}%`)
    .join(" · ")
}

function sessionsSub(controller: InsightsController): string | undefined {
  const parts: string[] = []
  const children = controller.view.children()
  const archived = controller.view.archived()

  if (children > 0) parts.push(controller.language.plural("insights.kpi.subagents", children))
  if (archived > 0) parts.push(controller.language.plural("insights.kpi.archived", archived))

  return parts.length > 0 ? parts.join(" · ") : undefined
}

function costSub(controller: InsightsController): string | undefined {
  const summary = controller.view.costSummary()

  if (summary.reference <= 0) return undefined

  if (summary.actual > 0) {
    return controller.language.t("insights.kpi.cost.breakdown", {
      actual: money(summary.actual),
      reference: money(summary.reference),
    })
  }

  return controller.language.t("insights.kpi.cost.referenceOnly")
}

/** 技能卡的说明行：插件起点落在所选范围内（数据只覆盖范围的后段）时标统计起点，
 *  范围完全被插件覆盖（或选了全部时间）时不标；没有插件数据就还是统计口径的说明。 */
function skillsNote(controller: InsightsController): string | undefined {
  const t = controller.view.trail()
  const language = controller.language

  if (!t) return language.t("insights.skills.note")

  const start = t.since
  const from = controller.view.from()

  return t.skills.length > 0 && start !== undefined && (from === undefined || start > from)
    ? language.t("insights.skills.since", { date: dayKey(start) })
    : undefined
}

/** 统计口径的技能调用总数（官方统计接口的 skill 行），以芯片行与插件排行并列显示：
 *  插件只记它装载之后的调用，两边对不上是预期。 */
function SkillTotals(props: {
  language: InsightsController["language"]
  view: InsightsController["view"]
}) {
  return (
    <Show when={props.view.skill()}>
      {(s) => (
        <div class="ins-skill-facts">
          <span class="ins-chip">×{compact(s().calls)} · {props.language.t("insights.skills.calls")}</span>
          <span class="ins-chip">{props.language.t("insights.skills.succeeded", { count: String(s().succeeded ?? 0) })}</span>
          <Show when={(s().failed ?? 0) > 0}>
            <span class="ins-chip ins-chip-failed">{props.language.plural("insights.skills.failed", s().failed ?? 0)}</span>
          </Show>
          <Show when={s().durationP50 !== undefined}>
            <span class="ins-chip">{props.language.t("insights.skills.p50", { ms: String(Math.round(s().durationP50 ?? 0)) })}</span>
          </Show>
        </div>
      )}
    </Show>
  )
}

function maxOf<T>(items: readonly T[], value: (item: T) => number): number {
  return Math.max(1, ...items.map(value))
}

function Section(props: { title: string; note?: string; fill?: boolean; children: JSX.Element }) {
  const extra = [props.fill ? "ins-card-fill" : ""].filter(Boolean).join(" ")

  return (
    <section class={`ins-card ${extra}`.trimEnd()}>
      <div class="ins-card-head">
        <h2 class="ins-card-title">{props.title}</h2>
        <Show when={props.note}>
          <span class="ins-card-note" title={props.note}>
            {props.note}
          </span>
        </Show>
      </div>
      {props.children}
    </section>
  )
}
