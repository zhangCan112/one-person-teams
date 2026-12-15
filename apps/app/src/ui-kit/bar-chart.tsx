import { For, Show, createMemo, createSignal } from "solid-js"
import { EmptyState } from "./empty-state"
import { CHART_SERIES_COLORS, clampRatio, compactNumber } from "./shared"

export interface BarChartSeries {
  key: string
  /** 无障碍/图例用名称；缺省用 key。 */
  label?: string
  /** CSS 颜色；缺省按系列序号取内置语义色轮。 */
  color?: string
  /** 该系列缩放的下限，避免全零或极小值时除零（默认 1）。 */
  minMax?: number
}

export interface BarChartDatum {
  key: string
  /** 横轴标签；缺省用 key。 */
  label?: string
  /** 各系列数值，键与 BarChartSeries.key 对应。 */
  values: Record<string, number>
  /** 辅助说明文本（单系列快捷提示用）。 */
  title?: string
  /** 单系列值的预格式化显示（工具提示优先于 formatValue）。 */
  display?: string
}

export interface BarChartProps {
  data: readonly BarChartDatum[]
  series: readonly BarChartSeries[]
  /** 图表高度（px），默认 170；放在 flex 填满容器里时可被拉伸。 */
  height?: number
  /** 每隔几根显示一个横轴标签；缺省按数据条数自动取整（最多约 6 个，7 根以内全显示）。 */
  labelEvery?: number
  ariaLabel?: string
  /** 无数据时的占位文本，默认 "–"。 */
  emptyText?: string
  formatValue?: (value: number, seriesKey: string) => string
  /** 是否画纵轴刻度；多系列各自缩放时不画。 */
  showAxis?: boolean
  class?: string
}

const AXIS_TICKS = [1, 0.75, 0.5, 0.25, 0] as const

