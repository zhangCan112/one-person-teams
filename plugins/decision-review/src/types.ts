// decision-review 插件共用的数据形状：决策记录、复盘报告、存储快照与端口类型。
// 这些形状对应 rpc.ts 里的 JSON Schema；服务端写入前由 parse.ts 解析模型回复，读取时由 store.ts 校验。

export const OUTCOMES = ["verified", "open", "info"] as const

export type Outcome = (typeof OUTCOMES)[number]

export function isOutcome(value: unknown): value is Outcome {
  return typeof value === "string" && (OUTCOMES as readonly string[]).includes(value)
}

export const FAILURE_CODES = ["fork", "step-failed", "timeout", "no-text", "parse", "stale", "unknown"] as const

export type FailureCode = (typeof FAILURE_CODES)[number]

export function isFailureCode(value: unknown): value is FailureCode {
  return typeof value === "string" && (FAILURE_CODES as readonly string[]).includes(value)
}

export type DecisionRow = {
  readonly id: string
  readonly ts: string
  readonly phase: string
  readonly decision: string
  readonly why: string
  readonly evidence: string
  readonly result: string
  readonly outcome: Outcome
}

export type AttentionItem = {
  readonly rowId: string | null
  readonly note: string
}

export type DecisionAudit = {
  readonly checkedRows: number
  readonly summary: string
}

export type DecisionRecord = {
  readonly reviewedBy: string
  readonly audit: DecisionAudit
  readonly attention: readonly AttentionItem[]
  readonly rows: readonly DecisionRow[]
}

export type AcceptedItem = {
  readonly id: string
  readonly problem: string
  readonly proposal: string
  readonly target: string
}

export type BacklogItem = {
  readonly id: string
  readonly title: string
  readonly note: string
}

export type RejectedItem = {
  readonly id: string
  readonly finding: string
  readonly reason: string
}

export type ReviewReport = {
  readonly summary: string
  readonly accepted: readonly AcceptedItem[]
  readonly backlog: readonly BacklogItem[]
  readonly rejected: readonly RejectedItem[]
}

export type StoredReview = {
  readonly sessionID: string
  readonly analyzedAt: number
  readonly durationSeconds: number
  readonly branchSessionID: string
  readonly reviewedBy: string
  readonly audit: DecisionAudit
  readonly attention: readonly AttentionItem[]
  readonly rows: readonly DecisionRow[]
  readonly report: ReviewReport
}

export type ActiveRun = {
  readonly attempt: number
  readonly step: 0 | 1
  readonly startedAt: number
  readonly branchSessionID: string
}

export type Failure = {
  readonly code: FailureCode
  /** Which step stopped, when the failure came from a running analysis. */
  readonly step?: 0 | 1
  /** The branch session of the failed attempt, so the window can still open it from the failure card. */
  readonly branchSessionID?: string
  readonly message: string
  readonly detail?: string
}

export type Snapshot = {
  readonly sessionID: string
  readonly directory?: string
  readonly updatedAt: number
  readonly result?: StoredReview
  readonly run?: ActiveRun
  readonly error?: Failure
}

export type ReviewAnswer = {
  readonly ok: boolean
  readonly code?: string
  readonly detail?: string
  readonly snapshot?: Snapshot
}

export type DiscussAnswer = {
  readonly ok: boolean
  readonly code?: string
  readonly detail?: string
  readonly sessionID?: string
}

export type ForkRequest = {
  readonly sessionID: string
}

export type ForkResult = {
  readonly sessionID: string
  readonly parentID?: string | null
  readonly fork?: { readonly sessionID?: string } | null
}

export type ForkAdapter = {
  fork(input: ForkRequest, options: { readonly signal: AbortSignal }): Promise<ForkResult>
}

export type ReviewPromptInput = {
  readonly sessionID: string
  readonly text: string
  readonly delivery?: "steer" | "queue"
  readonly resume?: boolean
  readonly metadata?: Record<string, unknown>
}

export type ReviewSessionCreateInput = {
  readonly title?: string
  readonly location?: { readonly directory: string }
  readonly metadata?: Record<string, unknown>
}

export type ReviewSessionPort = {
  readonly get: (input: { readonly sessionID: string }, options?: { readonly signal?: AbortSignal }) => Promise<unknown>
  readonly context: (
    input: { readonly sessionID: string },
    options?: { readonly signal?: AbortSignal },
  ) => Promise<readonly unknown[]>
  readonly prompt: (input: ReviewPromptInput, options?: { readonly signal?: AbortSignal }) => Promise<unknown>
  readonly create: (
    input: ReviewSessionCreateInput,
    options?: { readonly signal?: AbortSignal },
  ) => Promise<{ readonly id: string }>
  readonly remove: (
    input: { readonly sessionID: string },
    options?: { readonly signal?: AbortSignal },
  ) => Promise<unknown>
  readonly interrupt: (
    input: { readonly sessionID: string; readonly resume?: boolean },
    options?: { readonly signal?: AbortSignal },
  ) => Promise<unknown>
  readonly archive: (
    input: { readonly sessionID: string },
    options?: { readonly signal?: AbortSignal },
  ) => Promise<unknown>
}
