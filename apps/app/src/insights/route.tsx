import { CollapsedSidebarToggleSpace } from "@/shell/sidebar-toggle"
import { createEffect, createMemo, createSignal, For, onCleanup, Show, untrack, type JSX } from "solid-js"
import { DayBars, Donut, Heatmap, MiniDonut } from "./charts"
import type { Slice } from "./charts"
import { createInsightsController } from "./controller"
import { compact, dayKey, duration, money, stamp } from "./format"
import {
  createSkeletonState,
  selectSkeletonView,
  transitionSkeleton,
  type SkeletonEffect,
  type SkeletonEvent,
  type SkeletonState,
} from "./machine"
import type { TokenMeterPurpose, TokenSlice } from "./data"
import type { SessionInfo } from "@opencode/client/promise"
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

// 排行行的彩点色轮：语义状态色（深浅色各自有对应档位，自动跟随）。
// 同一行内点与横条同色；四张排行卡各错开一个起始色，最大的几条不同色。
const ROW_TONES: readonly string[] = [
  "var(--v2-state-fg-info)",
  "var(--v2-state-fg-success)",
  "var(--v2-state-fg-warning)",
  "var(--v2-agent-writer-solid)",
  "var(--v2-agent-plan-solid)",
]

// 骨架屏的静态槽数组：KPI 六格与会话卡六张共用（SolidJS：静态数组放模块顶层，<For> 引用常量，
// 不每渲染重建）。
const SKEL_SLOTS = [0, 1, 2, 3, 4, 5]

// 骨架栅格的九个槽位：跨列/撑满与真页 Section 一致——每日用量卡跨两列撑满、热力与词元两张撑满、
// 四张排行卡、异常会话卡跨两列、工具耗时一张。
const SKEL_GRID = [
  "ins-span-2 ins-card-fill",
  "ins-card-fill",
  "ins-card-fill",
  "",
  "",
  "",
  "",
  "ins-span-2",
  "",
] as const

/** 骨架块的错峰相位：按块序号（KPI 0–5 → 栅格 6–14 → 会话卡 15–20 → 会话工具栏两条 21–22）
 *  在宿主上内联负 animation-delay，步长 0.15s、对 1.4s 周期取模。负延迟让首帧每块都已在扫掠
 *  中段（28 块以内相位互不相同）；扫掠的时长、缓动与高光统一在 CSS 的 .ins-skel::after，
 *  伪元素用 animation-delay: inherit 接住宿主上的值。键名必须用 CSS 短横线形式——Solid 的
 *  style 对象走 setProperty，驼峰键会被静默忽略。 */
function skelDelay(index: number): { "animation-delay": string } {
  return { "animation-delay": `-${((index * 0.15) % 1.4).toFixed(2)}s` }
}

