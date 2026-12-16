// 把服务端 RPC 返回的 unknown 应答和事件载荷收窄为强类型：界面不假设对端永远发来合法数据。
import { readDraft, readQueue } from "./store"
import type { ActionErrorCode, ActionResult, Queue } from "./stages"
import type {
  AgentOption,
  DraftActionResult,
  DraftOptions,
  ModelOption,
  ModelRef,
  Snapshot,
  TransferDraft,
} from "./transfer"

const ACTION_ERRORS: readonly ActionErrorCode[] = [
  "subagent",
  "goal-active",
  "queue-active",
  "no-queue",
  "not-stopped",
  "not-awaiting",
  "nothing-pending",
  "no-draft",
  "already-dispatched",
  "invalid",
  "internal",
]

/** RPC 里的队列字段：`null` 表示没有队列，合法队列对象返回 Queue，其余（损坏或未知）返回 undefined。 */
export function decodeQueue(value: unknown): Queue | null | undefined {
  if (value === null) return null

  return readQueue(value)
}

/** RPC 里的交接计划草稿字段：`null` 表示没有草稿，合法对象返回 TransferDraft，其余返回 undefined。 */
export function decodeDraft(value: unknown): TransferDraft | null | undefined {
  if (value === null) return null

  return readDraft(value)
}

export function decodeSnapshot(value: unknown): Snapshot | undefined {
  if (!record(value)) return undefined

  const queue = decodeQueue(value.queue)
  const draft = decodeDraft(value.draft)

  if (queue === undefined || draft === undefined) return undefined

  return { queue, draft }
}

/** 解析队列动作 RPC 的应答。格式对不上时当作 `internal` 错误，避免静默忽略。 */
export function decodeActionResult(value: unknown): ActionResult {
  if (!record(value)) return { ok: false, code: "internal" }

  if (value.ok === true) {
    const queue = decodeQueue(value.queue)

    if (queue === undefined) return { ok: false, code: "internal" }

    return { ok: true, queue }
  }

  return failure(value)
}

/** 解析交接计划动作 RPC 的应答。 */
export function decodeDraftActionResult(value: unknown): DraftActionResult {
  if (!record(value)) return { ok: false, code: "internal" }

  if (value.ok === true) {
    const draft = decodeDraft(value.draft)

    if (draft === undefined) return { ok: false, code: "internal" }

    const targetSessionID = typeof value.targetSessionID === "string" && value.targetSessionID !== "" ? value.targetSessionID : undefined

    return targetSessionID ? { ok: true, draft, targetSessionID } : { ok: true, draft }
  }

  return failure(value)
}

/** 解析派发界面的模式与模型清单；形状对不上返回 undefined，界面显示加载失败。 */
export function decodeDraftOptions(value: unknown): DraftOptions | undefined {
  if (!record(value) || !Array.isArray(value.agents) || !Array.isArray(value.models)) return undefined

  const agents: AgentOption[] = []

  for (const item of value.agents) {
    if (!record(item) || typeof item.id !== "string" || item.id === "") return undefined

    const model = readModelRef(item.model)

    agents.push({
      id: item.id,
      name: typeof item.name === "string" && item.name !== "" ? item.name : item.id,
      ...(typeof item.description === "string" && item.description !== "" ? { description: item.description } : {}),
      ...(model ? { model } : {}),
    })
  }

  const models: ModelOption[] = []

  for (const item of value.models) {
    if (!record(item) || typeof item.id !== "string" || typeof item.providerID !== "string") return undefined
    if (!Array.isArray(item.variants)) return undefined

    const variants: string[] = []

    for (const variant of item.variants) if (typeof variant === "string") variants.push(variant)

    models.push({
      id: item.id,
      providerID: item.providerID,
      name: typeof item.name === "string" && item.name !== "" ? item.name : item.id,
      ...(typeof item.providerName === "string" && item.providerName !== "" ? { providerName: item.providerName } : {}),
      variants,
    })
  }

  const defaultModel = readModelRef(value.defaultModel)

  return defaultModel ? { agents, models, defaultModel } : { agents, models }
}

function failure(value: Record<string, unknown>): { readonly ok: false; readonly code: ActionErrorCode; readonly detail?: string } {
  const code = isActionErrorCode(value.code) ? value.code : "internal"
  const detail = typeof value.detail === "string" && value.detail !== "" ? value.detail : undefined

  return { ok: false, code, detail }
}

function readModelRef(value: unknown): ModelRef | undefined {
  if (!record(value) || typeof value.id !== "string" || typeof value.providerID !== "string") return undefined

  return typeof value.variant === "string" && value.variant !== ""
    ? { id: value.id, providerID: value.providerID, variant: value.variant }
    : { id: value.id, providerID: value.providerID }
}

function isActionErrorCode(value: unknown): value is ActionErrorCode {
  return typeof value === "string" && (ACTION_ERRORS as readonly string[]).includes(value)
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}
