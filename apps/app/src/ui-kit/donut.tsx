import { For, Show, createMemo, createSignal, type JSX } from "solid-js"
import { CHART_SERIES_COLORS, clampRatio } from "./shared"

export interface DonutSlice {
  label: string
  value: number
  color?: string
}

const RING_RADIUS = 15.9155

interface Arc {
  index: number
  dash: number
  offset: number
  color: string
  label: string
}

function buildArcs(slices: readonly DonutSlice[]): Arc[] {
  const sum = slices.reduce((acc, slice) => acc + (Number.isFinite(slice.value) ? slice.value : 0), 0)

  if (sum <= 0) return []

  let acc = 0
  const out: Arc[] = []

  slices.forEach((slice, index) => {
    if (!(slice.value > 0)) return

    const share = (slice.value / sum) * 100
    const gap = share > 2.5 ? 0.8 : 0

    out.push({
      index,
      dash: Math.max(0.15, share - gap),
      offset: 25 - acc,
      color: slice.color ?? CHART_SERIES_COLORS[index % CHART_SERIES_COLORS.length],
      label: slice.label,
    })
    acc += share
  })

  return out
}

function sliceColor(slice: DonutSlice, index: number): string {
  return slice.color ?? CHART_SERIES_COLORS[index % CHART_SERIES_COLORS.length]
}

export interface DonutChartProps {
  slices: readonly DonutSlice[]
  center?: JSX.Element
  formatValue?: (value: number) => string
  ariaLabel?: string
  class?: string
}

export function DonutChart(props: DonutChartProps) {
  const [hovered, setHovered] = createSignal<number | null>(null)
  const format = (value: number) => props.formatValue?.(value) ?? String(Math.round(value))
  const arcs = createMemo(() => buildArcs(props.slices))
  const total = createMemo(() => props.slices.reduce((acc, slice) => acc + (Number.isFinite(slice.value) ? slice.value : 0), 0))
  const label = () =>
    props.ariaLabel ??
    props.slices.map((slice) => `${slice.label} ${format(slice.value)}`).join(", ")
  const cls = () => ["uikit-donut-wrap", props.class].filter(Boolean).join(" ")

  return (
    <div class={cls()} onPointerLeave={() => setHovered(null)}>
      <div class="uikit-donut-box">
        <svg class="uikit-donut" viewBox="0 0 36 36" role="img" aria-label={label()}>
          <circle class="uikit-donut-track" cx="18" cy="18" r={RING_RADIUS} />
          <For each={arcs()}>
            {(arc) => (
              <circle
                class="uikit-donut-arc"
                data-active={hovered() === arc.index ? "" : undefined}
                data-dim={hovered() !== null && hovered() !== arc.index ? "" : undefined}
                cx="18"
                cy="18"
                r={RING_RADIUS}
                fill="none"
                stroke={arc.color}
                stroke-width="5.5"
                stroke-dasharray={`${arc.dash} ${100 - arc.dash}`}
                stroke-dashoffset={arc.offset}
                onPointerEnter={() => setHovered(arc.index)}
              />
            )}
          </For>
        </svg>
        <div class="uikit-donut-center">{props.center}</div>
      </div>
      <div class="uikit-legend">
        <For each={props.slices}>
          {(slice, index) => (
            <div
              class="uikit-legend-row"
              data-active={hovered() === index() ? "" : undefined}
              data-dim={hovered() !== null && hovered() !== index() ? "" : undefined}
              title={`${slice.label} · ${format(slice.value)}`}
              onPointerEnter={() => setHovered(index())}
            >
              <span class="uikit-legend-dot" style={{ background: sliceColor(slice, index()) }} />
              <span class="uikit-legend-label">{slice.label}</span>
              <span class="uikit-legend-value">
                <Show when={total() > 0}>{`${Math.round((slice.value / total()) * 100)}% · `}</Show>
                {format(slice.value)}
              </span>
            </div>
          )}
        </For>
      </div>
    </div>
  )
}

export interface MiniDonutProps {
  slices: readonly DonutSlice[]
  /** 中心文本；缺省为切片合计的格式化结果。 */
  center?: string
  /** 悬停提示与无障碍名称。 */
  title: string
  formatValue?: (value: number) => string
  ariaLabel?: string
  class?: string
}

export function MiniDonut(props: MiniDonutProps) {
  const format = (value: number) => props.formatValue?.(value) ?? String(Math.round(value))
  const total = () => props.slices.reduce((acc, slice) => acc + (Number.isFinite(slice.value) ? slice.value : 0), 0)
  const center = () => props.center ?? format(total())
  const arcs = createMemo(() => {
    const sum = total()

    if (sum <= 0) return []

    let acc = 0

    return props.slices.map((slice, index) => {
      const value = Number.isFinite(slice.value) ? slice.value : 0
      const dash = clampRatio(value / sum) * 100
      const arc: Arc = {
        index,
        dash,
        offset: 25 - acc,
        color: sliceColor(slice, index),
        label: slice.label,
      }
      acc += dash

      return arc
    })
  })
  const cls = () => ["uikit-mini-ring", props.class].filter(Boolean).join(" ")

  return (
    <span class={cls()} title={props.title} role="img" aria-label={props.ariaLabel ?? props.title}>
      <svg viewBox="0 0 36 36" aria-hidden="true">
        <circle class="uikit-mini-track" cx="18" cy="18" r={RING_RADIUS} />
        <For each={arcs()}>
          {(arc) => (
            <circle
              cx="18"
              cy="18"
              r={RING_RADIUS}
              fill="none"
              stroke={arc.color}
              stroke-width="5"
              stroke-dasharray={`${arc.dash} ${100 - arc.dash}`}
              stroke-dashoffset={arc.offset}
            />
          )}
        </For>
      </svg>
      <span class="uikit-mini-label">{center()}</span>
    </span>
  )
}
