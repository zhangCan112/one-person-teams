// Pure projection of the ShadowClone workbench: explicit members (lead / fork / subagent) become a nested conversation
// tree, shared tasks become board columns, and the recent activity feed is decorated with known names. It never
// infers members from tool calls or peer heuristics.

import type { SessionInfo, SessionMessageInfo, TokenUsageInfo } from "@opencode/client/promise"
import { resolveCost, type ModelPrice, type ModelPriceRef, type ResolvedCost } from "@opencode/plugin/gui"
import type { ShadowCloneActivityItem, ShadowCloneMember, ShadowCloneSnapshot, ShadowCloneTask, ShadowCloneTaskStatus } from "./codec"

export type WorkbenchStatus = "running" | "succeeded" | "failed" | "interrupted" | "idle"
export type WorkbenchRoundOutcome = "succeeded" | "failed" | "interrupted"

export type WorkbenchRound =
  | {
      readonly id: string
      readonly status: "completed"
      readonly startAt: number
      readonly completedAt: number
      readonly latestAt: number
      readonly outcome?: WorkbenchRoundOutcome
    }
  | {
      readonly id: string
      readonly status: "active"
      readonly startAt: number
      readonly latestAt: number
    }

export type BoardColumn = "pending" | "blocked" | "progress" | "done"
export type WorkbenchBilling = ResolvedCost["kind"]

export type WorkbenchWorkspace = {
  readonly directory: string | undefined
  readonly label: string | undefined
  readonly isolated: boolean
}

export type WorkbenchNode = {
  readonly id: string
  readonly parentID: string | undefined
  readonly kind: ShadowCloneMember["kind"]
  readonly name: string
  readonly title: string
  readonly agent: string | undefined
  readonly providerID: string | undefined
  readonly model: string | undefined
  readonly variant: string | undefined
  readonly status: WorkbenchStatus
  readonly outcome: ShadowCloneMember["outcome"]
  readonly archived: boolean
  readonly workspace: WorkbenchWorkspace
  readonly created: number
  readonly updated: number
  readonly startedAt: number | undefined
  readonly endedAt: number | undefined
  readonly lastMessageAt: number | undefined
  readonly cost: number
  readonly billing: WorkbenchBilling
  readonly totalTokens: number
  readonly currentTaskIDs: readonly string[]
  readonly children: readonly string[]
  readonly descendantCount: number
  readonly depth: number
  readonly isCurrent: boolean
  readonly forkOfSessionID?: string
  readonly boundaryMessageID?: string
  readonly executionGeneration?: number
}

export type WorkbenchTask = ShadowCloneTask & {
  readonly column: BoardColumn
  readonly blockedBySubjects: readonly { readonly id: string; readonly subject: string; readonly status: ShadowCloneTaskStatus }[]
  readonly downstreamIDs: readonly string[]
  readonly ownerKind: ShadowCloneMember["kind"] | undefined
}

export type WorkbenchStats = {
  readonly tasks: number
  readonly completed: number
  readonly inProgress: number
  readonly pending: number
  readonly blocked: number
  readonly percent: number
  readonly members: number
  readonly running: number
  readonly totalTokens: number
  readonly actualCost: number
  readonly referenceCost: number
  readonly hasPlan: boolean
}

export type WorkbenchModel = {
  readonly rootID: string
  readonly currentID: string
  readonly root: WorkbenchNode | undefined
  readonly nodes: ReadonlyMap<string, WorkbenchNode>
  readonly nodeOrder: readonly string[]
  readonly lanes: readonly string[]
  readonly tasks: ReadonlyMap<string, WorkbenchTask>
  readonly taskOrder: readonly string[]
  readonly columns: Readonly<Record<BoardColumn, readonly string[]>>
  readonly stats: WorkbenchStats
  readonly activity: readonly ShadowCloneActivityItem[]
  readonly rounds: readonly WorkbenchRound[]
  readonly changedAt: number
}

export type WorkbenchMessage = {
  readonly id: string
  readonly role: "user" | "assistant" | "system" | "synthetic"
  readonly text: string
  readonly at: number
}

export type BuildWorkbenchInput = {
  readonly snapshot: ShadowCloneSnapshot
  readonly currentSessionID: string
  readonly sessions: readonly SessionInfo[]
  readonly statusOf: (sessionID: string) => "idle" | "running"
  readonly messagesOf: (sessionID: string) => readonly SessionMessageInfo[]
  readonly priceOf?: (model: ModelPriceRef) => ModelPrice | undefined
  readonly untitledLabel: string
}

