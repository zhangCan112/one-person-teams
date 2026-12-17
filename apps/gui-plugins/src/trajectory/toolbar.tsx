/**
 * 轨迹工具栏：左边「完整过程 / 只看思考」的视图开关和统计数字，右边筛选框和几个小开关
 * （时间详情、轮次、子调用），第二行是带计数的快捷芯片（数量为 0 的类目收起来）。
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
  type ContentPart,
  type FacetField,
  type Field,
  type FilterEvent,
  type FilterIndex,
  type FilterState,
  type Suggestion,
} from "./filter"
import type { RowKind } from "./rows"

/**
 * 快捷芯片：点了就在查询里加上或去掉这个条件。内容类型是「思考 / 回复 / 行动」，
 * 和账本的写法对上；其余照旧的分面（种类、技能），压缩自成一类。`skill` 的 `value` 为空表示任何技能调用。
 */
type Chip =
  | { readonly field: "kind"; readonly value: RowKind; readonly label: string; readonly dot?: string }
  | { readonly field: "part"; readonly value: ContentPart; readonly label: string; readonly dot?: string }
  | { readonly field: "skill"; readonly value: ""; readonly label: string; readonly dot?: string }

const CHIPS: readonly Chip[] = [
  { field: "kind", value: "user", label: "kind.user", dot: "trj-dot-user" },
  { field: "part", value: "thinking", label: "kind.thinking", dot: "trj-dot-assistant" },
  { field: "part", value: "reply", label: "kind.reply", dot: "trj-dot-reply" },
  { field: "part", value: "action", label: "toolbar.filterAction", dot: "trj-dot-tool" },
  { field: "kind", value: "subtool", label: "kind.subtool", dot: "trj-dot-subtool" },
  { field: "kind", value: "context", label: "kind.context", dot: "trj-dot-context" },
  { field: "kind", value: "compaction", label: "kind.compacted" },
  { field: "skill", value: "", label: "toolbar.filterSkills" },
  { field: "kind", value: "event", label: "kind.event" },
]

/** 「全部」清掉的是这三个分面的条件，文字和别的分面照留。 */
const CHIP_FIELDS: readonly FacetField[] = ["kind", "part", "skill"]

