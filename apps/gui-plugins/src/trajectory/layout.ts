import { Schema } from "effect"

/** 检查器（右侧详情）的宽度范围，照 DSH 的 `clamp(320px, 38%, 440px)`：最小 320、默认 440。 */
export const INSPECTOR_MIN = 320
export const INSPECTOR_MAX = 720
/** 检查器的初始宽度。 */
export const INSPECTOR_DEFAULT = 440
/** 并排时表至少留这么宽：放得下轮次号、四个字的标签（「上下文」）和右边的三个数。 */
export const TABLE_MIN_WIDTH = 300
/** 容器窄于这个宽度时，表和检查器不再并排。 */
export const NARROW_WIDTH = 560

/** 检查器宽度，记在插件自己的 store 里，拖过一次以后一直沿用。 */
export const InspectorWidth = Schema.Struct({ width: Schema.Number })

/**
 * 这块面板怎么摆：
 * - `side`：够宽，表在左、检查器在右；
 * - `list`：太窄，只显示表；
 * - `cover`：太窄且选中了一行，检查器盖住整块表，关掉它回到表。
 */
export type LayoutMode = "side" | "list" | "cover"

export function layoutMode(containerWidth: number, selected: boolean): LayoutMode {
  if (containerWidth >= NARROW_WIDTH) return "side"
  return selected ? "cover" : "list"
}

/** 检查器宽度夹到允许的范围；并排时给表留出最小宽度。 */
export function clampInspectorWidth(width: number, containerWidth: number): number {
  const room = containerWidth - TABLE_MIN_WIDTH
  return Math.min(Math.max(width, INSPECTOR_MIN), INSPECTOR_MAX, Math.max(room, INSPECTOR_MIN))
}

/** 拖动分隔条时：指针到容器右边缘的距离就是检查器的宽度。 */
export function inspectorWidthAt(pointerX: number, containerLeft: number, containerWidth: number): number {
  return clampInspectorWidth(containerLeft + containerWidth - pointerX, containerWidth)
}
