import { createMemo, createSignal, For, onCleanup, onMount, Show, type JSX } from "solid-js"
import { useI18n } from "@opt-harness/ui/context/i18n"
import { usePlugin } from "@opencode/plugin/gui"
import type definition from "./index"
import { createTrajectoryFormatter } from "./format"
import { fitTimeline, type IdleSpan, type Span } from "./timeline"
import { clampViewport, focusRange, MIN_DRAG_PX, panViewport, rangeGeometry, visibleRange, zoomViewport, type FocusRange, type Viewport } from "./viewport"

/** 三条泳道的标签文案键，从上到下。 */
const LANES = ["column.input", "column.model", "column.tools"] as const

/** 一根条画在轨道里的水平位置和宽度。 */
type Geometry = { left: string; width: string }

/** 悬停提示停一会儿再出（毫秒）。 */
const TOOLTIP_DELAY_MS = 500

/**
 * 一根条画在轨道里的水平位置和宽度。`start`/`end` 是显示坐标（`compressTimeline` 给的），`total` 是显示坐标的总长度。
 * 按比例折成百分数，左右各留一条缝（宽度的 8%，最多 1px），最窄 2px。总长度为零时画在原点。
 */
function spanGeometry(start: number, end: number, total: number): Geometry {
  if (total <= 0) return { left: "0px", width: "max(2px, 0px)" }
  const left = (start / total) * 100
  const width = ((end - start) / total) * 100
  const gap = `min(${width * 0.08}%, 1px)`
  return { left: `calc(${left}% + ${gap})`, width: `max(2px, calc(${width}% - ${gap} - ${gap}))` }
}

/** 等宽排列的一根条：放得下时每根 8px、间隔 2px 从左排开；放不下时整体按比例压缩。 */
function evenGeometry(index: number, count: number): Geometry {
  return { left: `min(${index * 10}px, ${(index * 100) / count}%)`, width: `min(8px, ${80 / count}%)` }
}

/** 一段空闲：竖着占满三条泳道的斜纹带。宽度就是它在显示坐标里分到的那一段，最窄 3px。 */
function idleGeometry(idle: IdleSpan, total: number): Geometry {
  const width = ((idle.end - idle.start) / total) * 100
  return { left: `calc(${(idle.start / total) * 100}% + max(${width}%, 3px) / 2 - ${width}% / 2)`, width: `max(${width}%, 3px)` }
}

/**
 * 一根条的底色：出错全红；用户蓝、上下文绿、工具琥珀、消息紫，和账本的种类标签是同一组颜色
 * （`ledger.css` 里 `.trj-root` 的 `--trj-*`）。消息条在首 token 之后换深色（两色渐变）。
 */
function spanColor(span: Span): string {
  if (span.error) return "var(--icon-critical-base)"
  switch (span.kind) {
    case "user":
      return "var(--trj-blue)"
    case "context":
      return "var(--trj-green-bar)"
    case "tool":
      return "var(--trj-orange-bar)"
    case "message": {
      const length = span.end - span.start
      const ttft = span.ttft
      if (ttft === undefined || ttft <= 0 || length <= 0 || ttft >= length) return "var(--trj-purple-bar)"
      const at = (ttft / length) * 100
      const waiting = "color-mix(in srgb, var(--trj-purple-bar) 45%, var(--background-weak))"
      return `linear-gradient(to right, ${waiting} 0, ${waiting} ${at}%, var(--trj-purple-bar) ${at}%, var(--trj-purple-bar) 100%)`
    }
  }
}

/**
 * 一根条的不透明度：搜索没命中的淡到 0.14；框选了区间时区间外的淡到 0.24（搜索优先）；
 * 消息条和工具条全实，其余 0.78；选中的永远全实。
 */
function spanOpacity(insideFocus: boolean, selected: boolean, hit: boolean | undefined, solid: boolean): string {
  if (selected) return "1"
  if (hit === false) return "0.14"
  if (hit === true) return "1"
  if (!insideFocus) return "0.24"
  return solid ? "1" : "0.78"
}

/** 选中条的一圈强调色描边。 */
function spanShadow(selected: boolean): string | undefined {
  return selected ? "0 0 0 1px var(--background-weak), 0 0 0 2px var(--text-interactive-base)" : undefined
}

/** 指针位置占轨道宽度的比例（0 到 1）。 */
function fractionOf(element: HTMLElement, clientX: number): number {
  const rect = element.getBoundingClientRect()
  return Math.min(1, Math.max(0, (clientX - rect.left) / Math.max(1, rect.width)))
}

