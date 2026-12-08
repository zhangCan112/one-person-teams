import { createMemo, For, Show, type JSX } from "solid-js"
import { useI18n } from "@opt-harness/ui/context/i18n"
import { usePlugin } from "@opencode/plugin/gui"
import type definition from "./index"
import { createTrajectoryFormatter } from "./format"
import type { Span } from "./timeline"

/** 三条泳道的标签文案键，从上到下。 */
const LANES = ["column.input", "column.model", "column.tools"] as const

/** 时间范围：概览条上第一根条的起点，到有长度的条的最晚终点（毫秒）。 */
type OverviewDomain = { start: number; duration: number }

/** 一根条画在轨道里的水平位置和宽度。 */
type Geometry = { left: string; width: string }

/**
 * 按实际时长算一根条的位置：时间按比例折成百分数，左右各留一条缝（宽度的 8%，最多 1px），
 * 最窄 2px。没有时间范围（没有条）或整个范围长度为零时画在原点。
 */
function spanGeometry(span: Span, index: number, count: number, actual: boolean, domain: OverviewDomain | undefined): Geometry {
  if (!actual) {
    // 等宽排列：放得下时每根 8px、间隔 2px 从左排开；放不下时整体按比例压缩。
    return { left: `min(${index * 10}px, ${(index * 100) / count}%)`, width: `min(8px, ${80 / count}%)` }
  }
  if (!domain || domain.duration <= 0) return { left: "0px", width: "max(2px, 0px)" }
  const left = ((span.start - domain.start) / domain.duration) * 100
  const width = ((span.end - span.start) / domain.duration) * 100
  const gap = `min(${width * 0.08}%, 1px)`
  return { left: `calc(${left}% + ${gap})`, width: `max(2px, calc(${width}% - ${gap} - ${gap}))` }
}

/** 一根条的底色：出错全红；消息条在首 token 之后换深色（两色渐变）。 */
function spanColor(span: Span): string {
  if (span.error) return "var(--icon-critical-base)"
  switch (span.kind) {
    case "user":
      return "var(--text-interactive-base)"
    case "context":
      return "color-mix(in srgb, var(--icon-success-active) 68%, var(--text-base))"
    case "tool":
      return "var(--icon-warning-active)"
    case "message": {
      const length = span.end - span.start
      const ttft = span.ttft
      if (ttft === undefined || ttft <= 0 || length <= 0 || ttft >= length) return "var(--icon-info-active)"
      const at = (ttft / length) * 100
      const waiting = "color-mix(in srgb, var(--icon-info-active) 54%, var(--background-weak))"
      return `linear-gradient(to right, ${waiting} 0, ${waiting} ${at}%, var(--icon-info-active) ${at}%, var(--icon-info-active) 100%)`
    }
  }
}

/** 一根条的不透明度：消息条和工具条全实，其余 0.78；搜索没命中的淡到 0.14；选中的永远全实。 */
function spanOpacity(span: Span, selected: string | undefined, hits: ReadonlySet<string> | undefined): string {
  if (selected !== undefined && span.rowID === selected) return "1"
  if (hits !== undefined && !hits.has(span.rowID)) return "0.14"
  return span.kind === "message" || span.kind === "tool" ? "1" : "0.78"
}

/** 选中条的一圈强调色描边。 */
function spanShadow(selected: boolean): string | undefined {
  return selected ? "0 0 0 1px var(--background-weak), 0 0 0 2px var(--text-interactive-base)" : undefined
}

/**
 * 时间概览条：账本上方那条 50px 高的泳道图。左边是「输入／模型／工具」三条泳道的标签，
 * 右边是轨道，每个 `Span` 一根 8px 高的小条；轮次交界处画 0.5px 的竖线。点一根条选中对应行。
 *
 * `actualDuration` 为真时按真实时间比例排（零长度的条也有 2px，用户和上下文的标记靠它）；为假时等宽排列。
 * 一个会话加载出来的条是几百根的量级，每根一个元素，不做合并。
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
  /** 选中行的 id，对应的条描一圈强调色。 */
  selectedID: string | undefined
  /** 搜索的命中行；undefined 表示没在搜，没命中的条淡到 0.14。 */
  hitIDs: ReadonlySet<string> | undefined
  /** 各轮次的创建时刻，画轮次分界竖线。 */
  turnStarts: readonly number[]
  /** 点一根条时带上它的行 id。 */
  onSelect: (rowID: string) => void
}): JSX.Element {
  const ctx = usePlugin<typeof definition>()
  const i18n = useI18n()
  const fmt = createMemo(() => createTrajectoryFormatter(i18n.locale()))

  // actualDuration 模式的时间范围：所有条的起点最小值，到有长度的条里最晚的终点；
  // 全是零长度条时取第一根到最后一根的起点。
  const timeDomain = createMemo<OverviewDomain | undefined>(() => {
    const spans = props.spans
    const first = spans.at(0)?.start
    if (first === undefined) return undefined
    let end: number | undefined
    for (const span of spans) {
      if (span.end > span.start && (end === undefined || span.end > end)) end = span.end
    }
    const last = spans.at(-1)?.start ?? first
    return { start: first, duration: Math.max((end ?? last) - first, 0) }
  })

  // 落在时间范围内的轮次时刻 → 竖线的横坐标（百分数）。
  const boundaries = createMemo(() => {
    if (!props.actualDuration) return []
    const domain = timeDomain()
    if (!domain || domain.duration <= 0) return []
    return props.turnStarts
      .filter((time) => time >= domain.start && time <= domain.start + domain.duration)
      .map((time) => ((time - domain.start) / domain.duration) * 100)
  })

  /** 悬停提示：消息条有首 token 和生成长度时写「首 token · 解码」，否则写总计和开始时间。 */
  const titleOf = (span: Span): string => {
    const format = fmt()
    const length = span.end - span.start
    if (span.kind === "message" && span.ttft !== undefined && length - span.ttft > 0) {
      return ctx.t("timeline.ttftDecoding", { ttft: format.duration(span.ttft), decoding: format.duration(length - span.ttft) })
    }
    return `${ctx.t("timeline.total", { duration: format.duration(length) })} · ${ctx.t("timeline.started", { time: format.time(span.start) })}`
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
        <div style={{ position: "relative", overflow: "hidden", cursor: "crosshair", "touch-action": "none" }}>
          <For each={props.spans}>
            {(span, index) => (
              <span
                aria-hidden="true"
                data-timeline-span={span.kind}
                data-row-id={span.rowID}
                title={titleOf(span)}
                onClick={() => props.onSelect(span.rowID)}
                style={{
                  position: "absolute",
                  top: `${7 + span.lane * 14}px`,
                  height: "8px",
                  "border-radius": "1px",
                  ...spanGeometry(span, index(), props.spans.length, props.actualDuration, timeDomain()),
                  background: spanColor(span),
                  opacity: spanOpacity(span, props.selectedID, props.hitIDs),
                  "box-shadow": spanShadow(props.selectedID !== undefined && span.rowID === props.selectedID),
                  "z-index": props.selectedID !== undefined && span.rowID === props.selectedID ? "1" : undefined,
                }}
              />
            )}
          </For>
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
          <Show when={props.actualDuration}>
            <For each={boundaries()}>
              {(left) => (
                <span
                  aria-hidden="true"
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
