// 把服务端 RPC 返回的 unknown 应答和事件载荷收窄为强类型：界面不假设对端永远发来合法数据。
import { readQueue } from "./store"
import type { ActionErrorCode, ActionResult, Queue } from "./stages"

const ACTION_ERRORS: readonly ActionErrorCode[] = [
  "subagent",
  "goal-active",
  "queue-active",
  "no-queue",
  "not-stopped",
  "nothing-pending",
  "invalid",
  "internal",
]

/** RPC 里的队列字段：`null` 表示没有队列，合法队列对象返回 Queue，其余（损坏或未知）返回 undefined。 */
export function decodeQueue(value: unknown): Queue | null | undefined {
  if (value === null) return null

  return readQueue(value)
}

/** 解析动作 RPC 的应答。格式对不上时当作 `internal` 错误，避免静默忽略。 */
export function decodeActionResult(value: unknown): ActionResult {
  if (typeof value !== "object" || value === null) return { ok: false, code: "internal" }

  const record = value as Record<string, unknown>

  if (record.ok === true) {
    const queue = decodeQueue(record.queue)

    if (queue === undefined) return { ok: false, code: "internal" }

    return { ok: true, queue }
  }

  const code = isActionErrorCode(record.code) ? record.code : "internal"
  const detail = typeof record.detail === "string" && record.detail !== "" ? record.detail : undefined

  return { ok: false, code, detail }
}

function isActionErrorCode(value: unknown): value is ActionErrorCode {
  return typeof value === "string" && (ACTION_ERRORS as readonly string[]).includes(value)
}
