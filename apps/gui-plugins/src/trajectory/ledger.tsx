import { createMemo, onCleanup, Show, type JSX } from "solid-js"
import { createTrajectoryFormatter } from "./format"
import { Icon } from "@opt-harness/ui/icon"
import { useI18n } from "@opt-harness/ui/context/i18n"
import { createCopyFeedback } from "@opt-harness/session-ui/copy"
import { usePlugin, type IconName } from "@opencode/plugin/gui"
import type definition from "./index"
import { compactionKindKey, type Row } from "./rows"
import { countedToolNames, uniqueToolNames, type RowDecor } from "./story"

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

/** 事件行正文前面的文案键；每种事件一个条目。 */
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
}

/** 思考、回复超过这个字数就默认收成两行/四行，并给出「展开全文」。 */
const THINKING_CLAMP_CHARS = 60
const REPLY_CLAMP_CHARS = 160

/** 行动右边的状态记号：完成打勾、失败打叉、还在跑是省略号。 */
function statusMark(status: "streaming" | "running" | "completed" | "error"): string {
  if (status === "completed") return "✓"
  if (status === "error") return "✕"
  return "…"
}

/** 思考卡片右上角的复制按钮：复制这一步的完整思考，不受卡片折叠或截断影响。 */
function CopyThinkingButton(props: { text: string }) {
  const ctx = usePlugin<typeof definition>()
  const copy = createCopyFeedback({
    write: ctx.system.copy,
    onError: () => ctx.toast.show({ variant: "error", title: ctx.t("common.requestFailed") }),
  })
  const label = () => (copy.copied() ? ctx.t("common.copied") : ctx.t("record.copyThinking"))

  return (
    <button
      type="button"
      class="trj-copy"
      data-copied={copy.copied() ? "" : undefined}
      title={label()}
      aria-label={label()}
      onClick={(event) => {
        event.stopPropagation()
        copy.copy(props.text)
      }}
      // 连点两下不算双击步骤卡片：别把这一步的行动折起来。
      onDblClick={(event) => event.stopPropagation()}
    >
      <Icon name={copy.copied() ? "check" : "copy"} size="small" aria-hidden="true" />
    </button>
  )
}

/**
 * 账本的一行，按「AI 工作日记」的写法分几种：
 * 用户轮次是一张蓝色卡片，步骤是一张思考卡和/或回复卡，行动（工具调用）缩进挂在步骤下面，
 * 系统提示词、上下文和事件是灰色的细行；摘要行是折起来的东西的占位。
 * 行高不固定，由虚拟列表逐行测量（`tab.tsx`）。
 */
