/** 图表系列默认色轮：只用主题语义变量，深浅色自动跟随。 */
export const CHART_SERIES_COLORS: readonly string[] = [
  "var(--v2-text-text-accent)",
  "color-mix(in srgb, var(--v2-state-fg-success) 85%, transparent)",
  "var(--v2-state-fg-warning)",
  "var(--v2-agent-writer-solid)",
  "var(--v2-agent-plan-solid)",
]

/** 排行行彩点色轮：语义状态色，深浅色各自有对应档位。 */
export const RANKING_TONES: readonly string[] = [
  "var(--v2-state-fg-info)",
  "var(--v2-state-fg-success)",
  "var(--v2-state-fg-warning)",
  "var(--v2-agent-writer-solid)",
  "var(--v2-agent-plan-solid)",
]

export function clampRatio(value: number): number {
  if (!Number.isFinite(value)) return 0

  return Math.min(1, Math.max(0, value))
}
