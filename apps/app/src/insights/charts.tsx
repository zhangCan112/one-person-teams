/** 洞察页的小图表：SVG 环图、迷你占比环、每日双柱、活跃度热力格。不引第三方图表库。 */
import { For, Show, createMemo, type JSX } from "solid-js"
import { compact, dayShort, money } from "./format"
import type { DayBucket } from "./data"

export interface Slice {
  label: string
  value: number
  color: string
}

const R = 15.9155

/** 环图：各扇区按占总数的比例画在 0-100 的 dasharray 上；图例带占比与精确值。 */
export function Donut(props: { slices: readonly Slice[]; children?: JSX.Element }) {
  const arcs = createMemo(() => {
    const sum = props.slices.reduce((acc, s) => acc + s.value, 0)

    if (sum <= 0) return []

    let acc = 0

    return props.slices
      .filter((s) => s.value > 0)
      .map((s) => {
        const dash = (s.value / sum) * 100
        const arc = { dash, offset: 25 - acc, color: s.color, label: s.label }
        acc += dash

        return arc
      })
  })

  const total = createMemo(() => props.slices.reduce((acc, s) => acc + s.value, 0))

  return (
    <div class="ins-donut-wrap">
      <div class="ins-donut-box">
        <svg class="ins-donut" viewBox="0 0 36 36" role="img" aria-hidden="true">
          <circle class="ins-donut-track" cx="18" cy="18" r={R} />
          <For each={arcs()}>
            {(a) => (
              <circle
                cx="18"
                cy="18"
                r={R}
                fill="none"
                stroke={a.color}
                stroke-width="6"
                stroke-dasharray={`${a.dash} ${100 - a.dash}`}
                stroke-dashoffset={a.offset}
              />
            )}
          </For>
        </svg>
        <div class="ins-donut-center">{props.children}</div>
      </div>
      <div class="ins-legend">
        <For each={props.slices}>
          {(s) => (
            <div class="ins-legend-row" title={`${s.label} · ${compact(s.value)}`}>
              <span class="ins-legend-dot" style={{ background: s.color }} />
              <span class="ins-legend-label">{s.label}</span>
              <span class="ins-legend-value">
                <Show when={total() > 0}>{`${Math.round((s.value / total()) * 100)}% · `}</Show>
                {compact(s.value)}
              </span>
            </div>
          )}
        </For>
      </div>
    </div>
  )
}

/** 迷你构成环：会话卡上的用途构成（与去向卡同一套用途色），中心默认是切片总量。 */
export function MiniDonut(props: { slices: readonly Slice[]; center?: string; title: string }) {
  const center = () => props.center ?? compact(props.slices.reduce((acc, s) => acc + s.value, 0))
  const arcs = createMemo(() => {
    const sum = props.slices.reduce((acc, s) => acc + s.value, 0)

    if (sum <= 0) return []

    let acc = 0

    return props.slices.map((s) => {
      const dash = (s.value / sum) * 100
      const arc = { dash, offset: 25 - acc, color: s.color }
      acc += dash

      return arc
    })
  })

  return (
    <span class="ins-mini-ring" title={props.title}>
      <svg viewBox="0 0 36 36" aria-hidden="true">
        <circle class="ins-mini-track" cx="18" cy="18" r={R} />
        <For each={arcs()}>
          {(a) => (
            <circle
              cx="18"
              cy="18"
              r={R}
              fill="none"
              stroke={a.color}
              stroke-width="5"
              stroke-dasharray={`${a.dash} ${100 - a.dash}`}
              stroke-dashoffset={a.offset}
            />
          )}
        </For>
      </svg>
      <span class="ins-mini-label">{center()}</span>
    </span>
  )
}

/** 每天一对柱：词元与费用各按自己的最大值缩放。 */
export function DayBars(props: { days: readonly DayBucket[] }) {
  const maxTokens = createMemo(() => Math.max(1, ...props.days.map((d) => d.tokens)))
  const maxCost = createMemo(() => Math.max(Number.EPSILON, ...props.days.map((d) => d.cost)))
  const labelEvery = createMemo(() => Math.ceil(props.days.length / 8))

  return (
    <Show when={props.days.length > 0} fallback={<div class="ins-empty">–</div>}>
      <div class="ins-bars">
        <For each={props.days}>
          {(d, i) => (
            <div class="ins-bar-col" title={`${d.key} · ${compact(d.tokens)} · ${money(d.cost)}`}>
              <div class="ins-bar-stack">
                <div class="ins-bar ins-bar-tokens" style={{ height: `${(d.tokens / maxTokens()) * 100}%` }} />
                <div class="ins-bar ins-bar-cost" style={{ height: `${(d.cost / maxCost()) * 100}%` }} />
              </div>
              <Show when={i() % labelEvery() === 0}>
                <span class="ins-bar-label">{dayShort(d.key)}</span>
              </Show>
            </div>
          )}
        </For>
      </div>
    </Show>
  )
}