/** 候选列表里每个字段的文案键。 */
const FIELD_KEY: Record<Field, string> = {
  kind: "filter.field.kind",
  part: "filter.field.part",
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
    case "part":
      return value === "action" ? "toolbar.filterAction" : `kind.${value}`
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

export function Toolbar(props: {
  /** 「只看思考」：行动默认全收成摘要。false 是「完整过程」。 */
  quiet: boolean
  onModeChange: (quiet: boolean) => void
  /** 轮次是不是都折着。 */
  turnsFolded: boolean
  onToggleTurns: () => void
  /** 子调用是不是都折着。 */
  subcallsFolded: boolean
  onToggleSubcalls: () => void
  /** 详细时间轴（三泳道）展开着；false 时显示会话节奏带。 */
  detailTimeline: boolean
  onToggleDetailTimeline: () => void
  /** 详细时间轴现在是否按实际时长排列。 */
  actualDuration: boolean
  onActualDurationChange: (value: boolean) => void
  /** 这份会话的统计：轮、步、行动各有多少。 */
  stats: { readonly turns: number; readonly steps: number; readonly actions: number }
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
  const chipCount = (chip: Chip) => {
    if (chip.field === "skill") return counts().skills
    if (chip.field === "part") return counts().parts[chip.value]
    return counts().kinds[chip.value]
  }
  /** 数量为 0 的类目只在已被选中时出现，别让空类目占一排。 */
  const visibleChips = createMemo(() => CHIPS.filter((chip) => chipActive(chip) || chipCount(chip) > 0))

  const countText = () => {
    const count = props.count()
    return count === undefined ? undefined : ctx.plural("toolbar.filterCount", count)
  }
  const skillTitle = () => ctx.t("toolbar.filterSkillRoutes", { user: counts().mentioned, model: counts().called })
  const statsLabel = () =>
    [
      ctx.plural("toolbar.stat.turns", props.stats.turns),
      ctx.plural("toolbar.stat.steps", props.stats.steps),
      ctx.plural("toolbar.stat.actions", props.stats.actions),
    ].join(" · ")

  return (
    <div
      role="toolbar"
      aria-label={ctx.t("toolbar.aria")}
      data-component="trajectory-toolbar"
      class="trj-toolbar"
    >
      <div class="trj-toolbar-row">
        <div class="trj-mode" role="group" aria-label={ctx.t("toolbar.modeAria")}>
          <button
            type="button"
            class="trj-mode-btn"
            aria-pressed={!props.quiet}
            onClick={() => props.onModeChange(false)}
          >
            {ctx.t("toolbar.modeFull")}
          </button>
          <button
            type="button"
            class="trj-mode-btn"
            aria-pressed={props.quiet}
            onClick={() => props.onModeChange(true)}
          >
            {ctx.t("toolbar.modeThinking")}
          </button>
        </div>
        <div class="trj-stats" aria-label={statsLabel()}>
          <span>{ctx.plural("toolbar.stat.turns", props.stats.turns)}</span>
          <span class="trj-stats-sep" aria-hidden="true">
            {"·"}
          </span>
          <span>{ctx.plural("toolbar.stat.steps", props.stats.steps)}</span>
          <span class="trj-stats-sep" aria-hidden="true">
            {"·"}
          </span>
          <span>{ctx.plural("toolbar.stat.actions", props.stats.actions)}</span>
        </div>
        <div class="trj-toolbar-right">
          <div data-slot="trajectory-toolbar-filter" class="trj-filter">
            <Icon
              name="magnifying-glass"
              class="flex-none"
              style={{ width: "12px", height: "12px", color: "var(--text-weaker)" }}
            />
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
              class="trj-filter-input"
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
              {(text) => <span class="trj-filter-count">{text}</span>}
            </Show>
            <Show when={value() !== ""}>
              <button
                type="button"
                aria-label={ctx.t("toolbar.filterClear")}
                class="trj-filter-clear"
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => {
                  change("")
                  input?.focus()
                }}
              >
                <Icon name="close" style={{ width: "10px", height: "10px" }} />
              </button>
            </Show>
            {/* 候选列表：盖在下面的行上面。 */}
            <Show when={open()}>
              <div
                data-floating-overlay
                class="absolute top-full right-0 z-[5] mt-1 w-max min-w-full max-w-[min(420px,80vw)] rounded-[6px] border border-[var(--border-weak-base)] bg-[var(--background-strong)] shadow-[var(--v2-elevation-raised)]"
              >
                <MenuScroll id={listID} role="listbox" aria-label={ctx.t("toolbar.filterSuggestions")} class="max-h-64" viewportClass="p-1">
                  <For each={suggestions()}>
                    {(item) => (
                      <div
                        id={optionID(item)}
                        role="option"
                        aria-selected={activeItem() === item}
                        class="flex h-6 min-w-0 cursor-default select-none items-center gap-2 rounded-[4px] px-1.5 text-12-regular aria-selected:bg-[var(--background-weak)]"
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
          <button
            type="button"
            class="trj-tool-btn"
            aria-pressed={props.detailTimeline}
            aria-label={ctx.t(props.detailTimeline ? "toolbar.hideTimeline" : "toolbar.showTimeline")}
            title={ctx.t(props.detailTimeline ? "toolbar.hideTimeline" : "toolbar.showTimeline")}
            onClick={() => props.onToggleDetailTimeline()}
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
            {ctx.t("toolbar.timeline")}
          </button>
          <Show when={props.detailTimeline}>
            <button
              type="button"
              class="trj-tool-btn"
              aria-pressed={props.actualDuration}
              aria-label={props.actualDuration ? ctx.t("toolbar.useEqualWidth") : ctx.t("toolbar.useActualDuration")}
              title={props.actualDuration ? ctx.t("toolbar.useEqualWidth") : ctx.t("toolbar.useActualDuration")}
              onClick={() => props.onActualDurationChange(!props.actualDuration)}
            >
              {ctx.t("toolbar.duration")}
            </button>
          </Show>
          <button
            type="button"
            class="trj-tool-btn"
            aria-label={props.turnsFolded ? ctx.t("toolbar.expandTurns") : ctx.t("toolbar.collapseTurns")}
            aria-pressed={props.turnsFolded}
            title={props.turnsFolded ? ctx.t("toolbar.expandTurns") : ctx.t("toolbar.collapseTurns")}
            onClick={() => props.onToggleTurns()}
          >
            <span aria-hidden="true" class="trj-tool-icon">
              {props.turnsFolded ? "⊞" : "⊟"}
            </span>
            {ctx.t("toolbar.turns")}
          </button>
          <button
            type="button"
            class="trj-tool-btn"
            aria-label={props.subcallsFolded ? ctx.t("toolbar.expandSubcalls") : ctx.t("toolbar.collapseSubcalls")}
            aria-pressed={props.subcallsFolded}
            title={props.subcallsFolded ? ctx.t("toolbar.expandSubcalls") : ctx.t("toolbar.collapseSubcalls")}
            onClick={() => props.onToggleSubcalls()}
          >
            <span aria-hidden="true" class="trj-tool-icon">
              {props.subcallsFolded ? "⊞" : "⊟"}
            </span>
            {ctx.t("toolbar.subcalls")}
          </button>
        </div>
      </div>
      <div role="group" aria-label={ctx.t("toolbar.filterChips")} class="trj-chips">
        <button
          type="button"
          class="trj-chip"
          aria-pressed={!anyChip()}
          onClick={() => change(removeTokens(value(), CHIP_FIELDS))}
        >
          {ctx.t("toolbar.filterAll")}
          <span class="trj-chip-count">{counts().all}</span>
        </button>
        <For each={visibleChips()}>
          {(chip) => (
            <button
              type="button"
              class="trj-chip"
              aria-pressed={chipActive(chip)}
              title={chip.field === "skill" ? skillTitle() : undefined}
              onClick={() => toggleChip(chip)}
            >
              <Show when={chip.dot}>
                {(dot) => <span class={`trj-chip-dot ${dot()}`} aria-hidden="true" />}
              </Show>
              {ctx.t(chip.label)}
              <span class="trj-chip-count">{chipCount(chip)}</span>
            </button>
          )}
        </For>
      </div>
    </div>
  )
}

export default Toolbar