export function BarChart(props: BarChartProps) {
  const [hovered, setHovered] = createSignal<number | null>(null)

  const labelEvery = () => {
    if (props.labelEvery !== undefined) return Math.max(1, Math.floor(props.labelEvery))
    const count = props.data.length

    return count <= 7 ? 1 : Math.ceil(count / 6)
  }

  const barGap = () => {
    const count = props.data.length
    if (count > 90) return "1px"
    if (count > 32) return "2px"
    if (count > 14) return "3px"

    return "4px"
  }

  const colorOf = (series: BarChartSeries, index: number) =>
    series.color ?? CHART_SERIES_COLORS[index % CHART_SERIES_COLORS.length]

  const derivedLabel = () => props.series.map((item) => item.label ?? item.key).join(", ")

  const format = (value: number, key: string) => props.formatValue?.(value, key) ?? compactNumber(value)

  /** 每个系列只扫一遍数据求最大值，避免逐柱重复 O(n²) 求 max。 */
  const maxima = createMemo(() => {
    const out = new Map<string, number>()

    for (const series of props.series) {
      let max = series.minMax ?? 1

      for (const datum of props.data) {
        const value = datum.values[series.key] ?? 0
        if (Number.isFinite(value) && value > max) max = value
      }

      out.set(series.key, max)
    }

    return out
  })

  const axis = () => (props.showAxis ?? true) && props.series.length === 1 && props.data.length > 0

  /** 单系列纵轴取整到 1 / 2 / 2.5 / 5 × 10ⁿ 的步长，刻度不会出现 967M 这样的毛边数字。 */
  const axisMax = createMemo(() => {
    if (!axis()) return 1
    const series = props.series[0]
    if (!series) return 1
    const raw = maxima().get(series.key) ?? 1
    if (!(raw > 0)) return 1
    const rough = raw / (AXIS_TICKS.length - 1)
    const power = Math.pow(10, Math.floor(Math.log10(rough)))
    const fraction = rough / power
    const nice = fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 2.5 ? 2.5 : fraction <= 5 ? 5 : 10

    return nice * power * (AXIS_TICKS.length - 1)
  })

  const columns = createMemo(() => {
    const scales = maxima()
    const single = axis() ? axisMax() : undefined

    return props.data.map((datum, index) => ({
      datum,
      index,
      bars: props.series.map((series, seriesIndex) => {
        const raw = datum.values[series.key] ?? 0
        const value = Number.isFinite(raw) ? raw : 0
        const max = single ?? scales.get(series.key) ?? 1

        return {
          series,
          seriesIndex,
          value,
          height: clampRatio(value / max) * 100,
          color: colorOf(series, seriesIndex),
        }
      }),
    }))
  })

  /** 横轴标签做成独立网格：每个标签横跨一组柱列并居中，窄卡里也不会互相压住；所有柱列共享同一基线。 */
  const labelGroups = createMemo(() => {
    const every = labelEvery()
    const list = columns()
    const count = list.length
    const out: Array<{ key: string; label: string; column: number; span: number }> = []

    for (let index = 0; index < count; index += every) {
      const column = list[index]
      if (!column) continue
      out.push({
        key: `${index}-${column.datum.key}`,
        label: column.datum.label ?? column.datum.key,
        column: index + 1,
        span: Math.min(every, count - index),
      })
    }

    return out
  })

  const ticks = createMemo(() => {
    if (!axis()) return []
    const series = props.series[0]
    if (!series) return []
    const max = axisMax()

    return AXIS_TICKS.map((ratio) => ({
      ratio,
      label: format(max * ratio, series.key),
    }))
  })

  const active = () => {
    const index = hovered()
    if (index === null) return undefined

    return columns()[index]
  }

  const tipX = () => {
    const count = props.data.length
    const index = hovered()
    if (index === null || count === 0) return 0

    return (index + 0.5) / count
  }

  const tipTitle = (column: NonNullable<ReturnType<typeof active>>) => {
    const datum = column.datum
    const label = datum.label ?? datum.key

    return datum.key !== label && /^\d{4}-\d{2}-\d{2}$/.test(datum.key) ? datum.key : label
  }

  const tipValue = (column: NonNullable<ReturnType<typeof active>>, bar: (typeof column.bars)[number]) => {
    if (props.series.length === 1 && column.datum.display !== undefined) return column.datum.display

    return format(bar.value, bar.series.key)
  }

  return (
    <Show
      when={props.data.length > 0}
      fallback={<EmptyState text={props.emptyText ?? "–"} class={props.class} />}
    >
      <div
        class={["uikit-chart", props.series.length === 1 ? "uikit-chart-single" : "uikit-chart-multi", props.class]
          .filter(Boolean)
          .join(" ")}
        style={{
          "--uikit-bar-height": `${props.height ?? 170}px`,
          "--uikit-bars-gap": barGap(),
        }}
      >
        <Show when={props.series.length > 1}>
          <div class="uikit-chart-legend">
            <For each={props.series}>
              {(series, index) => (
                <span class="uikit-chart-legend-item">
                  <span
                    class="uikit-chart-legend-dot"
                    style={{ background: colorOf(series, index()) }}
                    aria-hidden="true"
                  />
                  <span class="uikit-chart-legend-label">{series.label ?? series.key}</span>
                </span>
              )}
            </For>
          </div>
        </Show>
        <div class="uikit-bars-frame" data-axis={axis() ? "" : undefined}>
          <Show when={axis()}>
            <div class="uikit-chart-yaxis" aria-hidden="true">
              <For each={ticks()}>{(tick) => <span class="uikit-chart-ytick">{tick.label}</span>}</For>
            </div>
          </Show>
          <div class="uikit-bars-plot">
            <div
              class="uikit-bars"
              role="img"
              aria-label={props.ariaLabel ?? derivedLabel()}
              onPointerLeave={() => setHovered(null)}
            >
              <For each={columns()}>
                {(column) => (
                  <div
                    class="uikit-bar-col"
                    data-active={hovered() === column.index ? "" : undefined}
                    onPointerEnter={() => setHovered(column.index)}
                    onPointerDown={() => setHovered(column.index)}
                  >
                    <div class="uikit-bar-stack" aria-hidden="true">
                      <For each={column.bars}>
                        {(bar) => (
                          <div
                            class="uikit-bar"
                            style={{
                              height: `${bar.height}%`,
                              background: bar.color,
                            }}
                          />
                        )}
                      </For>
                    </div>
                  </div>
                )}
              </For>
            </div>
            <div
              class="uikit-bars-xaxis"
              aria-hidden="true"
              style={{ "--uikit-bar-count": props.data.length }}
            >
              <For each={labelGroups()}>
                {(group) => (
                  <span
                    class="uikit-bar-label"
                    style={{ "grid-column": `${group.column} / span ${group.span}` }}
                  >
                    {group.label}
                  </span>
                )}
              </For>
            </div>
          </div>
          <Show when={active()}>
            {(column) => (
              <div class="uikit-chart-tip" role="status" style={{ "--uikit-tip-x": String(tipX()) }}>
                <span class="uikit-chart-tip-title">{tipTitle(column())}</span>
                <For each={column().bars}>
                  {(bar) => (
                    <span class="uikit-chart-tip-row">
                      <span class="uikit-chart-tip-dot" style={{ background: bar.color }} aria-hidden="true" />
                      <Show when={props.series.length > 1}>
                        <span class="uikit-chart-tip-name">{bar.series.label ?? bar.series.key}</span>
                      </Show>
                      <span class="uikit-chart-tip-value">{tipValue(column(), bar)}</span>
                    </span>
                  )}
                </For>
              </div>
            )}
          </Show>
        </div>
      </div>
    </Show>
  )
}