function sumTokens(tokens: TokenUsageInfo | undefined): number {
  if (!tokens) return 0
  const total = tokens.input + tokens.output + tokens.reasoning + tokens.cache.read + tokens.cache.write
  return Number.isFinite(total) && total > 0 ? total : 0
}

function normalizeDirectory(directory: string): string {
  return directory.trim().replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase()
}

function directoryLabel(directory: string): string {
  return directory.replaceAll("\\", "/").split("/").filter((part) => part.length > 0).at(-1) ?? directory
}

function workspaceOf(rootInfo: SessionInfo | undefined, info: SessionInfo | undefined): WorkbenchWorkspace {
  const rootDirectory = rootInfo?.location?.directory
  const directory = info?.location?.directory
  if (!rootDirectory || !directory) return { directory, label: undefined, isolated: false }
  if (normalizeDirectory(rootDirectory) === normalizeDirectory(directory)) {
    return { directory, label: undefined, isolated: false }
  }
  const rootKey = normalizeDirectory(rootDirectory)
  const key = normalizeDirectory(directory)
  if (key.startsWith(`${rootKey}/`)) {
    return { directory, label: directory.slice(rootDirectory.length).replace(/^[\\/]+/, ""), isolated: false }
  }
  return { directory, label: directoryLabel(directory), isolated: true }
}

function normalizeVariant(variant: string | undefined): string | undefined {
  const value = variant?.trim()
  return !value || value === "default" ? undefined : value
}

function statusOfMember(
  member: ShadowCloneMember,
  info: SessionInfo | undefined,
  liveStatus: "idle" | "running",
): WorkbenchStatus {
  if (liveStatus === "running") return "running"
  if (member.outcome === "succeeded") return "succeeded"
  if (member.outcome === "failed") return "failed"
  if (member.outcome === "interrupted") return "interrupted"
  if (member.status === "running") return "running"
  if (info?.outcome === "succeeded") return "succeeded"
  if (info?.outcome === "failed") return "failed"
  if (info?.outcome === "interrupted") return "interrupted"
  return "idle"
}

function memberParent(member: ShadowCloneMember, info: SessionInfo | undefined, rootID: string): string | undefined {
  if (member.kind === "lead") return undefined
  if (member.kind === "fork") return member.forkOfSessionID ?? member.parentSessionID ?? rootID
  return member.parentSessionID ?? info?.parentID ?? rootID
}

function inferMessageText(message: SessionMessageInfo): string | undefined {
  if (message.type === "user" || message.type === "synthetic" || message.type === "system") {
    return typeof message.text === "string" && message.text.trim() ? message.text.trim() : undefined
  }
  if (message.type === "assistant") {
    for (let index = message.content.length - 1; index >= 0; index--) {
      const part = message.content[index]
      if (part?.type === "text" && typeof part.text === "string" && part.text.trim()) return part.text.trim()
    }
  }
  return undefined
}

function lastMessageEndedAt(messages: readonly SessionMessageInfo[]): number | undefined {
  let assistant = 0
  let any = 0
  for (const message of messages) {
    const created = message.time?.created
    const createdValue =
      typeof created === "number" && Number.isFinite(created) && created > 0 ? created : 0
    if (createdValue > any) any = createdValue
    if (message.type !== "assistant") continue
    const completed = message.time?.completed
    const end =
      typeof completed === "number" && Number.isFinite(completed) && completed > 0
        ? completed
        : createdValue
    if (end > assistant) assistant = end
  }
  return assistant > 0 ? assistant : any > 0 ? any : undefined
}

export function latestConversationMessage(
  messages: readonly SessionMessageInfo[],
): WorkbenchMessage | undefined {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]
    if (!message) continue
    const text = inferMessageText(message)
    if (!text) continue
    const role =
      message.type === "assistant"
        ? "assistant"
        : message.type === "user"
          ? "user"
          : message.type === "synthetic"
            ? "synthetic"
            : "system"
    return {
      id: message.id,
      role,
      text: text.length > 360 ? `${text.slice(0, 359)}…` : text,
      at: message.time?.created ?? 0,
    }
  }
  return undefined
}

