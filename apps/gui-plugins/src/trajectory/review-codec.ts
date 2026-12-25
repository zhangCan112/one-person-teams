// Decode the decision-review plugin's RPC payloads from unknown into the narrow shapes the review view
// consumes. Malformed payloads return undefined, never a half-filled object.

export type ReviewOutcome = "verified" | "open" | "info"

export type ReviewRow = {
  readonly id: string
  readonly ts: string
  readonly phase: string
  readonly decision: string
  readonly why: string
  readonly evidence: string
  readonly result: string
  readonly outcome: ReviewOutcome
}

export type ReviewAttention = {
  readonly rowId?: string
  readonly note: string
}

export type ReviewAccepted = {
  readonly id: string
  readonly problem: string
  readonly proposal: string
  readonly target: string
}

export type ReviewBacklog = {
  readonly id: string
  readonly title: string
  readonly note: string
}

export type ReviewRejected = {
  readonly id: string
  readonly finding: string
  readonly reason: string
}

export type ReviewReport = {
  readonly summary: string
  readonly accepted: readonly ReviewAccepted[]
  readonly backlog: readonly ReviewBacklog[]
  readonly rejected: readonly ReviewRejected[]
}

export type ReviewAudit = {
  readonly checkedRows: number
  readonly summary: string
}

export type ReviewStored = {
  readonly sessionID: string
  readonly analyzedAt: number
  readonly durationSeconds: number
  readonly branchSessionID: string
  readonly reviewedBy: string
  readonly audit: ReviewAudit
  readonly attention: readonly ReviewAttention[]
  readonly rows: readonly ReviewRow[]
  readonly report: ReviewReport
}

export type ReviewRun = {
  readonly attempt: number
  readonly step: 0 | 1
  readonly startedAt: number
  readonly branchSessionID: string
}

export type ReviewFailureCode = "fork" | "step-failed" | "timeout" | "no-text" | "parse" | "stale" | "unknown"

export type ReviewFailure = {
  readonly code: ReviewFailureCode
  readonly step?: 0 | 1
  readonly branchSessionID?: string
  readonly message: string
  readonly detail?: string
}

export type ReviewSnapshot = {
  readonly sessionID: string
  readonly directory?: string
  readonly updatedAt: number
  readonly result?: ReviewStored
  readonly run?: ReviewRun
  readonly error?: ReviewFailure
}

export type ReviewFailureAnswer = {
  readonly ok: false
  readonly code?: string
  readonly detail?: string
}

export type ReviewSnapshotAnswer =
  | { readonly ok: true; readonly snapshot: ReviewSnapshot }
  | ReviewFailureAnswer

export type ReviewActionAnswer =
  | { readonly ok: true; readonly snapshot?: ReviewSnapshot }
  | ReviewFailureAnswer

export type ReviewDiscussAnswer =
  | { readonly ok: true; readonly sessionID: string }
  | ReviewFailureAnswer

export type ReviewChanged = {
  readonly sessionID: string
  readonly snapshot: ReviewSnapshot
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function text(value: unknown): value is string {
  return typeof value === "string"
}

function nonEmpty(value: unknown): value is string {
  return typeof value === "string" && value !== ""
}

function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value)
}

function failureCode(value: unknown): value is ReviewFailureCode {
  return (
    value === "fork" ||
    value === "step-failed" ||
    value === "timeout" ||
    value === "no-text" ||
    value === "parse" ||
    value === "stale" ||
    value === "unknown"
  )
}

function decodeList<T>(value: unknown, decode: (item: unknown) => T | undefined): T[] | undefined {
  if (!Array.isArray(value)) return undefined
  const result: T[] = []
  for (const item of value) {
    const decoded = decode(item)
    if (decoded === undefined) return undefined
    result.push(decoded)
  }
  return result
}

