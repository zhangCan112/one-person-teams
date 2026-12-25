import { batch, createMemo, createSignal, For, onCleanup, onMount, Show, type JSX } from "solid-js"
import { createStore } from "solid-js/store"
import { createVirtualizer } from "@tanstack/solid-virtual"
import { createResizeObserver } from "@solid-primitives/resize-observer"
import { Icon } from "@opt-harness/ui/icon"
import { createKeyed, createLatest, usePlugin, type MountedSession, type Persisted } from "@opencode/plugin/gui"
import type { SessionMessageInfo } from "@opencode/client/promise"
import type definition from "./index"
import Inspector from "./inspector"
import { LedgerRow } from "./ledger"
import { clampInspectorWidth, INSPECTOR_DEFAULT, layoutMode } from "./layout"
import { Overview } from "./overview"
import DecisionReviewView, { ViewSwitch, type TrajectorySubview } from "./review"
import {
  allTurnsFolded,
  copyFold,
  createFold,
  leadingTurnNeedsParent,
  setCallsMode,
  toggleFold,
  toggleSelection,
  transitionFollow,
  turnRows,
  turnSections,
  visibleRows,
  type Fold,
  type FoldTarget,
  type FollowState,
  type Selection,
  type StoredSelection,
} from "./machine"
import { promptLoad, promptRevision } from "./prompt"
import type { FocusRange, Viewport } from "./viewport"
import { buildRows, buildSubcalls, subcallTargets, withSubcalls, type Row } from "./rows"
import { Rhythm } from "./rhythm-view"
import { rowDecorations, type RowDecor } from "./story"
import {
  createFilterState,
  filterRows,
  indexRows,
  searchableParts,
  skillUses,
  transitionFilter,
  type FilterEvent,
  type FilterState,
  PARENT_ROWS,
  childRows,
} from "./filter"
import { timelineSpans, turnStarts } from "./timeline"
import { Toolbar } from "./toolbar"

const ROW_HEIGHT = 30
const EMPTY_IDS: readonly string[] = []
/** 概览条锁定某一轮时不画轮次分界线。 */
const NO_TURNS: readonly number[] = []
/** 列表里单独一行的装饰（不属于任何步骤组）。 */
const SINGLE_DECOR: RowDecor = { first: true, last: true }
/** 筛选时列表的跟随状态：不跟着底部走。 */
const PAUSED: FollowState = { status: "paused" }

/** 要滚到哪一行、第几次：同一条命中再滚一次也要再滚，所以带序号；`align` 是滚到头部还是只滚进视野。 */
type RevealTarget = { readonly id: string; readonly n: number; readonly align: "auto" | "start" }

/** 「上下文」页签的面板键：`<插件 id>:<面板 id>`。 */
const CONTEXT_PANEL = "context:main"

/**
 * 虚拟列表的估高：行高按内容逐行测量，估出来的只用于第一帧和还没测量到的行，
 * 让滚动条不至于从零开始跳。
 */
function estimateRowHeight(row: Row): number {
  switch (row.kind) {
    case "summary":
      return row.of === "turn" ? 44 : 26
    case "turn":
      return 92
    case "step": {
      let height = 22
      if (row.reasoning) height += 64
      if (row.reply) height += 88
      if (!row.reasoning && !row.reply) height += 22
      if (row.error) height += 20
      return height
    }
    case "tool":
    case "subtool":
      return row.result || row.error ? 40 : 26
    default:
      return 30
  }
}

/** 表要显示的消息：已加载的会话消息。 */
function loadedMessages(session: MountedSession): readonly SessionMessageInfo[] {
  return session.id ? session.server.data.session.message.list(session.id) : []
}

/** 每个会话离开轨迹页时的样子，存活在插件实例里：侧栏页签切走会卸掉整块。 */
export type ScrollMemory = {
  readonly top: number
  readonly following: boolean
  readonly fold: Fold
}

export type ScrollPositions = Map<string, ScrollMemory>

/** 概览条的视口和框选跟着会话走：存下会话的 key，换了会话就不算数。 */
export type StoredViewport = { readonly key: string; readonly value: Viewport }
export type StoredFocus = { readonly key: string; readonly value: FocusRange }

/** 检查器宽度的存放处：插件自己的 store。 */
export type InspectorStore = Persisted<{ readonly width: number }, { width: number }>