function deriveWorkbenchRounds(
  messages: readonly SessionMessageInfo[],
  rootNode: WorkbenchNode | undefined,
  treeActive: boolean,
  latestBranchAt: number,
): WorkbenchRound[] {
  const entries: { readonly message: SessionMessageInfo; readonly created: number }[] = []
  for (const message of messages) {
    const created = message.time?.created
    if (typeof created !== "number" || !Number.isFinite(created) || created <= 0) continue
    entries.push({ message, created })
  }
  entries.sort((left, right) => left.created - right.created)

  type CurrentRound = {
    readonly id: string
    readonly startAt: number
    latestAt: number
    lastIdleAt?: number
    lastIdleOutcome?: WorkbenchRoundOutcome
  }
  const rounds: WorkbenchRound[] = []
  let current: CurrentRound | undefined
  const seal = (round: CurrentRound, completedAt: number, outcome: WorkbenchRoundOutcome | undefined): void => {
    rounds.push({
      id: round.id,
      status: "completed",
      startAt: round.startAt,
      completedAt,
      latestAt: round.latestAt,
      ...(outcome ? { outcome } : {}),
    })
  }

  for (const { message, created } of entries) {
    if (message.type === "user") {
      if (current) seal(current, Math.max(current.latestAt, current.lastIdleAt ?? 0), current.lastIdleOutcome)
      current = { id: message.id, startAt: created, latestAt: created }
      continue
    }
    if (message.type === "idle") {
      if (!current) continue
      current.lastIdleAt = Math.max(current.latestAt, current.lastIdleAt ?? 0, created)
      current.lastIdleOutcome = normalizeOutcome(message.outcome)
      continue
    }
    if (!current) continue
    if (message.type === "assistant") {
      const completed = message.time?.completed
      const end = typeof completed === "number" && Number.isFinite(completed) && completed > 0 ? completed : created
      if (end > current.latestAt) current.latestAt = end
    } else if (created > current.latestAt) {
      current.latestAt = created
    }
  }

  if (current) {
    if (treeActive || rootNode?.status === "running") {
      rounds.push({
        id: current.id,
        status: "active",
        startAt: current.startAt,
        latestAt: Math.max(
          current.latestAt,
          current.lastIdleAt ?? 0,
          rootNode?.lastMessageAt ?? 0,
          rootNode?.updated ?? 0,
          latestBranchAt,
          current.startAt,
        ),
      })
    } else if (current.lastIdleAt !== undefined) {
      seal(
        current,
        Math.max(current.latestAt, current.lastIdleAt, latestBranchAt, current.startAt),
        current.lastIdleOutcome ?? rootNode?.outcome,
      )
    } else {
      seal(
        current,
        Math.max(
          current.latestAt,
          rootNode?.lastMessageAt ?? 0,
          rootNode?.endedAt ?? 0,
          rootNode?.updated ?? 0,
          current.startAt,
        ),
        rootNode?.outcome,
      )
    }
  }
  return rounds
}

