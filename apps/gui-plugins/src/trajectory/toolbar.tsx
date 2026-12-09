/**
 * 轨迹工具栏：左边的整体折叠开关，右边一个常驻的搜索框。
 * 外观照 DSH 的 `TrajectoryToolbar`：吸顶、无边框的小按钮、22px 的搜索框，窄时自动换行。
 */

import type { JSX } from "solid-js"
import { Icon } from "@opt-harness/ui/icon"
import { usePlugin } from "@opencode/plugin/gui"
import type definition from "./index"
import type { SearchEvent, SearchState } from "./search"

/**
 * 三个按钮共用的悬停、按下、聚焦样子（数值照 DSH 的 `TrajectoryToolbar.module.css`）：
 * 悬停和按下变成主文字色加浅底，聚焦是一圈 1px 的强调色外框。
 */
const CONTROL_STATES =
  "hover:text-[var(--text-strong)] hover:bg-[var(--background-weak)] aria-pressed:text-[var(--text-strong)] aria-pressed:bg-[var(--background-weak)] focus-visible:outline focus-visible:outline-1 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-interactive-base)]"

/** 折叠开关按钮里 ⊞/⊟ 图标的样子：等宽字体的 14px 字符，始终弱文字色。 */
const FOLD_ICON_CLASS = "font-mono text-[14px] leading-[14px] text-[var(--text-weak)]"

/**
 * 渲染吸顶的工具栏。三个开关按下的样子表示「收着」：时长按下表示按实际时长显示，
 * 轮次和调用按下表示能折的都折着。搜索的行为在 `tab.tsx` 的状态机里，这里只把输入事件发过去。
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
  /** 现在的搜索状态；收起时输入框显示空。 */
  search: SearchState
  /** 把输入框的键盘和输入事件交给搜索状态机。 */
  onSearch: (event: SearchEvent) => void
  /** 一个查询命中的行，输入时随事件一起发。 */
  matchesFor: (value: string) => readonly string[]
  /** 交出输入框元素：状态机要聚焦和取消聚焦它。 */
  setInput: (element: HTMLInputElement) => void
}): JSX.Element {
  const ctx = usePlugin<typeof definition>()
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
          data-slot="trajectory-toolbar-search"
          class="ml-auto flex h-[22px] min-w-[84px] max-w-full flex-[0_1_164px] items-center gap-1 rounded-[2px] border-[0.5px] border-[var(--border-weak-base)] bg-[var(--background-weak)] px-1.5 focus-within:border-[var(--text-interactive-base)] focus-within:bg-[var(--background-base)]"
        >
          <Icon name="magnifying-glass" class="flex-none" style={{ width: "11px", height: "11px", color: "var(--text-weaker)" }} />
          <input
            ref={props.setInput}
            type="search"
            value={props.search.status === "open" ? props.search.value : ""}
            placeholder={ctx.t("toolbar.searchPlaceholder")}
            aria-label={ctx.t("toolbar.search")}
            class="min-w-0 w-full border-0 bg-transparent p-0 text-12-regular text-[var(--text-strong)] outline-none placeholder:text-[var(--text-weaker)]"
            onInput={(event) => {
              const value = event.currentTarget.value
              props.onSearch({ type: "query.changed", value, rowIDs: props.matchesFor(value) })
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault()
                props.onSearch({ type: "move", delta: event.shiftKey ? -1 : 1 })
              } else if (event.key === "Escape") {
                props.onSearch({ type: "close" })
                event.currentTarget.blur()
              }
            }}
          />
        </div>
      </div>
    </div>
  )
}

export default Toolbar
