// 决策复盘快照存在插件自己的存储里，一个原始会话一个键：
//
//   review/<会话 id>   { snapshot }
//
// snapshot 里带 directory，启动清理和 get 的过期运行回收只处理本实例目录下的快照。
// 值先过一遍 JSON，去掉值为 undefined 的可选字段；读回来的形状必须完整合法，否则当没有。
import {
  isFailureCode,
  isOutcome,
  type AttentionItem,
  type DecisionRow,
  type Failure,
  type ReviewReport,
  type Snapshot,
  type StoredReview,
} from "./types"

export const PREFIX = "review/"

export const STALE_RUN_MESSAGE = "analysis was interrupted by service reload"

export const keyOf = (sessionID: string) => `${PREFIX}${sessionID}`

/** 宿主 storage 面按这个插件的用法收窄：get/set/remove 按键读写，scan 按前缀枚举（`next` 有值就还有一页）。 */
export interface ReviewIO {
  get(key: string): Promise<unknown>
  set(key: string, value: unknown): Promise<void>
  remove(key: string): Promise<void>
  scan(query: {
    prefix: string
    after?: string
  }): Promise<{ entries: readonly { key: string; value: unknown }[]; next?: string }>
}

/** 存储里的值 { snapshot } → 快照。形状对不上的当没有。 */
export function readStored(value: unknown): Snapshot | undefined {
  if (!isRecord(value)) return undefined
  return readSnapshot(value.snapshot)
}

export function readSnapshot(value: unknown): Snapshot | undefined {
  if (!isRecord(value)) return undefined
  if (!isText(value.sessionID)) return undefined
  if (!isFiniteNumber(value.updatedAt)) return undefined
  if (value.directory !== undefined && typeof value.directory !== "string") return undefined

  const result = value.result === undefined ? undefined : readStoredReview(value.result)
  if (value.result !== undefined && (!result || result.sessionID !== value.sessionID)) return undefined

  const run = value.run === undefined ? undefined : readRun(value.run)
  if (value.run !== undefined && !run) return undefined

  const error = value.error === undefined ? undefined : readFailure(value.error)
  if (value.error !== undefined && !error) return undefined

  return {
    sessionID: value.sessionID,
    ...(value.directory !== undefined ? { directory: value.directory } : {}),
    updatedAt: value.updatedAt,
    ...(result ? { result } : {}),
    ...(run ? { run } : {}),
    ...(error ? { error } : {}),
  }
}

export async function load(io: ReviewIO, sessionID: string): Promise<Snapshot | undefined> {
  return readStored(await io.get(keyOf(sessionID)))
}

export async function save(io: ReviewIO, snapshot: Snapshot): Promise<void> {
  await io.set(keyOf(snapshot.sessionID), JSON.parse(JSON.stringify({ snapshot })))
}

export async function remove(io: ReviewIO, sessionID: string): Promise<void> {
  await io.remove(keyOf(sessionID))
}

/** 全部快照，翻完所有页；读不出来的条目跳过。 */
export async function list(io: ReviewIO): Promise<Snapshot[]> {
  const snapshots: Snapshot[] = []
  let after: string | undefined

  for (;;) {
    const page = await io.scan({ prefix: PREFIX, after })
    const entries = Array.isArray(page?.entries) ? page.entries : []

    for (const entry of entries) {
      const snapshot = readStored(entry?.value)
      if (snapshot) snapshots.push(snapshot)
    }

    if (typeof page?.next !== "string" || page.next === "" || entries.length === 0) return snapshots
    after = page.next
  }
}

/** 已落盘但本实例没有活动驱动的运行：保留上次结果，清掉 run，记为失败。 */
export function markStale(snapshot: Snapshot, now: number): Snapshot {
  const step = snapshot.run?.step
  return {
    sessionID: snapshot.sessionID,
    ...(snapshot.directory !== undefined ? { directory: snapshot.directory } : {}),
    updatedAt: now,
    ...(snapshot.result ? { result: snapshot.result } : {}),
    error: {
      code: "stale",
      ...(step !== undefined ? { step } : {}),
      ...(snapshot.run?.branchSessionID ? { branchSessionID: snapshot.run.branchSessionID } : {}),
      message: STALE_RUN_MESSAGE,
    },
  }
}

function readStoredReview(value: unknown): StoredReview | undefined {
  if (!isRecord(value)) return undefined
  if (!isText(value.sessionID) || !isText(value.branchSessionID) || !isText(value.reviewedBy)) return undefined
  if (!isFiniteNumber(value.analyzedAt) || !isFiniteNumber(value.durationSeconds)) return undefined

  const audit = readAudit(value.audit)
  if (!audit) return undefined
  const attention = readAttentionList(value.attention)
  if (!attention) return undefined
  const rows = readRows(value.rows)
  if (!rows) return undefined
  if (audit.checkedRows > rows.length) return undefined
  if (attention.some((item) => item.rowId !== null && !rows.some((row) => row.id === item.rowId))) return undefined
  const report = readReport(value.report)
  if (!report) return undefined

  return {
    sessionID: value.sessionID,
    analyzedAt: value.analyzedAt,
    durationSeconds: value.durationSeconds,
    branchSessionID: value.branchSessionID,
    reviewedBy: value.reviewedBy,
    audit,
    attention,
    rows,
    report,
  }
}

