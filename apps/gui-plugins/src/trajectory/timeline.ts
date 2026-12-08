import type { Row } from "./rows"

/**
 * 时间概览条上的一条泳道条。`start`/`end` 是毫秒时间戳；零长度的条照常画出（最窄 2px），
 * `ttft` 只有消息条有：首 token 距这条开始（请求发出）的毫秒数，画条时用它分出「等待/解码」两段。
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
 * - `step` 行：泳道 1。起点优先用它的请求创建时间（消息创建前发出），终点是起点加上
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
        const start = row.request?.created ?? row.created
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

/** 所有轮次行的创建时刻，按出现顺序。概览条在这些时刻画轮次分界竖线。 */
export function turnStarts(rows: readonly Row[]): readonly number[] {
  return rows.flatMap((row) => (row.kind === "turn" ? [row.created] : []))
}
