// 官方 goal 插件（`opencode.goal`）的状态，按不可信数据收窄。只列本插件读的字段，完整形状见
// `@opencode/schema/goal` 的 `State`。
export type GoalState = {
  readonly id: string
  readonly objective: string
  readonly status: "active" | "paused" | "complete"
  readonly reason?: string
  readonly updatedAt?: number
}

/** `opencode.goal` 的 `get` 给的值：null 表示没有目标，别的形状返回 "unknown"。 */
export type ReadGoal = GoalState | null | "unknown"

export function readGoal(value: unknown): ReadGoal {
  if (value === null) return null
  if (typeof value !== "object" || value === null) return "unknown"

  const { id, objective, status, reason, updatedAt } = value as Record<string, unknown>
  if (typeof id !== "string" || id === "") return "unknown"
  if (typeof objective !== "string") return "unknown"
  if (status !== "active" && status !== "paused" && status !== "complete") return "unknown"

  const goal: { id: string; objective: string; status: GoalState["status"]; reason?: string; updatedAt?: number } = {
    id,
    objective,
    status,
  }
  if (typeof reason === "string") goal.reason = reason
  if (typeof updatedAt === "number" && Number.isFinite(updatedAt)) goal.updatedAt = updatedAt
  return goal
}
