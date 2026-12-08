import { batch, createMemo, createSignal, For, onCleanup, onMount, Show, type JSX } from "solid-js"
import { createStore } from "solid-js/store"
import { createVirtualizer } from "@tanstack/solid-virtual"
import { createResizeObserver } from "@solid-primitives/resize-observer"
import { Icon } from "@opt-harness/ui/icon"
import { useI18n } from "@opt-harness/ui/context/i18n"
import { createKeyed, usePlugin, type MountedSession, type Persisted } from "@opencode/plugin/gui"
import type definition from "./index"
import { createTrajectoryFormatter } from "./format"
import Inspector from "./inspector"
import ContextView from "./context-view"
import { clampInspectorWidth, inspectorWidthAt, layoutMode } from "./layout"
import {
  allTurnsFolded,
  copyFold,
  createFold,
  leadingTurnNeedsParent,
  selectRecords,
  toggleFold,
  transitionFollow,
  visibleRows,
  type Fold,
  type FoldTarget,
  type FollowState,
  type RecordsState,
} from "./machine"
import { loadedMessages } from "./tracker"
import { buildRows, type Row } from "./rows"
import { syncRecords } from "./records"
import {
  createSearchState,
  findMatches,
  normalizeQuery,
  searchCount,
  searchableParts,
  transitionSearch,
  type SearchEvent,
  type SearchState,
} from "./search"

const ROW_HEIGHT = 30
const EMPTY_IDS: readonly string[] = []

/** 「上下文」页签的面板键：`<插件 id>:<面板 id>`。 */
const CONTEXT_PANEL = "context:main"

const KIND_LABEL = {
  compaction: "row.kind.compaction",
  "model-switched": "row.kind.model-switched",
  "agent-switched": "row.kind.agent-switched",
  "location-switched": "row.kind.location-switched",
  system: "row.kind.system",
  synthetic: "row.kind.synthetic",
  skill: "row.kind.skill",
  shell: "row.kind.shell",
  idle: "row.kind.idle",
  request: "row.kind.request",
} as const

/** 种类标签和它的颜色：一列窄标签，每种行一个颜色。 */
type Tag = "user" | "assistant" | "thinking" | "tool" | "context" | "system" | "compacted" | "other"

const TAG_CLASS: Record<Tag, string> = {
  user: "bg-blue-500/10 text-blue-600",
  assistant: "bg-indigo-500/10 text-indigo-600",
  thinking: "bg-purple-500/10 text-purple-600",
  tool: "bg-orange-500/10 text-orange-600",
  context: "bg-emerald-500/10 text-emerald-600",
  system: "bg-zinc-500/10 text-zinc-600",
  compacted: "bg-zinc-500/10 text-zinc-600",
  other: "bg-zinc-500/10 text-zinc-600",
}

/** 每种上下文行的文案键。 */
const CONTEXT_KEY = {
  instruction: "row.context.instruction",
  background: "row.context.background",
  subagent: "row.context.subagent",
  notice: "row.context.notice",
  automation: "row.context.automation",
  other: "row.context.other",
} as const

