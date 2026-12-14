// 官方 goal 插件的状态，按不可信数据收窄（RPC 契约是 JSON Schema，应答没有静态类型）。只列这里读的字段，
// 完整形状见 `@opencode/schema/goal` 的 `State`。
import type { Live } from "./stages"

export type GoalState = {
  readonly id: string
  readonly objective: string
  readonly status: "active" | "paused" | "complete"
  readonly reason?: string
  readonly rounds: number
  readonly maxRounds: number
}

/** `opencode.goal` 的 `get` 和 `changed` 给的值：目标是 null 表示没有，别的形状返回 "unknown"，调用方按“读不到”处理。 */
export function readGoal(value: unknown): GoalState | null | "unknown" {
  if (value === null) return null
  if (typeof value !== "object" || value === null) return "unknown"

  const { id, objective, status, reason, rounds, maxRounds } = value as Record<string, unknown>

  if (typeof id !== "string" || typeof objective !== "string") return "unknown"
  if (!isStatus(status)) return "unknown"
  if (typeof rounds !== "number" || typeof maxRounds !== "number") return "unknown"

  const goal = { id, objective, status, rounds, maxRounds }
  return typeof reason === "string" ? { ...goal, reason } : goal
}

const STATUSES: readonly GoalState["status"][] = ["active", "paused", "complete"]

function isStatus(value: unknown): value is GoalState["status"] {
  return (STATUSES as readonly unknown[]).includes(value)
}

/** 这个目标作为阶段进行期间要显示的状态；已达成的不算进行中。 */
export function liveOf(goal: GoalState): Live | undefined {
  if (goal.status === "complete") return undefined

  return typeof goal.reason === "string"
    ? { status: goal.status, rounds: goal.rounds, maxRounds: goal.maxRounds, reason: goal.reason }
    : { status: goal.status, rounds: goal.rounds, maxRounds: goal.maxRounds }
}
