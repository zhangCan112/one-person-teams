/**
 * 时间概览条的视口和框选：纯计算，不碰 DOM。
 *
 * 坐标都是「显示单位」（`compressTimeline` 给的）：整个会话是 `[0, total]`。
 * 视口（`Viewport`）是轨道上现在看得到的那一段；没有视口就是看整个会话。
 */
export type Viewport = { readonly start: number; readonly length: number }

/** 一次框选的结果：显示坐标里的起止。 */
export type FocusRange = { readonly start: number; readonly end: number }

/** 指针挪动不到这么多像素不算拖，算点击。 */
export const MIN_DRAG_PX = 3

/** 滚轮一格缩放多少：`exp(deltaY × 系数)`。 */
const ZOOM_FACTOR = 0.0015

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value))
}

/** 现在生效的视口范围：有视口就是视口，没有就是整个会话。 */
export function visibleRange(viewport: Viewport | undefined, total: number): FocusRange {
  return viewport ? { start: viewport.start, end: viewport.start + viewport.length } : { start: 0, end: total }
}

/** 视口最短能缩到多少：整个会话的 2%。 */
export function minimumViewport(total: number): number {
  return Math.max(total * 0.02, 1)
}

/** 视口落在合法范围里：起点不早于 0，长度在最短和整个会话之间。 */
export function clampViewport(viewport: Viewport | undefined, total: number): Viewport | undefined {
  if (!viewport || total <= 0) return undefined
  const length = clamp(viewport.length, minimumViewport(total), total)
  if (length >= total) return undefined
  return { start: clamp(viewport.start, 0, total - length), length }
}

/**
 * 以轨道上 `anchor`（0 到 1 的比例）那一点为中心缩放。放大到几乎整个会话时回到没有视口。
 * `total` 为零时也返回没有视口。
 */
export function zoomViewport(viewport: Viewport | undefined, total: number, anchor: number, deltaY: number): Viewport | undefined {
  if (total <= 0) return undefined
  const current = visibleRange(viewport, total)
  const length = clamp((current.end - current.start) * Math.exp(deltaY * ZOOM_FACTOR), minimumViewport(total), total)
  if (length >= total * 0.999) return undefined
  const anchored = current.start + clamp(anchor, 0, 1) * (current.end - current.start)
  const start = clamp(anchored - clamp(anchor, 0, 1) * length, 0, total - length)
  return { start, length }
}

/** 平移：`delta` 是指针横向挪动占轨道宽度的比例，往右拖视口往左走。 */
export function panViewport(viewport: Viewport | undefined, total: number, delta: number): Viewport | undefined {
  const current = clampViewport(viewport, total)
  if (!current) return undefined
  return clampViewport({ start: current.start - delta * current.length, length: current.length }, total)
}

/**
 * 一次按下到松开选中的范围：`anchor` 是按下的位置，`point` 是松开的位置（都是显示坐标）。
 * 范围比 `minimum` 短时（包括点了一下），以它为中心取 `minimum` 这么长的一段，贴边时不超出整个会话。
 */
export function focusRange(anchor: number, point: number, minimum: number, total: number): FocusRange {
  const [low, high] = anchor <= point ? [anchor, point] : [point, anchor]
  const least = Math.min(minimum, total)
  if (high - low >= least) return { start: low, end: high }
  const center = high - low > 0 ? (low + high) / 2 : low
  const start = clamp(center - least / 2, 0, Math.max(0, total - least))
  return { start, end: start + least }
}

/** 一个显示坐标的范围在轨道上的位置：`left` 和 `width` 是占轨道宽度的百分数。 */
export function rangeGeometry(range: FocusRange, viewport: Viewport | undefined, total: number): { left: number; width: number } {
  const visible = visibleRange(viewport, total)
  const length = Math.max(visible.end - visible.start, 1)
  return { left: ((range.start - visible.start) / length) * 100, width: ((range.end - range.start) / length) * 100 }
}
