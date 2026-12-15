/**
 * 轨迹工具栏：左边的整体折叠开关，右边的筛选框，下面一排带计数的快捷芯片。
 * 外观照 DSH 的 `TrajectoryToolbar`：吸顶、无边框的小按钮、22px 的输入框，窄时自动换行。
 * 筛选的匹配规则在 `filter.ts`；这里只把输入、候选和芯片的改动交给 `tab.tsx` 的状态机。
 */

import { createMemo, createUniqueId, For, Show, type JSX } from "solid-js"
import { createStore } from "solid-js/store"
import { createKeyed, usePlugin } from "@opencode/plugin/gui"
import { Icon } from "@opt-harness/ui/icon"
import { MenuScroll } from "@opt-harness/ui/menu-scroll"
import type definition from "./index"
import {
  applySuggestion,
  appendToken,
  parseFilter,
  quickCounts,
  removeTokens,
  suggest,
  type FacetField,
  type Field,
  type FilterEvent,
  type FilterIndex,
  type FilterState,
  type Suggestion,
} from "./filter"
import type { RowKind } from "./rows"

/**
 * 按钮和芯片共用的悬停、按下、聚焦样子（数值照 DSH 的 `TrajectoryToolbar.module.css`）：
 * 悬停和按下变成主文字色加浅底，聚焦是一圈 1px 的强调色外框。
 */
const CONTROL_STATES =
  "hover:text-[var(--text-strong)] hover:bg-[var(--background-weak)] aria-pressed:text-[var(--text-strong)] aria-pressed:bg-[var(--background-weak)] focus-visible:outline focus-visible:outline-1 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-interactive-base)]"

/** 折叠开关按钮里 ⊞/⊟ 图标的样子：等宽字体的 14px 字符，始终弱文字色。 */
const FOLD_ICON_CLASS = "font-mono text-[14px] leading-[14px] text-[var(--text-weak)]"

/**
 * 快捷芯片：点了就在查询里加上或去掉这个条件。种类照账本的种类标签，压缩自成一类；
 * 技能调用散在轮次、工具和事件行上，所以单列一个，`value` 为空表示这个分面的任何值。
 */
type Chip =
  | { readonly field: "kind"; readonly value: RowKind; readonly label: string }
  | { readonly field: "skill"; readonly value: ""; readonly label: string }

const CHIPS: readonly Chip[] = [
  { field: "kind", value: "user", label: "kind.user" },
  { field: "kind", value: "assistant", label: "kind.assistant" },
  { field: "kind", value: "tool", label: "kind.tool" },
  { field: "kind", value: "subtool", label: "kind.subtool" },
  { field: "kind", value: "context", label: "kind.context" },
  { field: "kind", value: "compaction", label: "kind.compacted" },
  { field: "skill", value: "", label: "toolbar.filterSkills" },
  { field: "kind", value: "event", label: "kind.event" },
]

/** 「全部」清掉的是这两个分面的条件，文字和别的分面照留。 */
const CHIP_FIELDS: readonly FacetField[] = ["kind", "skill"]

/** 候选列表里每个字段的文案键。 */
const FIELD_KEY: Record<Field, string> = {
  kind: "filter.field.kind",
  tool: "filter.field.tool",
  skill: "filter.field.skill",
  source: "filter.field.source",
  event: "filter.field.event",
  trigger: "filter.field.trigger",
  status: "filter.field.status",
  user: "filter.field.user",
  assistant: "filter.field.assistant",
  args: "filter.field.args",
  result: "filter.field.result",
  context: "filter.field.context",
}

/** 候选列表里一项的文案键：字段是它自己的名字，分面的值用账本和检查器的那份；工具名和技能名本身就是名字，没有文案。 */
function labelKey(field: Field, value: string | undefined): string | undefined {
  if (value === undefined) return FIELD_KEY[field]
  switch (field) {
    case "kind":
      return value === "compaction" ? "kind.compacted" : `kind.${value}`
    case "source":
      return `row.context.${value}`
    case "event":
      return `row.kind.${value}`
    case "trigger":
      return `compaction.trigger.${value}`
    case "status":
      return value === "error" ? "status.failed" : `status.${value}`
    default:
      return undefined
  }
}

const NO_SUGGESTIONS: readonly Suggestion[] = []
const mod = (value: number, size: number) => ((value % size) + size) % size

/**
 * 渲染吸顶的工具栏。三个开关按下的样子表示「收着」：时长按下表示按实际时长显示，
 * 轮次和调用按下表示能折的都折着。筛选的行为在 `tab.tsx` 的状态机里，这里只把输入事件发过去。
 */
