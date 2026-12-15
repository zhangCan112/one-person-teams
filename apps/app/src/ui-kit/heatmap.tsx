import { For, Show, createMemo } from "solid-js"

export interface HeatmapActivity {
  /** 本地日历日，"YYYY-MM-DD"。 */
  date: string
  steps: number
}

export interface HeatCell {
  key: string
  steps: number
  future: boolean
  today: boolean
}

export interface HeatmapProps {
  activity: readonly HeatmapActivity[]
  locale: string
  less: string
  more: string
  /** 整张热力格的无障碍摘要（调用方用本地化文案传入）。 */
  ariaLabel: string
  /** 显示最近几周，默认 16。 */
  weeks?: number
  now?: number
  class?: string
}

/** 星期标尺的行（周一开头）：只标一、三、五行，其余留空。 */
const WEEKDAY_ROWS: readonly number[] = [0, 2, 4]

/** 星期短标（周一开头）；locale 感知，不硬编码。 */
function weekdayLabels(locale: string): string[] {
  const fmt = new Intl.DateTimeFormat(locale, { weekday: "short" })
  const monday = Date.UTC(2023, 0, 2) // 2023-01-02 是周一

  return Array.from({ length: 7 }, (_, day) => fmt.format(new Date(monday + day * 86_400_000)))
}

/** 月份短标（1-12 月）；UTC 格式化避免本地时区偏移。 */
function monthLabel(locale: string, month: number): string {
  return new Intl.DateTimeFormat(locale, { month: "short", timeZone: "UTC" }).format(new Date(Date.UTC(2023, month - 1, 1)))
}

function iso(ms: number): string {
  const date = new Date(ms)
  const month = String(date.getMonth() + 1).padStart(2, "0")
  const day = String(date.getDate()).padStart(2, "0")

  return `${date.getFullYear()}-${month}-${day}`
}

function level(steps: number): string {
  if (steps >= 2000) return "uikit-heat-4"
  if (steps >= 800) return "uikit-heat-3"
  if (steps >= 200) return "uikit-heat-2"

  return "uikit-heat-1"
}

export function Heatmap(props: HeatmapProps) {
  const weeks = () => Math.max(1, Math.floor(props.weeks ?? 16))
  const days = createMemo(() => weekdayLabels(props.locale))
  const cells = createMemo(() => {
    const steps = new Map(props.activity.map((entry) => [entry.date, entry.steps]))
    const now = props.now ?? Date.now()
    const today = new Date(now)

    today.setHours(0, 0, 0, 0)

    const todayKey = iso(today.getTime())
    const dow = (today.getDay() + 6) % 7
    const start = new Date(today)

    start.setDate(start.getDate() - dow - (weeks() - 1) * 7)

    const grid: HeatCell[][] = []

    for (let week = 0; week < weeks(); week++) {
      const column: HeatCell[] = []

      for (let day = 0; day < 7; day++) {
        const ms = start.getTime() + (week * 7 + day) * 86_400_000
        const key = iso(ms)
        const future = ms > today.getTime()

        column.push({ key, steps: future ? 0 : (steps.get(key) ?? 0), future, today: key === todayKey })
      }

      grid.push(column)
    }

    return grid
  })

  /** 月份标尺：按周首日所在月份分组，每个标签横跨该月的周列数，窄容器下也不互相压住。 */
  const monthGroups = createMemo(() => {
    const grid = cells()
    const monthOf = (key: string) => Number(key.slice(5, 7))
    const groups: Array<{ month: number; span: number }> = []

    for (const week of grid) {
      const month = monthOf(week[0]!.key)
      const last = groups[groups.length - 1]

      if (last && last.month === month) last.span++
      else groups.push({ month, span: 1 })
    }

    return groups.map((group) => ({ ...group, label: monthLabel(props.locale, group.month) }))
  })
  const cls = () => ["uikit-heat", props.class].filter(Boolean).join(" ")

  return (
    <div class={cls()}>
      <div class="uikit-heat-grid" role="img" aria-label={props.ariaLabel}>
        <span class="uikit-heat-corner" />
        <div
          class="uikit-heat-months"
          style={{ "grid-template-columns": `repeat(${weeks()}, minmax(0, 1fr))` }}
        >
          <For each={monthGroups()}>
            {(group) => (
              <span class="uikit-heat-month" style={{ "grid-column": `span ${group.span}` }}>
                {group.label}
              </span>
            )}
          </For>
        </div>
        <div class="uikit-heat-days">
          <For each={days()}>
            {(day, row) => <span class="uikit-heat-day">{WEEKDAY_ROWS.includes(row()) ? day : ""}</span>}
          </For>
        </div>
        <div class="uikit-heat-weeks">
          <For each={cells()}>
            {(week) => (
              <div class="uikit-heat-week">
                <For each={week}>
                  {(cell) => (
                    <Show
                      when={!cell.future}
                      fallback={<span class="uikit-heat-cell uikit-heat-future" aria-hidden="true" />}
                    >
                      <span
                        class={`uikit-heat-cell ${cell.steps > 0 ? level(cell.steps) : ""} ${cell.today ? "uikit-heat-today" : ""}`}
                        data-tip={`${cell.key} · ${cell.steps}`}
                      />
                    </Show>
                  )}
                </For>
              </div>
            )}
          </For>
        </div>
      </div>
      <div class="uikit-heat-legend">
        <span class="uikit-heat-legend-label">{props.less}</span>
        <span class="uikit-heat-cell" />
        <span class="uikit-heat-cell uikit-heat-1" />
        <span class="uikit-heat-cell uikit-heat-2" />
        <span class="uikit-heat-cell uikit-heat-3" />
        <span class="uikit-heat-cell uikit-heat-4" />
        <span class="uikit-heat-legend-label">{props.more}</span>
      </div>
    </div>
  )
}
