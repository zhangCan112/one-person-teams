import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
import { Persistence } from "@/runtime/persistence/schema"
import {
  BOARD_LAYOUT_STYLES,
  BOARD_VERSION,
  BoardPersistence,
  cardParams,
  createDefaultBoard,
  findCard,
  orderedCards,
  parseBoardConfig,
  resolveBoardConfig,
  setBoardCardStyle,
  updateBoardCardParams,
  type BoardConfig,
} from "./board"
import { CARD_IDS, CARD_REGISTRY, defaultSessionDisplay, incompatibilityOf } from "./cards"

const codec = Persistence.withInitial(BoardPersistence, createDefaultBoard())
const encode = Schema.encodeSync(codec)
const decode = Schema.decodeUnknownSync(codec)

function withCard(board: BoardConfig, id: string, patch: Record<string, unknown>) {
  return {
    ...board,
    cards: board.cards.map((card) => (card.id === id ? { ...card, ...patch } : card)),
  }
}

describe("默认看板预设", () => {
  test("版本、布局风格和全部内置卡片都齐全，顺序与现有页面一致", () => {
    const board = createDefaultBoard()

    expect(board.version).toBe(BOARD_VERSION)
    expect(board.layoutStyle).toBe("balanced")
    expect(board.cards.map((card) => card.id)).toEqual([...CARD_IDS])
    expect(board.cards).toHaveLength(CARD_IDS.length)
    expect(new Set(board.cards.map((card) => card.id)).size).toBe(CARD_IDS.length)
    expect(board.cards.map((card) => card.order)).toEqual(CARD_IDS.map((_, index) => index))
    expect(orderedCards(board).map((card) => card.id)).toEqual([...CARD_IDS])
    expect(parseBoardConfig(board)).toEqual(board)
  })

  test("现有版式的每个区块都登记在默认预设里", () => {
    const board = createDefaultBoard()
    const ids = board.cards.map((card) => card.id)
    const zones = Object.fromEntries(CARD_IDS.map((id) => [id, CARD_REGISTRY[id].zone]))

    expect(ids.filter((id) => zones[id] === "kpi")).toEqual([
      "kpi-sessions",
      "kpi-tokens",
      "kpi-cost",
      "kpi-interrupted",
      "kpi-tools",
      "kpi-active",
    ])
    expect(ids).toEqual(
      expect.arrayContaining([
        "daily-usage",
        "activity-heatmap",
        "token-composition",
        "tool-ranking",
        "project-ranking",
        "model-ranking",
        "skill-ranking",
        "issue-sessions",
        "slow-tools",
        "unused-skills",
      ]),
    )
    expect(zones["session-list"]).toBe("sessions")
    expect(findCard(board, "session-list")?.order).toBe(board.cards.length - 1)
  })

  test("默认尺寸与样式映射现有 12 栏版式，参数保持现有口径", () => {
    const board = createDefaultBoard()

    expect(findCard(board, "kpi-sessions")?.size).toEqual({ w: 2, h: 1 })
    expect(findCard(board, "daily-usage")?.size).toEqual({ w: 6, h: 1 })
    expect(findCard(board, "activity-heatmap")?.size).toEqual({ w: 3, h: 1 })
    expect(findCard(board, "issue-sessions")?.size).toEqual({ w: 6, h: 1 })
    expect(findCard(board, "session-list")?.size).toEqual({ w: 12, h: 1 })

    expect(cardParams(board, "daily-usage")).toEqual({ metric: "both", granularity: "day" })
    expect(cardParams(board, "activity-heatmap")).toEqual({ metric: "steps", weeks: 16 })
    expect(cardParams(board, "token-composition")).toEqual({ source: "auto", topN: 10 })
    expect(cardParams(board, "tool-ranking")).toEqual({ metric: "calls", topN: 10, sort: "desc" })
    expect(cardParams(board, "project-ranking")).toEqual({ metric: "tokens", topN: 10, sort: "desc" })
    expect(cardParams(board, "model-ranking")).toEqual({ metric: "steps", topN: 10, sort: "desc", groupBy: "model" })
    expect(cardParams(board, "skill-ranking")).toEqual({ metric: "loads", topN: 10, sort: "desc" })
    expect(cardParams(board, "issue-sessions")).toEqual({ outcomes: ["failed", "interrupted"], topN: 10, order: "recent" })
    expect(cardParams(board, "slow-tools")).toEqual({ metric: "durationP50", topN: 10, sort: "desc" })
    expect(cardParams(board, "unused-skills")).toEqual({ topN: null })
    expect(cardParams(board, "session-list")).toEqual({
      sort: "recent",
      topN: null,
      display: {
        title: true,
        ring: true,
        archived: true,
        project: true,
        time: true,
        tokens: true,
        cost: true,
        outcome: true,
      },
      groupBy: "none",
    })
  })

  test("每张内置卡片至少有两种可用样式或统计配置", () => {
    const board = createDefaultBoard()

    for (const id of CARD_IDS) {
      const def = CARD_REGISTRY[id]
      const params = cardParams(board, id)
      const statsVariants = Object.keys(params).length > 0

      expect(def.styles.length >= 2 || statsVariants).toBe(true)
    }
  })
})

