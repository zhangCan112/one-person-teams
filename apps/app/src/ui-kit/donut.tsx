import { For, Show, createMemo, createSignal, type JSX } from "solid-js"
import { CHART_SERIES_COLORS } from "./shared"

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
  /** 中心内容；缺省为切片合计的格式化结果，`null` 隐藏中心内容。 */
  center?: JSX.Element | null
  /** 无障碍名称；悬停明细由切片自动生成。 */
  title: string
  formatValue?: (value: number) => string
  ariaLabel?: string
  class?: string
}

interface MiniSlice {
  label: string
  value: number
  share: number
  color: string
}

interface MiniModel {
  total: number
  arcs: Arc[]
  slices: MiniSlice[]
}

// 迷你环的细分切片至少占这么多（百分比），否则小切片在 44px 环上几乎不可见。
const MINI_MIN_SHARE = 3
// 每个切片末尾留出的间隙（百分比），用中性轨道把相邻颜色分开。
const MINI_SLICE_GAP = 0.9

function buildMiniModel(slices: readonly DonutSlice[]): MiniModel {
  const visible = slices
    .map((slice, index) => ({ slice, index, value: Number.isFinite(slice.value) ? Math.max(0, slice.value) : 0 }))
    .filter((entry) => entry.value > 0)
  const total = visible.reduce((acc, entry) => acc + entry.value, 0)

  if (total <= 0) return { total: 0, arcs: [], slices: [] }

  const entries: MiniSlice[] = visible.map((entry) => ({
    label: entry.slice.label,
    value: entry.value,
    share: (entry.value / total) * 100,
    color: sliceColor(entry.slice, entry.index),
  }))
  const count = entries.length
  const minShare = count > 1 ? Math.min(MINI_MIN_SHARE, 100 / count) : 100
  const weighted = entries.map((entry) => Math.max(entry.share, minShare))
  const weightSum = weighted.reduce((acc, share) => acc + share, 0)
  const gap = count > 1 ? MINI_SLICE_GAP : 0
  let acc = 0
  const arcs: Arc[] = entries.map((entry, position) => {
    const share = (weighted[position]! / weightSum) * 100
    const arc: Arc = {
      index: visible[position]!.index,
      dash: Math.max(0.2, share - gap),
      offset: 25 - acc,
      color: entry.color,
      label: entry.label,
    }
    acc += share

    return arc
  })

  return { total, arcs, slices: entries }
}

function percentText(share: number): string {
  return share > 0 && share < 1 ? "<1%" : `${Math.round(share)}%`
}

export function MiniDonut(props: MiniDonutProps) {
  const format = (value: number) => props.formatValue?.(value) ?? String(Math.round(value))
  const model = createMemo(() => buildMiniModel(props.slices))
  const center = () => (props.center === undefined ? format(model().total) : props.center)
  const showCenter = () => props.center !== null
  const cls = () => ["uikit-mini-ring", props.class].filter(Boolean).join(" ")

  return (
    <span class={cls()} role="img" aria-label={props.ariaLabel ?? props.title}>
      <svg viewBox="0 0 36 36" aria-hidden="true">
        <circle class="uikit-mini-track" cx="18" cy="18" r={RING_RADIUS} />
        <For each={model().arcs}>
          {(arc) => (
            <circle
              class="uikit-mini-arc"
              cx="18"
              cy="18"
              r={RING_RADIUS}
              fill="none"
              stroke={arc.color}
              stroke-dasharray={`${arc.dash} ${100 - arc.dash}`}
              stroke-dashoffset={arc.offset}
            />
          )}
        </For>
      </svg>
      <Show when={showCenter()}>
        <span class="uikit-mini-label">{center()}</span>
      </Show>
      <Show when={model().slices.length > 0}>
        <span class="uikit-mini-tip" aria-hidden="true">
          <For each={model().slices}>
            {(entry) => (
              <span class="uikit-mini-tip-row">
                <span class="uikit-mini-tip-dot" style={{ background: entry.color }} />
                <span class="uikit-mini-tip-label">{entry.label}</span>
                <span class="uikit-mini-tip-value">{`${percentText(entry.share)} · ${format(entry.value)}`}</span>
              </span>
            )}
          </For>
        </span>
      </Show>
    </span>
  )
}
