// Decode the shadow-clone server plugin's RPC payloads from unknown into the narrow shapes the workbench,
// composer control and prompt-change dialog consume. Unknown or malformed payloads return undefined.

export type ShadowCloneModeView = {
  readonly enabled: boolean
  readonly locked: boolean
  readonly chosenAt?: number
  readonly lockedAt?: number
}

export type ShadowCloneTaskStatus = "pending" | "in_progress" | "completed" | "deleted"

export type ShadowCloneTask = {
  readonly id: string
  readonly revision: number
  readonly subject: string
  readonly description: string
  readonly status: ShadowCloneTaskStatus
  readonly ownerSessionID?: string
  readonly ownerName?: string
  readonly blockedBy: readonly string[]
  readonly writeScopes: readonly string[]
  readonly ready: boolean
  readonly writeScopeWarnings: readonly string[]
  readonly updatedAt: number
}

export type ShadowCloneMemberKind = "lead" | "fork" | "subagent"

export type ShadowCloneMemberStatus = "running" | "idle" | "inactive"

export type ShadowCloneMemberOutcome = "succeeded" | "failed" | "interrupted"

export type ShadowCloneMemberModel = {
  readonly providerID: string
  readonly id: string
  readonly variant?: string
}

export type ShadowCloneMember = {
  readonly sessionID: string
  readonly name: string
  readonly kind: ShadowCloneMemberKind
  readonly parentSessionID?: string
  readonly forkOfSessionID?: string
  readonly boundaryMessageID?: string
  readonly executionGeneration?: number
  readonly role?: string
  readonly status: ShadowCloneMemberStatus
  readonly outcome?: ShadowCloneMemberOutcome
  readonly title?: string
  readonly agent?: string
  readonly model?: ShadowCloneMemberModel
  readonly tokens?: number
  readonly cost?: number
  readonly directory?: string
  readonly currentTaskIDs: readonly string[]
  readonly createdAt?: number
  readonly updatedAt?: number
}

export type ShadowCloneActivityKind = "task" | "message" | "completion" | "fork"

export type ShadowCloneActivityItem = {
  readonly id: string
  readonly at: number
  readonly kind: ShadowCloneActivityKind
  readonly actorSessionID?: string
  readonly actorName?: string
  readonly targetSessionID?: string
  readonly targetName?: string
  readonly taskID?: string
  readonly taskStatus?: ShadowCloneTaskStatus
  readonly taskSubject?: string
  readonly content?: string
  readonly deliveredAt?: number
}

export type WorktreeAssignment = {
  readonly memberSessionID: string
  readonly path: string
  readonly branch: string
  readonly baseCommit?: string
  readonly repositoryRoot: string
  readonly assignedAt: number
}

export type ShadowCloneSnapshot = {
  readonly sessionID: string
  readonly rootSessionID: string
  readonly mode: ShadowCloneModeView
  readonly tasks: readonly ShadowCloneTask[]
  readonly members: readonly ShadowCloneMember[]
  readonly activity: readonly ShadowCloneActivityItem[]
  readonly worktrees: readonly WorktreeAssignment[]
  readonly policyRevision: number
  readonly changedAt: number
}

export type ModeAnswer =
  | { readonly ok: true; readonly snapshot: ShadowCloneSnapshot }
  | { readonly ok: false; readonly code: string; readonly detail?: string }

export type PolicyTool = {
  readonly name: string
  readonly description: string
}

export type PolicyDelta = {
  readonly policy: string
  readonly policyRevision: number
  readonly tools: readonly PolicyTool[]
  readonly controlTools: readonly string[]
  readonly subagent: string
  readonly cache: string
  readonly worktree: string
}

export type ChangedEvent = {
  readonly sessionID: string
  readonly snapshot: ShadowCloneSnapshot | null
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value !== ""
}

function finiteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value)
}

function stringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const result: string[] = []
  for (const item of value) {
    if (typeof item !== "string") return undefined
    result.push(item)
  }
  return result
}

function optionalString(value: unknown): string | undefined | false {
  if (value === undefined) return undefined
  return nonEmptyString(value) ? value : false
}

export function decodeModeView(value: unknown): ShadowCloneModeView | undefined {
  if (!record(value) || typeof value.enabled !== "boolean" || typeof value.locked !== "boolean") return undefined
  if (value.chosenAt !== undefined && !finiteNumber(value.chosenAt)) return undefined
  if (value.lockedAt !== undefined && !finiteNumber(value.lockedAt)) return undefined

  return {
    enabled: value.enabled,
    locked: value.locked,
    ...(typeof value.chosenAt === "number" ? { chosenAt: value.chosenAt } : {}),
    ...(typeof value.lockedAt === "number" ? { lockedAt: value.lockedAt } : {}),
  }
}