describe("看板配置读写往返", () => {
  test("默认预设经持久化编解码器与 JSON 往返后完全一致", () => {
    const board = createDefaultBoard()

    expect(decode(encode(board))).toEqual(board)
    expect(decode(JSON.parse(JSON.stringify(encode(board))))).toEqual(board)
  })

  test("增删、排序、尺寸、布局、样式与统计参数的自定义配置往返不变", () => {
    const base = createDefaultBoard()
    const custom = parseBoardConfig({
      version: BOARD_VERSION,
      layoutStyle: BOARD_LAYOUT_STYLES[2],
      cards: base.cards
        .filter((card) => card.id !== "kpi-cost" && card.id !== "unused-skills")
        .map((card) => {
          if (card.id === "daily-usage") return { ...card, order: 100, size: { w: 12, h: 2 }, style: "rows", params: { metric: "tokens" } }
          if (card.id === "tool-ranking") return { ...card, order: 50, style: "bars", params: { metric: "failureRate", topN: 3 } }
          if (card.id === "token-composition") return { ...card, style: "donut", params: { source: "billing", topN: 4 } }
          if (card.id === "issue-sessions")
            return { ...card, params: { outcomes: ["failed"], topN: 5, order: "oldest" } }
          if (card.id === "session-list") return { ...card, style: "list", params: { sort: "cost", topN: 20 } }
          return card
        }),
    })

    expect(custom).toBeDefined()
    if (!custom) return
    expect(custom.cards).toHaveLength(CARD_IDS.length - 2)
    expect(decode(encode(custom))).toEqual(custom)
    expect(parseBoardConfig(JSON.parse(JSON.stringify(encode(custom))))).toEqual(custom)
  })

  test("空卡片列表是合法配置；删除的卡片取参数时退回注册表默认值", () => {
    const empty = parseBoardConfig({ version: BOARD_VERSION, layoutStyle: "compact", cards: [] })

    expect(empty).toEqual({ version: BOARD_VERSION, layoutStyle: "compact", cards: [] })
    if (!empty) return
    expect(decode(encode(empty))).toEqual(empty)
    expect(cardParams(empty, "tool-ranking")).toEqual(CARD_REGISTRY["tool-ranking"].defaultParams)
  })

  test("读取顺序不依赖卡片数组的原始排列", () => {
    const board = createDefaultBoard()
    const reversed = { ...board, cards: [...board.cards].reverse() }
    const parsed = parseBoardConfig(reversed)!

    expect(orderedCards(parsed).map((card) => card.id)).toEqual([...CARD_IDS])
    expect(reversed.cards[0]?.id).toBe("session-list")
  })
})