export function LedgerRow(props: {
  row: Row
  decor: RowDecor
  selected: boolean
  /** 概览条框选了区间，这一行在区间之外：淡下去。 */
  outside: boolean
  /** 思考或回复的全文展开了没有；键是 `行 id:think` 或 `行 id:reply`。 */
  expandedText: (key: string) => boolean
  onToggleText: (key: string) => void
  onSelect: (row: Row) => void
  /** 点了这一行上的请求圆点；传整行（一个步骤就是一次请求）。 */
  onRequest: (row: Row) => void
  onToggleTurn: (turnID: string) => void
  /** 点了行动摘要或双击一步：整个收起/展开这一步的行动（跟着当前视图的相反）。 */
  onToggleCalls: (stepID: string) => void
  /** 点了「还有 N 次行动」：把这一步剩下的行动都列出来。 */
  onExpandCalls: (stepID: string) => void
  /** 翻一次调用的子调用（`callID` 是那次调用行的 id）。 */
  onToggleSubcalls: (callID: string) => void
  /** 一轮里的记录数：双击折一轮之前，先看这一轮是不是不止一条。 */
  recordsInTurn: (turnID: string) => number
}): JSX.Element {
  const ctx = usePlugin<typeof definition>()
  const i18n = useI18n()
  const fmt = createMemo(() => createTrajectoryFormatter(i18n.locale()))
  let root: HTMLDivElement | undefined

  // 这一行带着焦点滚出已挂载的范围时，先把焦点交回滚动容器，不让浏览器去滚别的地方。
  onCleanup(() => {
    const element = root
    if (element && element.contains(document.activeElement)) {
      element.closest<HTMLElement>("[data-scrollable]")?.focus({ preventScroll: true })
    }
  })

  const step = () => (props.row.kind === "step" ? props.row : undefined)

  const thinkingText = () => {
    const row = step()
    return row ? row.reasoning || row.thinking : ""
  }
  const replyText = () => {
    const row = step()
    return row ? row.reply || row.text : ""
  }

  /** 单击：摘要行展开它折掉的内容，其余行选中。 */
  const onClick = () => {
    const row = props.row
    if (row.kind === "summary") {
      if (row.of === "turn") props.onToggleTurn(row.target)
      else if (row.of === "subcalls") props.onToggleSubcalls(row.target)
      else if (row.of === "more") props.onExpandCalls(row.target)
      else props.onToggleCalls(row.target)
      return
    }
    props.onSelect(row)
  }

  /** 双击折一轮（这一轮里不止一条记录时），否则折有调用的步骤。摘要行不响应双击。 */
  const onDoubleClick = (event: MouseEvent) => {
    if (props.row.kind === "summary") return
    if (props.row.kind === "turn") {
      if (props.recordsInTurn(props.row.id) > 1) {
        event.preventDefault()
        props.onToggleTurn(props.row.id)
      }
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
    // 焦点在行里的控件上（请求圆点、展开按钮）时让控件自己响应。
    if (event.target !== event.currentTarget) return
    event.preventDefault()
    onClick()
  }

  const requestButton = (row: Extract<Row, { kind: "step" }>) => (
    <button
      type="button"
      class="trj-request"
      data-error={row.error !== undefined ? "" : undefined}
      title={ctx.t("request.label", { request: row.requestNumber })}
      aria-label={ctx.t("request.label", { request: row.requestNumber })}
      onClick={(event) => {
        event.stopPropagation()
        props.onRequest(row)
      }}
      // 双击圆点不算双击行：别把这一轮折起来。
      onDblClick={(event) => event.stopPropagation()}
    />
  )

  const card = (kind: "think" | "reply", text: string, row: Extract<Row, { kind: "step" }>) => {
    const key = `${row.id}:${kind}`
    const expanded = () => props.expandedText(key)
    const limit = kind === "think" ? THINKING_CLAMP_CHARS : REPLY_CLAMP_CHARS
    const clampable = () => text.length > limit || text.includes("\n")
    const clamped = () => clampable() && !expanded()
    const label = kind === "think" ? ctx.t("record.thinking") : ctx.t("record.reply")
    return (
      <div class={kind === "think" ? "trj-think" : "trj-reply"}>
        <div class="trj-card-head">
          <span class={`trj-card-label ${kind === "think" ? "trj-label-think" : "trj-label-reply"}`}>
            <Icon name={kind === "think" ? "brain" : "comment"} size="small" aria-hidden="true" />
            {label}
          </span>
          <span class="trj-card-actions">
            <Show when={kind === "think" ? row.reasoningDuration : undefined} keyed>
              {(ms) => (
                <span class="trj-think-time">
                  {ctx.t("record.thinkingTime", {
                    duration: ctx.t("unit.seconds", { value: (ms / 1_000).toFixed(1) }),
                  })}
                </span>
              )}
            </Show>
            <Show when={kind === "think"}>
              <CopyThinkingButton text={text} />
            </Show>
            <Show when={clampable()}>
              <button
                type="button"
                class="trj-expand"
                aria-expanded={expanded()}
                onClick={(event) => {
                  event.stopPropagation()
                  props.onToggleText(key)
                }}
              >
                {expanded() ? ctx.t("row.text.collapse") : ctx.t("row.text.expand")}
              </button>
            </Show>
          </span>
        </div>
        <p class="trj-prose" data-clamped={clamped() ? "" : undefined}>
          {text}
        </p>
      </div>
    )
  }

  const stepContent = (row: Extract<Row, { kind: "step" }>) => {
    const thinking = thinkingText()
    const reply = replyText()
    const bare = !thinking && !reply
    return (
      <>
        <Show when={thinking}>{card("think", thinking, row)}</Show>
        <Show when={reply}>{card("reply", reply, row)}</Show>
        <Show when={bare}>
          <div class="trj-step-bare">
            {ctx.t(row.toolCount > 0 ? "record.toolCallOnly" : "record.noContent")}
          </div>
        </Show>
        <Show when={row.error}>
          {(error) => <div class="trj-step-error">{error()}</div>}
        </Show>
      </>
    )
  }

  const actionContent = (row: Extract<Row, { kind: "tool" } | { kind: "subtool" }>) => {
    const result = row.error ?? row.result
    const status = statusMark(row.status)
    const statusKind = row.status === "completed" ? "done" : row.status === "error" ? "error" : "running"
    const statusLabel =
      row.status === "completed"
        ? ctx.t("status.completed")
        : row.status === "error"
          ? ctx.t("status.failed")
          : ctx.t("status.running")
    return (
      <div class="trj-action-main" classList={{ "trj-action-sub": row.kind === "subtool" }}>
        <div class="trj-action-top">
          <span class="trj-action-ico" aria-hidden="true">
            <Icon name="terminal" size="small" />
          </span>
          <span class="trj-action-name">{row.name}</span>
          <Show when={row.text}>
            <span class="trj-action-args">{row.text}</span>
          </Show>
          <span class="trj-action-meta">
            <Show when={row.duration !== undefined}>
              <span class="trj-action-duration">{fmt().duration(row.duration)}</span>
            </Show>
            <span class={`trj-action-status trj-action-status-${statusKind}`} title={statusLabel} aria-label={statusLabel}>
              {status}
            </span>
          </span>
        </div>
        <Show when={result || row.status === "streaming" || row.status === "running"}>
          <div class="trj-action-result" classList={{ "trj-result-error": row.error !== undefined }}>
            <span class="trj-action-arrow" aria-hidden="true">
              {"→"}
            </span>
            <Show when={result} fallback={<span class="trj-action-pending">{statusLabel}</span>}>
              {result}
            </Show>
          </div>
        </Show>
      </div>
    )
  }

  const envIcon = (row: Row): IconName => {
    switch (row.kind) {
      case "system":
        return "settings-gear"
      case "context":
        return "info"
      case "event":
        return row.label === "compaction" ? "archive" : "clock"
      default:
        return "info"
    }
  }

  const envContent = (row: Extract<Row, { kind: "system" | "context" | "event" }>) => {
    if (row.kind === "system") {
      return (
        <>
          <span class="trj-env-label">{ctx.t("row.system.first")}</span>
          <span class="trj-env-note">{ctx.t("row.system.hint")}</span>
        </>
      )
    }
    if (row.kind === "context") {
      const head = row.detail ? `${ctx.t(CONTEXT_KEY[row.source])} · ${row.detail}` : ctx.t(CONTEXT_KEY[row.source])
      return (
        <>
          <span class="trj-env-label">{head}</span>
          <Show when={row.text && row.text !== row.detail}>
            <span class="trj-env-text">{row.text}</span>
          </Show>
        </>
      )
    }
    const label = row.label === "compaction" ? ctx.t(compactionKindKey(row.compaction)) : ctx.t(EVENT_PREFIX[row.label])
    return (
      <>
        <span class="trj-env-label">{label}</span>
        <Show when={row.text}>
          <span class="trj-env-text">
            {" · "}
            {row.text}
          </span>
        </Show>
      </>
    )
  }

  const summaryContent = (row: Extract<Row, { kind: "summary" }>) => {
    if (row.of === "turn") {
      return (
        <div class="trj-turn-summary">
          <span class="trj-summary-chevron" aria-hidden="true">
            {"▸"}
          </span>
          {ctx.plural("summary.turnFolded", row.steps)}
        </div>
      )
    }
    const names =
      row.of === "more"
        ? countedToolNames(row.toolNames).slice(0, 4).join(" · ")
        : uniqueToolNames(row.toolNames).slice(0, 4).join(", ")
    const text =
      row.of === "more"
        ? ctx.plural("summary.moreActions", row.toolNames.length)
        : row.of === "subcalls"
          ? ctx.plural("summary.subcalls", row.toolNames.length)
          : ctx.plural("summary.actions", row.toolNames.length)
    return (
      <div class="trj-action-main" classList={{ "trj-action-sub": row.of === "subcalls" }}>
        <div class="trj-action-summary">
          <span class="trj-summary-chevron" aria-hidden="true">
            {"▸"}
          </span>
          <span class="trj-action-summary-text">{text}</span>
          <Show when={names}>
            <span class="trj-action-summary-names">
              {" · "}
              {names}
            </span>
          </Show>
        </div>
      </div>
    )
  }

  const content = (): JSX.Element => {
    const row = props.row
    if (row.kind === "turn") {
      const notes = row.skills.map((skill) => ctx.plural("row.turn.skill", skill.chars, { name: skill.name }))
      if (row.files > 0) notes.push(ctx.plural("row.turn.files", row.files))
      return (
        <div class="trj-user">
          <div class="trj-card-head">
            <span class="trj-card-label trj-label-user">
              <Icon name="comment" size="small" aria-hidden="true" />
              {ctx.t("kind.user")}
            </span>
          </div>
          <Show when={notes.length > 0}>
            <div class="trj-turn-notes">{notes.join(" · ")}</div>
          </Show>
          <p class="trj-user-text">{row.body || row.text}</p>
        </div>
      )
    }
    if (row.kind === "step") return stepContent(row)
    if (row.kind === "tool" || row.kind === "subtool") return actionContent(row)
    if (row.kind === "system" || row.kind === "context" || row.kind === "event") {
      return (
        <div class="trj-env-line">
          <span class="trj-env-ico" aria-hidden="true">
            <Icon name={envIcon(row)} size="small" />
          </span>
          {envContent(row)}
        </div>
      )
    }
    return summaryContent(row)
  }

  const rowClass = () => {
    const row = props.row
    if (row.kind === "summary") return row.of === "turn" ? "trj-row trj-row-summary-turn" : "trj-row trj-row-action trj-row-summary"
    if (row.kind === "turn") return "trj-row trj-row-turn"
    if (row.kind === "step") return "trj-row trj-row-step"
    if (row.kind === "tool" || row.kind === "subtool") return "trj-row trj-row-action"
    return "trj-row trj-row-env"
  }

  return (
    <div
      ref={root}
      role="row"
      tabIndex={0}
      data-component="trajectory-row"
      data-kind={props.row.kind}
      data-of={props.row.kind === "summary" ? props.row.of : undefined}
      data-row-id={props.row.id}
      data-selected={props.selected ? "" : undefined}
      data-outside={props.outside ? "" : undefined}
      data-first={props.decor.first ? "" : undefined}
      data-last={props.decor.last ? "" : undefined}
      class={rowClass()}
      classList={{
        "trj-row-subtool": props.row.kind === "subtool",
        "trj-row-summary": props.row.kind === "summary",
      }}
      aria-selected={props.selected}
      onClick={onClick}
      onDblClick={onDoubleClick}
      onKeyDown={onKeyDown}
    >
      <div class="trj-gutter">
        <Show when={props.row.kind === "turn"}>
          <span class="trj-turn-tag">{ctx.t("turn.title", { index: (props.row as Extract<Row, { kind: "turn" }>).index })}</span>
        </Show>
        <Show when={step()} keyed>
          {(step) => (
            <>
              {requestButton(step)}
              <span class="trj-rail-line" aria-hidden="true" />
              <span class="trj-step-num">{String(step.step).padStart(2, "0")}</span>
            </>
          )}
        </Show>
        <Show when={props.row.kind === "tool" || props.row.kind === "subtool" || (props.row.kind === "summary" && props.row.of !== "turn")}>
          <span class="trj-rail-line" aria-hidden="true" />
        </Show>
      </div>
      <div class="trj-main">{content()}</div>
    </div>
  )
}
