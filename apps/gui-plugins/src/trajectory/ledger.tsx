import { createSignal, onCleanup, Show, type JSX } from "solid-js"
import { usePlugin } from "@opencode/plugin/gui"
import type definition from "./index"
import type { RowSection } from "./machine"
import type { Row, TrackedRequest } from "./rows"

/** 每种上下文行的文案键。 */
const CONTEXT_KEY = {
  instruction: "row.context.instruction",
  background: "row.context.background",
  subagent: "row.context.subagent",
  notice: "row.context.notice",
  automation: "row.context.automation",
  other: "row.context.other",
} as const

type EventLabel = Extract<Row, { kind: "event" }>["label"]

/** 事件行正文前面的文案键；表里没有条目的标签不写前缀。 */
const EVENT_PREFIX: Record<EventLabel, string> = {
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
}

/** 一行的种类标签：文案键加配色类；摘要行没有标签。 */
function kindTagOf(row: Row): { key: string; kind: string } | undefined {
  switch (row.kind) {
    case "turn":
      return { key: "kind.user", kind: "trj-kind-user" }
    case "step":
      return { key: "kind.message", kind: "trj-kind-message" }
    case "tool":
      return { key: "kind.tool", kind: "trj-kind-tool" }
    case "context":
      return { key: "kind.context", kind: "trj-kind-context" }
    case "system":
      return { key: "kind.system", kind: "trj-kind-neutral" }
    case "event":
      return row.label === "compaction"
        ? { key: "kind.compacted", kind: "trj-kind-neutral" }
        : { key: "kind.event", kind: "trj-kind-neutral" }
    case "summary":
      return undefined
  }
}

/**
 * 账本的一行：左边窄窄的事件格（请求圆点、竖轨、轮次标签、种类标签），右边单行省略的正文。
 * 行高由虚拟列表按行给定（`tab.tsx` 的 `rowHeight`），这一行占满外层定位的格子。
 */