describe("非法配置回退默认预设", () => {
  const base = createDefaultBoard()

  const invalidCases: Array<[string, unknown]> = [
    ["不是对象", "junk"],
    ["null", null],
    ["版本过旧", { ...base, version: 0 }],
    ["版本未知", { ...base, version: BOARD_VERSION + 1 }],
    ["布局风格未知", { ...base, layoutStyle: "grid" }],
    ["顶层多余字段", { ...base, extra: true }],
    ["缺少 cards", { version: BOARD_VERSION, layoutStyle: "balanced" }],
    ["cards 不是数组", { ...base, cards: {} }],
    ["未知卡片 id", { ...base, cards: [...base.cards, { ...base.cards[0], id: "ghost", order: 99 }] }],
    ["卡片 id 重复", { ...base, cards: [...base.cards, { ...base.cards[0], order: 99 }] }],
    ["卡片 order 重复", withCard(base, "kpi-tokens", { order: 0 })],
    ["卡片 order 为负", withCard(base, "kpi-tokens", { order: -1 })],
    ["卡片 order 非整数", withCard(base, "kpi-tokens", { order: 1.5 })],
    ["卡片缺少字段", { ...base, cards: base.cards.map((card, index) => (index === 0 ? { ...card, style: undefined } : card)) }],
    ["卡片多余字段", { ...base, cards: base.cards.map((card, index) => (index === 0 ? { ...card, extra: 1 } : card)) }],
    ["尺寸为空", withCard(base, "daily-usage", { size: { w: 0, h: 1 } })],
    ["尺寸超栏", withCard(base, "daily-usage", { size: { w: 13, h: 1 } })],
    ["行高非法", withCard(base, "daily-usage", { size: { w: 6, h: 5 } })],
    ["尺寸非整数", withCard(base, "daily-usage", { size: { w: 6.5, h: 1 } })],
    ["尺寸带多余字段", withCard(base, "daily-usage", { size: { w: 6, h: 1, x: 0 } })],
    ["未知样式", withCard(base, "daily-usage", { style: "sparkline" })],
    ["卡片不支持的样式", withCard(base, "kpi-sessions", { style: "donut" })],
    ["统计参数非对象", withCard(base, "daily-usage", { params: null })],
    ["统计参数缺字段", withCard(base, "daily-usage", { params: {} })],
    ["统计参数多余字段", withCard(base, "daily-usage", { params: { metric: "both", extra: 1 } })],
    ["统计指标枚举非法", withCard(base, "daily-usage", { params: { metric: "costly" } })],
    ["topN 为 0", withCard(base, "tool-ranking", { params: { metric: "calls", topN: 0 } })],
    ["topN 超上限", withCard(base, "tool-ranking", { params: { metric: "calls", topN: 101 } })],
    ["topN 非整数", withCard(base, "tool-ranking", { params: { metric: "calls", topN: 2.5 } })],
    ["排行 topN 不允许 null", withCard(base, "tool-ranking", { params: { metric: "calls", topN: null } })],
    ["异常会话 outcomes 为空", withCard(base, "issue-sessions", { params: { outcomes: [], topN: 10, order: "recent" } })],
    [
      "异常会话 outcomes 重复",
      withCard(base, "issue-sessions", { params: { outcomes: ["failed", "failed"], topN: 10, order: "recent" } }),
    ],
    [
      "异常会话 outcomes 含未知项",
      withCard(base, "issue-sessions", { params: { outcomes: ["failed", "running"], topN: 10, order: "recent" } }),
    ],
    ["会话列表排序非法", withCard(base, "session-list", { params: { sort: "oldest", topN: null } })],
    ["会话列表 topN 为 0", withCard(base, "session-list", { params: { sort: "recent", topN: 0 } })],
  ]

  for (const [name, value] of invalidCases) {
    test(`${name}：解析失败且整体回退默认预设`, () => {
      const fallback = resolveBoardConfig(value)

      expect(parseBoardConfig(value)).toBeUndefined()
      expect(fallback).toEqual(base)
      expect(orderedCards(fallback).map((card) => card.id)).toEqual([...CARD_IDS])
    })
  }

  test("持久化解码遇到非法配置直接落默认预设，不保留半份有效字段", () => {
    const broken = { ...base, layoutStyle: "unknown", cards: base.cards.slice(0, 2) }

    expect(decode(broken)).toEqual(base)
    expect(decode({ version: BOARD_VERSION + 1, cards: [] })).toEqual(base)
    expect(decode("junk")).toEqual(base)
    expect(decode(null)).toEqual(base)
  })

  test("每次解析/回退都给出独立对象，不共享默认预设的嵌套引用", () => {
    const a = createDefaultBoard()
    const b = createDefaultBoard()
    const fallback = resolveBoardConfig({ version: 0 })

    expect(a).not.toBe(b)
    expect(a.cards).not.toBe(b.cards)
    expect(a.cards[0]).not.toBe(b.cards[0])
    expect(a.cards[0]?.size).not.toBe(b.cards[0]?.size)
    expect(a.cards[0]?.params).not.toBe(b.cards[0]?.params)
    expect(fallback).not.toBe(a)
  })
})

