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

/** Compact axis fallback for generic callers (insights card views pass their own formatter). */
export function compactNumber(value: number): string {
  if (!Number.isFinite(value)) return "0"

  const abs = Math.abs(value)
  const trim = (n: number) => n.toFixed(abs >= 100 ? 0 : abs >= 10 ? 1 : 2).replace(/\.0+$/, "").replace(/(\.\d*[1-9])0+$/, "$1")
  if (abs >= 1e9) return `${trim(value / 1e9)}B`
  if (abs >= 1e6) return `${trim(value / 1e6)}M`
  if (abs >= 1e3) return `${trim(value / 1e3)}K`

  return trim(value)
}