export function buildWorkbenchModel(input: BuildWorkbenchInput): WorkbenchModel {
  const { snapshot } = input
  const rootID = snapshot.rootSessionID
  const sessionMap = new Map<string, SessionInfo>()
  for (const info of input.sessions) {
    if (info?.id) sessionMap.set(info.id, info)
  }
  const messagesBySession = new Map<string, readonly SessionMessageInfo[]>()
  const messagesOf = (sessionID: string): readonly SessionMessageInfo[] => {
    const cached = messagesBySession.get(sessionID)
    if (cached !== undefined) return cached
    const messages = input.messagesOf(sessionID)
    messagesBySession.set(sessionID, messages)
    return messages
  }

  const membersByID = new Map<string, ShadowCloneMember>()
  for (const member of snapshot.members) {
    if (member.sessionID) membersByID.set(member.sessionID, member)
  }
  if (!membersByID.has(rootID)) {
    membersByID.set(rootID, {
      sessionID: rootID,
      name: "lead",
      kind: "lead",
      status: "idle",
      currentTaskIDs: [],
    })
  }

  const forkIDs = new Set<string>()
  for (const member of membersByID.values()) {
    if (member.kind === "fork") forkIDs.add(member.sessionID)
  }
  const teamRoots = new Set<string>([rootID, ...forkIDs])

  // Merge ordinary subagents from live session data when the snapshot could not list them. Their official
  // parentID chain must reach the root or a shadow clone fork; everything else stays out.
  const reachesShadowClone = (sessionID: string): boolean => {
    let current = sessionID
    const seen = new Set<string>()
    for (let hop = 0; hop < 64; hop++) {
      if (teamRoots.has(current)) return true
      if (seen.has(current)) return false
      seen.add(current)
      const parent = sessionMap.get(current)?.parentID
      if (!parent || parent === current) return false
      current = parent
    }
    return false
  }
  const currentTaskIDsByOwner = new Map<string, string[]>()
  for (const task of snapshot.tasks) {
    if (task.status === "deleted" || task.status === "completed" || !task.ownerSessionID) continue
    const list = currentTaskIDsByOwner.get(task.ownerSessionID)
    if (list) list.push(task.id)
    else currentTaskIDsByOwner.set(task.ownerSessionID, [task.id])
  }
  for (const info of input.sessions) {
    if (!info?.id || membersByID.has(info.id)) continue
    if (!reachesShadowClone(info.id)) continue
    const name = info.title?.trim() || info.agent?.trim() || info.id
    const forkSource = info.fork?.sessionID?.trim()
    const forkOf = forkSource && teamRoots.has(forkSource) ? forkSource : undefined
    membersByID.set(info.id, {
      sessionID: info.id,
      name,
      kind: forkOf ? "fork" : "subagent",
      ...(forkOf
        ? {
            ...(info.parentID ? { parentSessionID: info.parentID } : {}),
            forkOfSessionID: forkOf,
          }
        : info.parentID
          ? { parentSessionID: info.parentID }
          : {}),
      status: "idle",
      currentTaskIDs: currentTaskIDsByOwner.get(info.id) ?? [],
    })
  }

  const rootInfo = sessionMap.get(rootID)
  const childIDsByParent = new Map<string, string[]>()
  const nodes = new Map<string, WorkbenchNode>()
  const nodeOrder: string[] = []

  for (const member of membersByID.values()) {
    const info = sessionMap.get(member.sessionID)
    const modelRef = member.model ?? info?.model ?? undefined
    const providerID = modelRef?.providerID?.trim() || undefined
    const modelID = modelRef?.id?.trim() || undefined
    const model =
      providerID && modelID ? { providerID, modelID } : undefined
    const price = model ? input.priceOf?.(model) : undefined
    const resolved = resolveCost({
      officialCost: info?.cost ?? member.cost ?? 0,
      tokens: info?.tokens,
      price,
    })
    const parentID = memberParent(member, info, rootID)
    const status = statusOfMember(member, info, input.statusOf(member.sessionID))
    const created = info?.time?.created ?? member.createdAt ?? 0
    const updated = info?.time?.updated ?? member.updatedAt ?? created
    const startedAt = info?.time?.busy ?? (created || undefined)
    const ended =
      status === "running" ? undefined : Math.max(info?.time?.idle ?? updated, startedAt ?? 0) || undefined
    const lastMessageAt = lastMessageEndedAt(messagesOf(member.sessionID))
    const node: WorkbenchNode = {
      id: member.sessionID,
      parentID: parentID && membersByID.has(parentID) && parentID !== member.sessionID ? parentID : undefined,
      kind: member.kind,
      name: member.name,
      title: member.title?.trim() || info?.title?.trim() || member.name || input.untitledLabel,
      agent: member.agent?.trim() || info?.agent?.trim() || undefined,
      providerID,
      model: modelID,
      variant: normalizeVariant(member.model?.variant ?? info?.model?.variant),
      status,
      outcome: member.outcome ?? normalizeOutcome(info?.outcome),
      archived: info?.time?.archived !== undefined,
      workspace: workspaceOf(rootInfo, info),
      created,
      updated,
      startedAt,
      endedAt: ended !== undefined && startedAt !== undefined && ended > startedAt ? ended : undefined,
      lastMessageAt,
      cost: resolved.amount,
      billing: resolved.kind,
      totalTokens: sumTokens(info?.tokens) || member.tokens || 0,
      currentTaskIDs: member.currentTaskIDs,
      children: [],
      descendantCount: 0,
      depth: 0,
      isCurrent: member.sessionID === input.currentSessionID,
      ...(member.forkOfSessionID ? { forkOfSessionID: member.forkOfSessionID } : {}),
      ...(member.boundaryMessageID ? { boundaryMessageID: member.boundaryMessageID } : {}),
      ...(member.executionGeneration !== undefined ? { executionGeneration: member.executionGeneration } : {}),
    }
    nodes.set(node.id, node)
    nodeOrder.push(node.id)
  }

  // Attach nodes to their effective parents; cycles and orphan parents fall back to the root so every member is
  // still reachable without hiding it or inventing another member.
  for (const id of nodeOrder) {
    const node = nodes.get(id)!
    const parentID = id === rootID ? undefined : node.parentID
    if (node.parentID && node.parentID !== id && nodes.has(node.parentID)) {
      childIDsByParent.set(node.parentID, [...(childIDsByParent.get(node.parentID) ?? []), id])
    } else if (id !== rootID) {
      childIDsByParent.set(rootID, [...(childIDsByParent.get(rootID) ?? []), id])
      nodes.set(id, { ...node, parentID: rootID })
    }
    void parentID
  }

  const computeDepthAndCounts = (id: string, depth: number, trail: Set<string>): { count: number } => {
    const node = nodes.get(id)
    if (!node) return { count: 0 }
    if (trail.has(id)) {
      childIDsByParent.set(id, [])
      nodes.set(id, { ...node, children: [], descendantCount: 0, depth })
      return { count: 0 }
    }
    const nextTrail = new Set(trail)
    nextTrail.add(id)
    const children = [...(childIDsByParent.get(id) ?? [])].sort((a, b) => {
      const left = nodes.get(a)
      const right = nodes.get(b)
      if (!left || !right) return a.localeCompare(b)
      const runRank = Number(right.status === "running") - Number(left.status === "running")
      if (runRank !== 0) return runRank
      return left.created - right.created || a.localeCompare(b)
    })
    let count = 0
    for (const child of children) count += 1 + computeDepthAndCounts(child, depth + 1, nextTrail).count
    nodes.set(id, { ...node, children, descendantCount: count, depth })
    return { count }
  }
  computeDepthAndCounts(rootID, 0, new Set())

  const rootNode = nodes.get(rootID)
  let treeActive = false
  let latestBranchAt = 0
  for (const node of nodes.values()) {
    if (node.id === rootID) continue
    if (node.status === "running") treeActive = true
    latestBranchAt = Math.max(latestBranchAt, node.created, node.updated, node.lastMessageAt ?? 0, node.endedAt ?? 0)
  }
  const rounds = deriveWorkbenchRounds(messagesOf(rootID), rootNode, treeActive, latestBranchAt)

  const lanes = rootNode?.children ?? []

  const memberName = (id: string | undefined): string | undefined => (id ? nodes.get(id)?.name : undefined)

  // Tasks → board columns. Deleted tasks are hidden; blocked is derived from pending + ready.
  const rawTasks = snapshot.tasks.filter((task) => task.status !== "deleted")
  const taskByID = new Map<string, WorkbenchTask>()
  for (const task of rawTasks) {
    const column: BoardColumn =
      task.status === "completed"
        ? "done"
        : task.status === "in_progress"
          ? "progress"
          : task.ready
            ? "pending"
            : "blocked"
    const blockers = task.blockedBy.map((id) => {
      const blocker = rawTasks.find((candidate) => candidate.id === id)
      return {
        id,
        subject: blocker?.subject ?? id,
        status: (blocker?.status ?? "pending") as ShadowCloneTaskStatus,
      }
    })
    const downstreamIDs = rawTasks
      .filter((candidate) => candidate.blockedBy.includes(task.id))
      .map((candidate) => candidate.id)
    const projected: WorkbenchTask = {
      ...task,
      column,
      blockedBySubjects: blockers,
      downstreamIDs,
      ownerKind: task.ownerSessionID ? nodes.get(task.ownerSessionID)?.kind : undefined,
    }
    taskByID.set(task.id, projected)
  }
  const taskOrder = [...taskByID.keys()].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
  const columns: Record<BoardColumn, string[]> = { pending: [], blocked: [], progress: [], done: [] }
  for (const id of taskOrder) columns[taskByID.get(id)!.column].push(id)

  let totalTokens = 0
  let actualCost = 0
  let referenceCost = 0
  let hasPlan = false
  let running = 0
  for (const node of nodes.values()) {
    totalTokens += node.totalTokens
    if (node.billing === "actual") actualCost += node.cost
    else if (node.billing === "reference") referenceCost += node.cost
    else if (node.billing === "plan") hasPlan = true
    if (node.status === "running") running += 1
  }
  const totalTasks = taskByID.size
  const completed = columns.done.length
  const stats: WorkbenchStats = {
    tasks: totalTasks,
    completed,
    inProgress: columns.progress.length,
    pending: columns.pending.length,
    blocked: columns.blocked.length,
    percent: totalTasks > 0 ? Math.round((completed / totalTasks) * 100) : 0,
    members: nodes.size,
    running,
    totalTokens,
    actualCost,
    referenceCost,
    hasPlan,
  }

  const activity = [...snapshot.activity].map((item) => ({
    ...item,
    actorName: item.actorName ?? memberName(item.actorSessionID),
    targetName: item.targetName ?? memberName(item.targetSessionID),
  }))

  return {
    rootID,
    currentID: input.currentSessionID,
    root: nodes.get(rootID),
    nodes,
    nodeOrder,
    lanes,
    tasks: taskByID,
    taskOrder,
    columns,
    stats,
    activity,
    rounds,
    changedAt: snapshot.changedAt,
  }
}