export default function TrajectoryTab(props: {
  session: MountedSession
  scrollPositions: ScrollPositions
  inspector: InspectorStore
}) {
  const ctx = usePlugin<typeof definition>()
  const session = () => props.session
  const data = () => props.session.server.data
  const sessionID = () => props.session.id
  const key = () => props.session.key
  /** 轨迹页内切换：默认「过程」是原来的轨迹账本，「决策复盘」是复盘视图。 */
  const [subview, setSubview] = createSignal<TrajectorySubview>("process")

  // 这块面板自己有多宽，决定表和检查器能不能并排。
  const [root, setRoot] = createSignal<HTMLDivElement>()
  const [containerWidth, setContainerWidth] = createSignal(0)
  createResizeObserver(root, (rect) => setContainerWidth(Math.round(rect.width)))
  // 拖动检查器把手期间的宽度；没在拖就是 undefined，用 store 里存的。
  const [dragging, setDragging] = createSignal<number>()
  const inspectorWidth = () => clampInspectorWidth(dragging() ?? props.inspector.value.width, containerWidth())

  // 会话消息是一个原地追加的数组：先存进 memo 再读，memo 一直是同一个引用，下游不会跟着变。
  const base = createMemo(() => {
    const scope = { server: props.session.server.id, directory: props.session.directory }
    return buildRows(loadedMessages(props.session), (model) => ctx.pricing.get(model, scope))
  })

  // 子会话：先把这个会话的子会话清单读进来（`session.sync` 的 `children`），再把配上的子会话的消息各读一页。
  // 读过之后子会话的事件照常跟进，正在跑的子会话也是实时的。读失败只记日志：表照常显示，只是没有子调用行。
  createKeyed(
    () => key(),
    () => {
      const id = sessionID()
      if (!id) return
      void data()
        .session.sync(id, { children: true })
        .catch((error: unknown) => console.error("[trajectory] session.sync", error))
    },
  )
  const children = createMemo(() => {
    const id = sessionID()
    return id ? data().session.list().filter((session) => session.parentID === id) : []
  })
  /** 配上了调用行的子会话，按 id 排；清单变了才再读。一个都没有时给 undefined：空字符串也是一个有效的键，会拿着空 id 去读消息。 */
  const childIDs = createMemo(() => {
    const ids = [...subcallTargets(base(), sessionID() ?? "", children()).keys()].sort()
    return ids.length > 0 ? ids.join("\n") : undefined
  })
  createKeyed(
    () => childIDs(),
    (joined) => {
      void Promise.all(joined.split("\n").map((id) => data().session.message.sync(id))).catch((error: unknown) =>
        console.error("[trajectory] message.sync", error),
      )
    },
  )
  const subtools = createMemo(() =>
    buildSubcalls(base(), sessionID() ?? "", children(), (childID) => data().session.message.list(childID)),
  )
  /** 表里的全部行：父会话的行，加上插在对应调用行后面的子调用行。 */
  const rows = createMemo(() => withSubcalls(base(), subtools()))
  // 上次离开这个会话时留在哪、折叠成什么样；第一次打开为空。
  const remembered = props.scrollPositions.get(props.session.key)
  // 页内切到「决策复盘」再切回来时，折叠状态之外的当前位置也跟着记住。
  let lastTop = remembered?.top

  // 官方接口给的当前提示词（系统提示词分段、工具定义、窗口上限和当前模型）。
  // 来源键带最后一条消息的重读依据（`promptRevision`）：换了会话、来了新消息、最后一步流完各重读一次；
  // `latest` 在重读期间保留上一次的结果，同一个会话里表不闪。
  const usage = createLatest(
    () => {
      const id = sessionID()
      return id ? `${id}\n${promptRevision(loadedMessages(props.session).at(-1))}` : undefined
    },
    (_key, signal) => {
      const id = session().id
      if (!id) return Promise.resolve(undefined)
      return session().server.client.experimental.session.contextUsage(
        { sessionID: id, includeText: true, topItems: 1 },
        { signal },
      )
    },
  )
  // 只有 `sessionID` 对得上的返回体才是这个会话的：换会话后 `latest` 里留着的是上一个会话的。
  const prompt = createMemo(() => promptLoad(usage.latest, usage.error, sessionID()))
  const promptInfo = createMemo(() => {
    const load = prompt()
    return load.status === "ready" ? load.info : undefined
  })
  const promptFailed = () => prompt().status === "failed"

  // 折叠状态、概览条的时长开关和选中项都跟着会话走：存下会话的 key，换了会话就不算数。
  const [view, setView] = createStore<{
    fold: Fold
    /** 点「时间详情」后显示原来的三泳道时间轴；默认显示会话节奏带。 */
    detailTimeline: boolean
    /** 时间概览条按实际时长排列；false 时等宽。 */
    actualDuration: boolean
    /** 选中的行或请求，记着会话的 key；没选中是 undefined。 */
    selected: StoredSelection | undefined
    /** 概览条放大时看的那一段，记着会话的 key；没放大是 undefined。 */
    viewport: StoredViewport | undefined
    /** 概览条框选的区间，记着会话的 key；没框选是 undefined。 */
    focus: StoredFocus | undefined
  }>({
    fold: remembered ? copyFold(remembered.fold) : createFold(),
    detailTimeline: false,
    actualDuration: true,
    selected: undefined,
    viewport: undefined,
    focus: undefined,
  })

  /** 账本里展开了全文的思考/回复（键是 `行 id:think` 或 `行 id:reply`）；换了会话不算数。 */
  const [expandedText, setExpandedText] = createSignal<{ readonly key: string; readonly ids: readonly string[] }>({
    key: props.session.key,
    ids: [],
  })
  const expandedIDs = () => (expandedText().key === props.session.key ? expandedText().ids : EMPTY_IDS)
  const isTextExpanded = (id: string) => expandedIDs().includes(id)
  const toggleText = (id: string) =>
    setExpandedText((current) => {
      const ids = current.key === props.session.key ? current.ids : []
      return {
        key: props.session.key,
        ids: ids.includes(id) ? ids.filter((item) => item !== id) : [...ids, id],
      }
    })
  /** 现在有效的选中项：换了会话、或者选中的行（请求选中时是那个步骤行）已经不在表里，就不算数。 */
  const selection = createMemo<Selection | undefined>(() => {
    const current = view.selected
    if (current?.key !== props.session.key) return undefined
    return rows().some((row) => row.id === current.selection.id) ? current.selection : undefined
  })
  /** 选中的行：请求选中时就是那一步的行。 */
  const selectedRow = createMemo(() => {
    const current = selection()
    return current ? rows().find((row) => row.id === current.id) : undefined
  })
  const selectedRowID = createMemo(() => selectedRow()?.id)
  /** 现在有效的视口和框选：换了会话就不算数。 */
  const viewport = createMemo(() => (view.viewport?.key === props.session.key ? view.viewport.value : undefined))
  const focus = createMemo<FocusRange | undefined>(() => (view.focus?.key === props.session.key ? view.focus.value : undefined))
  const setViewport = (value: Viewport | undefined) => setView("viewport", value ? { key: props.session.key, value } : undefined)
  const setFocus = (value: FocusRange | undefined) => setView("focus", value ? { key: props.session.key, value } : undefined)

  const fold = (target: FoldTarget) => {
    setView("fold", (current: Fold) => toggleFold(current, target))
    // 行数变了，虚拟列表会把当前行留在原处；等它改完再记，下次回来才是同一个位置。
    queueMicrotask(() => remember(scroller()?.scrollTop ?? 0, follow()))
  }
  /** 切到完整过程（`open`）或只看思考（`folded`）；切视图时清掉单步的临时展开。 */
  const setCalls = (calls: Fold["calls"]) => {
    setView("fold", (current: Fold) => setCallsMode(current, calls))
    queueMicrotask(() => remember(scroller()?.scrollTop ?? 0, follow()))
  }
  /** 一条调用行所在的步骤行：`tool/<消息>/<片段>` 属于 `step/<消息>`。 */
  const stepOfCall = (call: string) => `step/${call.slice("tool/".length, call.lastIndexOf("/"))}`
  const visible = createMemo(() => visibleRows(rows(), view.fold))
  const turnIDs = createMemo(() => rows().filter((row) => row.kind === "turn").map((row) => row.id))

  // 筛选。匹配规则在 filter.ts；这里建索引、把状态机接上输入框和虚拟列表。
  const [filter, setFilter] = createSignal<FilterState>(createFilterState())
  const filtering = () => filter().status === "on"
  /** 要滚到哪一行、第几次：同一条命中再滚一次也要再滚，所以带序号。 */
  const [reveal, setReveal] = createSignal<RevealTarget>()
  /** 表里全部的行在分面上的值和文字：新消息、加载更早的页、子调用的变化都会重建。 */
  const index = createMemo(() => {
    const parent = loadedMessages(props.session)
    const skills = new Map(skillUses(parent, PARENT_ROWS))
    const parts = searchableParts(parent, PARENT_ROWS)
    const children = new Set(subtools().flatMap((row) => (row.kind === "subtool" ? [row.sessionID] : [])))
    for (const sessionID of children) {
      const idOf = childRows(sessionID)
      const messages = data().session.message.list(sessionID)
      for (const [rowID, uses] of skillUses(messages, idOf)) skills.set(rowID, uses)
      parts.push(...searchableParts(messages, idOf))
    }
    return indexRows(rows(), skills, parts)
  })
  /** 符合条件的行，按表里的先后。 */
  const hits = createMemo(() => {
    const state = filter()
    return state.status === "on" ? filterRows(index(), state.terms) : EMPTY_IDS
  })
  /** 揭示一行：被折叠或预览藏起来的先展开，再让虚拟列表滚过去；`align` 是 `start` 时滚到列表头部。 */
  const revealRow = (rowID: string, align: "auto" | "start" = "auto") => {
    let turn: string | undefined
    for (const row of rows()) {
      if (row.kind === "turn") turn = row.id
      if (row.id === rowID) break
    }
    let next = view.fold
    if (turn && (next.turns === "open") === next.turnExceptions.includes(turn)) {
      next = toggleFold(next, { kind: "turn", id: turn })
    }
    const target = rows().find((row) => row.id === rowID)
    const call = target?.kind === "subtool" ? target.call : rowID
    // 工具行和它下面的子调用行都要那一步的调用开着才看得到；子调用行还要那次调用的子调用开着。
    if (call?.startsWith("tool/")) {
      const stepID = stepOfCall(call)
      const parentVisible = () => visibleRows(rows(), next).some((row) => row.id === call)
      if (!parentVisible()) {
        const shown = (next.calls === "open") !== next.callExceptions.includes(stepID)
        if (!shown) next = toggleFold(next, { kind: "step", id: stepID })
        // 完整过程里一步默认只露前几条行动：目标在后面就先点开「还有 N 次行动」。
        if (!parentVisible() && next.calls === "open" && !next.callExpanded.includes(stepID)) {
          next = toggleFold(next, { kind: "more", id: stepID })
        }
      }
      if (rowID.startsWith("subtool/") && (next.subcalls === "open") === next.subcallExceptions.includes(call)) {
        next = toggleFold(next, { kind: "call", id: call })
      }
    }
    if (next !== view.fold) {
      setView("fold", next)
      queueMicrotask(() => remember(scroller()?.scrollTop ?? 0, follow()))
    }
    setReveal({ id: rowID, n: (reveal()?.n ?? 0) + 1, align })
  }
  /** 筛选开始前列表在哪：关掉筛选后回到那里。 */
  let resumeTop: number | undefined
  const dispatchFilter = (event: FilterEvent) => {
    const current = filter()
    const next = transitionFilter(current, event)
    if (next.state === current) return
    if (current.status === "off" && next.state.status === "on") resumeTop = scroller()?.scrollTop
    setFilter(next.state)
    for (const effect of next.effects) {
      // 换了一个查询：从第一条命中看起。筛选不看折叠，不用先展开。
      if (effect === "reveal-first") {
        const first = hits()[0]
        if (first !== undefined) setReveal({ id: first, n: (reveal()?.n ?? 0) + 1, align: "auto" })
      }
    }
    // 等列表按全部的行重新排好再回去。
    if (current.status === "on" && next.state.status === "off" && resumeTop !== undefined) {
      const top = resumeTop
      requestAnimationFrame(() => {
        const element = scroller()
        if (element) element.scrollTop = top
      })
    }
  }
  onCleanup(() => setFilter(transitionFilter(filter(), { type: "disposed" }).state))
  /**
   * 表里显示的行：没在筛选就是折叠后的全部行；在筛选只留符合条件的行。
   * 筛选不看折叠：折着的轮次里的命中也列出来，芯片上的数和表里的行才对得上。
   */
  const displayedRows = createMemo(() => {
    if (!filtering()) return visible()
    const matched = new Set(hits())
    return rows().filter((row) => matched.has(row.id))
  })
  /** 符合条件的行集合；没在筛选就是 undefined。概览条用它淡出别的条。 */
  const hitIDs = createMemo<ReadonlySet<string> | undefined>(() => (filtering() ? new Set(hits()) : undefined))
  /** 每一行在它所属的步骤组里的位置：间距、竖轨和左边那条琥珀线靠它连起来。 */
  const decorations = createMemo(() => rowDecorations(displayedRows()))
  /** 工具栏上的统计：这份会话有多少轮、多少步、多少次行动。 */
  const stats = createMemo(() => {
    let turns = 0
    let steps = 0
    let actions = 0
    for (const row of rows()) {
      if (row.kind === "turn") turns++
      else if (row.kind === "step") steps++
      else if (row.kind === "tool" || row.kind === "subtool") actions++
    }
    return { turns, steps, actions }
  })

  const [scroller, setScroller] = createSignal<HTMLDivElement>()
  /** 切换页内视图；换过去后把焦点放到新视图里选中的页签上，键盘用户不会掉回页面开头。 */
  const switchView = (next: TrajectorySubview) => {
    if (subview() === next) return
    setSubview(next)
    if (next === "review") setScroller(undefined)
    queueMicrotask(() => {
      root()?.querySelector<HTMLElement>('.rv-view-tab[aria-selected="true"]')?.focus({ preventScroll: true })
    })
  }
  // 上次离开时在往上读，就仍然算暂停：回来时接着那个位置，不跟着最新一行走。
  const [follow, setFollow] = createSignal<FollowState>(
    remembered?.following === false ? { status: "paused" } : { status: "following" },
  )
  /** 筛选时列表不跟着底部走：命中从第一条看起，新消息来了也不跳。 */
  const listFollow = createMemo<FollowState>(() => (filtering() ? PAUSED : follow()))
  const remember = (top: number, state: FollowState) => {
    lastTop = top
    props.scrollPositions.set(props.session.key, {
      top,
      following: state.status === "following",
      fold: copyFold(view.fold),
    })
  }
  // 虚拟列表挂上之后给出滚到最后一行的方法；用户点「回到底部」时调用。
  let scrollToEnd: (() => void) | undefined
  const backToBottom = () =>
    batch(() => {
      setFollow({ status: "following" })
      scrollToEnd?.()
    })

  /** 还有更早的页，而且没有一页正在读。 */
  const canLoadOlder = () => {
    const id = sessionID()
    return !!id && data().session.message.more(id) && !data().session.message.loading(id)
  }

  /** 读更早的一页。滚到顶部、或整张表还没填满视口时调用。 */
  const loadOlder = () => {
    const id = sessionID()
    if (!id || !canLoadOlder()) return
    const before = loadedMessages(props.session)[0]?.id
    void data()
      .session.message.loadMore(id)
      .then(() => {
        // 这一页可能还是从一轮中间开始：接着读，直到这一轮的 turn 行出现。
        // 没有更早的消息进来说明这页没落地，别再追。
        if (!scroller()?.isConnected) return
        if (loadedMessages(props.session)[0]?.id === before) return
        if (leadingTurnNeedsParent(rows())) queueMicrotask(loadOlder)
      })
      .catch((error: unknown) => console.error("[trajectory] loadMore", error))
  }

  const onScroll = () => {
    const element = scroller()
    if (!element) return
    // 读在前，写在后：滚动事件里不先改样式再读几何。
    const distance = element.scrollHeight - element.scrollTop - element.clientHeight
    const nearTop = element.scrollTop < 240
    const next = transitionFollow(follow(), { type: "scrolled", distance }).state

    setFollow(next)
    // 筛选时的位置不是这个会话「看到哪儿」的位置，不记。
    if (!filtering()) remember(element.scrollTop, next)
    if (nearTop) loadOlder()
  }

  /** 点了一行或一个请求：和当前选中的一样就取消选中（再点一下回到什么都没选）。 */
  const select = (selection: Selection) =>
    batch(() => {
      // 点了行或请求：概览条回到整个会话（或选中的那一轮），框选取消。
      setView("selected", toggleSelection(view.selected, props.session.key, selection))
      setView("focus", undefined)
    })
  /** 单击只选中：调用展开交给双击和工具栏。 */
  const selectRow = (row: Row) => select({ kind: "row", id: row.id })
  /** 点了一个请求圆点：选中的是那一步的请求（`id` 是步骤行的 id）。 */
  const selectRequest = (row: Row) => select({ kind: "request", id: row.id })
  /** 选中一行并滚过去（概览条、检查器、节奏带里的跳转）：被折叠藏起来的先展开；`align` 为 `start` 时贴到列表顶部。 */
  const selectAndReveal = (rowID: string, align: "auto" | "start" = "auto") => {
    select({ kind: "row", id: rowID })
    revealRow(rowID, align)
  }

  /** 每一行属于第几轮：选中的行对应的轮次、节奏带的高亮都要用。 */
  const sections = createMemo(() => turnSections(rows()))
  /** 选中记录的轮次分区。 */
  const selectedSection = createMemo(() => {
    const row = selectedRow()
    return row ? sections().get(row.id) : undefined
  })
  /** 选中记录所在的轮次号；没有选中就是 null。 */
  const activeTurn = createMemo(() => selectedSection()?.turn ?? null)
  /**
   * 时间概览条锁定的是第几轮：选中了某一轮里的行就只画这一轮，看得清这一轮的节奏；
   * 没选中、或者选中的行在轮次之间（不属于任何一轮）时是 undefined，画整个会话。
   */
  const overviewTurn = createMemo(() => {
    const turn = activeTurn()
    return turn === null ? undefined : turn
  })
  /** 时间概览条的泳道条：用全部行算，不是只显示的行；锁定某一轮时只用那一轮的行。 */
  const overviewRows = createMemo(() => {
    const turn = overviewTurn()
    return turn === undefined ? rows() : turnRows(rows(), turn)
  })
  const spans = createMemo(() => timelineSpans(overviewRows()))
  /** 框选之外的行（有泳道条、却整根都在区间外）；没框选是空集。 */
  const outsideFocus = createMemo(() => {
    const range = focus()
    if (!range) return EMPTY_IDS
    const inside = new Set<string>()
    for (const span of spans()) if (span.end >= range.start && span.start <= range.end) inside.add(span.rowID)
    return spans()
      .map((span) => span.rowID)
      .filter((rowID) => !inside.has(rowID))
  })

  /**
   * 一轮里的记录数：轮次行自己加上这一轮的其余行。摘要行不算；
   * 系统提示词行在所有轮次之前，轮不到它。双击折一轮之前先数一数，只有一条记录的轮次不值得折。
   */
  const recordsInTurn = (turnID: string): number => {
    let count = 0
    let inside = false
    for (const row of rows()) {
      if (row.kind === "turn") inside = row.id === turnID
      if (!inside || row.kind === "summary") continue
      count++
    }
    return count
  }

  const toggleTurn = (turnID: string) => fold({ kind: "turn", id: turnID })
  const toggleCalls = (stepID: string) => fold({ kind: "step", id: stepID })
  const toggleSubcalls = (callID: string) => fold({ kind: "call", id: callID })

  const openContext = () => ctx.layout.open(CONTEXT_PANEL, props.session)

  const mode = createMemo(() => layoutMode(containerWidth(), selection() !== undefined))

  // 拖动期间挂在把手上的监听的收尾；组件卸载时如果还在拖，在这里清掉。
  let stopDrag: (() => void) | undefined
  onCleanup(() => stopDrag?.())

  /**
   * 拖检查器自己的把手：按住后宽度是面板右边缘到指针的距离，松手时记进 store。
   * 监听挂在对 DOM 的把手上，指针捕获让指针出了面板也继续收到事件。
   */
  const onResizeStart = (event: PointerEvent & { currentTarget: HTMLElement }) => {
    event.preventDefault()
    // 上一次拖动还没收尾（比如换了指针）：先原样收掉，别把两套监听叠在一起。
    if (stopDrag) {
      stopDrag()
      stopDrag = undefined
      setDragging(undefined)
    }
    const handle = event.currentTarget
    const panel = handle.parentElement
    if (!panel) return
    handle.setPointerCapture(event.pointerId)
    const right = panel.getBoundingClientRect().right
    const move = (moveEvent: PointerEvent) => {
      setDragging(clampInspectorWidth(right - moveEvent.clientX, containerWidth()))
    }
    const finish = () => {
      stopDrag?.()
      stopDrag = undefined
      const width = dragging()
      setDragging(undefined)
      if (width !== undefined) {
        props.inspector.update((draft) => {
          draft.width = width
        })
      }
    }
    handle.addEventListener("pointermove", move)
    handle.addEventListener("pointerup", finish)
    handle.addEventListener("pointercancel", finish)
    stopDrag = () => {
      handle.removeEventListener("pointermove", move)
      handle.removeEventListener("pointerup", finish)
      handle.removeEventListener("pointercancel", finish)
    }
  }
  /** 双击把手：恢复默认宽度。 */
  const onResizeReset = () => {
    props.inspector.update((draft) => {
      draft.width = INSPECTOR_DEFAULT
    })
  }

  return (
    <div ref={setRoot} class="trj-root relative flex h-full min-h-0 min-w-0 flex-col">
      <Show
        when={subview() === "process"}
        fallback={
          <DecisionReviewView session={props.session} onViewChange={switchView} />
        }
      >
        <div class="rv-switch-row">
          <ViewSwitch view="process" onChange={switchView} />
        </div>
        <Show
          when={rows().length > 0}
          fallback={
            <div role="status" class="px-3 py-6 text-center text-12-regular text-text-weak">
              {ctx.t("row.empty")}
            </div>
          }
        >
        <Toolbar
          quiet={view.fold.calls === "folded"}
          onModeChange={(quiet) => setCalls(quiet ? "folded" : "open")}
          turnsFolded={allTurnsFolded(view.fold, turnIDs())}
          onToggleTurns={() => fold({ kind: "all", turns: turnIDs() })}
          subcallsFolded={view.fold.subcalls === "folded"}
          onToggleSubcalls={() => fold({ kind: "subcalls" })}
          detailTimeline={view.detailTimeline}
          onToggleDetailTimeline={() => setView("detailTimeline", (value) => !value)}
          actualDuration={view.actualDuration}
          onActualDurationChange={(value) =>
            batch(() => {
              // 等宽排列没有缩放和框选。
              setView("actualDuration", value)
              setView("viewport", undefined)
              setView("focus", undefined)
            })
          }
          stats={stats()}
          filter={filter()}
          onFilter={dispatchFilter}
          index={index}
          count={() => (filtering() ? hits().length : undefined)}
        />
        <Show
          when={view.detailTimeline}
          fallback={
            <Rhythm
              rows={rows()}
              activeTurn={activeTurn()}
              onGoToTurn={(turnID) => revealRow(turnID, "start")}
              onSelectStep={(stepID) => selectAndReveal(stepID, "start")}
              onSelectAction={(actionID) => selectAndReveal(actionID, "start")}
            />
          }
        >
          <Overview
            spans={spans()}
            turn={overviewTurn()}
            turnStarts={overviewTurn() === undefined ? turnStarts(rows()) : NO_TURNS}
            actualDuration={view.actualDuration}
            selectedID={selectedRowID()}
            hitIDs={hitIDs()}
            onSelect={selectAndReveal}
            onReveal={revealRow}
            viewport={viewport()}
            focus={focus()}
            onViewportChange={setViewport}
            onFocusChange={setFocus}
          />
        </Show>
        {/* 账本和检查器的分栏；盖住账本时检查器以这里定位。 */}
        <div class="relative flex min-h-0 flex-1">
          <div class="trj-container relative flex min-w-0 flex-1 flex-col" classList={{ invisible: mode() === "cover" }}>
            <div ref={setScroller} class="min-h-0 flex-1 overflow-y-auto" data-scrollable onScroll={onScroll} tabIndex={-1}>
              <Show when={scroller()} keyed>
                {(element) => (
                  <VirtualList
                    scroller={element}
                    rows={displayedRows}
                    decor={decorations}
                    follow={listFollow}
                    selected={selectedRowID}
                    expandedText={isTextExpanded}
                    onToggleText={toggleText}
                    onSelect={selectRow}
                    onRequest={selectRequest}
                    onToggleTurn={toggleTurn}
                    onToggleCalls={toggleCalls}
                    onExpandCalls={(stepID) => fold({ kind: "more", id: stepID })}
                    onToggleSubcalls={toggleSubcalls}
                    recordsInTurn={recordsInTurn}
                    onScrollToEndReady={(run) => (scrollToEnd = run)}
                    canLoadOlder={canLoadOlder}
                    onLoadOlder={loadOlder}
                    allRows={() => rows().length}
                    leadingNeedsParent={() => leadingTurnNeedsParent(rows())}
                    restoreTop={follow().status === "paused" ? lastTop : undefined}
                    reveal={reveal}
                    outside={outsideFocus}
                   />
                )}
              </Show>
              {/* 筛选把所有的行都筛掉了：列表是空的，写明是筛选的结果，不是会话没有记录。 */}
              <Show when={filtering() && displayedRows().length === 0}>
                <div role="status" class="px-3 py-6 text-center text-12-regular text-text-weak">
                  {ctx.t("toolbar.filterEmpty")}
                </div>
              </Show>
            </div>
            {/* 只在读者离开底部时出现：一眼看得见的最新几行不在屏幕里了。筛选时列表不跟随，所以一直在。 */}
            <Show when={listFollow().status === "paused"}>
              <button
                type="button"
                data-component="trajectory-bottom"
                aria-label={ctx.t("scroll.bottom")}
                class="absolute right-3 bottom-3 flex h-7 items-center gap-1 rounded-full border border-border-base bg-background-base px-2.5 text-11-medium text-text-base shadow-[var(--v2-elevation-raised)] hover:bg-background-weak"
                onClick={backToBottom}
              >
                <Icon name="arrow-down-to-line" />
                {ctx.t("scroll.bottom")}
              </button>
            </Show>
          </div>
          {/* 检查器：只在选中了记录或请求时出现；窄到放不下并排时盖住账本。 */}
          <Show when={selectedRow() !== undefined && mode() !== "list"}>
            <div
              class="shrink-0"
              classList={{ "absolute inset-0 z-10": mode() === "cover" }}
              style={{ width: mode() === "side" ? `${inspectorWidth()}px` : undefined }}
            >
              <Inspector
                session={session}
                row={selectedRow()}
                section={selectedSection()}
                view={selection()?.kind === "request" ? "request" : "record"}
                prompt={promptInfo()}
                promptFailed={promptFailed()}
                onSelectRow={selectAndReveal}
                onClose={() => setView("selected", undefined)}
                onOpenContext={openContext}
                onResizeStart={onResizeStart}
                onResizeReset={onResizeReset}
              />
            </div>
          </Show>
        </div>
        </Show>
      </Show>
    </div>
  )
}