/**
 * 时间概览条：账本上方那条 50px 高的泳道图。左边是「输入／模型／工具」三条泳道的标签，
 * 右边是轨道，每个 `Span` 一根 8px 高的小条；轮次交界处画 0.5px 的竖线。
 *
 * `actualDuration` 为真时按真实时间比例排（零长度的条也有 2px，用户和上下文的标记靠它），但没有任何条在跑的空档
 * 超过阈值后只占固定宽度，画成一条斜纹的空闲带；为假时等宽排列，下面的交互都没有。
 *
 * 轨道上的操作（和 DSH 一样）：
 * - 点一根条选中对应行；点空白处框选最短的一段并把最近的记录滚到眼前。
 * - 按住拖出一段是框选：区间外的条和账本的行淡下去。Escape、双击、右键点一下取消。
 * - 滚轮以指针那一点为中心缩放（`viewport`），放大后按住右键拖动平移。
 *
 * `turn` 是锁定的轮次：读者选中了某一轮里的行时，条只给这一轮的，时间轴也缩到这一轮，
 * 右上角写明是第几轮，免得把一轮的长度误读成整个会话的。
 */
export function Overview(props: {
  spans: readonly Span[]
  /** 锁定的轮次号；undefined 是整个会话。 */
  turn: number | undefined
  /** 按实际时长排；false 时等宽排列。 */
  actualDuration: boolean
  /** 选中的行 id，对应的条描一圈强调色。 */
  selectedID: string | undefined
  /** 搜索的命中行；undefined 表示没在搜，没命中的条淡到 0.14。 */
  hitIDs: ReadonlySet<string> | undefined
  /** 各轮次的创建时刻，画轮次分界竖线。 */
  turnStarts: readonly number[]
  /** 放大时轨道看的那一段（显示坐标）；undefined 是整个会话。 */
  viewport: Viewport | undefined
  /** 框选的区间（显示坐标）；undefined 是没有框选。 */
  focus: FocusRange | undefined
  /** 点一根条时带上它的行 id。 */
  onSelect: (rowID: string) => void
  /** 点了空白处：把最近的记录滚到眼前，不选中。 */
  onReveal: (rowID: string) => void
  onViewportChange: (viewport: Viewport | undefined) => void
  onFocusChange: (focus: FocusRange | undefined) => void
}): JSX.Element {
  const ctx = usePlugin<typeof definition>()
  const i18n = useI18n()
  const fmt = createMemo(() => createTrajectoryFormatter(i18n.locale()))

  // 按实际时长排时的显示坐标：条与条之间超过阈值的空档压成固定宽度（`fitTimeline`），空闲的时间不再占满轨道。
  const timeline = createMemo(() => fitTimeline(props.spans))
  const total = () => timeline().duration
  /** 现在生效的视口：存下来的那一段落在整个会话里，放得下整个会话就等于没放大。 */
  const viewport = createMemo(() => (props.actualDuration ? clampViewport(props.viewport, total()) : undefined))
  const items = createMemo(() => {
    const placed = props.actualDuration ? timeline().items : props.spans.map((span) => ({ span, start: 0, end: 0 }))
    return placed.map((item, index) => ({ ...item, index }))
  })
  /** 放大时只画视口里的条（两头各多留一根宽度的余量）。 */
  const shown = createMemo(() => {
    const current = viewport()
    const list = items()
    if (!current) return list
    return list.filter((item) => item.end >= current.start && item.start <= current.start + current.length)
  })
  const focus = createMemo(() => (props.actualDuration ? props.focus : undefined))

  // 落在时间范围内的轮次时刻 → 竖线的横坐标（百分数）。
  const boundaries = createMemo(() => {
    if (!props.actualDuration) return []
    const { duration, at } = timeline()
    if (duration <= 0) return []
    const spans = props.spans
    let last = spans.at(0)?.start ?? 0
    for (const span of spans) if (span.end > last) last = span.end
    return props.turnStarts.filter((time) => time >= spans[0].start && time <= last).map((time) => (at(time) / duration) * 100)
  })

  /** 画条的容器铺满整个会话；放大时把它平移、拉宽，条自己的位置不用重算。 */
  const projected = createMemo(() => {
    const current = viewport()
    const length = total()
    if (!current || length <= 0) return { left: "0%", width: "100%" }
    return { left: `${(-current.start / length) * 100}%`, width: `${(length / current.length) * 100}%` }
  })
  /** 框选的高亮在轨道坐标里（不跟着画条的容器平移）。 */
  const focusBox = createMemo(() => {
    const range = focus()
    return range ? rangeGeometry(range, viewport(), total()) : undefined
  })
  const inFocus = (item: { start: number; end: number }) => {
    const range = focus()
    return range === undefined || (item.start <= range.end && item.end >= range.start)
  }

  /** 悬停提示：消息条有首 token 和生成长度时写「首 token · 解码」，否则写总计和开始时间。 */
  const titleOf = (span: Span): string => {
    const format = fmt()
    const length = span.end - span.start
    if (span.kind === "message" && span.ttft !== undefined && length - span.ttft > 0) {
      return ctx.t("timeline.ttftDecoding", { ttft: format.duration(span.ttft), decoding: format.duration(length - span.ttft) })
    }
    return `${ctx.t("timeline.total", { duration: format.duration(length) })} · ${ctx.t("timeline.started", { time: format.time(span.start) })}`
  }
  const idleTitle = (idle: IdleSpan) => ctx.t("timeline.idle", { duration: fmt().duration(idle.time) })

  // 指针状态。按下到松开是一次操作：左键框选或点选，右键平移。
  const [track, setTrack] = createSignal<HTMLDivElement>()
  const [hoverX, setHoverX] = createSignal<number>()
  /** 停一会儿才出的悬停提示：停在哪一根上、它的提示文字、指针的位置。 */
  const [tip, setTip] = createSignal<{ readonly x: number; readonly y: number; readonly text: string }>()
  let tipTimer: ReturnType<typeof setTimeout> | undefined
  const clearTip = () => {
    clearTimeout(tipTimer)
    setTip(undefined)
  }
  let gesture:
    | { readonly kind: "drag"; readonly pointerId: number; readonly anchor: number; readonly anchorX: number; readonly rowID: string | undefined }
    | { readonly kind: "pan"; readonly pointerId: number; readonly anchorX: number; readonly anchorStart: number; moved: boolean }
    | undefined
  onCleanup(clearTip)

  /** 指针下面那一根（条或空闲带）的提示文字；空白处是 undefined。 */
  const textUnder = (target: EventTarget | null): string | undefined => {
    const element = target instanceof HTMLElement ? target.closest<HTMLElement>("[data-tip]") : null
    return element?.dataset.tip
  }
  const rowUnder = (target: EventTarget | null): string | undefined => {
    const element = target instanceof HTMLElement ? target.closest<HTMLElement>("[data-row-id]") : null
    return element?.dataset.rowId
  }

  const onPointerDown = (event: PointerEvent & { currentTarget: HTMLDivElement }) => {
    const element = event.currentTarget
    clearTip()
    if (event.button === 2) {
      gesture = { kind: "pan", pointerId: event.pointerId, anchorX: event.clientX, anchorStart: viewport()?.start ?? 0, moved: false }
    } else if (event.button === 0) {
      // 按下那一点在显示坐标里的位置：按住拖动时框选从这里起算。
      const visible = visibleRange(viewport(), total())
      const anchor = props.actualDuration ? visible.start + fractionOf(element, event.clientX) * (visible.end - visible.start) : 0
      gesture = { kind: "drag", pointerId: event.pointerId, anchor, anchorX: event.clientX, rowID: rowUnder(event.target) }
    } else return
    element.setPointerCapture(event.pointerId)
  }

  const onPointerMove = (event: PointerEvent & { currentTarget: HTMLDivElement }) => {
    const element = event.currentTarget
    setHoverX(event.clientX)
    const current = gesture
    if (current?.kind === "pan" && current.pointerId === event.pointerId) {
      if (Math.abs(event.clientX - current.anchorX) >= MIN_DRAG_PX) current.moved = true
      if (viewport()) props.onViewportChange(panViewport({ start: current.anchorStart, length: viewport()!.length }, total(), (event.clientX - current.anchorX) / element.getBoundingClientRect().width))
      return
    }
    if (current?.kind === "drag") return
    // 没在操作：停在某一根上过一会儿出提示。
    const text = textUnder(event.target)
    clearTimeout(tipTimer)
    setTip(undefined)
    if (!text) return
    const { clientX, clientY } = event
    tipTimer = setTimeout(() => setTip({ x: clientX, y: clientY, text }), TOOLTIP_DELAY_MS)
  }

  const onPointerUp = (event: PointerEvent & { currentTarget: HTMLDivElement }) => {
    const element = event.currentTarget
    const current = gesture
    gesture = undefined
    if (!current || current.pointerId !== event.pointerId) return
    const click = Math.abs(event.clientX - current.anchorX) < MIN_DRAG_PX
    if (current.kind === "pan") {
      // 右键点一下（没拖）取消框选。
      if (!current.moved) props.onFocusChange(undefined)
      return
    }
    if (!props.actualDuration) {
      if (click && current.rowID) props.onSelect(current.rowID)
      return
    }
    const visible = visibleRange(viewport(), total())
    const point = visible.start + fractionOf(element, event.clientX) * (visible.end - visible.start)
    if (click) {
      if (current.rowID) {
        props.onFocusChange(undefined)
        props.onSelect(current.rowID)
        return
      }
      // 点在空白处：框选最短的一段，并把最近的记录滚到眼前。
    }
    const minimum = Math.min(visible.end - visible.start, total() / Math.max(1, props.spans.length))
    props.onFocusChange(focusRange(current.anchor, point, minimum, total()))
    if (click) {
      let nearest: Span | undefined
      let distance = Number.POSITIVE_INFINITY
      for (const item of items()) {
        const next = point < item.start ? item.start - point : point > item.end ? point - item.end : 0
        if (next < distance) {
          distance = next
          nearest = item.span
        }
      }
      if (nearest) props.onReveal(nearest.rowID)
    }
  }

  const onPointerLeave = () => {
    if (gesture) return
    setHoverX(undefined)
    clearTip()
  }

  // 滚轮缩放要拦住页面滚动，所以用非 passive 的监听，Solid 的事件绑定给不了这个选项。
  onMount(() => {
    const element = track()
    if (!element) return
    const onWheel = (event: WheelEvent) => {
      if (!props.actualDuration || total() <= 0) return
      event.preventDefault()
      props.onViewportChange(zoomViewport(viewport(), total(), fractionOf(element, event.clientX), event.deltaY))
    }
    element.addEventListener("wheel", onWheel, { passive: false })
    onCleanup(() => element.removeEventListener("wheel", onWheel))
  })

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || props.focus === undefined) return
    event.preventDefault()
    props.onFocusChange(undefined)
  }

  return (
    <section
      aria-label={props.turn === undefined ? ctx.t("timeline.aria") : ctx.t("timeline.turn", { index: props.turn })}
      style={{
        flex: "none",
        position: "relative",
        "z-index": "1",
        "user-select": "none",
        "border-bottom": "0.5px solid var(--border-weak-base)",
      }}
    >
      <div
        style={{
          display: "grid",
          "grid-template-columns": "44px minmax(0, 1fr)",
          height: "50px",
          overflow: "hidden",
          background: "var(--background-weak)",
        }}
      >
        <div
          aria-hidden="true"
          style={{
            position: "relative",
            "border-right": "0.5px solid var(--border-weaker-base)",
            color: "var(--text-weaker)",
            "font-size": "10px",
            "line-height": "1",
          }}
        >
          <For each={LANES}>
            {(label, index) => (
              <span
                style={{
                  position: "absolute",
                  right: "3px",
                  top: `${7 + index() * 14}px`,
                  height: "8px",
                  display: "flex",
                  "align-items": "center",
                  "justify-content": "flex-end",
                  "text-align": "right",
                }}
              >
                {ctx.t(label)}
              </span>
            )}
          </For>
        </div>
        <div
          ref={setTrack}
          data-component="trajectory-timeline"
          tabIndex={0}
          role="group"
          style={{ position: "relative", overflow: "hidden", cursor: "crosshair", "touch-action": "none", outline: "none" }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={() => (gesture = undefined)}
          onPointerLeave={onPointerLeave}
          onKeyDown={onKeyDown}
          onDblClick={() => {
            props.onFocusChange(undefined)
            props.onViewportChange(undefined)
          }}
          onContextMenu={(event) => event.preventDefault()}
        >
          {/* 画条的容器：铺满整个会话，放大时整体平移、拉宽。 */}
          <div aria-hidden="true" style={{ position: "absolute", top: "0", bottom: "0", ...projected() }}>
            <Show when={props.actualDuration}>
              <For each={timeline().idles}>
                {(idle) => (
                  <span
                    data-timeline-span="idle"
                    data-tip={idleTitle(idle)}
                    style={{
                      position: "absolute",
                      top: "4px",
                      bottom: "4px",
                      "border-radius": "1px",
                      background: "repeating-linear-gradient(135deg, var(--border-weak-base) 0 1px, transparent 1px 4px)",
                      ...idleGeometry(idle, total()),
                    }}
                  />
                )}
              </For>
              <For each={boundaries()}>
                {(left) => (
                  <span
                    style={{
                      position: "absolute",
                      top: "0",
                      bottom: "0",
                      left: `${left}%`,
                      width: "0.5px",
                      background: "var(--border-weak-base)",
                      "pointer-events": "none",
                    }}
                  />
                )}
              </For>
            </Show>
            <For each={props.actualDuration ? shown() : items()}>
              {(item) => (
                <span
                  data-timeline-span={item.span.kind}
                  data-row-id={item.span.rowID}
                  data-tip={titleOf(item.span)}
                  style={{
                    position: "absolute",
                    top: `${7 + item.span.lane * 14}px`,
                    height: "8px",
                    "border-radius": "1px",
                    ...(props.actualDuration ? spanGeometry(item.start, item.end, total()) : evenGeometry(item.index, props.spans.length)),
                    background: spanColor(item.span),
                    opacity: spanOpacity(
                      inFocus(item),
                      props.selectedID === item.span.rowID,
                      props.hitIDs === undefined ? undefined : props.hitIDs.has(item.span.rowID),
                      item.span.kind === "message" || item.span.kind === "tool",
                    ),
                    "box-shadow": spanShadow(props.selectedID === item.span.rowID),
                    "z-index": props.selectedID === item.span.rowID ? "1" : undefined,
                  }}
                />
              )}
            </For>
          </div>
          <Show when={focusBox()} keyed>
            {(box) => (
              <span
                data-component="trajectory-focus"
                aria-hidden="true"
                style={{
                  position: "absolute",
                  top: "0",
                  bottom: "0",
                  left: `${box.left}%`,
                  width: `${box.width}%`,
                  "box-sizing": "border-box",
                  border: "1px solid color-mix(in srgb, var(--trj-blue) 45%, transparent)",
                  background: "color-mix(in srgb, var(--trj-blue) 7%, transparent)",
                  "pointer-events": "none",
                  "z-index": "2",
                }}
              />
            )}
          </Show>
          <Show when={hoverX() !== undefined && !gesture && !tip()}>
            <span
              aria-hidden="true"
              style={{
                position: "absolute",
                top: "0",
                bottom: "0",
                left: `${track() ? fractionOf(track()!, hoverX()!) * 100 : 0}%`,
                width: "0.5px",
                background: "var(--border-weak-base)",
                "pointer-events": "none",
              }}
            />
          </Show>
          <Show when={tip()} keyed>
            {(current) => (
              <span
                role="tooltip"
                style={{
                  position: "fixed",
                  left: `${current.x}px`,
                  top: `calc(${current.y}px + 14px)`,
                  transform: "translateX(-50%)",
                  "padding": "4px 8px",
                  "border-radius": "6px",
                  background: "var(--background-strong)",
                  "box-shadow": "var(--v2-elevation-raised, 0 4px 16px rgba(0, 0, 0, 0.16))",
                  color: "var(--text-strong)",
                  "font-size": "11px",
                  "line-height": "16px",
                  "white-space": "nowrap",
                  "pointer-events": "none",
                  "z-index": "30",
                }}
              >
                {current.text}
              </span>
            )}
          </Show>
          <Show when={props.turn} keyed>
            {(turn) => (
              <span
                aria-hidden="true"
                style={{
                  position: "absolute",
                  top: "1px",
                  right: "4px",
                  "z-index": "2",
                  color: "var(--text-weak)",
                  "font-size": "10px",
                  "line-height": "10px",
                  "pointer-events": "none",
                }}
              >
                {ctx.t("turn.title", { index: turn })}
              </span>
            )}
          </Show>
          <Show when={props.spans.length === 0}>
            <span
              style={{
                position: "absolute",
                top: "50%",
                left: "50%",
                transform: "translate(-50%, -50%)",
                color: "var(--text-weak)",
                "font-size": "13px",
              }}
            >
              {ctx.t("timeline.noTimingData")}
            </span>
          </Show>
        </div>
      </div>
    </section>
  )
}

export default Overview
