import { batch, createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js"
import { createStore } from "solid-js/store"
import { createVirtualizer } from "@tanstack/solid-virtual"
import { createResizeObserver } from "@solid-primitives/resize-observer"
import { Icon } from "@opt-harness/ui/icon"
import { createKeyed, usePlugin, type MountedSession, type Persisted } from "@opencode/plugin/gui"
import type definition from "./index"
import Inspector from "./inspector"
import { LedgerRow } from "./ledger"
import { clampInspectorWidth, INSPECTOR_DEFAULT, layoutMode } from "./layout"
import { Overview } from "./overview"
import {
  allTurnsFolded,
  copyFold,
  createFold,
  leadingTurnNeedsParent,
  selectRecords,
  toggleFold,
  transitionFollow,
  turnSections,
  visibleRows,
  type Fold,
  type FoldTarget,
  type FollowState,
  type RecordsState,
  type RowSection,
} from "./machine"
import { loadedMessages } from "./tracker"
import { buildRows, type Row, type TrackedRequest } from "./rows"
import { syncRecords } from "./records"
import {
  createSearchState,
  findMatches,
  normalizeQuery,
  searchableParts,
  transitionSearch,
  type SearchEvent,
  type SearchState,
} from "./search"
import { timelineSpans, turnStarts } from "./timeline"
import { Toolbar } from "./toolbar"

const ROW_HEIGHT = 30
const EMPTY_IDS: readonly string[] = []

/** 「上下文」页签的面板键：`<插件 id>:<面板 id>`。 */
const CONTEXT_PANEL = "context:main"

/** 一次选中：表里的一行，或一个请求（按它在会话里的记录序号）。 */
type Selection = { readonly kind: "row"; readonly id: string } | { readonly kind: "request"; readonly seq: number }

/** 一行的高度：摘要行 20，只有请求的行 0，其余 30。虚拟列表按行估高，行自己占满外层的格子。 */
function rowHeight(row: Row): number {
  if (row.kind === "summary") return 20
  if (row.kind === "event" && row.label === "request" && row.request !== undefined) return 0
  return ROW_HEIGHT
}

/** 每个会话离开轨迹页时的样子，存活在插件实例里：侧栏页签切走会卸掉整块。 */
export type ScrollMemory = {
  readonly top: number
  readonly following: boolean
  readonly fold: Fold
}

export type ScrollPositions = Map<string, ScrollMemory>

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

  // 这块面板自己有多宽，决定表和检查器能不能并排。
  const [root, setRoot] = createSignal<HTMLDivElement>()
  const [containerWidth, setContainerWidth] = createSignal(0)
  createResizeObserver(root, (rect) => setContainerWidth(Math.round(rect.width)))
  // 拖动检查器把手期间的宽度；没在拖就是 undefined，用 store 里存的。
  const [dragging, setDragging] = createSignal<number>()
  const inspectorWidth = () => clampInspectorWidth(dragging() ?? props.inspector.value.width, containerWidth())

  // 会话消息是一个原地追加的数组：先存进 memo 再读，memo 一直是同一个引用，下游不会跟着变。
  // 两个读者因此都直接读 store，滚动加载和流式追加才会进到表里。
  const records = syncRecords(session, () => loadedMessages(props.session).at(-1)?.id)
  const recordsMissing = () => records.state().status === "missing"
  const rows = createMemo(() => buildRows(loadedMessages(props.session), selectRecords(records.state())))
  // 上次离开这个会话时留在哪、折叠成什么样；第一次打开为空。
  const remembered = props.scrollPositions.get(props.session.key)

  // 折叠状态、概览条的时长开关和选中项都跟着会话走：存下会话的 key，换了会话就不算数。
  const [view, setView] = createStore<{
    fold: Fold
    /** 时间概览条按实际时长排列；false 时等宽。 */
    actualDuration: boolean
    selected: { key: string; selection: Selection } | undefined
  }>({
    fold: remembered ? copyFold(remembered.fold) : createFold(),
    actualDuration: true,
    selected: undefined,
  })
  /** 现在有效的选中项：换了会话、或者选中的行/请求已经不在表里，就不算数。 */
  const selection = createMemo<Selection | undefined>(() => {
    const current = view.selected
    if (current?.key !== props.session.key) return undefined
    const target = current.selection
    if (target.kind === "row") return rows().some((row) => row.id === target.id) ? target : undefined
    return rows().some((row) => "request" in row && row.request?.seq === target.seq) ? target : undefined
  })
  const selectedSeq = createMemo(() => {
    const current = selection()
    return current?.kind === "request" ? current.seq : undefined
  })
  const selectedRow = createMemo(() => {
    const current = selection()
    if (current?.kind !== "row") return undefined
    return rows().find((row) => row.id === current.id)
  })
  const selectedRowID = createMemo(() => selectedRow()?.id)
  /** 选中的请求：步骤行或事件行上带的那次请求（`request.seq` 相等）。 */
  const selectedRequest = createMemo(() => {
    const seq = selectedSeq()
    if (seq === undefined) return undefined
    for (const row of rows()) {
      if ("request" in row && row.request?.seq === seq) return row.request
    }
    return undefined
  })
  /** 选中的请求对应的步骤行 id；只有事件行对得上（请求没落下助手消息）就是 undefined。 */
  const requestStepID = createMemo(() => {
    const seq = selectedSeq()
    if (seq === undefined) return undefined
    for (const row of rows()) {
      if (row.kind === "step" && row.request?.seq === seq) return row.id
    }
    return undefined
  })
  /** 选中的请求重试了几次：同一条请求连续发出的记录数减一；对不上事件行就是 undefined。 */
  const requestRetries = createMemo(() => {
    const seq = selectedSeq()
    if (seq === undefined) return undefined
    for (const row of rows()) {
      if (row.kind === "event" && row.label === "request" && row.request?.seq === seq) return (row.count ?? 1) - 1
    }
    return undefined
  })
  /** 工具行自己没有 `request`：Schema 页签改用它所属步骤（同一个 messageID 的 step 行）那次请求的头部。 */
  const headHash = createMemo(() => {
    const row = selectedRow()
    if (row?.kind !== "tool") return undefined
    for (const candidate of rows()) {
      if (candidate.kind === "step" && candidate.messageID === row.messageID) return candidate.request?.head
    }
    return undefined
  })

  const fold = (target: FoldTarget) => {
    setView("fold", (current: Fold) => toggleFold(current, target))
    // 行数变了，虚拟列表会把当前行留在原处；等它改完再记，下次回来才是同一个位置。
    queueMicrotask(() => remember(scroller()?.scrollTop ?? 0, follow()))
  }
  /** 一步的工具调用现在列不列出来：跟着整体开关，被单独翻过的步骤相反。 */
  const callsShown = (step: string) => (view.fold.calls === "open") !== view.fold.callExceptions.includes(step)
  const visible = createMemo(() => visibleRows(rows(), view.fold))
  const turnIDs = createMemo(() => rows().filter((row) => row.kind === "turn").map((row) => row.id))

  // 搜索。匹配规则在 search.ts；这里只把状态机接上输入框和虚拟列表。
  const [search, setSearch] = createSignal<SearchState>(createSearchState())
  const [searchInput, setSearchInput] = createSignal<HTMLInputElement>()
  /** 要滚到哪一行、第几次：同一条命中再按回车也要再滚一次，所以带序号。 */
  const [reveal, setReveal] = createSignal<{ readonly id: string; readonly n: number }>()
  const parts = createMemo(() => searchableParts(loadedMessages(props.session)))
  const matchesFor = (value: string) => findMatches(parts(), normalizeQuery(value))
  const searchQuery = () => {
    const state = search()
    return state.status === "open" ? state.query : ""
  }
  const searchHits = createMemo(() => {
    const query = searchQuery()
    return query ? findMatches(parts(), query) : EMPTY_IDS
  })
  const searchActive = () => {
    const state = search()
    return state.status === "open" ? state.rowIDs[state.active] : undefined
  }
  /** 揭示一行：被折叠藏起来的先展开，再让虚拟列表滚过去。 */
  const revealRow = (rowID: string) => {
    let turn: string | undefined
    for (const row of rows()) {
      if (row.kind === "turn") turn = row.id
      if (row.id === rowID) break
    }
    const current = view.fold
    if (turn && (current.turns === "open") === current.turnExceptions.includes(turn)) fold({ kind: "turn", id: turn })
    if (rowID.startsWith("tool/") && !callsShown(`step/${rowID.slice("tool/".length, rowID.lastIndexOf("/"))}`)) {
      fold({ kind: "step", id: `step/${rowID.slice("tool/".length, rowID.lastIndexOf("/"))}` })
    }
    setReveal({ id: rowID, n: (reveal()?.n ?? 0) + 1 })
  }
  const dispatchSearch = (event: SearchEvent) => {
    const current = search()
    // 工具栏的搜索框常驻，没有单独的「打开搜索」按钮：关闭状态下收到输入，先过渡到 open 再处理这条事件
    // （打开时的 focus-input 效果不要，焦点本来就在输入框里）。Escape 发的 close 照旧。
    const base =
      current.status === "closed" && event.type === "query.changed"
        ? transitionSearch(current, { type: "open" }).state
        : current
    const next = transitionSearch(base, event)
    if (next.state === base && base === current) return
    setSearch(next.state)
    for (const effect of next.effects) {
      if (effect.type === "focus-input") searchInput()?.focus()
      else if (effect.type === "blur-input") searchInput()?.blur()
      else revealRow(effect.rowID)
    }
  }
  // 来了新消息、加载了更早的页：命中的行会变，交给状态机决定当前位置保不保。
  createKeyed(
    () => (searchQuery() ? searchHits() : undefined),
    (hits) => {
      if (hits) dispatchSearch({ type: "results.changed", rowIDs: hits })
    },
  )
  /** 表里显示的行：没在搜就是折叠后的全部行；在搜只留命中的行（DSH 搜索时表里只留命中行）。 */
  const displayedRows = createMemo(() => {
    if (!searchQuery()) return visible()
    const hits = new Set(searchHits())
    return visible().filter((row) => hits.has(row.id))
  })
  /** 搜索命中的行集合；没在搜就是 undefined。概览条用它淡出没命中的条。 */
  const hitIDs = createMemo<ReadonlySet<string> | undefined>(() => {
    if (!searchQuery()) return undefined
    return new Set(searchHits())
  })

  /** 时间概览条的泳道条：用全部行算，不是只显示的行。 */
  const spans = createMemo(() => timelineSpans(rows()))

  const [scroller, setScroller] = createSignal<HTMLDivElement>()
  // 上次离开时在往上读，就仍然算暂停：回来时接着那个位置，不跟着最新一行走。
  const [follow, setFollow] = createSignal<FollowState>(
    remembered?.following === false ? { status: "paused" } : { status: "following" },
  )
  const remember = (top: number, state: FollowState) =>
    props.scrollPositions.set(props.session.key, {
      top,
      following: state.status === "following",
      fold: copyFold(view.fold),
    })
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
    remember(element.scrollTop, next)
    if (nearTop) loadOlder()
  }

  /** 单击只选中：调用展开交给双击和工具栏。 */
  const selectRow = (row: Row) => setView("selected", { key: props.session.key, selection: { kind: "row", id: row.id } })
  /** 选中一个请求（步骤行或圆点）。 */
  const selectRequest = (request: TrackedRequest) =>
    setView("selected", { key: props.session.key, selection: { kind: "request", seq: request.seq } })
  /** 选中一行并滚过去（概览条、检查器里的跳转）：被折叠藏起来的先展开。 */
  const selectAndReveal = (rowID: string) => {
    setView("selected", { key: props.session.key, selection: { kind: "row", id: rowID } })
    revealRow(rowID)
  }

  /** 每一行属于第几轮：账本的轮次竖轨、轮次标签和双击都要用。 */
  const sections = createMemo(() => turnSections(rows()))
  /** 选中记录的轮次分区。 */
  const selectedSection = createMemo(() => {
    const row = selectedRow()
    return row ? sections().get(row.id) : undefined
  })
  /** 选中记录所在的轮次号；没有选中就是 null。 */
  const activeTurn = createMemo(() => selectedSection()?.turn ?? null)

  /**
   * 一轮里的记录数：轮次行自己加上这一轮的其余行。只有请求的行（重试等）和摘要行不算；
   * 系统提示词行在所有轮次之前，轮不到它。双击折一轮之前先数一数，只有一条记录的轮次不值得折。
   */
  const recordsInTurn = (turnID: string): number => {
    let count = 0
    let inside = false
    for (const row of rows()) {
      if (row.kind === "turn") inside = row.id === turnID
      if (!inside || row.kind === "summary") continue
      if (row.kind === "event" && row.label === "request" && row.request !== undefined) continue
      count++
    }
    return count
  }

  const toggleTurn = (turnID: string) => fold({ kind: "turn", id: turnID })
  const toggleCalls = (stepID: string) => fold({ kind: "step", id: stepID })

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
    <div ref={setRoot} class="relative flex h-full min-h-0 min-w-0 flex-col">
      <TrackerNotice state={records.state()} />
      <Show
        when={rows().length > 0}
        fallback={
          <div role="status" class="px-3 py-6 text-center text-12-regular text-text-weak">
            {ctx.t("row.empty")}
          </div>
        }
      >
        <Toolbar
          actualDuration={view.actualDuration}
          onActualDurationChange={(value) => setView("actualDuration", value)}
          turnsFolded={allTurnsFolded(view.fold, turnIDs())}
          callsFolded={view.fold.calls === "folded"}
          onToggleTurns={() => fold({ kind: "all", turns: turnIDs() })}
          onToggleCalls={() => fold({ kind: "calls" })}
          search={search()}
          onSearch={dispatchSearch}
          matchesFor={matchesFor}
          setInput={setSearchInput}
        />
        <Overview
          spans={spans()}
          turnStarts={turnStarts(rows())}
          actualDuration={view.actualDuration}
          selectedID={selectedRowID()}
          hitIDs={hitIDs()}
          onSelect={selectAndReveal}
        />
        {/* 账本和检查器的分栏；盖住账本时检查器以这里定位。 */}
        <div class="relative flex min-h-0 flex-1">
          <div class="trj-container relative flex min-w-0 flex-1 flex-col" classList={{ invisible: mode() === "cover" }}>
            <div ref={setScroller} class="min-h-0 flex-1 overflow-y-auto" data-scrollable onScroll={onScroll} tabIndex={-1}>
              <Show when={scroller()} keyed>
                {(element) => (
                  <VirtualList
                    scroller={element}
                    rows={displayedRows}
                    sections={sections}
                    activeTurn={activeTurn}
                    follow={follow}
                    selected={selectedRowID}
                    onSelect={selectRow}
                    onRequest={selectRequest}
                    onToggleTurn={toggleTurn}
                    onToggleCalls={toggleCalls}
                    recordsInTurn={recordsInTurn}
                    onScrollToEndReady={(run) => (scrollToEnd = run)}
                    canLoadOlder={canLoadOlder}
                    onLoadOlder={loadOlder}
                    allRows={() => rows().length}
                    leadingNeedsParent={() => leadingTurnNeedsParent(rows())}
                    restoreTop={remembered?.following === false ? remembered.top : undefined}
                    reveal={reveal}
                    searchActive={searchActive}
                    searchHits={searchHits}
                  />
                )}
              </Show>
            </div>
            {/* 只在读者离开底部时出现：一眼看得见的最新几行不在屏幕里了。 */}
            <Show when={follow().status === "paused"}>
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
          <Show when={(selectedRow() !== undefined || selectedRequest() !== undefined) && mode() !== "list"}>
            <div
              class="shrink-0"
              classList={{ "absolute inset-0 z-10": mode() === "cover" }}
              style={{ width: mode() === "side" ? `${inspectorWidth()}px` : undefined }}
            >
              <Inspector
                session={session}
                row={selectedRow()}
                request={selectedRequest()}
                section={selectedSection()}
                recordsMissing={recordsMissing()}
                requestStepID={requestStepID()}
                requestRetries={requestRetries()}
                headHash={headHash()}
                onSelectRow={selectAndReveal}
                onSelectRequest={selectRequest}
                onClose={() => setView("selected", undefined)}
                onOpenContext={openContext}
                onResizeStart={onResizeStart}
                onResizeReset={onResizeReset}
              />
            </div>
          </Show>
        </div>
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
  /** 每一行在轮次分区里的位置；key 是行的 id。 */
  sections: () => ReadonlyMap<string, RowSection>
  /** 选中记录所在的轮次；没有选中就是 null。 */
  activeTurn: () => number | null
  follow: () => FollowState
  selected: () => string | undefined
  onSelect: (row: Row) => void
  onRequest: (request: TrackedRequest) => void
  onToggleTurn: (turnID: string) => void
  onToggleCalls: (stepID: string) => void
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
  reveal: () => { readonly id: string; readonly n: number } | undefined
  /** 搜索当前所在的行。 */
  searchActive: () => string | undefined
  /** 搜索命中的全部行。 */
  searchHits: () => readonly string[]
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
    // 行高按行给：摘要行 20，只有请求的行 0，其余 30。列表没有逐行测量，估出来的就是实际高度。
    estimateSize: (index) => {
      const row = props.rows()[index]
      return row ? rowHeight(row) : ROW_HEIGHT
    },
    overscan: 12,
    get getItemKey() {
      const items = props.rows()
      return (index: number) => items[index]?.id ?? index
    },
  })

  const entries = createMemo(() =>
    virtualizer
      .getVirtualItems()
      .map((item) => ({ item, row: props.rows()[item.index] }))
      .filter((entry) => entry.row !== undefined),
  )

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
      if (index >= 0) virtualizer.scrollToIndex(index, { align: "auto" })
    },
  )

  const hitSet = createMemo(() => new Set(props.searchHits()))

  /**
   * 一行的轮次分区。摘要行的 id 不在 `turnSections` 的表里（它不是 `rows()` 的一员），
   * 跟着它折掉的锚点行走；摘要行也永远不算一轮的第一行，免得重复画轮次标签和分隔线。
   */
  const sectionOf = (row: Row): RowSection => {
    const base = props.sections().get(row.id) ?? (row.kind === "summary" ? props.sections().get(row.target) : undefined)
    if (!base) return { turn: null, start: false, id: null }
    return row.kind === "summary" ? { ...base, start: false } : base
  }

  return (
    <div class="relative" style={{ height: `${virtualizer.getTotalSize()}px` }}>
      <For each={entries()}>
        {(entry) => (
          <div
            class="absolute inset-x-0 top-0"
            style={{ transform: `translateY(${entry.item.start}px)`, height: `${entry.item.size}px` }}
          >
            <LedgerRow
              row={entry.row!}
              section={sectionOf(entry.row!)}
              activeTurn={props.activeTurn()}
              selected={entry.row!.id === props.selected()}
              searchActive={entry.row!.id === props.searchActive()}
              searchHit={hitSet().has(entry.row!.id)}
              onSelect={props.onSelect}
              onRequest={props.onRequest}
              onToggleTurn={props.onToggleTurn}
              onToggleCalls={props.onToggleCalls}
              recordsInTurn={props.recordsInTurn}
            />
          </div>
        )}
      </For>
    </div>
  )
}

function TrackerNotice(props: { state: RecordsState }) {
  const ctx = usePlugin<typeof definition>()
  const status = () => props.state.status

  return (
    <Show when={status() !== "ready" && status() !== "idle" && status() !== "disposed" && status() !== "loading"}>
      <div role="status" class="border-b border-border-base px-3 py-2 text-12-regular text-text-weak">
        {ctx.t(status() === "missing" ? "tracker.missing" : "tracker.failed")}
      </div>
    </Show>
  )
}
