import { CollapsedSidebarToggleSpace } from "@/shell/sidebar-toggle"
import { Loader } from "@opt-harness/ui/loader"
import { For, Show, type JSX } from "solid-js"
import { DayBars, Donut, Heatmap, MiniDonut } from "./charts"
import type { Slice } from "./charts"
import { createInsightsController } from "./controller"
import { compact, dayKey, duration, money, stamp } from "./format"
import type { TokenMeterPurpose, TokenSlice } from "./data"
import "./insights.css"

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

// 排行行的彩点色轮：语义状态色（深浅色各自有对应档位，自动跟随）。
// 同一行内点与横条同色；四张排行卡各错开一个起始色，最大的几条不同色。
const ROW_TONES: readonly string[] = [
  "var(--v2-state-fg-info)",
  "var(--v2-state-fg-success)",
  "var(--v2-state-fg-warning)",
  "var(--v2-agent-writer-solid)",
  "var(--v2-agent-plan-solid)",
]

export function InsightsScreen() {
  const controller = createInsightsController()
  const language = controller.language
  const view = controller.view

  const donutSlices = (): Slice[] => view.slices().map((s) => ({ label: language.t(`insights.token.${s.key}`), value: s.value, color: TOKEN_COLORS[s.key] }))

  return (
    <div
      data-slot="insights-panel"
      class="insights-screen mx-[var(--shell-inline-inset,8px)] mb-[var(--shell-bottom-inset,8px)] mt-[var(--shell-top-inset,8px)] flex min-h-0 flex-1 flex-col self-stretch overflow-hidden rounded-[10px] bg-v2-background-bg-base shadow-[var(--v2-elevation-raised)]"
    >
      <header class="insights-header">
        <CollapsedSidebarToggleSpace />
        <h1 class="text-[13px] leading-4 [font-weight:530] tracking-[-0.04px] text-v2-text-text-base">
          {language.t("insights.title")}
        </h1>
        <div class="ins-spacer" />
        <Show when={controller.servers.options().length > 1}>
          <select
            class="ins-server"
            value={controller.servers.key()}
            onChange={(e) => controller.servers.set(e.currentTarget.value)}
            aria-label={language.t("insights.server")}
          >
            <For each={controller.servers.options()}>{(s) => <option value={s.key}>{s.label}</option>}</For>
          </select>
        </Show>
        <div class="ins-ranges" role="group">
          <For each={controller.prefs.ranges}>
            {(r) => (
              <button
                type="button"
                class={`ins-range ${controller.prefs.range() === r ? "ins-range-active" : ""}`}
                onClick={() => controller.prefs.setRange(r)}
              >
                {language.t(`insights.range.${r}`)}
              </button>
            )}
          </For>
        </div>
      </header>

      <Show when={controller.stats.loading()}>
        <div class="ins-loading" role="status">
          <Loader />
        </div>
      </Show>

      <Show when={controller.stats.failed()}>
        <div class="ins-error">
          <span>{language.t("insights.state.error")}</span>
          <button type="button" class="ins-retry" onClick={() => controller.stats.retry()}>
            {language.t("insights.state.retry")}
          </button>
        </div>
      </Show>

      <div class="ins-kpis">
        <Kpi
          label={language.t("insights.kpi.sessions")}
          value={view.top().length.toLocaleString(language.locale())}
          sub={sessionsSub(controller)}
        />
        <Kpi
          label={language.t("insights.kpi.tokens")}
          value={compact(view.tokensTotal())}
          sub={language.t("insights.kpi.tokens.sub", {
            prompts: compact(controller.stats.data()?.prompts ?? 0),
            steps: compact(controller.stats.data()?.steps ?? 0),
          })}
        />
        <Kpi label={language.t("insights.kpi.cost")} value={money(controller.stats.data()?.cost ?? 0)} />
        <Kpi
          label={language.t("insights.kpi.interrupted")}
          value={String(view.interrupted())}
          sub={view.failedSessions() > 0 ? language.plural("insights.kpi.failed", view.failedSessions()) : undefined}
        />
        <Kpi
          label={language.t("insights.kpi.tools")}
          value={compact(view.totals()?.calls ?? 0)}
          sub={(view.totals()?.failed ?? 0) > 0 ? language.plural("insights.kpi.tools.failed", view.totals()?.failed ?? 0) : undefined}
        />
        <Kpi
          label={language.t("insights.kpi.active")}
          value={String(controller.stats.data()?.activeDays ?? 0)}
          sub={(controller.stats.data()?.streak ?? 0) > 0 ? language.plural("insights.kpi.active.streak", controller.stats.data()?.streak ?? 0) : undefined}
        />
      </div>

      <div class="ins-body" data-scrollable>
        <div class="ins-grid">
          <Section span2 fill title={language.t("insights.section.daily")} note={language.t("insights.section.daily.note")}>
            <DayBars days={view.days()} />
          </Section>
          <Section fill title={language.t("insights.section.heatmap")}>
            <Heatmap
              activity={view.heat()}
              locale={language.locale()}
              less={language.t("insights.heat.less")}
              more={language.t("insights.heat.more")}
            />
          </Section>
          <Show
            when={view.meter()}
            fallback={
              <Section fill title={language.t("insights.section.tokens")}>
                <Donut slices={donutSlices()}>
                  <span class="ins-donut-total">{compact(view.tokensTotal())}</span>
                </Donut>
              </Section>
            }
          >
            {(m) => (
              <Section fill title={language.t("insights.section.meter")} note={language.t("insights.meter.note", { date: dayKey(m().firstAt ?? m().generatedAt) })}>
                <Rows
                  each={m().purposes.slice(0, 10)}
                  label={(p) => language.t(`insights.meter.${p.key}`)}
                  bar={(p) => p.tokens / maxOf(m().purposes, (x) => x.tokens)}
                  value={(p) => compact(p.tokens)}
                  flag={(p) => {
                    // 占比的分母是全部用途之和（思考合并了回放摊分与生成真值，逐项相加才不重不漏）
                    const total = m().purposes.reduce((acc, x) => acc + x.tokens, 0)

                    return total > 0 && p.tokens > 0 ? `${Math.round((p.tokens / total) * 100)}%` : undefined
                  }}
                  empty={language.t("insights.state.empty")}
                  tone={(p) => METER_COLORS[p.key]}
                />
              </Section>
            )}
          </Show>
          <Section title={language.t("insights.section.tools")}>
            <Rows
              each={view.tools().slice(0, 10)}
              label={(t) => t.name}
              bar={(t) => t.calls / maxOf(view.tools(), (x) => x.calls)}
              value={(t) => `×${compact(t.calls)}`}
              flag={(t) =>
                t.failed > 0 && t.calls > 0
                  ? language.t("insights.tools.rate", { rate: String(Math.round((t.failed / t.calls) * 100)) })
                  : undefined
              }
              empty={language.t("insights.state.empty")}
              tones
            />
          </Section>
          <Section title={language.t("insights.section.projects")}>
            <Rows
              each={view.projects().slice(0, 10)}
              label={(p) => p.name}
              bar={(p) => p.tokens / maxOf(view.projects(), (x) => x.tokens)}
              value={(p) => compact(p.tokens)}
              flag={(p) => language.t("insights.project.sessions", { count: String(p.sessions) })}
              empty={language.t("insights.state.empty")}
              tones
              toneOffset={1}
            />
          </Section>
          <Section title={language.t("insights.section.models")}>
            <Rows
              each={view.models().slice(0, 10)}
              label={(m) => m.label}
              bar={(m) => m.steps / maxOf(view.models(), (x) => x.steps)}
              value={(m) => compact(m.steps)}
              flag={(m) => (m.cost > 0 ? money(m.cost) : undefined)}
              empty={language.t("insights.state.empty")}
              tones
              toneOffset={2}
            />
          </Section>
          <Section title={language.t("insights.section.skills")} note={skillsNote(controller)}>
            <Show when={view.trail()} fallback={<SkillTotals language={language} view={view} />}>
              {(t) => (
                <div class="ins-skill-block">
                  <Show when={t().skills.length > 0} fallback={<div class="ins-empty">{language.t("insights.skills.empty")}</div>}>
                    <Rows
                      each={t().skills.slice(0, 10)}
                      label={(s) => s.name || s.skillID}
                      bar={(s) => s.total / maxOf(t().skills, (x) => x.total)}
                      value={(s) => `×${compact(s.total)}`}
                      flag={(s) => (s.errors > 0 ? language.plural("insights.tools.failed", s.errors) : undefined)}
                      empty={language.t("insights.state.empty")}
                      onSelect={(s) => controller.setSkillFilter(view.activeSkill()?.skillID === s.skillID ? undefined : s.skillID)}
                      active={(s) => view.activeSkill()?.skillID === s.skillID}
                      tones
                      toneOffset={3}
                    />
                  </Show>
                  <SkillTotals language={language} view={view} />
                </div>
              )}
            </Show>
          </Section>
          <Section span2 title={language.t("insights.section.issues")}>
            <Show when={view.issues().length > 0} fallback={<div class="ins-empty">{language.t("insights.state.empty")}</div>}>
              <div class="ins-issue-rows">
                <For each={view.issues()}>
                  {(s) => (
                    <button type="button" class="ins-issue" onClick={() => controller.openSession(s.id)} title={s.title ?? s.id}>
                      <span class="ins-row-text">{s.title || s.id}</span>
                      <span class={`ins-chip ins-chip-${s.outcome}`}>{language.t(`insights.outcome.${s.outcome}`)}</span>
                      <span class="ins-s-time">{stamp(s.time.updated)}</span>
                    </button>
                  )}
                </For>
              </div>
            </Show>
          </Section>
          <Section title={language.t("insights.section.slow")} note={language.t("insights.section.slow.note")}>
            <Rows
              each={view.slowTools()}
              label={(t) => t.name}
              bar={(t) => (t.durationP50 ?? 0) / maxOf(view.slowTools(), (x) => x.durationP50 ?? 0)}
              value={(t) => duration(t.durationP50 ?? 0)}
              flag={(t) => (t.failed > 0 ? language.plural("insights.tools.failed", t.failed) : undefined)}
              empty={language.t("insights.state.empty")}
              tones
              toneOffset={4}
            />
          </Section>
          <Show when={view.trail() !== undefined && view.trail()!.availableCount > 0}>
            <Section title={language.t("insights.section.unused")}>
              <Show
                when={view.unusedSkills().length > 0}
                fallback={<div class="ins-empty">{language.t("insights.unused.empty")}</div>}
              >
                <div class="ins-unused">
                  <For each={view.unusedSkills()}>
                    {(s) => <span class="ins-chip" title={s.id}>{s.name || s.id}</span>}
                  </For>
                </div>
              </Show>
            </Section>
          </Show>
        </div>

        <section class="ins-card ins-sessions">
          <div class="ins-toolbar">
            <h2 class="ins-card-title">{language.t("insights.section.sessions")}</h2>
            <span class="ins-count">{String(view.cards().length)}</span>
            <Show when={view.hasTokenMeter() === false}>
              <span class="ins-chip" title={language.t("insights.sessions.no-meter.tip")}>
                {language.t("insights.sessions.no-meter")}
              </span>
            </Show>
            <div class="ins-spacer" />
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
            <Show when={view.activeSkill()}>
              {(s) => (
                <span class="ins-chip">
                  {s().name || s().skillID}
                  <button
                    type="button"
                    class="ins-chip-clear"
                    onClick={() => controller.setSkillFilter(undefined)}
                    aria-label={language.t("insights.skills.filter.clear")}
                  >
                    ✕
                  </button>
                </span>
              )}
            </Show>
            <div class="ins-ranges" role="group">
              <For each={["recent", "tokens", "cost"] as const}>
                {(m) => (
                  <button
                    type="button"
                    class={`ins-range ${controller.state.ui.sort === m ? "ins-range-active" : ""}`}
                    onClick={() => controller.state.set("sort", m)}
                  >
                    {language.t(`insights.sort.${m}`)}
                  </button>
                )}
              </For>
            </div>
          </div>
          <Show when={view.cards().length > 0} fallback={<div class="ins-empty">{language.t("insights.sessions.empty")}</div>}>
            <div class="ins-cards">
              <For each={view.cards()}>
                {(s) => (
                  <button type="button" class="ins-session" onClick={() => controller.openSession(s.id)} title={s.title ?? s.id}>
                    <Show when={view.meterBySession()?.get(s.id)}>
                      {(purposes) => (
                        <MiniDonut
                          slices={sessionSlices(purposes())}
                          title={sessionRingTitle(purposes(), language)}
                        />
                      )}
                    </Show>
                    <span class="ins-session-body">
                      <span class="ins-s-title">{s.title || s.id}</span>
                      <span class="ins-s-meta">
                        <Show when={s.time.archived !== undefined}>
                          <span class="ins-chip">{language.t("insights.sessions.archived")}</span>
                        </Show>
                        <span class="ins-chip">{view.projectOf(s.projectID)}</span>
                        <span class="ins-s-time">{stamp(s.time.updated)}</span>
                      </span>
                      <span class="ins-s-stats">
                        <span title={language.t("insights.kpi.tokens")}>{compact(view.totalTokensOf(s.tokens))}</span>
                        <span title={language.t("insights.kpi.cost")}>{money(s.cost ?? 0)}</span>
                        <Show when={s.outcome === "failed" || s.outcome === "interrupted"}>
                          <span class={`ins-chip ins-chip-${s.outcome}`}>{language.t(`insights.outcome.${s.outcome}`)}</span>
                        </Show>
                      </span>
                    </span>
                  </button>
                )}
              </For>
            </div>
          </Show>
        </section>
      </div>
    </div>
  )
}

