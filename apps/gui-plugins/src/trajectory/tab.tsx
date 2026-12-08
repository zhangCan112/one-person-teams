import { batch, createMemo, createSignal, For, onCleanup, onMount, Show, type JSX } from "solid-js"
import { createStore } from "solid-js/store"
import { createVirtualizer } from "@tanstack/solid-virtual"
import { Icon } from "@opt-harness/ui/icon"
import { useI18n } from "@opt-harness/ui/context/i18n"
import { createKeyed, usePlugin, type MountedSession } from "@opencode/plugin/gui"
import type definition from "./index"
import { createTrajectoryFormatter } from "./format"
import Inspector from "./inspector"
import { selectRecords, transitionFollow, type FollowState, type RecordsState } from "./machine"
import { loadedMessages } from "./tracker"
import { buildRows, type Row } from "./rows"
import { syncRecords } from "./records"

const ROW_HEIGHT = 30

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

function kindIcon(row: Row): string {
  switch (row.kind) {
    case "turn":
      return "sessions-stack"
    case "step":
      return "brain"
    case "tool":
      return "code"
    case "event":
      return row.label === "compaction" ? "archive" : row.label === "request" ? "path" : "info"
  }
}

export default function TrajectoryTab(props: { session: MountedSession }) {
  const ctx = usePlugin<typeof definition>()
  const session = () => props.session
  const data = () => props.session.server.data
  const sessionID = () => props.session.id

  const messages = createMemo(() => loadedMessages(props.session))
  const records = syncRecords(session, () => messages().at(-1)?.id)
  const recordsMissing = () => records.state().status === "missing"
  const rows = createMemo(() => buildRows(messages(), selectRecords(records.state())))

  // 折叠的轮次、展开了调用的步骤和选中的行都跟着会话走：存下会话的 key，换了会话就不算数。
  const [view, setView] = createStore<{
    collapsed: string[]
    expanded: string[]
    selected: { key: string; id: string } | undefined
  }>({
    collapsed: [],
    expanded: [],
    selected: undefined,
  })
  const selected = () => (view.selected?.key === props.session.key ? view.selected.id : undefined)
  const selectedRow = createMemo(() => rows().find((row) => row.id === selected()))

  // 一步一行看全貌：工具调用默认收在它的步骤下面，步骤展开后才列出来。
  const visible = createMemo(() => {
    const result: Row[] = []
    let hidden = false
    let step = ""
    for (const row of rows()) {
      if (row.kind === "turn") {
        hidden = view.collapsed.includes(row.id)
        step = ""
        result.push(row)
        continue
      }
      if (hidden) continue
      if (row.kind === "tool" && !view.expanded.includes(step)) continue
      if (row.kind === "step") step = row.id
      result.push(row)
    }
    return result
  })

  const [scroller, setScroller] = createSignal<HTMLDivElement>()
  const [follow, setFollow] = createSignal<FollowState>({ status: "following" })

  const onScroll = () => {
    const element = scroller()
    if (!element) return
    // 读在前，写在后：滚动事件里不先改样式再读几何。
    const distance = element.scrollHeight - element.scrollTop - element.clientHeight
    const id = sessionID()
    const nearTop = element.scrollTop < 240

    setFollow(transitionFollow(follow(), { type: "scrolled", distance }).state)
    if (nearTop && id && data().session.message.more(id) && !data().session.message.loading(id)) {
      void data().session.message.loadMore(id).catch((error: unknown) => console.error("[trajectory] loadMore", error))
    }
  }

  const toggle = (list: string[], id: string) => (list.includes(id) ? list.filter((item) => item !== id) : [...list, id])

  const onRowClick = (row: Row) => {
    if (row.kind === "turn") {
      setView("collapsed", (list: string[]) => toggle(list, row.id))
      return
    }
    // 点一步：选中它，同时把它的调用展开；别的步骤不动。
    if (row.kind === "step" && row.toolCount > 0 && !view.expanded.includes(row.id)) {
      batch(() => {
        setView("expanded", (list: string[]) => toggle(list, row.id))
        setView("selected", { key: props.session.key, id: row.id })
      })
      return
    }
    setView("selected", { key: props.session.key, id: row.id })
  }

  /** 步骤行上的箭头：只收放这一步的调用，不改变选中的行。 */
  const onStepToggle = (row: Row) => {
    if (row.kind === "step") setView("expanded", (list: string[]) => toggle(list, row.id))
  }

  const openContext = () => ctx.layout.open(CONTEXT_PANEL, props.session)

  return (
    <div class="flex h-full min-h-0 min-w-0">
      <div class="flex min-w-0 flex-1 flex-col">
        <TrackerNotice state={records.state()} />
        <Show
          when={visible().length > 0}
          fallback={
            <div role="status" class="px-3 py-6 text-center text-12-regular text-text-weak">
              {ctx.t("row.empty")}
            </div>
          }
        >
          <div ref={setScroller} class="min-h-0 flex-1 overflow-y-auto" data-scrollable onScroll={onScroll} tabIndex={-1}>
            <Show when={scroller()} keyed>
              {(element) => (
                <VirtualList
                  scroller={element}
                  rows={visible}
                  follow={follow}
                  selected={selected}
                  collapsed={(id) => view.collapsed.includes(id)}
                  expanded={(id) => view.expanded.includes(id)}
                  onStepToggle={onStepToggle}
                  onRowClick={onRowClick}
                />
              )}
            </Show>
          </div>
        </Show>
      </div>
      <div class="w-[320px] shrink-0">
        <Inspector
          session={session}
          row={selectedRow()}
          recordsMissing={recordsMissing()}
          onOpenContext={openContext}
          onClose={() => setView("selected", undefined)}
        />
      </div>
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
  collapsed: (id: string) => boolean
  expanded: (id: string) => boolean
  onStepToggle: (row: Row) => void
  onRowClick: (row: Row) => void
}) {
  const virtualizer = createVirtualizer<HTMLDivElement, HTMLDivElement>({
    get count() {
      return props.rows().length
    },
    getScrollElement: () => props.scroller,
    // 给个初始尺寸：容器量到之前也要能画出第一屏的行。
    initialRect: { width: 440, height: 600 },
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

  // 刚出现时读者在底部附近，所以直接滚到最新的一行。写的是容器自己的滚动位置，
  // 此时内层的高度已经是整张表的高度，不用等虚拟列表量完。
  onMount(() => {
    const jump = () => {
      if (props.follow().status !== "following") return
      props.scroller.scrollTop = props.scroller.scrollHeight
    }
    jump()
    queueMicrotask(jump)
  })

  // 行数变了（新消息、新记录）且读者在底部，才滚到底；读者往上翻了就不动。
  createKeyed(
    () => props.rows().length,
    (count) => {
      const next = transitionFollow(props.follow(), { type: "rows.changed" })
      if (next.effects.includes("scroll-to-end")) {
        queueMicrotask(() => virtualizer.scrollToIndex(count - 1, { align: "end" }))
      }
    },
  )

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
              collapsed={entry.row!.kind === "turn" && props.collapsed(entry.row!.id)}
              expanded={entry.row!.kind === "step" && props.expanded(entry.row!.id)}
              onToggle={props.onStepToggle}
              onClick={props.onRowClick}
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

function TrajectoryRow(props: {
  row: Row
  selected: boolean
  collapsed: boolean
  expanded: boolean
  onToggle: (row: Row) => void
  onClick: (row: Row) => void
}) {
  const ctx = usePlugin<typeof definition>()
  const i18n = useI18n()
  const fmt = createMemo(() => createTrajectoryFormatter(i18n.locale()))
  const [root, setRoot] = createSignal<HTMLButtonElement>()
  const step = createMemo(() => (props.row.kind === "step" ? props.row : undefined))
  /** 写了文字又调了工具的步骤，在文字后面标上调用的个数。 */
  const toolNote = createMemo(() => {
    const value = step()
    return value?.text && value.toolCount > 0 ? value.toolCount : 0
  })

  // 这一行带着焦点滚出已挂载的范围时，先把焦点交回滚动容器，不让浏览器去滚别的地方。
  onCleanup(() => {
    const element = root()
    if (element && element.contains(document.activeElement)) {
      element.closest<HTMLElement>("[data-scrollable]")?.focus({ preventScroll: true })
    }
  })

  const label = (): string => {
    const row = props.row
    if (row.kind === "turn") return ctx.t("turn.title", { index: row.index })
    if (row.kind === "step") return row.text || ctx.plural("row.tools", row.toolCount)
    if (row.kind === "tool") return row.text ? `${row.name} · ${row.text}` : row.name
    return KIND_LABEL[row.label] ? `${ctx.t(KIND_LABEL[row.label])}${row.text ? ` · ${row.text}` : ""}` : row.text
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
      class={`flex w-full items-center gap-2 border-b border-border-base px-3 text-left text-12-regular ${
        props.selected ? "bg-background-strong" : "hover:bg-background-weak"
      } ${props.row.kind === "turn" ? "text-12-medium text-text-strong" : "text-text-base"}`}
      style={{ height: `${ROW_HEIGHT}px`, "padding-inline-start": props.row.kind === "tool" ? "28px" : undefined }}
      aria-selected={props.selected}
      onClick={() => props.onClick(props.row)}
    >
      <Icon name={kindIcon(props.row)} class="shrink-0 text-text-weak" />
      <Show
        when={props.row.kind === "turn" || props.row.kind === "step"}
        fallback={<span class="w-4 shrink-0" />}
      >
        <span
          class="flex w-4 shrink-0 items-center justify-center text-text-weak"
          data-slot="trajectory-toggle"
          onClick={(event) => {
            if (props.row.kind !== "step") return
            event.stopPropagation()
            props.onToggle(props.row)
          }}
        >
          <Icon name={(props.row.kind === "step" ? props.expanded : props.collapsed) ? "chevron-down" : "chevron-right"} />
        </span>
      </Show>
      <span class="min-w-0 flex-1 truncate">
        {label()}
        <Show when={toolNote() > 0}>
          <span class="text-text-weak"> · {ctx.plural("row.tools", toolNote())}</span>
        </Show>
      </span>
      <span class="flex shrink-0 items-center gap-2 text-text-weak">{metrics()}</span>
    </button>
  )
}