function decodeTask(value: unknown): ShadowCloneTask | undefined {
  if (!record(value)) return undefined
  if (!nonEmptyString(value.id) || !finiteNumber(value.revision) || typeof value.subject !== "string") return undefined
  if (typeof value.description !== "string" || typeof value.ready !== "boolean" || !finiteNumber(value.updatedAt))
    return undefined
  if (value.status !== "pending" && value.status !== "in_progress" && value.status !== "completed" && value.status !== "deleted")
    return undefined
  const blockedBy = stringArray(value.blockedBy)
  const writeScopes = stringArray(value.writeScopes)
  const warnings = stringArray(value.writeScopeWarnings)
  if (!blockedBy || !writeScopes || !warnings) return undefined
  const ownerSessionID = optionalString(value.ownerSessionID)
  const ownerName = optionalString(value.ownerName)
  if (ownerSessionID === false || ownerName === false) return undefined
  return {
    id: value.id,
    revision: value.revision,
    subject: value.subject,
    description: value.description,
    status: value.status,
    ...(ownerSessionID ? { ownerSessionID } : {}),
    ...(ownerName ? { ownerName } : {}),
    blockedBy,
    writeScopes,
    ready: value.ready,
    writeScopeWarnings: warnings,
    updatedAt: value.updatedAt,
  }
}

function decodeMemberModel(value: unknown): ShadowCloneMemberModel | undefined | false {
  if (value === undefined) return undefined
  if (!record(value) || !nonEmptyString(value.providerID) || !nonEmptyString(value.id)) return false
  const variant = optionalString(value.variant)
  if (variant === false) return false
  return { providerID: value.providerID, id: value.id, ...(variant ? { variant } : {}) }
}

function decodeMember(value: unknown): ShadowCloneMember | undefined {
  if (!record(value) || !nonEmptyString(value.sessionID) || !nonEmptyString(value.name)) return undefined
  if (value.kind !== "lead" && value.kind !== "fork" && value.kind !== "subagent") return undefined
  if (value.status !== "running" && value.status !== "idle" && value.status !== "inactive") return undefined
  const model = decodeMemberModel(value.model)
  if (model === false) return undefined
  const parentSessionID = optionalString(value.parentSessionID)
  const forkOfSessionID = optionalString(value.forkOfSessionID)
  const boundaryMessageID = optionalString(value.boundaryMessageID)
  const role = optionalString(value.role)
  const title = optionalString(value.title)
  const agent = optionalString(value.agent)
  const directory = optionalString(value.directory)
  if (
    parentSessionID === false ||
    forkOfSessionID === false ||
    boundaryMessageID === false ||
    role === false ||
    title === false ||
    agent === false ||
    directory === false
  )
    return undefined
  if (value.outcome !== undefined && value.outcome !== "succeeded" && value.outcome !== "failed" && value.outcome !== "interrupted")
    return undefined
  if (value.executionGeneration !== undefined && !finiteNumber(value.executionGeneration)) return undefined
  if (value.tokens !== undefined && !finiteNumber(value.tokens)) return undefined
  if (value.cost !== undefined && !finiteNumber(value.cost)) return undefined
  if (value.createdAt !== undefined && !finiteNumber(value.createdAt)) return undefined
  if (value.updatedAt !== undefined && !finiteNumber(value.updatedAt)) return undefined
  const currentTaskIDs = value.currentTaskIDs === undefined ? [] : stringArray(value.currentTaskIDs)
  if (!currentTaskIDs) return undefined
  return {
    sessionID: value.sessionID,
    name: value.name,
    kind: value.kind,
    ...(parentSessionID ? { parentSessionID } : {}),
    ...(forkOfSessionID ? { forkOfSessionID } : {}),
    ...(boundaryMessageID ? { boundaryMessageID } : {}),
    ...(value.executionGeneration !== undefined ? { executionGeneration: value.executionGeneration } : {}),
    ...(role ? { role } : {}),
    status: value.status,
    ...(value.outcome ? { outcome: value.outcome } : {}),
    ...(title ? { title } : {}),
    ...(agent ? { agent } : {}),
    ...(model ? { model } : {}),
    ...(value.tokens !== undefined ? { tokens: value.tokens } : {}),
    ...(value.cost !== undefined ? { cost: value.cost } : {}),
    ...(directory ? { directory } : {}),
    currentTaskIDs,
    ...(value.createdAt !== undefined ? { createdAt: value.createdAt } : {}),
    ...(value.updatedAt !== undefined ? { updatedAt: value.updatedAt } : {}),
  }
}