export function LedgerRow(props: {
  row: Row
  /** 这一行在轮次分区里的位置；来自 `turnSections`。 */
  section: RowSection
  /** 选中记录所在的轮次；没有选中时为 null。 */
  activeTurn: number | null
  selected: boolean
  searchHit: boolean
  searchActive: boolean
  onSelect: (row: Row) => void
  onRequest: (request: TrackedRequest) => void
  onToggleTurn: (turnID: string) => void
  onToggleCalls: (stepID: string) => void
  /** 一轮里的记录数：双击折一轮之前，先看这一轮是不是不止一条。 */
  recordsInTurn: (turnID: string) => number
}): JSX.Element {
  const ctx = usePlugin<typeof definition>()
  const [root, setRoot] = createSignal<HTMLDivElement>()

  // 这一行带着焦点滚出已挂载的范围时，先把焦点交回滚动容器，不让浏览器去滚别的地方。
  onCleanup(() => {
    const element = root()
    if (element && element.contains(document.activeElement)) {
      element.closest<HTMLElement>("[data-scrollable]")?.focus({ preventScroll: true })
    }
  })

  /** 只有请求、没有记录的行：重试等没对上助手消息的请求。高度为 0，只画圆点，不可聚焦。 */
  const requestOnly = () => {
    const row = props.row
    return row.kind === "event" && row.label === "request" && row.request !== undefined
  }

  /** 这一行圆点上的请求；只有步骤行和事件行带请求。 */
  const request = (): TrackedRequest | undefined => {
    const row = props.row
    return row.kind === "step" || row.kind === "event" ? row.request : undefined
  }

  /** 请求出错（步骤失败）时圆点是红的。事件行没有错误信息可看。 */
  const requestError = () => {
    const row = props.row
    return row.kind === "step" && row.error !== undefined
  }

  /** 这一行的所属轮次是不是当前轮次（选中记录所在的轮次）。 */
  const active = () => props.section.turn !== null && props.section.turn === props.activeTurn

  const tag = () => kindTagOf(props.row)

  /** 轮次标签的文字：属于某一轮写「第 N 轮」（窄表只写「#N」），轮次之间写「轮次之间」。 */
  const turnLabel = (): JSX.Element => {
    const section = props.section
    if (section.turn === null) return <>{ctx.t("row.gutter.between")}</>
    return (
      <>
        <span class="trj-turn-label-full">{ctx.t("turn.title", { index: section.turn })}</span>
        <span class="trj-turn-label-compact">#{section.turn}</span>
      </>
    )
  }

  /** 行里的正文。工具行是两栏「名字 参数 → 结果」，其余单行省略。 */
  const content = (): JSX.Element => {
    const row = props.row
    if (row.kind === "tool") {
      const result = row.error ?? row.result
      return (
        <span class="trj-tool">
          <span class="trj-tool-call">
            <span class="trj-tool-name">{row.name}</span>
            <Show when={row.text}>
              <span class="trj-tool-args">{row.text}</span>
            </Show>
          </span>
          <Show when={result}>
            <span class="trj-tool-result">
              <span class="trj-tool-arrow">{"→"}</span>
              <span classList={{ "trj-result-error": row.error !== undefined }}>{result}</span>
            </span>
          </Show>
        </span>
      )
    }
    if (row.kind === "step") {
      if (row.text) return <>{row.text}</>
      if (row.toolCount > 0) return <span class="trj-tool-call-only">{ctx.t("record.toolCallOnly")}</span>
      return <>{row.thinking}</>
    }
    if (row.kind === "system") return <>{ctx.t("row.system.first")}</>
    if (row.kind === "context") {
      // 标签后面先写是什么（路径、智能体名、变了的来源），再跟内容。
      const head = row.detail ? `${ctx.t(CONTEXT_KEY[row.source])} · ${row.detail}` : ctx.t(CONTEXT_KEY[row.source])
      return (
        <>
          {head}
          <Show when={row.text && row.text !== row.detail}>
            <span class="trj-note">
              {" · "}
              {row.text}
            </span>
          </Show>
        </>
      )
    }
    if (row.kind === "turn") {
      // 标注放在正文前面：正文预览有一百多字，排在它后面的标注在窄表里永远被截掉。
      const notes = row.skills.map((skill) => ctx.t("row.turn.skill", { name: skill.name, count: skill.chars }))
      if (row.files > 0) notes.push(ctx.plural("row.turn.files", row.files))
      return (
        <>
          <Show when={notes.length > 0}>
            <span class="trj-note">
              {notes.join(" · ")}
              {" · "}
            </span>
          </Show>
          {row.text}
        </>
      )
    }
    if (row.kind === "summary") {
      const label =
        row.of === "turn" ? ctx.plural("summary.steps", row.steps) : ctx.plural("summary.toolCalls", row.toolNames.length)
      const names = row.of === "calls" ? row.toolNames.slice(0, 4).join(", ") : ""
      return (
        <span class="trj-summary">
          <span class="trj-summary-ellipsis">…</span>
          <span class="trj-summary-text">{names ? `${label} · ${names}` : label}</span>
        </span>
      )
    }
    // 事件行：压缩行的标签已经说明是什么，直接跟摘要；其余在正文前写种类（合了几条写明），和正文用「 · 」隔开。
    if (row.kind === "event") {
      if (row.label === "compaction") return <>{row.text}</>
      const prefix = EVENT_PREFIX[row.label]
      const count = row.count ?? 0
      const head = [prefix ? ctx.t(prefix) : "", count > 1 ? `×${count}` : ""].filter(Boolean).join(" ")
      return (
        <>
          {head}
          <Show when={head && row.text}>{" · "}</Show>
          {row.text}
        </>
      )
    }
  }

  /** 单击：摘要行展开它折掉的内容，其余行选中。 */
  const onClick = () => {
    if (requestOnly()) return
    const row = props.row
    if (row.kind === "summary") {
      if (row.of === "turn") props.onToggleTurn(row.target)
      else props.onToggleCalls(row.target)
      return
    }
    props.onSelect(row)
  }

  /** 双击折一轮（这一轮里不止一条记录时），否则折有调用的步骤。摘要行不响应双击。 */
  const onDoubleClick = (event: MouseEvent) => {
    if (requestOnly()) return
    if (props.row.kind === "summary") return
    const section = props.section
    if (section.turn !== null && section.id !== null && props.recordsInTurn(section.id) > 1) {
      event.preventDefault()
      props.onToggleTurn(section.id)
      return
    }
    const row = props.row
    if (row.kind === "step" && row.toolCount > 0) {
      event.preventDefault()
      props.onToggleCalls(row.id)
    }
  }

  /** 键盘 Enter 或空格等同单击。 */
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Enter" && event.key !== " ") return
    event.preventDefault()
    onClick()
  }

  return (
    <div
      ref={setRoot}
      role="row"
      tabIndex={requestOnly() ? -1 : 0}
      data-component="trajectory-row"
      data-kind={props.row.kind}
      data-row-id={props.row.id}
      data-selected={props.selected ? "" : undefined}
      data-search-active={props.searchActive ? "" : undefined}
      data-search-hit={props.searchHit ? "" : undefined}
      data-section-start={props.section.start ? "" : undefined}
      class="trj-row"
      classList={{
        "trj-row-summary": props.row.kind === "summary",
        "trj-row-request-only": requestOnly(),
      }}
      aria-selected={props.selected}
      onClick={onClick}
      onDblClick={onDoubleClick}
      onKeyDown={onKeyDown}
    >
      <div class="trj-event">
        <Show when={request()} keyed>
          {(request) => (
            <button
              type="button"
              class="trj-request"
              data-error={requestError() ? "" : undefined}
              title={ctx.t("request.label", { request: request.number })}
              aria-label={ctx.t("request.label", { request: request.number })}
              onClick={(event) => {
                event.stopPropagation()
                props.onRequest(request)
              }}
              // 双击圆点不算双击行：别把这一轮折起来。
              onDblClick={(event) => event.stopPropagation()}
            />
          )}
        </Show>
        <Show when={active()}>
          <span class="trj-turn-rail" aria-hidden="true" />
        </Show>
        <Show when={props.selected}>
          <span class="trj-selection-rail" aria-hidden="true" />
        </Show>
        <Show when={props.section.start && !requestOnly()}>
          <span class="trj-turn-label" classList={{ "trj-turn-label-active": active() }}>
            {turnLabel()}
          </span>
        </Show>
        <Show when={!requestOnly() && tag()} keyed>
          {(tag) => <span class={`trj-kind ${tag.kind}`}>{ctx.t(tag.key)}</span>}
        </Show>
      </div>
      <Show when={!requestOnly()}>
        <div class="trj-content">{content()}</div>
      </Show>
    </div>
  )
}
