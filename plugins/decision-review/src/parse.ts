// 决策复盘的两步模型回复解析：宽容地找 JSON 对象，严格地校验字段与长度上限。
// 解析函数永远不抛出：读不出来就返回带原因的结果，由驱动把它写成快照的失败信息。
import {
  isOutcome,
  type AcceptedItem,
  type AttentionItem,
  type BacklogItem,
  type DecisionRecord,
  type DecisionRow,
  type RejectedItem,
  type ReviewReport,
} from "./types"

export const REVIEW_LIMITS = {
  replyChars: 1_000_000,
  rows: 200,
  attention: 50,
  accepted: 50,
  backlog: 50,
  rejected: 50,
  id: 60,
  ts: 64,
  phase: 120,
  rowText: 2_000,
  evidence: 600,
  note: 2_000,
  reportText: 2_000,
  title: 240,
  summary: 4_000,
} as const

export type ParseResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: string }

class Invalid extends Error {}

export function expectedRowID(index: number): string {
  return `d${String(index + 1).padStart(2, "0")}`
}

/** 宽容地取出回复里的 JSON 对象：纯 JSON、代码围栏、前后说明都接受。 */
export function extractJsonObject(text: string): ParseResult<unknown> {
  if (typeof text !== "string") return { ok: false, error: "the reply is not text" }
  if (text.length > REVIEW_LIMITS.replyChars) {
    return { ok: false, error: `the reply is longer than ${REVIEW_LIMITS.replyChars} characters` }
  }
  const trimmed = text.trim()
  if (trimmed === "") return { ok: false, error: "the reply is empty" }

  const whole = parseWholeJson(trimmed)
  if (whole) return whole

  let firstError: string | undefined
  const fence = /```(?:[a-zA-Z0-9_-]+)?\s*([\s\S]*?)```/g
  for (;;) {
    const match = fence.exec(text)
    if (!match) break
    const block = (match[1] ?? "").trim()
    if (!block) continue
    const blockWhole = parseWholeJson(block)
    if (blockWhole) return blockWhole
    const found = findObjectIn(block)
    if (found.kind === "parsed") return { ok: true, value: found.value }
    if (found.kind === "invalid") firstError ??= found.error
  }

  const found = findObjectIn(trimmed)
  if (found.kind === "parsed") return { ok: true, value: found.value }
  if (found.kind === "invalid") return { ok: false, error: firstError ?? found.error }
  if (firstError) return { ok: false, error: firstError }
  return { ok: false, error: "the reply has no JSON object" }
}

/** 解析模型第一步的决策记录回复。 */
export function parseDecisionRecord(text: string): ParseResult<DecisionRecord> {
  try {
    const extracted = extractJsonObject(text)
    if (!extracted.ok) return extracted

    const root = requireRecord(extracted.value, "reply")
    const reviewedBy = requireText(root, "reviewedBy", "reviewedBy", REVIEW_LIMITS.reportText)

    const auditRecord = requireRecord(root.audit, "audit")
    const auditSummary = requireText(auditRecord, "summary", "audit.summary", REVIEW_LIMITS.summary)
    const checkedRows = auditRecord.checkedRows
    if (typeof checkedRows !== "number" || !Number.isInteger(checkedRows) || checkedRows < 0) {
      throw new Invalid("audit.checkedRows must be a non-negative integer")
    }

    const rawRows = requireArray(root, "rows", "rows", REVIEW_LIMITS.rows)
    const rows: DecisionRow[] = rawRows.map((item, index) => readRow(item, index))
    if (checkedRows > rows.length) {
      throw new Invalid(`audit.checkedRows (${checkedRows}) cannot be larger than the number of rows (${rows.length})`)
    }

    const rowIDs = new Set(rows.map((row) => row.id))
    const rawAttention = requireArray(root, "attention", "attention", REVIEW_LIMITS.attention)
    const attention: AttentionItem[] = rawAttention.map((item, index) => readAttention(item, index, rowIDs))

    return {
      ok: true,
      value: {
        reviewedBy,
        audit: { checkedRows, summary: auditSummary },
        attention,
        rows,
      },
    }
  } catch (error) {
    return { ok: false, error: describeError(error) }
  }
}

/** 解析模型第二步的复盘报告回复。 */
export function parseReport(text: string): ParseResult<ReviewReport> {
  try {
    const extracted = extractJsonObject(text)
    if (!extracted.ok) return extracted

    const root = requireRecord(extracted.value, "reply")
    const summary = requireText(root, "summary", "summary", REVIEW_LIMITS.summary)

    const accepted: AcceptedItem[] = requireArray(root, "accepted", "accepted", REVIEW_LIMITS.accepted).map(
      (item, index) => {
        const path = `accepted[${index}]`
        const record = requireRecord(item, path)
        return {
          id: requireLine(record, "id", `${path}.id`, REVIEW_LIMITS.id),
          problem: requireText(record, "problem", `${path}.problem`, REVIEW_LIMITS.reportText),
          proposal: requireText(record, "proposal", `${path}.proposal`, REVIEW_LIMITS.reportText),
          target: requireText(record, "target", `${path}.target`, REVIEW_LIMITS.reportText),
        }
      },
    )

    const backlog: BacklogItem[] = requireArray(root, "backlog", "backlog", REVIEW_LIMITS.backlog).map(
      (item, index) => {
        const path = `backlog[${index}]`
        const record = requireRecord(item, path)
        return {
          id: requireLine(record, "id", `${path}.id`, REVIEW_LIMITS.id),
          title: requireText(record, "title", `${path}.title`, REVIEW_LIMITS.title),
          note: requireText(record, "note", `${path}.note`, REVIEW_LIMITS.reportText),
        }
      },
    )

    const rejected: RejectedItem[] = requireArray(root, "rejected", "rejected", REVIEW_LIMITS.rejected).map(
      (item, index) => {
        const path = `rejected[${index}]`
        const record = requireRecord(item, path)
        return {
          id: requireLine(record, "id", `${path}.id`, REVIEW_LIMITS.id),
          finding: requireText(record, "finding", `${path}.finding`, REVIEW_LIMITS.reportText),
          reason: requireText(record, "reason", `${path}.reason`, REVIEW_LIMITS.reportText),
        }
      },
    )

    return { ok: true, value: { summary, accepted, backlog, rejected } }
  } catch (error) {
    return { ok: false, error: describeError(error) }
  }
}