/**
 * 虚拟列表。只在滚动容器已经挂上之后创建：虚拟列表要靠监听容器的滚动来决定画哪些行，
 * 容器还不存在时创建的列表收不到滚动，行会一直停在顶部。
 */
function VirtualList(props: {
  scroller: HTMLDivElement
  rows: () => Row[]
  /** 每一行在所属步骤组里的位置；key 是行的 id。 */
  decor: () => ReadonlyMap<string, RowDecor>
  follow: () => FollowState
  selected: () => string | undefined
  /** 思考或回复的全文展开了没有；键是 `行 id:think` / `行 id:reply`。 */
  expandedText: (key: string) => boolean
  onToggleText: (key: string) => void
  onSelect: (row: Row) => void
  onRequest: (row: Row) => void
  onToggleTurn: (turnID: string) => void
  onToggleCalls: (stepID: string) => void
  /** 完整过程里点开「还有 N 次行动」：列出这一步剩下的行动。 */
  onExpandCalls: (stepID: string) => void
  /** 翻一次调用的子调用（`callID` 是那次调用行的 id）。 */
  onToggleSubcalls: (callID: string) => void
  /** 一轮里的记录数：双击折一轮之前，账本先看这一轮是不是不止一条。 */
  recordsInTurn: (turnID: string) => number
  /** 交出滚到最后一行的方法；「回到底部」在滚动处理器里调用它。 */
  onScrollToEndReady: (run: () => void) => void
  canLoadOlder: () => boolean
  onLoadOlder: () => void
  /** 折叠之前的总行数：判断"数据本来就少"还是"只是被折叠藏起来了"。 */
  allRows: () => number
  /** 窗口从一轮中间开始：第一轮上面还有这一轮的正文，需要再读更早的页。 */
  leadingNeedsParent: () => boolean
  /** 上次离开时的滚动位置；读者当时在底部就没有这一项。 */
  restoreTop: number | undefined
  /** 要滚到的行；每次换一个新对象，同一个再滚一次也换新。 */
  reveal: () => RevealTarget | undefined
  /** 框选之外的行的 id；没框选是空数组。 */
  outside: () => readonly string[]
}) {
  // 只把已经进文档、有了所属窗口的容器交给虚拟列表：`ref` 执行时元素还没插入，`ownerDocument.defaultView` 是 null，
  // 虚拟列表会因此拿不到 `targetWindow`，静默跳过滚动监听和尺寸观察，之后也不补挂（容器换了才重挂）。
  // 这个判断必须走 signal：`props.scroller` 是普通值，直接读 `isConnected` 没人追踪，挂载后不会重新交给虚拟列表。
  const hasWindow = (element: HTMLDivElement) => element.isConnected && element.ownerDocument.defaultView !== null
  const [attached, setAttached] = createSignal(hasWindow(props.scroller))
  let frame = 0
  const checkAttached = () => {
    if (hasWindow(props.scroller)) setAttached(true)
    else frame = requestAnimationFrame(checkAttached)
  }
  onMount(checkAttached)
  onCleanup(() => cancelAnimationFrame(frame))

  const virtualizer = createVirtualizer<HTMLDivElement, HTMLDivElement>({
    get count() {
      return props.rows().length
    },
    getScrollElement: () => (attached() ? props.scroller : null),
    // 行高按内容逐行测量（`measureElement`），这里只给一个估高，免得第一帧滚动条从零跳。
    estimateSize: (index) => {
      const row = props.rows()[index]
      return row ? estimateRowHeight(row) : ROW_HEIGHT
    },
    overscan: 12,
    get getItemKey() {
      const items = props.rows()
      return (index: number) => items[index]?.id ?? index
    },
  })

  // 刚打开、行数变化后各看一次：窗口从一轮中间开始就先补上这一轮的开头；否则整张表不满一屏时
  // 没有滚动条，也就永远触发不了加载更早的页。
  const loadMissingHistory = () => {
    if (!props.canLoadOlder()) return
    if (props.leadingNeedsParent()) {
      props.onLoadOlder()
      return
    }
    const element = props.scroller
    if (!element.isConnected || element.clientHeight === 0) return
    // 数据本身要真的不够一屏。折叠把行藏起来时整张表看着短，但不该顺手去抓更早的页。
    if (props.allRows() * ROW_HEIGHT >= element.clientHeight) return
    if (element.scrollHeight > element.clientHeight) return
    props.onLoadOlder()
  }

  // 刚出现时读者在底部附近，所以直接滚到最新的一行。滚的是虚拟列表自己的偏移，
  // 它记下的 scrollOffset 和容器一致。
  onMount(() => {
    props.onScrollToEndReady(() => virtualizer.scrollToEnd())
    // 接着上次的位置；第一次打开、或上次就在底部，才滚到最新一行。
    if (props.follow().status === "following") virtualizer.scrollToEnd()
    else if (props.restoreTop !== undefined) props.scroller.scrollTop = props.restoreTop
    loadMissingHistory()
  })

  // 行数变了（新消息、新记录、折叠）且读者在底部，才滚到底；读者往上翻了就不动。
  createKeyed(
    () => props.rows().length,
    (count) => {
      const next = transitionFollow(props.follow(), { type: "rows.changed" })
      if (next.effects.includes("scroll-to-end")) {
        queueMicrotask(() => virtualizer.scrollToIndex(count - 1, { align: "end" }))
      }
      queueMicrotask(loadMissingHistory)
    },
  )

  // 搜索要揭示一行：按它在当前显示的行里的下标滚过去。行还没展开时调用方已经先展开了折叠。
  createKeyed(
    () => props.reveal(),
    (target) => {
      const index = props.rows().findIndex((row) => row.id === target.id)
      if (index >= 0) virtualizer.scrollToIndex(index, { align: target.align })
    },
  )

  const outsideSet = createMemo(() => new Set(props.outside()))

  return (
    <div class="relative" style={{ height: `${virtualizer.getTotalSize()}px` }}>
      <For each={virtualizer.getVirtualItems()}>
        {(item) => {
          const row = () => props.rows()[item.index]
          return (
            <Show when={row()}>
              {(current) => (
                <VirtualRow index={item.index} start={item.start} virtualizer={virtualizer}>
                  <LedgerRow
                    row={current()}
                    decor={props.decor().get(current().id) ?? SINGLE_DECOR}
                    selected={current().id === props.selected()}
                    outside={outsideSet().has(current().id)}
                    expandedText={props.expandedText}
                    onToggleText={props.onToggleText}
                    onSelect={props.onSelect}
                    onRequest={props.onRequest}
                    onToggleTurn={props.onToggleTurn}
                    onToggleCalls={props.onToggleCalls}
                    onExpandCalls={props.onExpandCalls}
                    onToggleSubcalls={props.onToggleSubcalls}
                    recordsInTurn={props.recordsInTurn}
                  />
                </VirtualRow>
              )}
            </Show>
          )
        }}
      </For>
    </div>
  )
}

/**
 * 虚拟列表的一格外壳：绝对定位到 `start`，并把自己交给虚拟列表逐行测量。
 * 交给测量必须等元素进文档、`data-index` 已经写上之后（`onMount`），否则虚拟列表认不出这是第几行。
 */
function VirtualRow(props: {
  index: number
  start: number
  virtualizer: ReturnType<typeof createVirtualizer<HTMLDivElement, HTMLDivElement>>
  children: JSX.Element
}) {
  let element!: HTMLDivElement
  onMount(() => props.virtualizer.measureElement(element))
  onCleanup(() => props.virtualizer.measureElement(null))
  return (
    <div
      ref={element}
      data-index={props.index}
      class="absolute inset-x-0 top-0"
      style={{ transform: `translateY(${props.start}px)` }}
    >
      {props.children}
    </div>
  )
}