export function InsightsScreen() {
  const controller = createInsightsController()
  const language = controller.language
  const view = controller.view
  // 骨架驻留：核心数据的 pending 进状态机（machine.ts），数据早到也等最短驻留结束再渐出。
  const hold = createSkeletonHold(() => controller.stats.loading())
  const skeletonView = createMemo(() => selectSkeletonView(hold()))
  // 词元卡副行的提问/步骤数：复数文案和紧凑数值分开传（plural 会把 count 覆盖成原始数字）。
  const promptsCount = createMemo(() => controller.stats.data()?.prompts ?? 0)
  const stepsCount = createMemo(() => controller.stats.data()?.steps ?? 0)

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

      {/* 首取 pending 换骨架屏（与真实版式同布局类，不跳版）：骨架出现后至少驻留
          SKELETON_MIN_HOLD_MS，数据早到等驻留结束，再由 machine.ts 的渐出相位换真内容；
          重读与换范围走 placeholderData 保留上一份，不进骨架。失败时照旧显错误条 + 空内容。 */}
      <Show when={!skeletonView().skeleton} fallback={<InsightsSkeleton leaving={skeletonView().leaving} />}>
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
            value={view.top().length.toLocaleString(language.intl())}
            sub={sessionsSub(controller)}
          />
          <Kpi
            label={language.t("insights.kpi.tokens")}
            value={compact(view.tokensTotal())}
            sub={language.t("insights.kpi.tokens.sub", {
              prompts: language.plural("insights.kpi.prompts", promptsCount(), { value: compact(promptsCount()) }),
              steps: language.plural("insights.kpi.steps", stepsCount(), { value: compact(stepsCount()) }),
            })}
          />
          <Kpi
            label={language.t("insights.kpi.cost")}
            value={money(view.costSummary().total)}
            sub={costSub(controller)}
          />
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
                locale={language.intl()}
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
                    label={(p) => meterLabel(p.key, language.t)}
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
                flag={(p) => language.plural("insights.project.sessions", p.sessions)}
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
                flag={(m) =>
                  m.costKind === "reference"
                    ? language.t("insights.cost.reference", { amount: money(m.cost) })
                    : m.cost > 0
                      ? money(m.cost)
                      : undefined
                }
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
                        <Show when={outcomeChip(s.outcome)} keyed>
                          {(key) => <span class={`ins-chip ins-chip-${s.outcome}`}>{language.t(key)}</span>}
                        </Show>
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
                  {(s) => {
                    const resolvedCost = createMemo(() => view.sessionCostOf(s))

                    return (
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
                            <span
                              title={
                                resolvedCost().kind === "reference"
                                  ? language.t("insights.cost.reference.tip")
                                  : language.t("insights.kpi.cost")
                              }
                            >
                              {resolvedCost().kind === "reference"
                                ? language.t("insights.cost.reference", { amount: money(resolvedCost().amount) })
                                : money(resolvedCost().amount)}
                            </span>
                            <Show when={outcomeChip(s.outcome)} keyed>
                              {(key) => <span class={`ins-chip ins-chip-${s.outcome}`}>{language.t(key)}</span>}
                            </Show>
                          </span>
                        </span>
                      </button>
                    )
                  }}
                </For>
              </div>
            </Show>
          </section>
        </div>
      </Show>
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
    .map((p) => `${meterLabel(p.key, language.t)} ${Math.round((p.tokens / total) * 100)}%`)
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

function costSub(controller: ReturnType<typeof createInsightsController>): string | undefined {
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
function skillsNote(controller: ReturnType<typeof createInsightsController>): string | undefined {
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

/** 定时器 effect 到点要派发的事件：effect 名是动作（起 hold/fade），事件名是它的结果。 */
const TIMER_EVENTS: Record<SkeletonEffect["type"], SkeletonEvent> = {
  hold: { type: "hold.expired" },
  fade: { type: "fade.done" },
}

/** 骨架驻留的薄驱动：把核心数据的 pending 翻成状态机事件，消费定时器 effect——同时只持有
 *  一个，起新的先清旧的；计时器随宿主清理。pending 的读取在 effect 里，机器状态一律
 *  untrack，别把状态写进这个 effect 的依赖（否则每次换相都会再跑一遍）。 */
function createSkeletonHold(loading: () => boolean) {
  const [state, setState] = createSignal<SkeletonState>(createSkeletonState())
  let timer: ReturnType<typeof setTimeout> | undefined

  const dispatch = (event: SkeletonEvent) => {
    const previous = untrack(state)
    const next = transitionSkeleton(previous, event)

    if (next.state !== previous) setState(next.state)
    for (const effect of next.effects) {
      clearTimeout(timer)
      timer = setTimeout(() => dispatch(TIMER_EVENTS[effect.type]), effect.delayMs)
    }
  }

  createEffect(() => {
    const pending = loading()
    untrack(() => dispatch({ type: pending ? "loading" : "data" }))
  })

  onCleanup(() => clearTimeout(timer))

  return state
}

/** 首屏骨架：核心数据第一取（isPending）时的占位。与真实版式同一套布局类（ins-kpi / ins-card /
 *  ins-session），卡即灰面：每张卡整体一块圆角灰面（ins-skel 修饰，圆角/内边距/间隙由布局类
 *  自带），不画行级细条；一道中性微光从左向右扫过、各块错峰（skelDelay + insights.css 的
 *  .ins-skel::after）。min-height 对齐真卡典型高度（实测值在 insights.css），换真数据零位移；
 *  出场淡入、退场由 leaving 相位设 data-leaving 渐出（machine.ts 驻留），渐出结束后整树
 *  一次性替换为真内容；换范围走 placeholderData 保留上一份，不进骨架。 */
function InsightsSkeleton(props: { leaving?: boolean }) {
  return (
    <div class="ins-skeleton" role="status" data-leaving={props.leaving ? "" : undefined}>
      <div class="ins-kpis" aria-hidden="true">
        <For each={SKEL_SLOTS}>{(i) => <div class="ins-kpi ins-skel" style={skelDelay(i)} />}</For>
      </div>
      <div class="ins-body" data-scrollable aria-hidden="true">
        <div class="ins-grid">
          <For each={SKEL_GRID}>
            {(extra, i) => <div class={["ins-card", extra, "ins-skel"].filter(Boolean).join(" ")} style={skelDelay(6 + i())} />}
          </For>
        </div>
        <section class="ins-card ins-sessions">
          <div class="ins-toolbar">
            <span class="ins-skel ins-skel-head" style={skelDelay(21)} />
            <span class="ins-skel ins-skel-field" style={skelDelay(22)} />
          </div>
          <div class="ins-cards">
            <For each={SKEL_SLOTS}>{(i) => <div class="ins-session ins-skel" style={skelDelay(15 + i)} />}</For>
          </div>
        </section>
      </div>
    </div>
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