/** 会话卡迷你环的切片：按用途构成画（「词元去向」同一色系），非零、按 tokens 降序。
 *  没有用途明细的会话不渲染环（缺数据 ≠ 零值），渲染条件在调用处的 Show 上。 */
function sessionSlices(purposes: TokenMeterPurpose[] | undefined): Slice[] {
  return (purposes ?? [])
    .filter((p) => p.tokens > 0)
    .sort((a, b) => b.tokens - a.tokens)
    .map((p) => ({ label: p.key, value: p.tokens, color: METER_COLORS[p.key] ?? "var(--v2-border-border-strong)" }))
}

/** 迷你环的悬停提示：用途构成摘要（top 3 桶各带百分比），标签复用 insights.meter.*。 */
function sessionRingTitle(
  purposes: readonly TokenMeterPurpose[],
  language: ReturnType<typeof createInsightsController>["language"],
): string {
  const total = purposes.reduce((acc, p) => acc + p.tokens, 0)

  if (total <= 0) return ""

  return [...purposes]
    .sort((a, b) => b.tokens - a.tokens)
    .slice(0, 3)
    .map((p) => `${language.t(`insights.meter.${p.key}`)} ${Math.round((p.tokens / total) * 100)}%`)
    .join(" · ")
}

function sessionsSub(controller: ReturnType<typeof createInsightsController>): string | undefined {
  const parts: string[] = []
  const children = controller.view.children()
  const archived = controller.view.archived()

  if (children > 0) parts.push(controller.language.plural("insights.kpi.subagents", children))
  if (archived > 0) parts.push(controller.language.plural("insights.kpi.archived", archived))

  return parts.length > 0 ? parts.join(" · ") : undefined
}

