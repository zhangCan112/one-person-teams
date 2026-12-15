import { For, Show } from "solid-js"
import { EmptyState } from "./empty-state"
import { CHART_SERIES_COLORS, clampRatio } from "./shared"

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
  /** 悬停/辅助说明文本。 */
  title?: string
}

export interface BarChartProps {
  data: readonly BarChartDatum[]
  series: readonly BarChartSeries[]
  /** 图表高度（px），默认 170。 */
  height?: number
  /** 每隔几根显示一个横轴标签；缺省按数据条数自动取整（最多约 8 个）。 */
  labelEvery?: number
  ariaLabel?: string
  /** 无数据时的占位文本，默认 "–"。 */
  emptyText?: string
  formatValue?: (value: number, seriesKey: string) => string
  class?: string
}

export function BarChart(props: BarChartProps) {
  const labelEvery = () => {
    if (props.labelEvery !== undefined) return Math.max(1, Math.floor(props.labelEvery))

    return Math.max(1, Math.ceil(props.data.length / 8))
  }

  const maxOf = (series: BarChartSeries) =>
    Math.max(
      series.minMax ?? 1,
      ...props.data.map((datum) => {
        const value = datum.values[series.key] ?? 0

        return Number.isFinite(value) ? value : 0
      }),
    )

  const colorOf = (series: BarChartSeries, index: number) =>
    series.color ?? CHART_SERIES_COLORS[index % CHART_SERIES_COLORS.length]

  const derivedLabel = () => {
    const series = props.series.map((item) => item.label ?? item.key).join(", ")

    return series
  }

  const format = (value: number, key: string) => props.formatValue?.(value, key) ?? String(Math.round(value))

  return (
    <Show
      when={props.data.length > 0}
      fallback={<EmptyState text={props.emptyText ?? "–"} class={props.class} />}
    >
      <div
        class={["uikit-bars", props.class].filter(Boolean).join(" ")}
        style={{ "--uikit-bar-height": `${props.height ?? 170}px` }}
        role="img"
        aria-label={props.ariaLabel ?? derivedLabel()}
      >
        <For each={props.data}>
          {(datum, index) => (
            <div class="uikit-bar-col" title={datum.title}>
              <div class="uikit-bar-stack" aria-hidden="true">
                <For each={props.series}>
                  {(series, seriesIndex) => {
                    const value = () => datum.values[series.key] ?? 0
                    const height = () => clampRatio(value() / maxOf(series)) * 100
                    const title = () => `${series.label ?? series.key}: ${format(value(), series.key)}`

                    return (
                      <div
                        class="uikit-bar"
                        style={{
                          height: `${height()}%`,
                          background: colorOf(series, seriesIndex()),
                        }}
                        title={title()}
                      />
                    )
                  }}
                </For>
              </div>
              <Show when={index() % labelEvery() === 0}>
                <span class="uikit-bar-label">{datum.label ?? datum.key}</span>
              </Show>
            </div>
          )}
        </For>
      </div>
    </Show>
  )
}
