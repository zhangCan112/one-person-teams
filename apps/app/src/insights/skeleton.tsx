import {
  createEffect,
  createMemo,
  createSignal,
  For,
  onCleanup,
  untrack,
  type JSX,
} from "solid-js"
import { createDefaultBoard } from "./board"
import type { CardId } from "./cards"
import { layoutBoard, type BoardPlacement } from "./layout"
import {
  createSkeletonState,
  selectSkeletonView,
  transitionSkeleton,
  type SkeletonEffect,
  type SkeletonEvent,
  type SkeletonState,
} from "./machine"

// 骨架屏的静态槽数组：会话卡首屏占位与真实列表的首屏条数一致（12 张，4 列 × 3 行）。
const SKEL_SLOTS = Array.from({ length: 12 }, (_, index) => index)

/** 骨架块的错峰相位：按块序号在宿主上内联负 animation-delay，步长 0.15s、对 1.4s 周期取模。
 *  负延迟让首帧每块都已在扫掠中段；扫掠的时长、缓动与高光统一在 CSS 的 .ins-skel::after，
 *  伪元素用 animation-delay: inherit 接住宿主上的值。键名必须用 CSS 短横线形式——Solid 的
 *  style 对象走 setProperty，驼峰键会被静默忽略。 */
function skelDelay(index: number): { "animation-delay": string } {
  return { "animation-delay": `-${((index * 0.15) % 1.4).toFixed(2)}s` }
}

const FILL_CARDS = new Set<CardId>(["daily-usage", "activity-heatmap", "token-composition"])

/** 骨架驻留的对外视图：把状态机与定时器驱动收在模块内部，route 只读两个布尔量。 */
export function createInsightsSkeleton(loading: () => boolean) {
  const hold = createSkeletonHold(loading)
  const view = createMemo(() => selectSkeletonView(hold()))

  return {
    skeleton: () => view().skeleton,
    leaving: () => view().leaving,
  }
}

/** 定时器 effect 到点要派发的事件：effect 名是动作（起 hold/fade），事件名是它的结果。 */
const TIMER_EVENTS: Record<SkeletonEffect["type"], SkeletonEvent> = {
  hold: { type: "hold.expired" },
  fade: { type: "fade.done" },
}

/** 骨架驻留的薄驱动：把核心数据的 pending 翻成状态机事件，消费定时器 effect——同时只持有
 *  一个，起新的先清旧的；计时器随宿主清理。pending 的读取在 effect 里，机器状态一律
 *  untrack，别把状态写进这个 effect 的依赖（否则每次换相都会再跑一遍）。 */
function createSkeletonHold(loading: () => boolean) {
  const [state, setState] = createSignal<SkeletonState>(createSkeletonState())
  let timer: ReturnType<typeof setTimeout> | undefined

  const dispatch = (event: SkeletonEvent) => {
    const previous = untrack(state)
    const next = transitionSkeleton(previous, event)

    if (next.state !== previous) setState(next.state)
    for (const effect of next.effects) {
      clearTimeout(timer)
      timer = setTimeout(() => dispatch(TIMER_EVENTS[effect.type]), effect.delayMs)
    }
  }

  createEffect(() => {
    const pending = loading()
    untrack(() => dispatch({ type: pending ? "loading" : "data" }))
  })

  onCleanup(() => clearTimeout(timer))

  return state
}

/** 首屏骨架：核心数据第一取（isPending）时的占位。与真实版式同一套布局类（ins-board / uikit-stat /
 *  ins-card / ins-session），卡即灰面，错峰微光扫过；min-height 对齐真卡典型高度，换真数据零位移。 */
export function InsightsSkeleton(props: { leaving?: boolean; width: number; view?: "checkup" | "usage" }) {
  if (props.view === "checkup") {
    return (
      <div class="ins-skeleton" role="status" data-leaving={props.leaving ? "" : undefined}>
        <div class="ins-body" data-scrollable aria-hidden="true">
          <div class="chk-root">
            <section class="chk-factbar ins-skel" style={skelDelay(0)} />
            <section class="chk-kpi-strip ins-skel" style={skelDelay(1)} />
            <div class="chk-grid">
              <div class="ins-card chk-card chk-col-5 ins-skel" style={skelDelay(2)} />
              <div class="ins-card chk-card chk-col-7 ins-skel" style={skelDelay(3)} />
              <div class="ins-card chk-card chk-col-7 ins-skel" style={skelDelay(4)} />
              <div class="ins-card chk-card chk-col-5 ins-skel" style={skelDelay(5)} />
              <div class="ins-card chk-card chk-col-12 ins-skel" style={skelDelay(6)} />
              <div class="ins-card chk-card chk-col-12 ins-skel" style={skelDelay(7)} />
            </div>
          </div>
        </div>
      </div>
    )
  }

  return <UsageSkeleton leaving={props.leaving} width={props.width} />
}

function UsageSkeleton(props: { leaving?: boolean; width: number }) {
  const defaults = createDefaultBoard()
  const layout = createMemo(() => layoutBoard(defaults, props.width))
  const placementStyle = (placement: BoardPlacement, index: number): JSX.CSSProperties => ({
    ...skelDelay(index),
    "grid-column": `${placement.x + 1} / span ${placement.w}`,
    "grid-row": `${placement.y + 1} / span ${placement.h}`,
  })

  return (
    <div class="ins-skeleton" role="status" data-leaving={props.leaving ? "" : undefined}>
      <div class="ins-body" data-scrollable aria-hidden="true">
        <div
          class="ins-board"
          data-layout={layout().style}
          style={{
            "--ins-columns": layout().columns,
            "--ins-gap": `${layout().gap}px`,
            "--ins-row-min": `${layout().rowMin}px`,
          }}
        >
          <For each={layout().placements}>
            {(placement, index) => {
              if (placement.id === "session-list") {
                return (
                  <div
                    class="ins-board-item"
                    style={{
                      "grid-column": `${placement.x + 1} / span ${placement.w}`,
                      "grid-row": `${placement.y + 1} / span ${placement.h}`,
                    }}
                  >
                    <section class="ins-card ins-sessions">
                      <div class="ins-toolbar">
                        <span class="ins-skel ins-skel-head" style={skelDelay(21)} />
                        <span class="ins-skel ins-skel-field" style={skelDelay(22)} />
                      </div>
                      <div class="ins-cards">
                        <For each={SKEL_SLOTS}>
                          {(slot) => <div class="ins-session ins-skel" style={skelDelay(15 + slot)} />}
                        </For>
                      </div>
                    </section>
                  </div>
                )
              }

              if (placement.id.startsWith("kpi-")) {
                return <div class="uikit-stat ins-skel" style={placementStyle(placement, index())} />
              }

              if (placement.id === "issue-sessions") {
                return <div class="ins-card ins-skel" style={placementStyle(placement, index())} />
              }

              return (
                <div
                  class={["ins-card", FILL_CARDS.has(placement.id) ? "ins-card-fill" : "", "ins-skel"]
                    .filter(Boolean)
                    .join(" ")}
                  style={placementStyle(placement, index())}
                />
              )
            }}
          </For>
        </div>
      </div>
    </div>
  )
}
