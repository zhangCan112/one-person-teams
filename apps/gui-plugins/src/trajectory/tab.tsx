import { batch, createMemo, createSignal, For, onCleanup, onMount, Show, type JSX } from "solid-js"
import { createStore } from "solid-js/store"
import { createVirtualizer } from "@tanstack/solid-virtual"
import { Icon } from "@opt-harness/ui/icon"
import { useI18n } from "@opt-harness/ui/context/i18n"
import { createKeyed, usePlugin, type MountedSession } from "@opencode/plugin/gui"
import type definition from "./index"
import { createTrajectoryFormatter } from "./format"
import Inspector from "./inspector"
import {
  DEFAULT_FOLD,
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

export default function TrajectoryTab(props: { session: MountedSession }) {
  const ctx = usePlugin<typeof definition>()
  const session = () => props.session
  const data = () => props.session.server.data
  const sessionID = () => props.session.id

  const messages = createMemo(() => loadedMessages(props.session))
  const records = syncRecords(session, () => messages().at(-1)?.id)
  const recordsMissing = () => records.state().status === "missing"
  const rows = createMemo(() => buildRows(messages(), selectRecords(records.state())))

  // 折叠状态和选中的行都跟着会话走：存下会话的 key，换了会话就不算数。
  const [view, setView] = createStore<{ fold: Fold; selected: { key: string; id: string } | undefined }>({
    fold: DEFAULT_FOLD,
    selected: undefined,
  })
  const selected = () => (view.selected?.key === props.session.key ? view.selected.id : undefined)
  const selectedRow = createMemo(() => rows().find((row) => row.id === selected()))

  const fold = (target: FoldTarget) => setView("fold", (current: Fold) => toggleFold(current, target))
  /** 一步的工具调用现在列不列出来：跟着整体开关，被单独翻过的步骤相反。 */
  const callsShown = (step: string) => (view.fold.calls === "open") !== view.fold.callExceptions.includes(step)
  const visible = createMemo(() => visibleRows(rows(), view.fold))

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

  return (
    <div class="flex h-full min-h-0 min-w-0">
      <div class="flex min-w-0 flex-1 flex-col">
        <TrackerNotice state={records.state()} />
        <Show
          when={rows().length > 0}
          fallback={
            <div role="status" class="px-3 py-6 text-center text-12-regular text-text-weak">
              {ctx.t("row.empty")}
            </div>
          }
        >
          <FoldBar state={view.fold} onToggle={fold} />
          <div ref={setScroller} class="min-h-0 flex-1 overflow-y-auto" data-scrollable onScroll={onScroll} tabIndex={-1}>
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
  callsShown: (step: string) => boolean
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
              callsShown={entry.row!.kind === "step" && props.callsShown(entry.row!.id)}
              onToggle={props.onStepToggle}
              onClick={props.onRowClick}
            />
          </div>
        )}
      </For>
    </div>
  )
}

/** 整体折叠开关：轮次的正文、工具调用各开或收。按下的样子表示现在是收起的。 */
function FoldBar(props: { state: Fold; onToggle: (target: FoldTarget) => void }) {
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
  return (
    <div class="flex items-center gap-2 border-b border-border-base px-3 py-1.5 text-text-base">
      {entry({ kind: "turns" }, ctx.t("fold.turns"), props.state.turns === "folded")}
      {entry({ kind: "calls" }, ctx.t("fold.calls"), props.state.calls === "folded")}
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
      return (
        <>
          {row.text}
          <Show when={row.skills.length > 0}>
            <span class="text-text-weak">
              {" · "}
              <For each={row.skills}>
                {(skill) => (
                  <>
                    {ctx.t("row.turn.skill", { name: skill.name, count: skill.chars })}
                    <span class="px-1">·</span>
                  </>
                )}
              </For>
            </span>
          </Show>
          <Show when={row.files > 0}>
            <span class="text-text-weak"> · {ctx.plural("row.turn.files", row.files)}</span>
          </Show>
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
    return <>{row.text}</>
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
      class={`flex w-full items-center gap-2 border-b border-border-base pr-2 pl-1 text-left text-12-regular ${
        props.selected ? "bg-background-strong" : "hover:bg-background-weak"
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
      <span class="flex w-9 shrink-0 justify-start">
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