function decodeRow(value: unknown): ReviewRow | undefined {
  if (!record(value)) return undefined
  if (
    !nonEmpty(value.id) ||
    !text(value.ts) ||
    !text(value.phase) ||
    !text(value.decision) ||
    !text(value.why) ||
    !text(value.evidence) ||
    !text(value.result)
  )
    return undefined
  if (value.outcome !== "verified" && value.outcome !== "open" && value.outcome !== "info") return undefined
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

function decodeAttention(value: unknown): ReviewAttention | undefined {
  if (!record(value) || !text(value.note)) return undefined
  if (value.rowId !== undefined && value.rowId !== null && !text(value.rowId)) return undefined
  const rowId = typeof value.rowId === "string" && value.rowId !== "" ? value.rowId : undefined
  return { ...(rowId ? { rowId } : {}), note: value.note }
}

function decodeAccepted(value: unknown): ReviewAccepted | undefined {
  if (!record(value)) return undefined
  if (!nonEmpty(value.id) || !text(value.problem) || !text(value.proposal) || !text(value.target)) return undefined
  return { id: value.id, problem: value.problem, proposal: value.proposal, target: value.target }
}

function decodeBacklog(value: unknown): ReviewBacklog | undefined {
  if (!record(value) || !nonEmpty(value.id) || !text(value.title) || !text(value.note)) return undefined
  return { id: value.id, title: value.title, note: value.note }
}

function decodeRejected(value: unknown): ReviewRejected | undefined {
  if (!record(value) || !nonEmpty(value.id) || !text(value.finding) || !text(value.reason)) return undefined
  return { id: value.id, finding: value.finding, reason: value.reason }
}

function decodeAudit(value: unknown): ReviewAudit | undefined {
  if (
    !record(value) ||
    !finite(value.checkedRows) ||
    !Number.isInteger(value.checkedRows) ||
    value.checkedRows < 0 ||
    !text(value.summary)
  ) {
    return undefined
  }
  return { checkedRows: value.checkedRows, summary: value.summary }
}

function decodeReport(value: unknown): ReviewReport | undefined {
  if (!record(value) || !text(value.summary)) return undefined
  const accepted = decodeList(value.accepted, decodeAccepted)
  const backlog = decodeList(value.backlog, decodeBacklog)
  const rejected = decodeList(value.rejected, decodeRejected)
  if (!accepted || !backlog || !rejected) return undefined
  return { summary: value.summary, accepted, backlog, rejected }
}

function decodeStored(value: unknown): ReviewStored | undefined {
  if (!record(value)) return undefined
  if (
    !nonEmpty(value.sessionID) ||
    !finite(value.analyzedAt) ||
    !finite(value.durationSeconds) ||
    !nonEmpty(value.branchSessionID) ||
    !text(value.reviewedBy)
  )
    return undefined
  const audit = decodeAudit(value.audit)
  const attention = decodeList(value.attention, decodeAttention)
  const rows = decodeList(value.rows, decodeRow)
  const report = decodeReport(value.report)
  if (!audit || !attention || !rows || !report) return undefined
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

function decodeRun(value: unknown): ReviewRun | undefined {
  if (!record(value)) return undefined
  if (
    !finite(value.attempt) ||
    !Number.isInteger(value.attempt) ||
    value.attempt < 1 ||
    (value.step !== 0 && value.step !== 1) ||
    !finite(value.startedAt) ||
    !nonEmpty(value.branchSessionID)
  ) {
    return undefined
  }
  return {
    attempt: value.attempt,
    step: value.step,
    startedAt: value.startedAt,
    branchSessionID: value.branchSessionID,
  }
}

function decodeFailureView(value: unknown): ReviewFailure | undefined {
  if (!record(value) || !failureCode(value.code) || !text(value.message)) return undefined
  if (value.detail !== undefined && value.detail !== null && !text(value.detail)) return undefined
  if (value.step !== undefined && value.step !== null && value.step !== 0 && value.step !== 1) return undefined
  if (
    value.branchSessionID !== undefined &&
    value.branchSessionID !== null &&
    !nonEmpty(value.branchSessionID)
  ) {
    return undefined
  }
  const detail = typeof value.detail === "string" && value.detail !== "" ? value.detail : undefined
  const step = value.step === 0 || value.step === 1 ? value.step : undefined
  const branchSessionID =
    typeof value.branchSessionID === "string" && value.branchSessionID !== "" ? value.branchSessionID : undefined
  return {
    code: value.code,
    ...(step !== undefined ? { step } : {}),
    ...(branchSessionID ? { branchSessionID } : {}),
    message: value.message,
    ...(detail ? { detail } : {}),
  }
}

/** Decode one `snapshot` object. `null`, missing required fields and malformed nested values return undefined. */
export function decodeSnapshot(value: unknown): ReviewSnapshot | undefined {
  if (!record(value) || !nonEmpty(value.sessionID) || !finite(value.updatedAt)) return undefined
  if (value.directory !== undefined && value.directory !== null && !text(value.directory)) return undefined

  let result: ReviewStored | undefined
  if (value.result !== undefined && value.result !== null) {
    result = decodeStored(value.result)
    if (!result || result.sessionID !== value.sessionID) return undefined
  }

  let run: ReviewRun | undefined
  if (value.run !== undefined && value.run !== null) {
    run = decodeRun(value.run)
    if (!run) return undefined
  }

  let error: ReviewFailure | undefined
  if (value.error !== undefined && value.error !== null) {
    error = decodeFailureView(value.error)
    if (!error) return undefined
  }

  const directory = typeof value.directory === "string" && value.directory !== "" ? value.directory : undefined
  return {
    sessionID: value.sessionID,
    ...(directory ? { directory } : {}),
    updatedAt: value.updatedAt,
    ...(result ? { result } : {}),
    ...(run ? { run } : {}),
    ...(error ? { error } : {}),
  }
}

function decodeFailureAnswer(value: Record<string, unknown>): ReviewFailureAnswer | undefined {
  if (value.code !== undefined && !text(value.code)) return undefined
  if (value.detail !== undefined && !text(value.detail)) return undefined
  return {
    ok: false,
    ...(nonEmpty(value.code) ? { code: value.code } : {}),
    ...(nonEmpty(value.detail) ? { detail: value.detail } : {}),
  }
}

/** Decode the `get` answer, which always carries the snapshot when it succeeds. */
export function decodeSnapshotAnswer(value: unknown): ReviewSnapshotAnswer | undefined {
  if (!record(value) || typeof value.ok !== "boolean") return undefined
  if (!value.ok) return decodeFailureAnswer(value)
  const snapshot = decodeSnapshot(value.snapshot)
  return snapshot ? { ok: true, snapshot } : undefined
}

/** Decode a `start` or `cancel` answer. `ok` may omit the snapshot; callers then read it with `get`. */
export function decodeActionAnswer(value: unknown): ReviewActionAnswer | undefined {
  if (!record(value) || typeof value.ok !== "boolean") return undefined
  if (!value.ok) return decodeFailureAnswer(value)
  if (value.snapshot === undefined || value.snapshot === null) return { ok: true }
  const snapshot = decodeSnapshot(value.snapshot)
  return snapshot ? { ok: true, snapshot } : undefined
}

/** Decode the `discuss` answer, which names the new session when it succeeds. */
export function decodeDiscussAnswer(value: unknown): ReviewDiscussAnswer | undefined {
  if (!record(value) || typeof value.ok !== "boolean") return undefined
  if (!value.ok) return decodeFailureAnswer(value)
  if (!nonEmpty(value.sessionID)) return undefined
  return { ok: true, sessionID: value.sessionID }
}

/** Decode one `changed` event payload. */
export function decodeChanged(value: unknown): ReviewChanged | undefined {
  if (!record(value) || !nonEmpty(value.sessionID)) return undefined
  const snapshot = decodeSnapshot(value.snapshot)
  if (!snapshot) return undefined
  return { sessionID: value.sessionID, snapshot }
}
