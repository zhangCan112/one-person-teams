// Pinpoint 图表卡片：把 Mermaid SVG 按正文栏宽排版。
// 窄图保持原尺寸居中；略宽的图等比缩到一栏宽；再宽则保持不低于最小可读比例并让卡片横向滚动，
// 避免宽流程图在 560px 面板里被压成看不清的小字。外观交给 CSS 令牌，模型只提供 Mermaid 源。

/** 图表缩到栏宽时允许的最小比例（14px 标签约剩 12px 高）。 */
export const MIN_DIAGRAM_SCALE = 0.85

/** 根据 SVG 原始宽度和卡片可用宽度，算出显示宽度（像素）；无法测量时返回 0。 */
export function diagramWidth(naturalWidth: number, availableWidth: number): number {
  if (!Number.isFinite(naturalWidth) || naturalWidth <= 0) return 0
  if (!Number.isFinite(availableWidth) || availableWidth <= 0) return Math.floor(naturalWidth)
  if (naturalWidth <= availableWidth) return Math.floor(naturalWidth)
  const fit = Math.floor(availableWidth)
  const minimum = Math.ceil(naturalWidth * MIN_DIAGRAM_SCALE)
  return Math.max(fit, minimum)
}