function readRun(value: unknown): Snapshot["run"] {
  if (!isRecord(value)) return undefined
  if (!isFiniteNumber(value.attempt) || !Number.isInteger(value.attempt) || value.attempt < 1) return undefined
  if (value.step !== 0 && value.step !== 1) return undefined
  if (!isFiniteNumber(value.startedAt)) return undefined
  if (!isText(value.branchSessionID)) return undefined
  return {
    attempt: value.attempt,
    step: value.step,
    startedAt: value.startedAt,
    branchSessionID: value.branchSessionID,
  }
}

function readFailure(value: unknown): Failure | undefined {
  if (!isRecord(value)) return undefined
  if (!isFailureCode(value.code)) return undefined
  if (!isText(value.message)) return undefined
  if (value.detail !== undefined && typeof value.detail !== "string") return undefined
  if (value.step !== undefined && value.step !== 0 && value.step !== 1) return undefined
  if (value.branchSessionID !== undefined && !isText(value.branchSessionID)) return undefined
  return {
    code: value.code,
    ...(value.step !== undefined ? { step: value.step } : {}),
    ...(value.branchSessionID !== undefined ? { branchSessionID: value.branchSessionID } : {}),
    message: value.message,
    ...(value.detail !== undefined ? { detail: value.detail } : {}),
  }
}

function readAudit(value: unknown): StoredReview["audit"] | undefined {
  if (!isRecord(value)) return undefined
  if (!isFiniteNumber(value.checkedRows) || !Number.isInteger(value.checkedRows) || value.checkedRows < 0) {
    return undefined
  }
  if (typeof value.summary !== "string") return undefined
  return { checkedRows: value.checkedRows, summary: value.summary }
}

function readRow(value: unknown): DecisionRow | undefined {
  if (!isRecord(value)) return undefined
  if (
    !isText(value.id) ||
    !isText(value.ts) ||
    !isText(value.phase) ||
    !isText(value.decision) ||
    !isText(value.why) ||
    !isText(value.evidence) ||
    !isText(value.result) ||
    !isOutcome(value.outcome)
  ) {
    return undefined
  }
  return {
    id: value.id,
    ts: value.ts,
    phase: value.phase,
    decision: value.decision,
    why: value.why,
    evidence: value.evidence,
    result: value.result,
    outcome: value.outcome,
  }
}

function readRows(value: unknown): DecisionRow[] | undefined {
  if (!Array.isArray(value)) return undefined
  const rows: DecisionRow[] = []
  for (const item of value) {
    const row = readRow(item)
    if (!row) return undefined
    rows.push(row)
  }
  return rows
}

function readAttention(value: unknown): AttentionItem | undefined {
  if (!isRecord(value)) return undefined
  if (value.rowId !== null && !isText(value.rowId)) return undefined
  if (!isText(value.note)) return undefined
  return { rowId: value.rowId, note: value.note }
}

function readAttentionList(value: unknown): AttentionItem[] | undefined {
  if (!Array.isArray(value)) return undefined
  const items: AttentionItem[] = []
  for (const item of value) {
    const attention = readAttention(item)
    if (!attention) return undefined
    items.push(attention)
  }
  return items
}

function readReport(value: unknown): ReviewReport | undefined {
  if (!isRecord(value)) return undefined
  if (!isText(value.summary)) return undefined

  const accepted = readItems(value.accepted, ["id", "problem", "proposal", "target"] as const)
  if (!accepted) return undefined
  const backlog = readItems(value.backlog, ["id", "title", "note"] as const)
  if (!backlog) return undefined
  const rejected = readItems(value.rejected, ["id", "finding", "reason"] as const)
  if (!rejected) return undefined

  return {
    summary: value.summary,
    accepted: accepted.map((item) => ({
      id: item.id,
      problem: item.problem,
      proposal: item.proposal,
      target: item.target,
    })),
    backlog: backlog.map((item) => ({
      id: item.id,
      title: item.title,
      note: item.note,
    })),
    rejected: rejected.map((item) => ({
      id: item.id,
      finding: item.finding,
      reason: item.reason,
    })),
  }
}

function readItems<const Keys extends readonly string[]>(
  value: unknown,
  keys: Keys,
): Record<Keys[number], string>[] | undefined {
  if (!Array.isArray(value)) return undefined
  const items: Record<Keys[number], string>[] = []
  for (const entry of value) {
    if (!isRecord(entry)) return undefined
    const item = {} as Record<Keys[number], string>
    for (const key of keys) {
      const text = entry[key]
      if (!isText(text)) return undefined
      item[key as Keys[number]] = text
    }
    items.push(item)
  }
  return items
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function isText(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== ""
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value)
}