/** 技能卡的说明行：有插件数据就标统计起点（插件装载后才开始记），没有就还是
 *  统计口径的说明。 */
function skillsNote(controller: ReturnType<typeof createInsightsController>): string | undefined {
  const t = controller.view.trail()
  const language = controller.language

  if (!t) return language.t("insights.section.skills.note")

  const from = t.since

  return t.skills.length > 0 && from
    ? language.t("insights.skills.since", { date: dayKey(from) })
    : undefined
}

/** 统计口径的技能调用总数（官方统计接口的 skill 行），以芯片行与插件排行并列显示：
 *  插件只记它装载之后的调用，两边对不上是预期。 */
function SkillTotals(props: {
  language: ReturnType<typeof createInsightsController>["language"]
  view: ReturnType<typeof createInsightsController>["view"]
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

function Kpi(props: { label: string; value: string; sub?: string }) {
  return (
    <div class="ins-kpi">
      <span class="ins-kpi-label">{props.label}</span>
      <span class="ins-kpi-value">{props.value}</span>
      <Show when={props.sub}>
        <span class="ins-kpi-sub">{props.sub}</span>
      </Show>
    </div>
  )
}

function Section(props: { title: string; note?: string; span2?: boolean; fill?: boolean; wide?: boolean; children: JSX.Element }) {
  const extra = [props.span2 ? "ins-span-2" : "", props.fill ? "ins-card-fill" : "", props.wide ? "ins-span-all" : ""]
    .filter(Boolean)
    .join(" ")

  return <section class={`ins-card ${extra}`.trimEnd()}>
    <div class="ins-card-head">
      <h2 class="ins-card-title">{props.title}</h2>
      <Show when={props.note}>
        <span class="ins-card-note">{props.note}</span>
      </Show>
    </div>
    {props.children}
  </section>
}

function Rows<T>(props: {
  each: readonly T[]
  label: (item: T) => string
  bar: (item: T) => number
  value: (item: T) => string
  flag?: (item: T) => string | undefined
  empty: string
  /** 彩点色轮开关：给了就按行序循环上色（点与横条同色）；toneOffset 错开起始色，
   *  让并排几张排行卡的头部行不同色。 */
  tones?: boolean
  toneOffset?: number
  /** 逐项指定颜色（优先于色轮）：用途类数据每类一色、跨卡一致。 */
  tone?: (item: T) => string | undefined
  /** 给了 onSelect 行就渲染成按钮：点击选中（技能排行点选筛会话卡片）。 */
  onSelect?: (item: T) => void
  active?: (item: T) => boolean
}) {
  const toneOf = (i: number, item: T): string | undefined => {
    if (props.tone) return props.tone(item)

    return props.tones ? ROW_TONES[(i + (props.toneOffset ?? 0)) % ROW_TONES.length] : undefined
  }

  const rowBody = (item: T, i: number) => {
    const tone = toneOf(i, item)

    return (
      <>
        <span class="ins-row-label">
          <Show when={tone}>
            <i class="ins-row-dot" style={{ background: tone }} />
          </Show>
          <span class="ins-row-text">{props.label(item)}</span>
        </span>
        <span class="ins-row-bar">
          <span class="ins-row-fill" style={{ width: `${Math.min(100, Math.max(0, props.bar(item) * 100))}%`, ...(tone ? { background: tone } : {}) }} />
        </span>
        <span class="ins-row-value">{props.value(item)}</span>
        <Show when={props.flag?.(item)}>
          <span class="ins-row-flag">{props.flag?.(item)}</span>
        </Show>
      </>
    )
  }

  return (
    <Show when={props.each.length > 0} fallback={<div class="ins-empty">{props.empty}</div>}>
      <div class="ins-rows">
        <For each={props.each}>
          {(item, i) =>
            props.onSelect ? (
              <button
                type="button"
                class={`ins-row ins-row-click ${props.active?.(item) ? "ins-row-active" : ""}`}
                onClick={() => props.onSelect?.(item)}
                title={props.label(item)}
              >
                {rowBody(item, i())}
              </button>
            ) : (
              <div class="ins-row" title={props.label(item)}>
                {rowBody(item, i())}
              </div>
            )
          }
        </For>
      </div>
    </Show>
  )
}
