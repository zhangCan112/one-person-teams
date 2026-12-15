import { describe, expect, test } from "bun:test"
import {
  addBoardCard,
  createDefaultBoard,
  removeBoardCard,
  reorderBoardCard,
  resizeBoardCard,
  type BoardConfig,
} from "./board"
import { layoutBoard, layoutMetrics, boardColumns, packBoardCards, type BoardLayout } from "./layout"

function placementOf(layout: BoardLayout, id: string) {
  return layout.placements.find((placement) => placement.id === id)
}

function expectNoOverlap(layout: BoardLayout) {
  const occupied = new Set<string>()

  for (const placement of layout.placements) {
    expect(placement.w).toBeGreaterThanOrEqual(1)
    expect(placement.h).toBeGreaterThanOrEqual(1)
    expect(placement.x).toBeGreaterThanOrEqual(0)
    expect(placement.y).toBeGreaterThanOrEqual(0)
    expect(placement.x + placement.w).toBeLessThanOrEqual(layout.columns)

    for (let y = placement.y; y < placement.y + placement.h; y++) {
      for (let x = placement.x; x < placement.x + placement.w; x++) {
        const key = `${x},${y}`
        expect(occupied.has(key)).toBe(false)
        occupied.add(key)
      }
    }
  }

  expect(layout.rows).toBe(
    layout.placements.reduce((max, placement) => Math.max(max, placement.y + placement.h), 0),
  )
}

describe("响应式栏数与布局风格", () => {
  test("桌面 12 栏、平板 6 栏、手机 1 栏", () => {
    expect(boardColumns(1440)).toBe(12)
    expect(boardColumns(1100)).toBe(12)
    expect(boardColumns(1099)).toBe(6)
    expect(boardColumns(768)).toBe(6)
    expect(boardColumns(720)).toBe(6)
    expect(boardColumns(719)).toBe(1)
    expect(boardColumns(360)).toBe(1)
  })

  test("三种布局风格给出不同疏密档位", () => {
    const balanced = layoutMetrics("balanced", 1440)
    const compact = layoutMetrics("compact", 1440)
    const spacious = layoutMetrics("spacious", 1440)

    expect(balanced).toEqual({ columns: 12, gap: 14, rowMin: 84 })
    expect(compact).toEqual({ columns: 12, gap: 8, rowMin: 64 })
    expect(spacious).toEqual({ columns: 12, gap: 20, rowMin: 100 })
    expect(balanced.columns).toBe(compact.columns)
    expect(compact.gap).toBeLessThan(balanced.gap)
    expect(spacious.gap).toBeGreaterThan(balanced.gap)
  })
})

describe("默认预设自动布局", () => {
  test("桌面 1440 下与现有版式一致：KPI 一行六格，主卡四列，会话整行", () => {
    const layout = layoutBoard(createDefaultBoard(), 1440)

    expect(layout.columns).toBe(12)
    expect(layout.style).toBe("balanced")
    expect(layout.placements.map((placement) => placement.id)).toHaveLength(17)
    expectNoOverlap(layout)

    expect(
      layout.placements
        .filter((placement) => placement.y === 0)
        .map((placement) => [placement.id, placement.x, placement.w]),
    ).toEqual([
      ["kpi-sessions", 0, 2],
      ["kpi-tokens", 2, 2],
      ["kpi-cost", 4, 2],
      ["kpi-interrupted", 6, 2],
      ["kpi-tools", 8, 2],
      ["kpi-active", 10, 2],
    ])
    expect(placementOf(layout, "daily-usage")).toMatchObject({ x: 0, y: 1, w: 6 })
    expect(placementOf(layout, "activity-heatmap")).toMatchObject({ x: 6, y: 1, w: 3 })
    expect(placementOf(layout, "token-composition")).toMatchObject({ x: 9, y: 1, w: 3 })
    expect(placementOf(layout, "tool-ranking")).toMatchObject({ x: 0, y: 2, w: 3 })
    expect(placementOf(layout, "project-ranking")).toMatchObject({ x: 3, y: 2, w: 3 })
    expect(placementOf(layout, "model-ranking")).toMatchObject({ x: 6, y: 2, w: 3 })
    expect(placementOf(layout, "skill-ranking")).toMatchObject({ x: 9, y: 2, w: 3 })
    expect(placementOf(layout, "issue-sessions")).toMatchObject({ x: 0, y: 3, w: 6 })
    expect(placementOf(layout, "slow-tools")).toMatchObject({ x: 6, y: 3, w: 3 })
    expect(placementOf(layout, "unused-skills")).toMatchObject({ x: 9, y: 3, w: 3 })
    expect(placementOf(layout, "session-list")).toMatchObject({ x: 0, y: 4, w: 12 })
    expect(layout.rows).toBe(5)
  })

  test("平板 768 缩减为 6 栏：KPI 三列、小卡两列、宽卡整行", () => {
    const layout = layoutBoard(createDefaultBoard(), 768)

    expect(layout.columns).toBe(6)
    expectNoOverlap(layout)

    expect(placementOf(layout, "kpi-sessions")).toMatchObject({ x: 0, y: 0, w: 2 })
    expect(placementOf(layout, "kpi-cost")).toMatchObject({ x: 4, y: 0, w: 2 })
    expect(placementOf(layout, "kpi-tools")).toMatchObject({ x: 2, y: 1, w: 2 })
    expect(placementOf(layout, "daily-usage")).toMatchObject({ x: 0, y: 2, w: 6 })
    expect(placementOf(layout, "activity-heatmap")).toMatchObject({ x: 0, y: 3, w: 3 })
    expect(placementOf(layout, "token-composition")).toMatchObject({ x: 3, y: 3, w: 3 })
    expect(placementOf(layout, "tool-ranking")).toMatchObject({ x: 0, y: 4, w: 3 })
    expect(placementOf(layout, "project-ranking")).toMatchObject({ x: 3, y: 4, w: 3 })
    expect(placementOf(layout, "session-list")).toMatchObject({ x: 0, w: 6 })
    expect(layout.placements.every((placement) => placement.w <= 6)).toBe(true)
  })

  test("手机 360 全部收成单列并按顺序重排", () => {
    const layout = layoutBoard(createDefaultBoard(), 360)

    expect(layout.columns).toBe(1)
    expectNoOverlap(layout)
    expect(layout.placements.every((placement) => placement.x === 0 && placement.w === 1)).toBe(true)
    expect(layout.placements.map((placement) => placement.y)).toEqual(
      layout.placements.map((_, index) => index),
    )
    expect(layout.rows).toBe(17)
  })
})