function normalizeOutcome(value: unknown): ShadowCloneMember["outcome"] {
  return value === "succeeded" || value === "failed" || value === "interrupted" ? value : undefined
}

export function formatTokenCount(total: number): string {
  if (!Number.isFinite(total) || total <= 0) return "—"
  if (total < 1_000) return `${Math.round(total)}`
  if (total < 1_000_000) return `${(total / 1_000).toFixed(1)}k`
  return `${(total / 1_000_000).toFixed(2)}M`
}

export function formatCost(cost: number): string {
  if (!Number.isFinite(cost) || cost <= 0) return "—"
  return `$${cost.toFixed(cost < 0.01 ? 4 : 2)}`
}

export function formatClock(timestamp: number, locale?: string): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return "—"
  const date = new Date(timestamp)
  try {
    return new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", hour12: false }).format(date)
  } catch {
    return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`
  }
}

export function lineage(model: WorkbenchModel, id: string): WorkbenchNode[] {
  const result: WorkbenchNode[] = []
  const seen = new Set<string>()
  let current = model.nodes.get(id)
  while (current && !seen.has(current.id)) {
    result.unshift(current)
    seen.add(current.id)
    current = current.parentID ? model.nodes.get(current.parentID) : undefined
  }
  return result
}

/** The visible descendants of a branch member, flattened with depth for the nested conversation rows. */
export function flattenBranch(
  model: WorkbenchModel,
  branchID: string,
  options: {
    readonly isExpanded: (node: WorkbenchNode) => boolean
    readonly filter: "all" | "running" | "open"
    readonly query: string
  },
): { readonly id: string; readonly depth: number }[] {
  const query = options.query.trim().toLowerCase()
  const filtering = options.filter !== "all" || query.length > 0
  const matches = (node: WorkbenchNode): boolean => {
    if (options.filter === "running" && node.status !== "running") return false
    if (
      options.filter === "open" &&
      (node.status === "succeeded" || node.status === "failed" || node.status === "interrupted")
    ) {
      return false
    }
    if (!query) return true
    return (
      node.name.toLowerCase().includes(query) ||
      node.title.toLowerCase().includes(query) ||
      (node.agent?.toLowerCase().includes(query) ?? false) ||
      node.id.toLowerCase().includes(query) ||
      node.currentTaskIDs.some((taskID) => taskID.toLowerCase().includes(query))
    )
  }
  const result: { id: string; depth: number }[] = []
  const visit = (id: string, depth: number): void => {
    const node = model.nodes.get(id)
    if (!node) return
    const visible = matches(node)
    if (visible) result.push({ id, depth })
    if (!filtering && !options.isExpanded(node)) return
    for (const child of node.children) visit(child, depth + 1)
  }
  // The branch header is rendered separately; start with its children at depth 1.
  const branch = model.nodes.get(branchID)
  if (branch) {
    for (const child of branch.children) visit(child, 1)
  }
  return result
}

export function branchStats(
  model: WorkbenchModel,
  branchID: string,
): { readonly total: number; readonly running: number; readonly tokens: number } {
  const root = model.nodes.get(branchID)
  if (!root) return { total: 0, running: 0, tokens: 0 }
  let total = 0
  let running = 0
  let tokens = 0
  const visit = (id: string): void => {
    const node = model.nodes.get(id)
    if (!node) return
    total += 1
    if (node.status === "running") running += 1
    tokens += node.totalTokens
    for (const child of node.children) visit(child)
  }
  visit(branchID)
  return { total, running, tokens }
}