/** 每种标签的文案键。 */
const TAG_KEY: Record<Tag, string> = {
  user: "row.tag.user",
  assistant: "row.tag.assistant",
  thinking: "row.tag.thinking",
  tool: "row.tag.tool",
  context: "row.tag.context",
  system: "row.tag.system",
  compacted: "row.kind.compaction",
  other: "row.tag.other",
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
  // 拖动分隔条期间的宽度；没在拖就是 undefined，用 store 里存的。
  const [dragging, setDragging] = createSignal<number>()
  const inspectorWidth = () => clampInspectorWidth(dragging() ?? props.inspector.value.width, containerWidth())

  // 会话消息是一个原地追加的数组：先存进 memo 再读，memo 一直是同一个引用，下游不会跟着变。
  // 两个读者因此都直接读 store，滚动加载和流式追加才会进到表里。
  const records = syncRecords(session, () => loadedMessages(props.session).at(-1)?.id)
  const recordsMissing = () => records.state().status === "missing"
  const rows = createMemo(() => buildRows(loadedMessages(props.session), selectRecords(records.state())))
  // 上次离开这个会话时留在哪、折叠成什么样；第一次打开为空。
  const remembered = props.scrollPositions.get(props.session.key)

  // 折叠状态和选中的行都跟着会话走：存下会话的 key，换了会话就不算数。
  const [view, setView] = createStore<{ fold: Fold; selected: { key: string; id: string } | undefined }>({
    fold: remembered ? copyFold(remembered.fold) : createFold(),
    selected: undefined,
  })
  /** 面板里当前看哪个视图：轨迹表，或上下文占用。 */
  const [pane, setPane] = createSignal<"trajectory" | "context">("trajectory")
  const selected = () => (view.selected?.key === props.session.key ? view.selected.id : undefined)
  const selectedRow = createMemo(() => rows().find((row) => row.id === selected()))

  const fold = (target: FoldTarget) => {
    setView("fold", (current: Fold) => toggleFold(current, target))
    // 行数变了，虚拟列表会把当前行留在原处；等它改完再记，下次回来才是同一个位置。
    queueMicrotask(() => remember(scroller()?.scrollTop ?? 0, follow()))
  }
  /** 一步的工具调用现在列不列出来：跟着整体开关，被单独翻过的步骤相反。 */
  const callsShown = (step: string) => (view.fold.calls === "open") !== view.fold.callExceptions.includes(step)
  const visible = createMemo(() => visibleRows(rows(), view.fold))
  const turnIDs = createMemo(() =>
    rows()
      .filter((row) => row.kind === "turn")
      .map((row) => row.id),
  )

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
    const next = transitionSearch(search(), event)
    if (next.state === search()) return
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

  const onRowClick = (row: Row) => {
    if (row.kind === "turn") {
      fold({ kind: "turn", id: row.id })
      return
    }
    // 请求分隔行就是那一步的入口：选中那一步。
    if (row.kind === "boundary") {
      setView("selected", { key: props.session.key, id: row.stepID })
      return
    }
    // 点一步：选中它；它的调用还收着就同时放开。别的步骤不动。
    if (row.kind === "step" && row.toolCount > 0 && !callsShown(row.id)) {
      batch(() => {
        fold({ kind: "step", id: row.id })
        setView("selected", { key: props.session.key, id: row.id })
      })
      return
    }
    setView("selected", { key: props.session.key, id: row.id })
  }

  /** 步骤行上的圆点：只收放这一步的调用，不改变选中的行。 */
  const onStepToggle = (row: Row) => {
    if (row.kind === "step") fold({ kind: "step", id: row.id })
  }

  const openContext = () => ctx.layout.open(CONTEXT_PANEL, props.session)

  // 上下文视图是整宽的一张表，不占检查器；轨迹视图按宽度决定表和检查器怎么摆。
  const mode = createMemo(() =>
    pane() === "context" ? "list" : layoutMode(containerWidth(), selected() !== undefined),
  )

  /** 拖分隔条：按住后指针到右边缘的距离就是检查器的宽度，松手时记进 store。 */
  const onHandleDown = (event: PointerEvent & { currentTarget: HTMLElement }) => {
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    const element = root()
    if (element) setDragging(inspectorWidthAt(event.clientX, element.getBoundingClientRect().left, containerWidth()))
  }
  const onHandleMove = (event: PointerEvent) => {
    if (dragging() === undefined) return
    const element = root()
    if (element) setDragging(inspectorWidthAt(event.clientX, element.getBoundingClientRect().left, containerWidth()))
  }
  const onHandleUp = () => {
    const width = dragging()
    if (width === undefined) return
    setDragging(undefined)
    props.inspector.update((draft) => {
      draft.width = width
    })
  }

  return (
    <div ref={setRoot} class="relative flex h-full min-h-0 min-w-0">
      <div class="flex min-w-0 flex-1 flex-col" classList={{ invisible: mode() === "cover" }}>
        <div class="flex shrink-0 flex-wrap items-center gap-2 border-b border-border-base px-3 py-1.5 text-text-base">
          <ViewSwitch value={pane()} onChange={setPane} />
          <Show when={pane() === "trajectory" && rows().length > 0}>
            <FoldBar
              state={view.fold}
              turns={turnIDs()}
              onToggle={fold}
              searching={search().status === "open"}
              onSearch={() => dispatchSearch({ type: "open" })}
            />
          </Show>
        </div>
        <Show
          when={pane() === "context"}
          fallback={
            <>
              <TrackerNotice state={records.state()} />
              <Show
                when={rows().length > 0}
                fallback={
                  <div role="status" class="px-3 py-6 text-center text-12-regular text-text-weak">
                    {ctx.t("row.empty")}
                  </div>
                }
              >
                <Show when={search().status === "open"}>
                  <SearchBar
                    state={search()}
                    onEvent={dispatchSearch}
                    matchesFor={matchesFor}
                    setInput={setSearchInput}
                  />
                </Show>
                <div class="relative flex min-h-0 flex-1 flex-col">
                  <div
                    ref={setScroller}
                    class="min-h-0 flex-1 overflow-y-auto"
                    data-scrollable
                    onScroll={onScroll}
                    tabIndex={-1}
                  >
                    <Show when={scroller()} keyed>
                      {(element) => (
                        <VirtualList
                          scroller={element}
                          rows={visible}
                          follow={follow}
                          selected={selected}
                          callsShown={callsShown}
                          onStepToggle={onStepToggle}
                          onRowClick={onRowClick}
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
              </Show>
            </>
          }
        >
          {/* 换会话时整个上下文视图重挂，桶的展开和原文请求都跟着清掉。 */}
          <Show when={sessionID()} keyed>
            {(_id) => <ContextView session={session} />}
          </Show>
        </Show>
      </div>
      <Show when={pane() === "trajectory" && mode() === "side"}>
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label={ctx.t("inspector.resize")}
          data-component="trajectory-resize"
          class="flex w-2 shrink-0 cursor-col-resize items-center justify-center touch-none text-border-base hover:bg-background-weak"
          onPointerDown={onHandleDown}
          onPointerMove={onHandleMove}
          onPointerUp={onHandleUp}
          onPointerCancel={onHandleUp}
        >
          <span class="h-8 w-0.5 rounded-full bg-current" />
        </div>
      </Show>
      <Show when={pane() === "trajectory" && mode() !== "list"}>
        <div
          class="shrink-0"
          classList={{ "absolute inset-0 z-10": mode() === "cover" }}
          style={{ width: mode() === "side" ? `${inspectorWidth()}px` : undefined }}
        >
          <Inspector
            session={session}
            row={selectedRow()}
            recordsMissing={recordsMissing()}
            onOpenContext={openContext}
            onClose={() => setView("selected", undefined)}
          />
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
  follow: () => FollowState
  selected: () => string | undefined
  callsShown: (step: string) => boolean
  onStepToggle: (row: Row) => void
  onRowClick: (row: Row) => void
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
    estimateSize: () => ROW_HEIGHT,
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

  return (
    <div class="relative" style={{ height: `${virtualizer.getTotalSize()}px` }}>
      <For each={entries()}>
        {(entry) => (
          <div
            class="absolute inset-x-0 top-0"
            style={{ transform: `translateY(${entry.item.start}px)`, height: `${ROW_HEIGHT}px` }}
          >
            <TrajectoryRow
              row={entry.row!}
              selected={entry.row!.id === props.selected()}
              callsShown={entry.row!.kind === "step" && props.callsShown(entry.row!.id)}
              searchActive={entry.row!.id === props.searchActive()}
              searchHit={hitSet().has(entry.row!.id)}
              onToggle={props.onStepToggle}
              onClick={props.onRowClick}
            />
          </div>
        )}
      </For>
    </div>
  )
}

/** 面板顶部的视图开关：轨迹表，或上下文占用。 */
function ViewSwitch(props: { value: "trajectory" | "context"; onChange: (value: "trajectory" | "context") => void }) {
  const ctx = usePlugin<typeof definition>()
  const entry = (value: "trajectory" | "context", key: "view.trajectory" | "view.context") => (
    <button
      type="button"
      aria-pressed={props.value === value}
      data-component="trajectory-view"
      data-view={value}
      class="flex h-6 items-center rounded-sm px-2 text-11-medium text-text-weak hover:bg-background-weak hover:text-text-base"
      classList={{ "bg-background-strong text-text-strong": props.value === value }}
      onClick={() => props.onChange(value)}
    >
      {ctx.t(key)}
    </button>
  )
  return (
    <div class="flex shrink-0 items-center gap-0.5 rounded-md border border-border-base p-0.5">
      {entry("trajectory", "view.trajectory")}
      {entry("context", "view.context")}
    </div>
  )
}

/** 整体折叠开关：轮次的正文、工具调用各开或收。按下的样子表示现在是收起的。 */
function FoldBar(props: {
  state: Fold
  turns: readonly string[]
  onToggle: (target: FoldTarget) => void
  /** 搜索栏开着；再按一次只是聚焦输入框。 */
  searching: boolean
  onSearch: () => void
}) {
  const ctx = usePlugin<typeof definition>()
  const entry = (target: FoldTarget, label: string, folded: boolean) => (
    <button
      type="button"
      aria-pressed={folded}
      data-component="trajectory-fold"
      data-fold={target.kind}
      class="flex h-6 items-center gap-1 rounded-md border border-border-base px-2 text-11-medium hover:bg-background-weak"
      classList={{ "bg-background-strong": folded }}
      onClick={() => props.onToggle(target)}
    >
      <Icon name={folded ? "chevron-right" : "chevron-down"} class="text-text-weak" />
      {label}
    </button>
  )
  const all = () => allTurnsFolded(props.state, props.turns)
  return (
    <>
      {entry({ kind: "turns" }, ctx.t("fold.turns"), props.state.turns === "folded")}
      {entry({ kind: "calls" }, ctx.t("fold.calls"), props.state.calls === "folded")}
      {/* 批量操作，不是第三个开关：靠右、无边框，把每一轮单独折起来；没有轮次时不出。 */}
      <Show when={props.turns.length > 0}>
        <button
          type="button"
          data-component="trajectory-fold"
          data-fold="all"
          class="ml-auto flex h-6 items-center gap-1 rounded-md px-2 text-11-medium text-text-weak hover:bg-background-weak hover:text-text-base"
          onClick={() => props.onToggle({ kind: "all", turns: props.turns })}
        >
          <Icon name={all() ? "expand" : "collapse"} />
          {ctx.t(all() ? "fold.all.expand" : "fold.all")}
        </button>
      </Show>
      <button
        type="button"
        aria-pressed={props.searching}
        aria-label={ctx.t("search.open")}
        data-component="trajectory-search-toggle"
        class="flex h-6 items-center gap-1 rounded-md px-2 text-11-medium text-text-weak hover:bg-background-weak hover:text-text-base"
        classList={{ "bg-background-strong": props.searching, "ml-auto": props.turns.length === 0 }}
        onClick={props.onSearch}
      >
        <Icon name="magnifying-glass" />
      </button>
    </>
  )
}

/**
 * 搜索栏。回车下一个、Shift+回车上一个、Esc 关闭；只搜已加载的消息，
 * 所以"没有结果"只说明加载出来的部分里没有。
 */
function SearchBar(props: {
  state: SearchState
  onEvent: (event: SearchEvent) => void
  matchesFor: (value: string) => readonly string[]
  setInput: (element: HTMLInputElement) => void
}) {
  const ctx = usePlugin<typeof definition>()
  const state = () => (props.state.status === "open" ? props.state : undefined)
  const count = createMemo(() => {
    const current = state()
    if (!current) return ""
    const shown = searchCount(current)
    return shown || (current.value.trim() ? ctx.t("search.none") : "")
  })
  const none = () => (state()?.rowIDs.length ?? 0) === 0
  const step = (delta: number) => props.onEvent({ type: "move", delta })
  const button = (label: string, run: () => void, icon: string, flip: boolean) => (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={none()}
      class="flex h-5 w-5 items-center justify-center rounded-sm text-text-weak hover:bg-background-weak hover:text-text-strong disabled:opacity-40 disabled:hover:bg-transparent"
      onClick={run}
    >
      <Icon name={icon} class={flip ? "rotate-180" : undefined} />
    </button>
  )

  return (
    <div class="flex items-center gap-2 border-b border-border-base px-3 py-1" data-component="trajectory-search">
      <Icon name="magnifying-glass" class="shrink-0 text-text-weak" />
      <input
        ref={props.setInput}
        type="text"
        spellcheck={false}
        value={state()?.value ?? ""}
        placeholder={ctx.t("search.placeholder")}
        aria-label={ctx.t("search.placeholder")}
        class="min-w-0 flex-1 bg-transparent text-12-regular text-text-strong outline-none placeholder:text-text-weak"
        onInput={(event) => {
          const value = event.currentTarget.value
          props.onEvent({ type: "query.changed", value, rowIDs: props.matchesFor(value) })
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault()
            step(event.shiftKey ? -1 : 1)
          } else if (event.key === "Escape") props.onEvent({ type: "close" })
        }}
      />
      <span class="shrink-0 text-11-regular text-text-weak" data-slot="trajectory-search-count">
        {count()}
      </span>
      {button(ctx.t("search.previous"), () => step(-1), "arrow-up", true)}
      {button(ctx.t("search.next"), () => step(1), "arrow-up", false)}
      {button(ctx.t("search.close"), () => props.onEvent({ type: "close" }), "close", false)}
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

/** 一行左边窄栏里的字：轮次号，或压缩行的"轮次之间"。其余行留空。 */
function gutter(row: Row, ctx: ReturnType<typeof usePlugin<typeof definition>>): JSX.Element {
  if (row.kind === "turn") return <>{ctx.t("turn.title", { index: row.index })}</>
  if (row.kind === "event" && row.label === "compaction") return <>{ctx.t("row.gutter.between")}</>
  return <></>
}

/** 一行的种类标签；没有标签的行（分隔行）返回 undefined。 */
function tagOf(row: Row): Tag | undefined {
  switch (row.kind) {
    case "turn":
      return "user"
    case "step":
      return row.text ? "assistant" : row.thinking ? "thinking" : "assistant"
    case "tool":
      return "tool"
    case "context":
      return "context"
    case "system":
      return "system"
    case "boundary":
      return undefined
    case "event":
      return row.label === "compaction" ? "compacted" : "other"
  }
}

function TrajectoryRow(props: {
  row: Row
  selected: boolean
  /** 步骤行的工具调用现在是否列出来。 */
  callsShown: boolean
  /** 搜索当前所在的行，和其余命中的行。 */
  searchActive: boolean
  searchHit: boolean
  onToggle: (row: Row) => void
  onClick: (row: Row) => void
}) {
  const ctx = usePlugin<typeof definition>()
  const i18n = useI18n()
  const fmt = createMemo(() => createTrajectoryFormatter(i18n.locale()))
  const [root, setRoot] = createSignal<HTMLButtonElement>()
  const tag = createMemo(() => tagOf(props.row))
  const toolCount = createMemo(() => (props.row.kind === "step" ? props.row.toolCount : 0))
  const isStep = () => props.row.kind === "step"
  const isTool = () => props.row.kind === "tool"

  // 这一行带着焦点滚出已挂载的范围时，先把焦点交回滚动容器，不让浏览器去滚别的地方。
  onCleanup(() => {
    const element = root()
    if (element && element.contains(document.activeElement)) {
      element.closest<HTMLElement>("[data-scrollable]")?.focus({ preventScroll: true })
    }
  })

  /** 行里的正文：工具行是"名字 {参数} → 结果"，步骤行没有正文时拿思考当标题。 */
  const content = (): JSX.Element => {
    const row = props.row
    if (row.kind === "tool") {
      return (
        <>
          <span class="text-text-strong">{row.name}</span>
          <Show when={row.text}>
            {" {"}
            <span class="text-text-weak">{row.text}</span>
            {" }"}
          </Show>
          <Show when={row.result || row.error}>
            <span class="text-text-weak"> → </span>
            <span class="text-text-weak" classList={{ "text-red-500": row.error !== undefined }}>
              {row.error ?? row.result}
            </span>
          </Show>
        </>
      )
    }
    if (row.kind === "step") {
      return (
        <>
          {row.text || row.thinking || ctx.t("row.toolsOnly")}
          <Show when={row.text && row.toolCount > 0}>
            <span class="text-text-weak"> · {ctx.plural("row.tools", row.toolCount)}</span>
          </Show>
        </>
      )
    }
    if (row.kind === "system") return <>{ctx.t("row.system.first")}</>
    if (row.kind === "context") {
      // 标签后面先写是什么（路径、智能体名、变了的来源），再跟内容。
      const head = row.detail ? `${ctx.t(CONTEXT_KEY[row.source])} · ${row.detail}` : ctx.t(CONTEXT_KEY[row.source])
      return (
        <>
          <span class="text-text-strong">{head}</span>
          <Show when={row.text && row.text !== row.detail}>
            <span class="text-text-weak"> · {row.text}</span>
          </Show>
        </>
      )
    }
    if (row.kind === "turn") {
      // 标注放在正文前面：正文预览有一百多字，排在它后面的标注在窄表里永远被截掉。
      const parts: string[] = row.skills.map((skill) =>
        ctx.t("row.turn.skill", { name: skill.name, count: skill.chars }),
      )
      if (row.files > 0) parts.push(ctx.plural("row.turn.files", row.files))
      return (
        <>
          <Show when={parts.length > 0}>
            <span class="shrink-0 text-text-weak">
              {parts.join(" · ")}
              {" · "}
            </span>
          </Show>
          {row.text}
        </>
      )
    }
    if (row.kind === "boundary") {
      return (
        <span class="text-text-weak">
          {ctx.t("row.request")} · {fmt().time(row.created)}
          <Show when={row.messages} keyed>
            {(count) => <> · {ctx.t("row.boundary.messages", { count })}</>}
          </Show>
        </span>
      )
    }
    if (row.kind === "event") {
      // 压缩行的标签已经说明是什么，后面直接跟摘要。
      const label = row.label === "compaction" || !KIND_LABEL[row.label] ? "" : `${ctx.t(KIND_LABEL[row.label])} · `
      // 合了几条记录（限流重试）就写明。
      const count = row.label === "request" && (row.count ?? 0) > 1 ? ` ×${row.count}` : ""
      return (
        <>
          {label}
          {count}
          {row.text}
        </>
      )
    }
  }

  const metrics = (): JSX.Element => {
    const row = props.row
    if (row.kind === "step") {
      return (
        <>
          <span class="w-14 text-right">{fmt().duration(row.duration)}</span>
          <span class="w-12 text-right">{fmt().tokens(row.tokens)}</span>
          <span class="w-16 text-right">{fmt().cost(row.cost)}</span>
        </>
      )
    }
    if (row.kind === "tool") {
      return (
        <>
          <span class="w-14 text-right">{fmt().duration(row.duration)}</span>
          <span class="w-12" />
          <span class="w-16" />
        </>
      )
    }
    return (
      <>
        <span class="w-14" />
        <span class="w-12" />
        <span class="w-16" />
      </>
    )
  }

  return (
    <button
      ref={setRoot}
      type="button"
      role="row"
      data-component="trajectory-row"
      data-kind={props.row.kind}
      data-row-id={props.row.id}
      data-selected={props.selected ? "" : undefined}
      data-search-active={props.searchActive ? "" : undefined}
      class={`flex w-full items-center gap-2 border-b border-border-base pr-2 pl-1 text-left text-12-regular ${
        props.searchActive
          ? "bg-yellow-500/25"
          : props.selected
            ? "bg-background-strong"
            : props.searchHit
              ? "bg-yellow-500/10"
              : "hover:bg-background-weak"
      } ${props.row.kind === "turn" ? "text-12-medium text-text-strong" : isTool() ? "font-mono text-text-base" : "text-text-base"}`}
      classList={{ "text-text-weak": props.row.kind === "boundary" }}
      style={{ height: `${ROW_HEIGHT}px` }}
      aria-selected={props.selected}
      onClick={() => props.onClick(props.row)}
    >
      <span class="flex w-14 shrink-0 items-center justify-end pr-1 text-11-regular text-text-weak">
        {gutter(props.row, ctx)}
        <Show when={isStep() && toolCount() > 0}>
          <span
            class="flex h-4 w-4 items-center justify-center"
            data-slot="trajectory-toggle"
            onClick={(event) => {
              event.stopPropagation()
              props.onToggle(props.row)
            }}
          >
            <Icon name={props.callsShown ? "chevron-down" : "chevron-right"} />
          </span>
        </Show>
        <Show when={isStep() && toolCount() === 0}>
          <span class="flex h-4 w-4 items-center justify-center">
            <span class="h-1 w-1 rounded-full bg-text-weak" />
          </span>
        </Show>
      </span>
      <span class="flex w-12 shrink-0 justify-start">
        <Show when={tag()} keyed>
          {(kind) => <span class={`rounded-sm px-1 text-11-medium ${TAG_CLASS[kind]}`}>{ctx.t(TAG_KEY[kind])}</span>}
        </Show>
      </span>
      <span class="min-w-0 flex-1 truncate">{content()}</span>
      <Show when={isStep() || isTool()}>
        <span class="flex shrink-0 items-center gap-2 text-text-weak">{metrics()}</span>
      </Show>
    </button>
  )
}