export function Toolbar(props: {
  /** 时间概览条现在是否按实际时长排列。 */
  actualDuration: boolean
  /** 切换实际时长和等宽排列。 */
  onActualDurationChange: (value: boolean) => void
  /** 能折叠的轮次是不是都折着。 */
  turnsFolded: boolean
  /** 能折叠的调用是不是都折着。 */
  callsFolded: boolean
  /** 折起或展开所有轮次。 */
  onToggleTurns: () => void
  /** 折起或展开所有调用。 */
  onToggleCalls: () => void
  /** 子调用是不是都折着。 */
  subcallsFolded: boolean
  /** 折起或展开所有子调用。 */
  onToggleSubcalls: () => void
  /** 现在的筛选状态；关着时输入框显示空。 */
  filter: FilterState
  /** 把输入框和芯片的改动交给筛选状态机：新的原文和它拆出来的条件一起发。 */
  onFilter: (event: FilterEvent) => void
  /** 全部的行在各分面上的值和文字：候选和芯片上的数从这里数。 */
  index: () => FilterIndex
  /** 符合条件的行数；没在筛选时为 undefined。 */
  count: () => number | undefined
}): JSX.Element {
  const ctx = usePlugin<typeof definition>()
  const listID = createUniqueId()
  let input: HTMLInputElement | undefined

  const value = () => (props.filter.status === "on" ? props.filter.value : "")
  const terms = () => (props.filter.status === "on" ? props.filter.terms : [])

  /** 候选列表的样子：输入框有没有焦点、光标在哪、高亮哪一项、是不是收起来了（接受了一项或按了 Escape）。 */
  const [suggestUI, setSuggestUI] = createStore({ focused: false, caret: 0, active: 0, dismissed: false })

  const change = (next: string) => props.onFilter({ type: "query.changed", value: next, terms: parseFilter(next) })
  const syncCaret = (element: HTMLInputElement) => setSuggestUI("caret", element.selectionStart ?? 0)

  const suggestions = createMemo(() =>
    suggestUI.focused && !suggestUI.dismissed ? suggest(props.index(), value(), suggestUI.caret, terms()) : NO_SUGGESTIONS,
  )
  const open = () => suggestions().length > 0
  const optionID = (item: Suggestion) => `${listID}-${item.field}-${item.value ?? ""}`
  /** 高亮的那一项。列表短了就退到最后够得着的那一项，不清空高亮。 */
  const activeItem = () => suggestions()[Math.min(suggestUI.active, suggestions().length - 1)]
  const activeID = () => {
    const item = activeItem()
    return item !== undefined && open() ? optionID(item) : undefined
  }
  // 键盘上下移动时让高亮的那一项留在列表里。
  createKeyed(activeID, (id) => {
    if (id) document.getElementById(id)?.scrollIntoView({ block: "nearest" })
  })

  /** 接受一项候选：换掉光标所在的词，光标落到换好的字后面，列表收起，等下一次输入再开。 */
  const accept = (item: Suggestion) => {
    const next = applySuggestion(value(), suggestUI.caret, item)
    setSuggestUI({ caret: next.caret, active: 0, dismissed: true })
    change(next.value)
    queueMicrotask(() => input?.setSelectionRange(next.caret, next.caret))
  }

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.isComposing) return
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const size = suggestions().length
      if (size === 0) return
      event.preventDefault()
      const current = Math.min(suggestUI.active, size - 1)
      setSuggestUI("active", mod(current + (event.key === "ArrowDown" ? 1 : -1), size))
      return
    }
    if (event.key === "Enter") {
      // 没有表单可提交：回车只用来接受候选。
      event.preventDefault()
      const item = activeItem()
      if (item !== undefined && open()) accept(item)
      return
    }
    if (event.key === "Escape") {
      event.preventDefault()
      if (open()) setSuggestUI("dismissed", true)
      else if (value() !== "") change("")
    }
  }

  /** 芯片上的数：种类和技能之外的条件照算，选了「压缩」之后别的芯片还是各自的行数。 */
  const counts = createMemo(() => quickCounts(props.index(), terms()))
  const chipActive = (chip: Chip) =>
    terms().some((term) => term.field === chip.field && (chip.value === "" || term.value === chip.value))
  const anyChip = () => terms().some((term) => CHIP_FIELDS.some((field) => field === term.field))
  const toggleChip = (chip: Chip) =>
    change(chipActive(chip) ? removeTokens(value(), [chip.field]) : appendToken(value(), `${chip.field}:${chip.value}`))
  const chipCount = (chip: Chip) => (chip.field === "skill" ? counts().skills : counts().kinds[chip.value])

  const countText = () => {
    const count = props.count()
    return count === undefined ? undefined : ctx.plural("toolbar.filterCount", count)
  }
  const skillTitle = () => ctx.t("toolbar.filterSkillRoutes", { user: counts().mentioned, model: counts().called })

  return (
    <div
      role="toolbar"
      aria-label={ctx.t("toolbar.aria")}
      data-component="trajectory-toolbar"
      class="sticky top-0 z-[4] w-full min-h-[30px] border-b-[0.5px] border-b-[var(--border-weak-base)] bg-[var(--background-base)]"
    >
      <div class="flex min-h-[30px] w-full flex-wrap items-center gap-x-2 gap-y-1 px-1.5 py-1">
        <div class="flex min-w-0 flex-initial flex-wrap items-center gap-[2px]">
          <button
            type="button"
            class={`inline-flex h-[20px] flex-none items-center gap-1 rounded-[2px] border-0 bg-transparent px-[7px] text-12-regular text-[var(--text-weak)] cursor-pointer ${CONTROL_STATES}`}
            aria-label={ctx.t("toolbar.useActualDuration")}
            aria-pressed={props.actualDuration}
            title={props.actualDuration ? ctx.t("toolbar.useEqualWidth") : ctx.t("toolbar.useActualDuration")}
            onClick={() => props.onActualDurationChange(!props.actualDuration)}
          >
            <svg
              class="flex-none"
              viewBox="0 0 16 16"
              width={12}
              height={12}
              fill="none"
              stroke="currentColor"
              stroke-width="1.25"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <circle cx="8" cy="8" r="5.25" />
              <path d="M8 4.75V8l2.25 1.5" />
            </svg>
            {ctx.t("toolbar.duration")}
          </button>
          <button
            type="button"
            class={`inline-flex h-[20px] flex-none items-center gap-1 rounded-[2px] border-0 bg-transparent px-[5px] text-12-regular text-[var(--text-weak)] cursor-pointer ${CONTROL_STATES}`}
            aria-label={props.turnsFolded ? ctx.t("toolbar.expandTurns") : ctx.t("toolbar.collapseTurns")}
            aria-pressed={props.turnsFolded}
            title={props.turnsFolded ? ctx.t("toolbar.expandTurns") : ctx.t("toolbar.collapseTurns")}
            onClick={() => props.onToggleTurns()}
          >
            <span aria-hidden="true" class={FOLD_ICON_CLASS}>
              {props.turnsFolded ? "⊞" : "⊟"}
            </span>
            {ctx.t("toolbar.turns")}
          </button>
          <button
            type="button"
            class={`inline-flex h-[20px] flex-none items-center gap-1 rounded-[2px] border-0 bg-transparent px-[5px] text-12-regular text-[var(--text-weak)] cursor-pointer ${CONTROL_STATES}`}
            aria-label={props.callsFolded ? ctx.t("toolbar.expandCalls") : ctx.t("toolbar.collapseCalls")}
            aria-pressed={props.callsFolded}
            title={props.callsFolded ? ctx.t("toolbar.expandCalls") : ctx.t("toolbar.collapseCalls")}
            onClick={() => props.onToggleCalls()}
          >
            <span aria-hidden="true" class={FOLD_ICON_CLASS}>
              {props.callsFolded ? "⊞" : "⊟"}
            </span>
            {ctx.t("toolbar.calls")}
          </button>
          <button
            type="button"
            class={`inline-flex h-[20px] flex-none items-center gap-1 rounded-[2px] border-0 bg-transparent px-[5px] text-12-regular text-[var(--text-weak)] cursor-pointer ${CONTROL_STATES}`}
            aria-label={props.subcallsFolded ? ctx.t("toolbar.expandSubcalls") : ctx.t("toolbar.collapseSubcalls")}
            aria-pressed={props.subcallsFolded}
            title={props.subcallsFolded ? ctx.t("toolbar.expandSubcalls") : ctx.t("toolbar.collapseSubcalls")}
            onClick={() => props.onToggleSubcalls()}
          >
            <span aria-hidden="true" class={FOLD_ICON_CLASS}>
              {props.subcallsFolded ? "⊞" : "⊟"}
            </span>
            {ctx.t("toolbar.subcalls")}
          </button>
        </div>
        <div
          data-slot="trajectory-toolbar-filter"
          class="relative ml-auto flex h-[22px] min-w-[160px] max-w-full flex-[1_1_280px] items-center gap-1 rounded-[2px] border-[0.5px] border-[var(--border-weak-base)] bg-[var(--background-weak)] px-1.5 focus-within:border-[var(--text-interactive-base)] focus-within:bg-[var(--background-base)]"
        >
          <Icon name="magnifying-glass" class="flex-none" style={{ width: "11px", height: "11px", color: "var(--text-weaker)" }} />
          <input
            ref={input}
            type="text"
            role="combobox"
            value={value()}
            placeholder={ctx.t("toolbar.filterPlaceholder")}
            aria-label={ctx.t("toolbar.filter")}
            aria-expanded={open()}
            aria-controls={open() ? listID : undefined}
            aria-autocomplete="list"
            aria-activedescendant={activeID()}
            autocomplete="off"
            spellcheck={false}
            class="min-w-0 w-full border-0 bg-transparent p-0 text-12-regular text-[var(--text-strong)] outline-none placeholder:text-[var(--text-weaker)]"
            onInput={(event) => {
              setSuggestUI({ dismissed: false, active: 0 })
              syncCaret(event.currentTarget)
              change(event.currentTarget.value)
            }}
            onFocus={() => setSuggestUI({ focused: true, dismissed: false })}
            onBlur={() => setSuggestUI("focused", false)}
            onClick={(event) => syncCaret(event.currentTarget)}
            onKeyUp={(event) => syncCaret(event.currentTarget)}
            onKeyDown={onKeyDown}
          />
          <Show when={countText()} keyed>
            {(text) => <span class="flex-none text-12-regular text-[var(--text-weaker)] tabular-nums">{text}</span>}
          </Show>
          <Show when={value() !== ""}>
            <button
              type="button"
              aria-label={ctx.t("toolbar.filterClear")}
              class="flex h-[16px] w-[16px] flex-none items-center justify-center rounded-[2px] border-0 bg-transparent p-0 text-[var(--text-weaker)] cursor-pointer hover:text-[var(--text-strong)]"
              onPointerDown={(event) => event.preventDefault()}
              onClick={() => {
                change("")
                input?.focus()
              }}
            >
              <Icon name="close" style={{ width: "10px", height: "10px" }} />
            </button>
          </Show>
          {/* 候选列表：盖在芯片那一行上面。定位交给外层，`MenuScroll` 自己是 relative。 */}
          <Show when={open()}>
            <div
              data-floating-overlay
              class="absolute top-full right-0 z-[5] mt-px w-max min-w-full max-w-[min(420px,80vw)] rounded-[4px] border border-[var(--border-weak-base)] bg-[var(--background-base)] shadow-[var(--v2-elevation-raised)]"
            >
              <MenuScroll id={listID} role="listbox" aria-label={ctx.t("toolbar.filterSuggestions")} class="max-h-64" viewportClass="p-1">
                <For each={suggestions()}>
                  {(item) => (
                    <div
                      id={optionID(item)}
                      role="option"
                      aria-selected={activeItem() === item}
                      class="flex h-6 min-w-0 cursor-default select-none items-center gap-2 rounded-[2px] px-1.5 text-12-regular aria-selected:bg-[var(--background-weak)]"
                      onMouseMove={(event) => {
                        // 指针没动就不抢键盘的高亮。
                        if (event.movementX !== 0 || event.movementY !== 0) setSuggestUI("active", suggestions().indexOf(item))
                      }}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => accept(item)}
                    >
                      <span class="min-w-0 truncate font-mono text-[var(--text-strong)]">
                        {item.field}:{item.value ?? ""}
                      </span>
                      <Show when={labelKey(item.field, item.value)} keyed>
                        {(key) => <span class="min-w-0 truncate text-[var(--text-weak)]">{ctx.t(key)}</span>}
                      </Show>
                      <span class="ml-auto flex-none pl-3 text-[var(--text-weaker)] tabular-nums">{item.count}</span>
                    </div>
                  )}
                </For>
              </MenuScroll>
            </div>
          </Show>
        </div>
      </div>
      <div role="group" aria-label={ctx.t("toolbar.filterChips")} class="flex flex-wrap items-center gap-[2px] px-1.5 pb-1">
        <button
          type="button"
          class={`inline-flex h-[20px] flex-none items-center gap-1 rounded-[2px] border-0 bg-transparent px-[5px] text-12-regular text-[var(--text-weak)] cursor-pointer ${CONTROL_STATES}`}
          aria-pressed={!anyChip()}
          onClick={() => change(removeTokens(value(), CHIP_FIELDS))}
        >
          {ctx.t("toolbar.filterAll")}
          <span class="text-[var(--text-weaker)] tabular-nums">{counts().all}</span>
        </button>
        <For each={CHIPS}>
          {(chip) => (
            <button
              type="button"
              class={`inline-flex h-[20px] flex-none items-center gap-1 rounded-[2px] border-0 bg-transparent px-[5px] text-12-regular text-[var(--text-weak)] cursor-pointer ${CONTROL_STATES}`}
              aria-pressed={chipActive(chip)}
              title={chip.field === "skill" ? skillTitle() : undefined}
              onClick={() => toggleChip(chip)}
            >
              {ctx.t(chip.label)}
              <span class="text-[var(--text-weaker)] tabular-nums">{chipCount(chip)}</span>
            </button>
          )}
        </For>
      </div>
    </div>
  )
}

export default Toolbar
