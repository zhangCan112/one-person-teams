import type { Row } from "./rows"

/**
 * 时间概览条上的一条泳道条。`start`/`end` 是毫秒时间戳；零长度的条照常画出（最窄 2px），
 * `ttft` 只有消息条有：首 token 距这条开始的毫秒数，画条时用它分出「等待/解码」两段。
 */
export type Span = {
  readonly rowID: string
  /** 泳道号：0 输入（用户、上下文）、1 模型（助手消息）、2 工具。 */
  readonly lane: 0 | 1 | 2
  readonly kind: "user" | "context" | "message" | "tool"
  readonly start: number
  readonly end: number
  readonly ttft: number | undefined
  readonly error: boolean
}

/**
 * 轨迹表的行 → 时间概览条的泳道条，按 `start` 从小到大排（`start` 相同的保持原来的先后）。
 *
 * - `turn`、`context` 行：泳道 0，起止都是行的创建时刻（零长度）。
 * - `step` 行：泳道 1。起点是消息创建时刻（每一步就是一次请求），终点是起点加上
 *   流结束毫秒数（`replied`），没有就退到整步时长（`duration`），再没有长度为零。
 * - `tool` 行：泳道 2。起点优先用工具开始执行的时刻，终点优先用执行结束的时刻，
 *   没有终点时退到起点加执行时长，再没有长度为零。
 * - `system`、`event`、`summary` 行不产生条。
 */
export function timelineSpans(rows: readonly Row[]): Span[] {
  const spans: Span[] = []
  for (const row of rows) {
    switch (row.kind) {
      case "turn":
        spans.push({ rowID: row.id, lane: 0, kind: "user", start: row.created, end: row.created, ttft: undefined, error: false })
        break
      case "context":
        spans.push({ rowID: row.id, lane: 0, kind: "context", start: row.created, end: row.created, ttft: undefined, error: false })
        break
      case "step": {
        const start = row.created
        const length = row.replied ?? row.duration ?? 0
        spans.push({ rowID: row.id, lane: 1, kind: "message", start, end: start + length, ttft: row.firstToken, error: row.error !== undefined })
        break
      }
      case "tool": {
        const start = row.ran ?? row.created
        spans.push({ rowID: row.id, lane: 2, kind: "tool", start, end: row.completed ?? start + (row.duration ?? 0), ttft: undefined, error: row.error !== undefined })
        break
      }
    }
  }
  // Array.prototype.sort 是稳定的：起点相同的条保持排进来的先后。
  return spans.sort((a, b) => a.start - b.start)
}

/** 空档超过这个长度就不再按实际时间画，压成固定宽度（毫秒时间 → 显示单位）。 */
export const IDLE_GAP_MS = 2_000

export type PlacedSpan = { readonly span: Span; readonly start: number; readonly end: number }

/** 一段空闲在显示坐标里的位置；`time` 是它真实的时长（毫秒）。 */
export type IdleSpan = { readonly start: number; readonly end: number; readonly time: number }

export type Timeline = {
  readonly items: readonly PlacedSpan[]
  readonly idles: readonly IdleSpan[]
  /** 显示坐标的总长度。 */
  readonly duration: number
  /** 把一个毫秒时刻换算到显示坐标。 */
  readonly at: (time: number) => number
}

/**
 * 把泳道条排到显示坐标上：条和条之间没有空档时显示坐标就是时间坐标（减去最早的起点）；
 * 所有泳道上都没有条在跑的空档超过 `gap` 时只占 `gap` 这么宽，记成一段空闲。
 * 空档按最晚的终点算，所以零长度的标记和互相重叠的条不会把空档切碎。
 */
export function compressTimeline(spans: readonly Span[], gap: number = IDLE_GAP_MS): Timeline {
  const first = spans.at(0)?.start
  if (first === undefined) return { items: [], idles: [], duration: 0, at: () => 0 }
  /** 折线的拐点：时刻 → 显示坐标。相邻拐点之间是线性的。 */
  const points: { time: number; display: number }[] = [{ time: first, display: 0 }]
  const at = (time: number) => {
    let index = 0
    while (index + 1 < points.length && points[index + 1].time <= time) index++
    const from = points[index]
    const to = points[index + 1]
    if (!to) return from.display + (time - from.time)
    return from.display + ((time - from.time) * (to.display - from.display)) / (to.time - from.time)
  }
  const idles: IdleSpan[] = []
  let covered: number | undefined
  for (const span of spans) {
    if (covered !== undefined && span.start - covered > gap) {
      const start = at(covered)
      idles.push({ start, end: start + gap, time: span.start - covered })
      points.push({ time: covered, display: start }, { time: span.start, display: start + gap })
    }
    if (covered === undefined || span.end > covered) covered = span.end
  }
  const items = spans.map((span) => ({ span, start: at(span.start), end: at(span.end) }))
  // 最晚的终点；全是零长度的条时取最后一个的起点。
  const last = covered ?? first
  return { items, idles, duration: at(last), at }
}

/**
 * 给概览条用的排法：空闲带的宽度按会话定。会话越长、空闲段越多，每段压成 2 秒就越细（长会话里不到 1px，
 * 看不出是空闲）；所以让所有空闲带加起来约占忙的时间的一成半（每段 2 秒到 1 分钟之间）。没有空闲段时就是 2 秒的排法。
 */
export function fitTimeline(spans: readonly Span[]): Timeline {
  const base = compressTimeline(spans)
  const count = base.idles.length
  if (count === 0) return base
  const busy = base.duration - count * IDLE_GAP_MS
  const gap = Math.min(Math.max((busy * 0.15) / count, IDLE_GAP_MS), 60_000)
  return gap === IDLE_GAP_MS ? base : compressTimeline(spans, gap)
}

/** 所有轮次行的创建时刻，按出现顺序。概览条在这些时刻画轮次分界竖线。 */
export function turnStarts(rows: readonly Row[]): readonly number[] {
  return rows.flatMap((row) => (row.kind === "turn" ? [row.created] : []))
}