describe("自动对齐补位与尺寸变化", () => {
  test("删除卡片后后面的卡片补上空洞，不留下悬空列", () => {
    const withoutProject = removeBoardCard(createDefaultBoard(), "project-ranking")
    const layout = layoutBoard(withoutProject, 1440)

    expectNoOverlap(layout)
    expect(placementOf(layout, "project-ranking")).toBeUndefined()
    expect(placementOf(layout, "model-ranking")).toMatchObject({ x: 3, y: 2, w: 3 })
    expect(placementOf(layout, "skill-ranking")).toMatchObject({ x: 6, y: 2, w: 3 })
    expect(placementOf(layout, "issue-sessions")).toMatchObject({ x: 0, y: 3, w: 6 })
  })

  test("删除第一行的小卡后，后续卡片从最靠上的洞开始回填", () => {
    const withoutHeatmap = removeBoardCard(createDefaultBoard(), "activity-heatmap")
    const layout = layoutBoard(withoutHeatmap, 1440)

    expectNoOverlap(layout)
    expect(placementOf(layout, "token-composition")).toMatchObject({ x: 6, y: 1, w: 3 })
    expect(placementOf(layout, "tool-ranking")).toMatchObject({ x: 9, y: 1, w: 3 })
  })

  test("调整宽度后重新整行对齐，宽卡会挤开后续卡片", () => {
    const wideDaily = resizeBoardCard(createDefaultBoard(), "daily-usage", { w: 12 })
    const layout = layoutBoard(wideDaily, 1440)

    expectNoOverlap(layout)
    expect(placementOf(layout, "daily-usage")).toMatchObject({ x: 0, y: 1, w: 12 })
    expect(placementOf(layout, "activity-heatmap")).toMatchObject({ x: 0, y: 2, w: 3 })
    expect(placementOf(layout, "token-composition")).toMatchObject({ x: 3, y: 2, w: 3 })
  })

  test("调整高度会占据多行，后续卡片在右侧或下方自动补位且不重叠", () => {
    const tallDaily = resizeBoardCard(createDefaultBoard(), "daily-usage", { h: 2 })
    const layout = layoutBoard(tallDaily, 1440)

    expectNoOverlap(layout)
    expect(placementOf(layout, "daily-usage")).toMatchObject({ x: 0, y: 1, w: 6, h: 2 })
    expect(placementOf(layout, "activity-heatmap")).toMatchObject({ x: 6, y: 1, w: 3 })
    expect(placementOf(layout, "tool-ranking")).toMatchObject({ x: 6, y: 2, w: 3 })
    expect(placementOf(layout, "project-ranking")).toMatchObject({ x: 9, y: 2, w: 3 })
  })

  test("宽度超过栏数时会被夹到栏数；各种风格与宽度组合都不重叠", () => {
    let board: BoardConfig = createDefaultBoard()
    board = resizeBoardCard(board, "issue-sessions", { w: 12, h: 3 })
    board = resizeBoardCard(board, "kpi-sessions", { w: 99, h: 99 })
    board = resizeBoardCard(board, "daily-usage", { w: 4, h: 2 })
    board = reorderBoardCard(board, "session-list", "daily-usage", "before")
    board = { ...board, layoutStyle: "spacious" }

    for (const width of [360, 768, 1024, 1440]) {
      const layout = layoutBoard(board, width)

      expectNoOverlap(layout)
      expect(layout.placements.every((placement) => placement.w <= layout.columns)).toBe(true)
      expect(layout.placements.find((placement) => placement.id === "kpi-sessions")?.h).toBe(4)
      expect(layout.placements.find((placement) => placement.id === "kpi-sessions")?.w).toBe(
        Math.min(12, layout.columns),
      )
    }
  })

  test("排序变化后重排结果反映新的顺序，空看板没有行", () => {
    let board = createDefaultBoard()
    board = reorderBoardCard(board, "session-list", "kpi-sessions", "before")
    const layout = layoutBoard(board, 1440)

    expectNoOverlap(layout)
    expect(placementOf(layout, "session-list")).toMatchObject({ x: 0, y: 0, w: 12 })
    expect(placementOf(layout, "kpi-sessions")).toMatchObject({ y: 1 })

    const empty = layoutBoard({ ...createDefaultBoard(), cards: [] }, 1440)

    expect(empty.placements).toEqual([])
    expect(empty.rows).toBe(0)
  })

  test("packBoardCards 对空输入与单栏宽度安全", () => {
    expect(packBoardCards([], 12)).toEqual([])

    const single = layoutBoard(addBoardCard({ ...createDefaultBoard(), cards: [] }, "daily-usage"), 360)

    expectNoOverlap(single)
    expect(single.placements).toEqual([{ id: "daily-usage", x: 0, y: 0, w: 1, h: 1, order: 0 }])
  })
})