function decodeActivity(value: unknown): ShadowCloneActivityItem | undefined {
  if (!record(value) || !nonEmptyString(value.id) || !finiteNumber(value.at)) return undefined
  if (value.kind !== "task" && value.kind !== "message" && value.kind !== "completion" && value.kind !== "fork")
    return undefined
  if (value.taskStatus !== undefined && value.taskStatus !== "pending" && value.taskStatus !== "in_progress" && value.taskStatus !== "completed" && value.taskStatus !== "deleted")
    return undefined
  if (value.deliveredAt !== undefined && !finiteNumber(value.deliveredAt)) return undefined
  const actorSessionID = optionalString(value.actorSessionID)
  const actorName = optionalString(value.actorName)
  const targetSessionID = optionalString(value.targetSessionID)
  const targetName = optionalString(value.targetName)
  const taskID = optionalString(value.taskID)
  const taskSubject = optionalString(value.taskSubject)
  if (
    actorSessionID === false ||
    actorName === false ||
    targetSessionID === false ||
    targetName === false ||
    taskID === false ||
    taskSubject === false
  )
    return undefined
  if (value.content !== undefined && typeof value.content !== "string") return undefined
  return {
    id: value.id,
    at: value.at,
    kind: value.kind,
    ...(actorSessionID ? { actorSessionID } : {}),
    ...(actorName ? { actorName } : {}),
    ...(targetSessionID ? { targetSessionID } : {}),
    ...(targetName ? { targetName } : {}),
    ...(taskID ? { taskID } : {}),
    ...(value.taskStatus ? { taskStatus: value.taskStatus } : {}),
    ...(taskSubject ? { taskSubject } : {}),
    ...(value.content !== undefined ? { content: value.content } : {}),
    ...(value.deliveredAt !== undefined ? { deliveredAt: value.deliveredAt } : {}),
  }
}

function decodeWorktree(value: unknown): WorktreeAssignment | undefined {
  if (!record(value)) return undefined
  if (
    !nonEmptyString(value.memberSessionID) ||
    !nonEmptyString(value.path) ||
    !nonEmptyString(value.branch) ||
    !nonEmptyString(value.repositoryRoot) ||
    !finiteNumber(value.assignedAt)
  )
    return undefined
  if (value.baseCommit !== undefined && !nonEmptyString(value.baseCommit)) return undefined
  return {
    memberSessionID: value.memberSessionID,
    path: value.path,
    branch: value.branch,
    ...(value.baseCommit ? { baseCommit: value.baseCommit } : {}),
    repositoryRoot: value.repositoryRoot,
    assignedAt: value.assignedAt,
  }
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

export function decodeSnapshot(value: unknown): ShadowCloneSnapshot | undefined {
  if (!record(value)) return undefined
  if (!nonEmptyString(value.sessionID) || !nonEmptyString(value.rootSessionID)) return undefined
  const mode = decodeModeView(value.mode)
  if (!mode || !finiteNumber(value.policyRevision) || !finiteNumber(value.changedAt)) return undefined
  const tasks = value.tasks === undefined ? [] : decodeList(value.tasks, decodeTask)
  const members = decodeList(value.members, decodeMember)
  const activity = decodeList(value.activity, decodeActivity)
  const worktrees = decodeList(value.worktrees, decodeWorktree)
  if (!tasks || !members || !activity || !worktrees) return undefined

  return {
    sessionID: value.sessionID,
    rootSessionID: value.rootSessionID,
    mode,
    tasks,
    members,
    activity,
    worktrees,
    policyRevision: value.policyRevision,
    changedAt: value.changedAt,
  }
}

/** Decode a `snapshot` or `setStartMode` answer. `null` and malformed payloads return undefined. */
export function decodeModeAnswer(value: unknown): ModeAnswer | undefined {
  if (!record(value) || typeof value.ok !== "boolean") return undefined

  if (value.ok) {
    const snapshot = decodeSnapshot(value.snapshot)
    return snapshot ? { ok: true, snapshot } : undefined
  }

  if (!nonEmptyString(value.code)) return undefined
  const detail = nonEmptyString(value.detail) ? value.detail : undefined
  return { ok: false, code: value.code, ...(detail ? { detail } : {}) }
}

export function decodeChanged(value: unknown): ChangedEvent | undefined {
  if (!record(value) || !nonEmptyString(value.sessionID)) return undefined
  if (value.snapshot === null) return { sessionID: value.sessionID, snapshot: null }
  const snapshot = decodeSnapshot(value.snapshot)
  if (!snapshot) return undefined
  return { sessionID: value.sessionID, snapshot }
}

export function decodePolicyDelta(value: unknown): PolicyDelta | undefined {
  if (!record(value)) return undefined
  if (!nonEmptyString(value.policy) || !finiteNumber(value.policyRevision)) return undefined
  if (!Array.isArray(value.tools) || !Array.isArray(value.controlTools)) return undefined
  if (
    typeof value.subagent !== "string" ||
    typeof value.cache !== "string" ||
    typeof value.worktree !== "string"
  )
    return undefined

  const tools: PolicyTool[] = []
  for (const item of value.tools) {
    if (!record(item) || !nonEmptyString(item.name) || typeof item.description !== "string") return undefined
    tools.push({ name: item.name, description: item.description })
  }

  const controlTools: string[] = []
  for (const item of value.controlTools) {
    if (!nonEmptyString(item)) return undefined
    controlTools.push(item)
  }

  return {
    policy: value.policy,
    policyRevision: value.policyRevision,
    tools,
    controlTools,
    subagent: value.subagent,
    cache: value.cache,
    worktree: value.worktree,
  }
}
