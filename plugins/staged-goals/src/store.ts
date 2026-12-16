// 队列存在插件自己的存储里，一个会话一个键；插件的所有实例共用这一份。
//
//   queue/<会话 id>   这个会话的阶段队列
//
// 存进去的值先过一遍 JSON，去掉值为 undefined 的可选字段，读回来的形状就是写进去的形状。
import type { Live, Queue, QueueErrorCode, QueueStatus, Stage, StageStatus } from "./stages"
import type { DraftStage, TransferDraft, TransferDispatch } from "./transfer"

export const PREFIX = "queue/"
export const DRAFT_PREFIX = "transfer/"

export const keyOf = (sessionID: string) => `${PREFIX}${sessionID}`
export const draftKeyOf = (sessionID: string) => `${DRAFT_PREFIX}${sessionID}`

/** 宿主 storage 面按这个插件的用法收窄：get/set/remove 按键读写，scan 按前缀枚举（`next` 有值就还有一页）。 */
export interface QueueIO {
  get(key: string): Promise<unknown>
  set(key: string, value: unknown): Promise<void>
  remove(key: string): Promise<void>
  scan(query: { prefix: string; after?: string }): Promise<{ entries: readonly { key: string; value: unknown }[]; next?: string }>
}

const STATUSES: readonly QueueStatus[] = ["planning", "running", "stopped", "awaiting", "failed", "done"]
const STAGE_STATUSES: readonly StageStatus[] = ["pending", "active", "complete", "skipped"]
const ERROR_CODES: readonly QueueErrorCode[] = ["planning-failed", "interrupted", "goal-cleared", "goal-replaced", "goal-refused"]

/** 存储里的一个值 → 队列。形状对不上的当没有：旧版本留下的，或者写坏了。 */
export function readQueue(value: unknown): Queue | undefined {
  if (typeof value !== "object" || value === null) return undefined

  const record = value as Record<string, unknown>

  if (typeof record.sessionID !== "string" || typeof record.objective !== "string") return undefined
  if (!oneOf(record.status, STATUSES) || !Array.isArray(record.stages)) return undefined

  const stages: Stage[] = []

  for (const item of record.stages) {
    const stage = readStage(item)

    if (!stage) return undefined

    stages.push(stage)
  }

  return {
    sessionID: record.sessionID,
    directory: typeof record.directory === "string" ? record.directory : "",
    objective: record.objective,
    status: record.status,
    stages,
    error: readError(record.error),
    planID: typeof record.planID === "string" ? record.planID : "",
    ...(record.confirmAfterOpening === true || record.confirmStage0 === true ? { confirmAfterOpening: true } : {}),
    createdAt: typeof record.createdAt === "number" ? record.createdAt : 0,
    updatedAt: typeof record.updatedAt === "number" ? record.updatedAt : 0,
  }
}

export async function load(io: QueueIO, sessionID: string): Promise<Queue | undefined> {
  return readQueue(await io.get(keyOf(sessionID)))
}

export async function save(io: QueueIO, queue: Queue): Promise<void> {
  await io.set(keyOf(queue.sessionID), JSON.parse(JSON.stringify(queue)))
}

export async function remove(io: QueueIO, sessionID: string): Promise<void> {
  await io.remove(keyOf(sessionID))
}

/** 存储里的一个值 → 跨会话交接计划草稿。形状对不上的当没有。 */
export function readDraft(value: unknown): TransferDraft | undefined {
  if (typeof value !== "object" || value === null) return undefined

  const record = value as Record<string, unknown>

  if (typeof record.sessionID !== "string" || typeof record.objective !== "string") return undefined
  if (typeof record.brief !== "string" || !Array.isArray(record.stages)) return undefined

  const stages: DraftStage[] = []

  for (const item of record.stages) {
    if (typeof item !== "object" || item === null) return undefined

    const stage = item as Record<string, unknown>
    if (typeof stage.id !== "string" || typeof stage.objective !== "string") return undefined

    stages.push({ id: stage.id, objective: stage.objective })
  }

  const dispatched = readDispatch(record.dispatched)

  return {
    sessionID: record.sessionID,
    directory: typeof record.directory === "string" ? record.directory : "",
    objective: record.objective,
    brief: record.brief,
    stages,
    confirmAfterOpening: record.confirmAfterOpening === true || record.confirmStage0 === true,
    createdAt: typeof record.createdAt === "number" ? record.createdAt : 0,
    updatedAt: typeof record.updatedAt === "number" ? record.updatedAt : 0,
    ...(dispatched ? { dispatched } : {}),
  }
}

export async function loadDraft(io: QueueIO, sessionID: string): Promise<TransferDraft | undefined> {
  return readDraft(await io.get(draftKeyOf(sessionID)))
}

export async function saveDraft(io: QueueIO, draft: TransferDraft): Promise<void> {
  await io.set(draftKeyOf(draft.sessionID), JSON.parse(JSON.stringify(draft)))
}

export async function removeDraft(io: QueueIO, sessionID: string): Promise<void> {
  await io.remove(draftKeyOf(sessionID))
}

/** 全部队列，翻完所有页。 */
export async function list(io: QueueIO): Promise<Queue[]> {
  const queues: Queue[] = []
  let after: string | undefined

  for (;;) {
    const page = await io.scan({ prefix: PREFIX, after })
    const entries = Array.isArray(page?.entries) ? page.entries : []

    for (const entry of entries) {
      const queue = readQueue(entry?.value)

      if (queue) queues.push(queue)
    }

    if (typeof page?.next !== "string" || page.next === "" || entries.length === 0) return queues
    after = page.next
  }
}

function readStage(value: unknown): Stage | undefined {
  if (typeof value !== "object" || value === null) return undefined

  const record = value as Record<string, unknown>

  if (typeof record.id !== "string" || typeof record.objective !== "string") return undefined
  if (!oneOf(record.status, STAGE_STATUSES)) return undefined

  const stage: Stage = { id: record.id, objective: record.objective, status: record.status }

  return {
    ...stage,
    goalID: text(record.goalID),
    reason: text(record.reason),
    startedAt: number(record.startedAt),
    endedAt: number(record.endedAt),
    live: readLive(record.live),
  }
}

function readLive(value: unknown): Live | undefined {
  if (typeof value !== "object" || value === null) return undefined

  const record = value as Record<string, unknown>

  if (record.status !== "active" && record.status !== "paused") return undefined
  if (typeof record.rounds !== "number" || typeof record.maxRounds !== "number") return undefined

  return { status: record.status, rounds: record.rounds, maxRounds: record.maxRounds, reason: text(record.reason) }
}

function readError(value: unknown): Queue["error"] {
  if (typeof value !== "object" || value === null) return undefined

  const record = value as Record<string, unknown>

  return oneOf(record.code, ERROR_CODES) ? { code: record.code, detail: text(record.detail) } : undefined
}

function readDispatch(value: unknown): TransferDispatch | undefined {
  if (typeof value !== "object" || value === null) return undefined

  const record = value as Record<string, unknown>

  if (typeof record.sessionID !== "string" || typeof record.at !== "number") return undefined

  return { sessionID: record.sessionID, at: record.at }
}

/** 字符串原样，别的（包括 undefined）都算没有。 */
function text(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined
}

function number(value: unknown): number | undefined {
  return typeof value === "number" ? value : undefined
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[]): value is T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value)
}
