/**
 * 洞察页看板的自动布局：纯函数，不读 DOM。桌面 12 栏、平板 6 栏、手机 1 栏；
 * 卡片按 order 顺序做首次适配（先上后下、先左后右），前面的洞会被后面的卡片补上。
 * 高度 h 以行半径为单位参与占位，卡片不会互相重叠。
 */
import { BOARD_COLUMNS, MAX_CARD_ROWS, type BoardCard, type CardId } from "./cards"
import { orderedCards, type BoardConfig, type BoardLayoutStyle } from "./board"

export const BOARD_TABLET_MIN_WIDTH = 720
export const BOARD_DESKTOP_MIN_WIDTH = 1100
export const BOARD_TABLET_COLUMNS = 6
export const BOARD_MOBILE_COLUMNS = 1

export interface LayoutMetrics {
  columns: number
  gap: number
  rowMin: number
}

export interface BoardPlacement {
  id: CardId
  x: number
  y: number
  w: number
  h: number
  order: number
}

export interface BoardLayout extends LayoutMetrics {
  style: BoardLayoutStyle
  rows: number
  placements: BoardPlacement[]
}

const STYLE_METRICS: Record<BoardLayoutStyle, { gap: number; rowMin: number }> = {
  balanced: { gap: 14, rowMin: 84 },
  compact: { gap: 8, rowMin: 64 },
  spacious: { gap: 20, rowMin: 100 },
}

/** 视口宽度 → 看板栏数：桌面多列、平板缩减、手机单列。 */
export function boardColumns(width: number): number {
  if (!Number.isFinite(width) || width >= BOARD_DESKTOP_MIN_WIDTH) return BOARD_COLUMNS
  if (width >= BOARD_TABLET_MIN_WIDTH) return BOARD_TABLET_COLUMNS

  return BOARD_MOBILE_COLUMNS
}

export function layoutMetrics(style: BoardLayoutStyle, width: number): LayoutMetrics {
  const metrics = STYLE_METRICS[style] ?? STYLE_METRICS.balanced

  return { columns: boardColumns(width), gap: metrics.gap, rowMin: metrics.rowMin }
}

export function clampCardWidth(width: number, columns: number): number {
  const safeColumns = Math.max(1, Math.floor(columns))

  if (!Number.isFinite(width)) return 1

  return Math.min(safeColumns, Math.max(1, Math.round(width)))
}

export function clampCardHeight(height: number): number {
  if (!Number.isFinite(height)) return 1

  return Math.min(MAX_CARD_ROWS, Math.max(1, Math.round(height)))
}

/** 在固定栏数里按顺序首次适配：从第 0 行第 0 列扫描，找到能放下的最靠上最靠左的位置。 */
export function packBoardCards(cards: readonly BoardCard[], columns: number): BoardPlacement[] {
  const safeColumns = Math.max(1, Math.floor(columns))
  const ordered = [...cards].sort((a, b) => a.order - b.order)
  const occupied = new Set<string>()
  const placements: BoardPlacement[] = []

  const key = (x: number, y: number) => `${x},${y}`

  const fits = (x: number, y: number, w: number, h: number): boolean => {
    if (x + w > safeColumns) return false

    for (let row = y; row < y + h; row++) {
      for (let col = x; col < x + w; col++) {
        if (occupied.has(key(col, row))) return false
      }
    }

    return true
  }

  for (const card of ordered) {
    const w = clampCardWidth(card.size.w, safeColumns)
    const h = clampCardHeight(card.size.h)
    let placed = false

    for (let y = 0; !placed; y++) {
      for (let x = 0; x <= safeColumns - w; x++) {
        if (!fits(x, y, w, h)) continue

        for (let row = y; row < y + h; row++) {
          for (let col = x; col < x + w; col++) occupied.add(key(col, row))
        }

        placements.push({ id: card.id, x, y, w, h, order: card.order })
        placed = true
        break
      }
    }
  }

  return placements
}

/** 看板配置 + 视口宽度 → 布局结果（含响应式栏数、风格间距和每个卡片的网格坐标）。 */
export function layoutBoard(board: BoardConfig, width: number): BoardLayout {
  const metrics = layoutMetrics(board.layoutStyle, width)
  const placements = packBoardCards(orderedCards(board), metrics.columns)
  const rows = placements.reduce((max, placement) => Math.max(max, placement.y + placement.h), 0)

  return { ...metrics, style: board.layoutStyle, rows, placements }
}