type Found =
  | { readonly kind: "none" }
  | { readonly kind: "parsed"; readonly value: unknown }
  | { readonly kind: "invalid"; readonly error: string }

function findObjectIn(text: string): Found {
  let firstError: string | undefined
  for (let start = text.indexOf("{"); start !== -1; start = text.indexOf("{", start + 1)) {
    const end = matchingBrace(text, start)
    if (end === -1) continue
    const candidate = text.slice(start, end + 1)
    try {
      const value: unknown = JSON.parse(candidate)
      if (isRecord(value)) return { kind: "parsed", value }
      firstError ??= "the reply's JSON is not an object"
    } catch (error) {
      firstError ??= `the JSON object could not be parsed (${describeError(error)})`
    }
  }
  return firstError ? { kind: "invalid", error: firstError } : { kind: "none" }
}

function matchingBrace(text: string, start: number): number {
  let depth = 0
  let inString = false
  let escaped = false
  for (let index = start; index < text.length; index++) {
    const char = text[index]!
    if (inString) {
      if (escaped) escaped = false
      else if (char === "\\") escaped = true
      else if (char === '"') inString = false
      continue
    }
    if (char === '"') {
      inString = true
      continue
    }
    if (char === "{") depth++
    else if (char === "}") {
      depth--
      if (depth === 0) return index
    }
  }
  return -1
}

function parseWholeJson(text: string): ParseResult<unknown> | undefined {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return undefined
  }
  if (!isRecord(value)) return { ok: false, error: "the reply must be a JSON object" }
  return { ok: true, value }
}

function readRow(item: unknown, index: number): DecisionRow {
  const path = `rows[${index}]`
  const record = requireRecord(item, path)
  const id = requireLine(record, "id", `${path}.id`, REVIEW_LIMITS.id)
  const expected = expectedRowID(index)
  if (id !== expected) throw new Invalid(`${path}.id must be "${expected}" (got "${id}")`)

  const outcome = record.outcome
  if (!isOutcome(outcome)) {
    throw new Invalid(`${path}.outcome must be one of verified, open, info`)
  }

  return {
    id,
    ts: requireLine(record, "ts", `${path}.ts`, REVIEW_LIMITS.ts),
    phase: requireLine(record, "phase", `${path}.phase`, REVIEW_LIMITS.phase),
    decision: requireLine(record, "decision", `${path}.decision`, REVIEW_LIMITS.rowText),
    why: requireLine(record, "why", `${path}.why`, REVIEW_LIMITS.rowText),
    evidence: requireLine(record, "evidence", `${path}.evidence`, REVIEW_LIMITS.evidence),
    result: requireLine(record, "result", `${path}.result`, REVIEW_LIMITS.rowText),
    outcome,
  }
}

function readAttention(item: unknown, index: number, rowIDs: ReadonlySet<string>): AttentionItem {
  const path = `attention[${index}]`
  const record = requireRecord(item, path)
  const rawRowID = record.rowId
  let rowId: string | null
  if (rawRowID === null) {
    rowId = null
  } else if (typeof rawRowID === "string") {
    const value = rawRowID.trim()
    if (value === "") throw new Invalid(`${path}.rowId must be null or a row id`)
    if (value.length > REVIEW_LIMITS.id) {
      throw new Invalid(`${path}.rowId is longer than ${REVIEW_LIMITS.id} characters`)
    }
    if (!rowIDs.has(value)) throw new Invalid(`${path}.rowId "${value}" does not match any row id`)
    rowId = value
  } else {
    throw new Invalid(`${path}.rowId must be a string or null`)
  }
  return {
    rowId,
    note: requireText(record, "note", `${path}.note`, REVIEW_LIMITS.note),
  }
}

function requireRecord(value: unknown, path: string): Record<string, unknown> {
  if (!isRecord(value)) throw new Invalid(`${path} must be an object`)
  return value
}

function requireArray(record: Record<string, unknown>, key: string, path: string, max: number): readonly unknown[] {
  const value = record[key]
  if (!Array.isArray(value)) throw new Invalid(`${path} must be an array`)
  if (value.length > max) throw new Invalid(`${path} has ${value.length} items, more than ${max}`)
  return value
}

function requireLine(record: Record<string, unknown>, key: string, path: string, max: number): string {
  return readString(record, key, path, max, true)
}

function requireText(record: Record<string, unknown>, key: string, path: string, max: number): string {
  return readString(record, key, path, max, false)
}

function readString(
  record: Record<string, unknown>,
  key: string,
  path: string,
  max: number,
  singleLine: boolean,
): string {
  const raw = record[key]
  if (typeof raw !== "string") throw new Invalid(`${path} must be a string`)
  const value = singleLine ? raw.replace(/\s+/g, " ").trim() : raw.trim()
  if (value === "") throw new Invalid(`${path} cannot be empty`)
  if (value.length > max) throw new Invalid(`${path} is longer than ${max} characters`)
  return value
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function describeError(error: unknown): string {
  if (error instanceof Invalid) return error.message
  return error instanceof Error ? error.message : String(error)
}
