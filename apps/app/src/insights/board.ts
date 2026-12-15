/**
 * 可配置看板的配置模型：带版本号的配置、默认预设、严格校验与整体回退，以及
 * 给持久化层用的编解码器。非法配置（未知版本、未知卡片、重复卡片、非法尺寸/
 * 样式/统计参数）一律回退默认预设，不做局部猜测修复。
 */
import { Schema, SchemaGetter } from "effect"
import {
  BOARD_COLUMNS,
  CARD_IDS,
  CARD_REGISTRY,
  CARD_STYLES,
  MAX_CARD_ROWS,
  incompatibilityOf,
  isCardId,
  type BoardCard,
  type CardId,
  type CardOf,
  type CardParamsFor,
  type CardSize,
  type CardStyle,
} from "./cards"

export const BOARD_VERSION = 1 as const

/** 看板级布局风格；由后续布局引擎解释，默认 balanced 对应现有版式。 */
export const BOARD_LAYOUT_STYLES = ["balanced", "compact", "spacious"] as const
export type BoardLayoutStyle = (typeof BOARD_LAYOUT_STYLES)[number]

export interface BoardConfig {
  version: typeof BOARD_VERSION
  layoutStyle: BoardLayoutStyle
  cards: BoardCard[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value)

  return actual.length === keys.length && keys.every((key) => Object.hasOwn(value, key))
}

function cloneParams<T>(params: T): T {
  return JSON.parse(JSON.stringify(params)) as T
}

function parseSize(value: unknown): CardSize | undefined {
  if (!isRecord(value) || !hasExactKeys(value, ["w", "h"])) return undefined

  const w = value.w
  const h = value.h

  if (typeof w !== "number" || !Number.isInteger(w) || w < 1 || w > BOARD_COLUMNS) return undefined
  if (typeof h !== "number" || !Number.isInteger(h) || h < 1 || h > MAX_CARD_ROWS) return undefined

  return { w, h }
}

function parseCard(value: unknown, seen: Set<string>, orders: Set<number>): BoardCard | undefined {
  if (!isRecord(value) || !hasExactKeys(value, ["id", "order", "size", "style", "params"])) return undefined
  if (!isCardId(value.id) || seen.has(value.id)) return undefined

  const order = value.order

  if (typeof order !== "number" || !Number.isInteger(order) || order < 0 || orders.has(order)) return undefined

  const size = parseSize(value.size)

  if (!size) return undefined

  const style = value.style

  if (typeof style !== "string" || !(CARD_STYLES as readonly string[]).includes(style)) return undefined
  if (!(CARD_REGISTRY[value.id].styles as readonly string[]).includes(style)) return undefined

  const params = CARD_REGISTRY[value.id].parseParams(value.params)

  if (!params) return undefined
  if (incompatibilityOf(value.id, style as CardStyle, params)) return undefined

  seen.add(value.id)
  orders.add(order)

  return { id: value.id, order, size, style, params } as BoardCard
}

/** 严格解析原始配置；任何字段不合法都返回 undefined（由调用方决定回退）。 */
export function parseBoardConfig(value: unknown): BoardConfig | undefined {
  if (!isRecord(value) || !hasExactKeys(value, ["version", "layoutStyle", "cards"])) return undefined
  if (value.version !== BOARD_VERSION) return undefined
  if (typeof value.layoutStyle !== "string" || !(BOARD_LAYOUT_STYLES as readonly string[]).includes(value.layoutStyle)) {
    return undefined
  }
  if (!Array.isArray(value.cards)) return undefined

  const seen = new Set<string>()
  const orders = new Set<number>()
  const cards: BoardCard[] = []

  for (const raw of value.cards) {
    const card = parseCard(raw, seen, orders)

    if (!card) return undefined
    cards.push(card)
  }

  return {
    version: BOARD_VERSION,
    layoutStyle: value.layoutStyle as BoardLayoutStyle,
    cards,
  }
}

/** 校验失败的配置整体回退默认预设；成功时返回新对象，不和默认常量共享引用。 */
export function resolveBoardConfig(value: unknown): BoardConfig {
  return parseBoardConfig(value) ?? createDefaultBoard()
}

/** 默认预设：按当前页面顺序与尺寸登记全部内置卡片。每次调用返回全新对象。 */
export function createDefaultBoard(): BoardConfig {
  return {
    version: BOARD_VERSION,
    layoutStyle: "balanced",
    cards: CARD_IDS.map((id) => {
      const def = CARD_REGISTRY[id]

      return {
        id,
        order: def.defaultOrder,
        size: { ...def.defaultSize },
        style: def.defaultStyle,
        params: cloneParams(def.defaultParams),
      } as BoardCard
    }),
  }
}

/** 按 order 升序返回卡片（不改写原数组），后续布局渲染与编辑器共用。 */
export function orderedCards(board: BoardConfig): BoardCard[] {
  return [...board.cards].sort((a, b) => a.order - b.order)
}

export function findCard<K extends CardId>(board: BoardConfig, id: K): CardOf<K> | undefined {
  return board.cards.find((card): card is CardOf<K> => card.id === id)
}