export interface HeatCell {
  key: string
  steps: number
  future: boolean
}

const HEAT_WEEKS = 16

/** 星期标尺的行（周一开头）：只标一、三、五行，其余留空。 */
const HEAT_DAY_ROWS: readonly number[] = [0, 2, 4]

/** 星期短标（周一开头）；locale 感知，不硬编码。 */
function weekdayLabels(locale: string): string[] {
  const fmt = new Intl.DateTimeFormat(locale, { weekday: "short" })
  const monday = Date.UTC(2023, 0, 2) // 2023-01-02 是周一

  return Array.from({ length: 7 }, (_, d) => fmt.format(new Date(monday + d * 86_400_000)))
}

/** 月份短标（1-12 月）；UTC 格式化避免本地时区偏移。 */
function monthLabel(locale: string, month: number): string {
  return new Intl.DateTimeFormat(locale, { month: "short", timeZone: "UTC" }).format(new Date(Date.UTC(2023, month - 1, 1)))
}

/** 最近几周的每日步骤数热力格，周一开头；月份标尺在顶、星期标尺在左、图例在右下。 */
export function Heatmap(props: {
  activity: readonly { date: string; steps: number }[]
  locale: string
  less: string
  more: string
  now?: number
}) {
  const days = createMemo(() => weekdayLabels(props.locale))
  const cells = createMemo(() => {
    const steps = new Map(props.activity.map((a) => [a.date, a.steps]))
    const now = props.now ?? Date.now()
    const today = new Date(now)

    today.setHours(0, 0, 0, 0)

    const dow = (today.getDay() + 6) % 7
    const start = new Date(today)

    start.setDate(start.getDate() - dow - (HEAT_WEEKS - 1) * 7)

    const grid: HeatCell[][] = []

    for (let w = 0; w < HEAT_WEEKS; w++) {
      const week: HeatCell[] = []

      for (let d = 0; d < 7; d++) {
        const ms = start.getTime() + (w * 7 + d) * 86_400_000
        const key = iso(ms)
        const future = ms > today.getTime()

        week.push({ key, steps: future ? 0 : (steps.get(key) ?? 0), future })
      }

      grid.push(week)
    }

    return grid
  })

  /** 月份标尺：某周的周一跨进了新月份，就在这一列标月份。直接取 key 的月段，
   *  不走 new Date——ISO 日期会被当成 UTC，负偏移时区会偏一天。 */
  const monthLabels = createMemo(() => {
    const grid = cells()
    const monthOf = (key: string) => Number(key.slice(5, 7))

    return grid.map((week, w) => {
      const month = monthOf(week[0]!.key)

      return w === 0 || monthOf(grid[w - 1]![0]!.key) !== month ? monthLabel(props.locale, month) : ""
    })
  })

  return (
    <div class="ins-heat">
      <div class="ins-heat-grid" role="img" aria-hidden="true">
        <span class="ins-heat-corner" />
        <div class="ins-heat-months">
          <For each={monthLabels()}>{(m) => <span class="ins-heat-month">{m}</span>}</For>
        </div>
        <div class="ins-heat-days">
          <For each={days()}>
            {(d, row) => (
              <span class="ins-heat-day">{HEAT_DAY_ROWS.includes(row()) ? d : ""}</span>
            )}
          </For>
        </div>
        <div class="ins-heat-weeks">
          <For each={cells()}>
            {(week) => (
              <div class="ins-heat-week">
                <For each={week}>
                  {(c) => (
                    <Show when={!c.future} fallback={<span class="ins-heat-cell ins-heat-future" />}>
                      <span class={`ins-heat-cell ${c.steps > 0 ? level(c.steps) : ""}`} title={`${c.key} · ${c.steps}`} />
                    </Show>
                  )}
                </For>
              </div>
            )}
          </For>
        </div>
      </div>
      <div class="ins-heat-legend">
        <span class="ins-heat-legend-label">{props.less}</span>
        <span class="ins-heat-cell" />
        <span class="ins-heat-cell ins-heat-1" />
        <span class="ins-heat-cell ins-heat-2" />
        <span class="ins-heat-cell ins-heat-3" />
        <span class="ins-heat-cell ins-heat-4" />
        <span class="ins-heat-legend-label">{props.more}</span>
      </div>
    </div>
  )
}

function iso(ms: number): string {
  const d = new Date(ms)
  const month = String(d.getMonth() + 1).padStart(2, "0")
  const day = String(d.getDate()).padStart(2, "0")

  return `${d.getFullYear()}-${month}-${day}`
}

function level(steps: number): string {
  if (steps >= 2000) return "ins-heat-4"
  if (steps >= 800) return "ins-heat-3"
  if (steps >= 200) return "ins-heat-2"

  return "ins-heat-1"
}