describe("单卡配置解析与不兼容校验", () => {
  const offDisplay = {
    title: false,
    ring: false,
    archived: false,
    project: false,
    time: false,
    tokens: false,
    cost: false,
    outcome: false,
  }

  test("旧版统计参数缺少新字段时按默认补齐", () => {
    const base = createDefaultBoard()
    const legacy = parseBoardConfig({
      ...base,
      cards: base.cards.map((card) => {
        if (card.id === "daily-usage") return { ...card, params: { metric: "tokens" } }
        if (card.id === "activity-heatmap") return { ...card, params: { metric: "steps" } }
        if (card.id === "tool-ranking") return { ...card, params: { metric: "failed", topN: 5 } }
        if (card.id === "model-ranking") return { ...card, params: { metric: "cost", topN: 10 } }
        if (card.id === "session-list") return { ...card, params: { sort: "cost", topN: 20 } }
        return card
      }),
    })

    expect(legacy).toBeDefined()
    if (!legacy) return
    expect(cardParams(legacy, "daily-usage")).toEqual({ metric: "tokens", granularity: "day" })
    expect(cardParams(legacy, "activity-heatmap")).toEqual({ metric: "steps", weeks: 16 })
    expect(cardParams(legacy, "tool-ranking")).toEqual({ metric: "failed", topN: 5, sort: "desc" })
    expect(cardParams(legacy, "model-ranking")).toEqual({ metric: "cost", topN: 10, sort: "desc", groupBy: "model" })
    expect(cardParams(legacy, "session-list")).toEqual({
      sort: "cost",
      topN: 20,
      display: defaultSessionDisplay(),
      groupBy: "none",
    })
  })

  test("新版样式与口径参数可解析并往返", () => {
    const base = createDefaultBoard()
    const parsed = parseBoardConfig({
      ...base,
      cards: base.cards.map((card) => {
        if (card.id === "daily-usage")
          return { ...card, style: "rows", params: { metric: "cost", granularity: "week" } }
        if (card.id === "activity-heatmap") return { ...card, style: "bars", params: { metric: "steps", weeks: 26 } }
        if (card.id === "tool-ranking")
          return { ...card, style: "table", params: { metric: "failureRate", topN: 5, sort: "asc" } }
        if (card.id === "model-ranking")
          return { ...card, params: { metric: "cost", topN: 5, sort: "asc", groupBy: "provider" } }
        if (card.id === "kpi-sessions") return { ...card, style: "inline" }
        if (card.id === "issue-sessions")
          return { ...card, style: "table", params: { outcomes: ["failed"], topN: 4, order: "oldest" } }
        if (card.id === "session-list")
          return {
            ...card,
            style: "list",
            params: {
              sort: "tokens",
              topN: 20,
              display: { ...defaultSessionDisplay(), ring: false, cost: false },
              groupBy: "project",
            },
          }
        return card
      }),
    })

    expect(parsed).toBeDefined()
    if (!parsed) return
    expect(findCard(parsed, "daily-usage")).toMatchObject({ style: "rows", params: { metric: "cost", granularity: "week" } })
    expect(findCard(parsed, "activity-heatmap")?.params).toEqual({ metric: "steps", weeks: 26 })
    expect(findCard(parsed, "tool-ranking")?.params).toEqual({ metric: "failureRate", topN: 5, sort: "asc" })
    expect(findCard(parsed, "model-ranking")?.params).toEqual({
      metric: "cost",
      topN: 5,
      sort: "asc",
      groupBy: "provider",
    })
    expect(findCard(parsed, "kpi-sessions")?.style).toBe("inline")
    expect(findCard(parsed, "issue-sessions")?.style).toBe("table")
    expect(findCard(parsed, "session-list")?.params).toMatchObject({
      groupBy: "project",
      display: { ring: false, cost: false, title: true },
    })
    expect(decode(encode(parsed))).toEqual(parsed)
  })

  test("incompatibilityOf 报告不兼容组合，兼容组合不报", () => {
    expect(incompatibilityOf("daily-usage", "rows", { metric: "both", granularity: "day" })).toBe(
      "insights.config.incompatible.dailyRows",
    )
    expect(incompatibilityOf("daily-usage", "rows", { metric: "tokens", granularity: "day" })).toBeUndefined()
    expect(incompatibilityOf("daily-usage", "bars", { metric: "both", granularity: "day" })).toBeUndefined()
    expect(
      incompatibilityOf("session-list", "cards", { sort: "recent", topN: null, display: offDisplay }),
    ).toBe("insights.config.incompatible.sessionDisplay")
    expect(
      incompatibilityOf("session-list", "cards", {
        sort: "recent",
        topN: null,
        display: { ...offDisplay, title: true },
      }),
    ).toBeUndefined()
    expect(
      incompatibilityOf("issue-sessions", "list", { outcomes: [], topN: 10, order: "recent" }),
    ).toBe("insights.config.incompatible.issueOutcomes")
  })

  test("解析器拒绝不兼容或非法的新配置并整体回退默认预设", () => {
    const base = createDefaultBoard()
    const invalid = [
      withCard(base, "daily-usage", { style: "rows", params: { metric: "both", granularity: "day" } }),
      withCard(base, "daily-usage", { params: { metric: "both", granularity: "month" } }),
      withCard(base, "activity-heatmap", { params: { metric: "steps", weeks: 2 } }),
      withCard(base, "tool-ranking", { params: { metric: "calls", topN: 10, sort: "sideways" } }),
      withCard(base, "session-list", { params: { sort: "recent", topN: null, display: offDisplay } }),
      withCard(base, "session-list", {
        params: { sort: "recent", topN: null, display: { ...offDisplay, title: "yes" } },
      }),
      withCard(base, "session-list", { params: { sort: "recent", topN: null, display: { title: true } } }),
      withCard(base, "session-list", {
        params: { sort: "recent", topN: null, display: defaultSessionDisplay(), groupBy: "weekday" },
      }),
      withCard(base, "model-ranking", {
        params: { metric: "steps", topN: 10, sort: "desc", groupBy: "team" },
      }),
      withCard(base, "issue-sessions", { params: { outcomes: [], topN: 10, order: "recent" } }),
    ]

    for (const value of invalid) {
      expect(parseBoardConfig(value)).toBeUndefined()
      expect(resolveBoardConfig(value)).toEqual(base)
    }
  })

  test("编辑单卡样式/参数时拒绝不兼容组合，接受兼容组合", () => {
    const base = createDefaultBoard()

    expect(setBoardCardStyle(base, "daily-usage", "rows")).toBe(base)

    const tokens = updateBoardCardParams(base, "daily-usage", { metric: "tokens" })

    expect(tokens).not.toBe(base)
    expect(cardParams(tokens, "daily-usage")).toEqual({ metric: "tokens", granularity: "day" })

    const rows = setBoardCardStyle(tokens, "daily-usage", "rows")

    expect(rows).not.toBe(tokens)
    expect(findCard(rows, "daily-usage")?.style).toBe("rows")
    expect(updateBoardCardParams(rows, "daily-usage", { metric: "both" })).toBe(rows)
    expect(setBoardCardStyle(base, "kpi-sessions", "inline")).not.toBe(base)

    const session = updateBoardCardParams(base, "session-list", {
      display: { ...defaultSessionDisplay(), ring: false, cost: false },
    })

    expect(cardParams(session, "session-list").display).toMatchObject({ ring: false, cost: false, title: true })
    expect(cardParams(session, "session-list").groupBy).toBe("none")

    const grouped = updateBoardCardParams(base, "session-list", { groupBy: "project" })
    expect(cardParams(grouped, "session-list").groupBy).toBe("project")
    expect(updateBoardCardParams(base, "session-list", { groupBy: "weekday" })).toBe(base)

    const provider = updateBoardCardParams(base, "model-ranking", { groupBy: "provider" })
    expect(cardParams(provider, "model-ranking").groupBy).toBe("provider")
    expect(updateBoardCardParams(base, "model-ranking", { groupBy: "team" })).toBe(base)
  })
})