/** 配置里缺少该卡片（被用户删除）时，选择器仍用注册表默认参数取数。 */
export function cardParams<K extends CardId>(board: BoardConfig, id: K): CardParamsFor<K> {
  const card = findCard(board, id)

  return (card?.params ?? CARD_REGISTRY[id].defaultParams) as CardParamsFor<K>
}

export function cardStyle<K extends CardId>(board: BoardConfig, id: K): string {
  return findCard(board, id)?.style ?? CARD_REGISTRY[id].defaultStyle
}

/** 把注册表里的卡片按默认配置追加到看板末尾；已存在时原样返回。 */
export function addBoardCard(board: BoardConfig, id: CardId): BoardConfig {
  if (findCard(board, id)) return board

  const def = CARD_REGISTRY[id]
  const order = board.cards.reduce((max, card) => Math.max(max, card.order), -1) + 1
  const card: BoardCard = {
    id,
    order,
    size: { ...def.defaultSize },
    style: def.defaultStyle,
    params: cloneParams(def.defaultParams),
  } as BoardCard

  return { ...board, cards: [...board.cards, card] }
}

export function removeBoardCard(board: BoardConfig, id: CardId): BoardConfig {
  const cards = board.cards.filter((card) => card.id !== id)

  return cards.length === board.cards.length ? board : { ...board, cards }
}

export function resizeBoardCard(board: BoardConfig, id: CardId, patch: Partial<CardSize>): BoardConfig {
  const card = findCard(board, id)

  if (!card) return board

  const w = patch.w === undefined ? card.size.w : Math.min(BOARD_COLUMNS, Math.max(1, Math.round(patch.w)))
  const h = patch.h === undefined ? card.size.h : Math.min(MAX_CARD_ROWS, Math.max(1, Math.round(patch.h)))

  if (!Number.isFinite(w) || !Number.isFinite(h) || (w === card.size.w && h === card.size.h)) return board

  return {
    ...board,
    cards: board.cards.map((item) =>
      item.id === id ? ({ ...item, size: { w, h } } as BoardCard) : item,
    ),
  }
}

export type CardDropPlacement = "before" | "after"

/** 把 activeId 插到 targetId 的前/后，并把 order 归一化为 0..n-1。 */
export function reorderBoardCard(
  board: BoardConfig,
  activeId: CardId,
  targetId: CardId,
  placement: CardDropPlacement,
): BoardConfig {
  if (activeId === targetId) return board

  const ordered = orderedCards(board)
  const active = ordered.find((card) => card.id === activeId)
  const target = ordered.find((card) => card.id === targetId)

  if (!active || !target) return board

  const remaining = ordered.filter((card) => card.id !== activeId)
  const targetIndex = remaining.findIndex((card) => card.id === targetId)

  if (targetIndex < 0) return board

  const insertAt = placement === "after" ? targetIndex + 1 : targetIndex
  const cards = [...remaining.slice(0, insertAt), active, ...remaining.slice(insertAt)].map((card, index) => ({
    ...card,
    order: index,
  })) as BoardCard[]

  return { ...board, cards }
}

export function setBoardLayoutStyle(board: BoardConfig, style: BoardLayoutStyle): BoardConfig {
  return board.layoutStyle === style ? board : { ...board, layoutStyle: style }
}

/** 切换单卡样式；样式不在注册表里或与当前参数不兼容时保持原配置。 */
export function setBoardCardStyle(board: BoardConfig, id: CardId, style: CardStyle): BoardConfig {
  const card = findCard(board, id)

  if (!card || card.style === style) return board
  if (!(CARD_REGISTRY[id].styles as readonly string[]).includes(style)) return board
  if (incompatibilityOf(id, style, card.params)) return board

  return {
    ...board,
    cards: board.cards.map((item) => (item.id === id ? ({ ...item, style } as BoardCard) : item)),
  }
}

/** 局部更新单卡统计参数；合并后重新解析校验，并拒绝与当前样式不兼容的组合。 */
export function updateBoardCardParams(
  board: BoardConfig,
  id: CardId,
  patch: Record<string, unknown>,
): BoardConfig {
  const card = findCard(board, id)

  if (!card) return board

  const raw = { ...(card.params as Record<string, unknown>), ...patch }
  const params = CARD_REGISTRY[id].parseParams(raw)

  if (!params || incompatibilityOf(id, card.style, params)) return board

  return {
    ...board,
    cards: board.cards.map((item) => (item.id === id ? ({ ...item, params } as BoardCard) : item)),
  }
}

/**
 * 持久化编解码器：解码时整体校验，失败直接落默认预设（而不是按字段拼凑半份
 * 有效配置）；编码输出已是可 JSON 序列化的纯对象。持久化键为 `insights.board`。
 */
export const BoardPersistence = Schema.Unknown.pipe(
  Schema.decodeTo(Schema.Unknown, {
    decode: SchemaGetter.transform((value: unknown) => resolveBoardConfig(value)),
    encode: SchemaGetter.passthrough(),
  }),
) as unknown as Schema.Codec<BoardConfig, unknown>

export type { BoardCard, CardId, CardParamsFor, CardSize }
