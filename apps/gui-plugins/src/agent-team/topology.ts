import type { SessionInfo, SessionMessageInfo, TokenUsageInfo } from "@opencode/client/promise"
import { resolveCost, type ModelPrice, type ModelPriceRef, type ResolvedCost } from "@opencode/plugin/gui"

export type NodeStatus = "running" | "succeeded" | "failed" | "interrupted" | "idle"
export type LayoutDirection = "lr" | "tb"
export type ViewportAlign = "top-left" | "center"
export type FilterMode = "all" | "running"
export type TokenShareMode = "global" | "nested"

export type TokenShare = {
  readonly numerator: number
  readonly denominator: number
  readonly percent: number
}

/**
 * How a session's cost should be displayed under the unified pricing rules:
 * - `actual`: official OpenCode recorded a positive USD cost (`cost > 0`).
 * - `reference`: official cost is zero, tokens were consumed, and the model has a configured reference price.
 * - `plan`: official cost is zero, tokens were consumed, and no active reference price is configured.
 * - `none`: zero official cost and no tokens used yet (nothing to show).
 */
export type BillingKind = ResolvedCost["kind"]

export type CommKind = "delegate" | "followup" | "report" | "handoff"

/**
 * Where a session runs, against the root's directory.
 * - `main`: the same directory as the root session.
 * - `subfolder`: a directory inside the root's, so the same working tree and not isolated.
 * - `worktree`: another directory of the same project.
 * - `other`: a directory of another project, or one the server gives no project for.
 */
export type WorkspaceKind = "main" | "subfolder" | "worktree" | "other"

export type WorkspaceInfo = {
  readonly kind: WorkspaceKind
  /** The directory the session runs in now; undefined until the server reports it. */
  readonly directory: string | undefined
  /** What a chip calls it: the last path segment, or the path from the root's directory for a subfolder. */
  readonly label: string
  /** This workspace's hue, in order of first appearance. -1 inside the root's working tree, which has no hue. */
  readonly tone: number
}

/** One directory outside the root's working tree, as the legend lists it. */
export type WorkspaceEntry = {
  readonly directory: string
  readonly label: string
  readonly kind: "worktree" | "other"
  readonly tone: number
  /** Sessions on screen that run in it. */
  readonly count: number
}

/** How many hues `styles.css` defines (`.at-hue-0` …); a tone past this count reuses the first hues. */
export const WORKSPACE_HUES = 5

export type CommEvent = {
  readonly id: string
  readonly kind: CommKind
  readonly fromID: string
  readonly toID: string
  readonly time: number
  readonly agent?: string
  readonly description?: string
  readonly body?: string
  readonly state?: string
  readonly durationMs?: number
}

export type TopologyNode = {
  readonly id: string
  readonly parentID: string | undefined
  readonly depth: number
  readonly isRoot: boolean
  readonly isCurrent: boolean
  readonly title: string
  readonly agent: string | undefined
  readonly providerID: string | undefined
  readonly model: string | undefined
  /** The session's reasoning effort: the model variant official OpenCode stores on the session (`low`, `high`, …). */
  readonly variant: string | undefined
  /** Where the session runs, against the root's directory. */
  readonly workspace: WorkspaceInfo
  readonly status: NodeStatus
  readonly created: number
  readonly updated: number
  readonly durationMs: number | undefined
  readonly cost: number
  readonly billing: BillingKind
  readonly tokens: TokenUsageInfo | undefined
  readonly totalTokens: number
  /** This node's own tokens plus every descendant's in the full tree. */
  readonly subtreeTokens: number
  readonly children: readonly string[]
  readonly descendantCount: number
  readonly delegateCount: number
  readonly reportCount: number
  readonly handoffs: readonly CommEvent[]
}

export type TopologyEdge = {
  readonly id: string
  readonly parentID: string
  readonly childID: string
  readonly delegateCount: number
  readonly reportCount: number
  readonly active: boolean
  readonly failed: boolean
  /** The child runs outside its parent's working tree, so this delegation crossed into another workspace. */
  readonly changesWorkspace: boolean
  readonly events: readonly CommEvent[]
}

export type TopologyGraph = {
  readonly rootID: string
  readonly currentID: string
  /** The root session's directory, which every other workspace is named against. */
  readonly mainDirectory: string | undefined
  readonly nodes: ReadonlyMap<string, TopologyNode>
  readonly orderedNodeIDs: readonly string[]
  readonly edges: readonly TopologyEdge[]
  readonly edgeByChild: ReadonlyMap<string, TopologyEdge>
  /** Every directory outside the root's on screen, in order of first appearance. */
  readonly workspaces: readonly WorkspaceEntry[]
  readonly stats: {
    readonly total: number
    readonly running: number
    readonly succeeded: number
    readonly failed: number
    readonly maxDepth: number
    /** Sum of official actual USD costs across nodes billed as `actual`. */
    readonly actualCost: number
    /** Sum of configured reference USD costs across nodes billed as `reference`. Never overlaps `actualCost`. */
    readonly referenceCost: number
    readonly totalTokens: number
  }
}

export type PositionedNode = {
  readonly node: TopologyNode
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export type PositionedEdge = {
  readonly edge: TopologyEdge
  readonly path: string
  readonly labelX: number
  readonly labelY: number
  readonly targetX: number
  readonly targetY: number
}

export type TopologyLayout = {
  readonly direction: LayoutDirection
  readonly width: number
  readonly height: number
  readonly nodes: readonly PositionedNode[]
  readonly nodeById: ReadonlyMap<string, PositionedNode>
  readonly edges: readonly PositionedEdge[]
}

export const NODE_WIDTH = 292
export const NODE_HEIGHT = 164

const SUBCALL_WINDOW_MS = 2_500
const CANVAS_PAD = 48
const LR_GAP_X = 88
const LR_GAP_Y = 22
const TB_GAP_X = 28
const TB_GAP_Y = 82

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined
}

/** One directory as one string, however its separators, drive-letter case or trailing slash are written. */
export function normalizeDirectory(directory: string): string {
  return directory.trim().replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase()
}

/** The last path segment of a directory: what a chip calls that workspace. */
export function directoryLabel(directory: string): string {
  return directory.replaceAll("\\", "/").split("/").filter((part) => part.length > 0).at(-1) ?? directory
}

/** A session's directory as the server reports it; undefined until the server reports one. */
function directoryOf(info: SessionInfo | undefined): string | undefined {
  return asString((info?.location as unknown as { directory?: unknown } | undefined)?.directory)
}

/** The workspaces on screen in order of first appearance, each with how many sessions run in it. */
export function workspaceLegend(nodes: Iterable<TopologyNode>): WorkspaceEntry[] {
  const entries = new Map<number, WorkspaceEntry>()
  for (const node of nodes) {
    const { workspace } = node
    if (workspace.tone < 0) continue
    const entry = entries.get(workspace.tone)
    if (entry) entries.set(workspace.tone, { ...entry, count: entry.count + 1 })
    else {
      entries.set(workspace.tone, {
        directory: workspace.directory ?? "",
        label: workspace.label,
        kind: workspace.kind === "worktree" ? "worktree" : "other",
        tone: workspace.tone,
        count: 1,
      })
    }
  }
  return [...entries.values()].sort((a, b) => a.tone - b.tone)
}

function toolContentText(content: unknown): string {
  if (!Array.isArray(content)) return ""
  const parts: string[] = []
  for (const item of content) {
    if (isRecord(item) && item.type === "text" && typeof item.text === "string") {
      parts.push(item.text)
    }
  }
  return parts.join("\n").trim()
}

function extractSessionIDFromText(text: string): string | undefined {
  const explicit = /\bsessionID:\s*(ses_[A-Za-z0-9_-]+)/.exec(text)
  if (explicit?.[1]) return explicit[1]
  const attr = /\bsessionID="([^"]+)"/.exec(text)
  if (attr?.[1]) return attr[1]
  return undefined
}

function extractBackgroundResult(text: string): {
  sessionID?: string
  state?: string
  description?: string
  body: string
} | null {
  const open = /<background-result\b([^>]*)>([\s\S]*?)<\/background-result>/.exec(text)
  if (!open) return null
  const attrs = open[1] ?? ""
  const kind = /\bkind="([^"]+)"/.exec(attrs)?.[1]
  if (kind && kind !== "subagent") return null
  return {
    sessionID: /\bsessionID="([^"]+)"/.exec(attrs)?.[1],
    state: /\bstate="([^"]+)"/.exec(attrs)?.[1],
    description: /\bdescription="([^"]+)"/.exec(attrs)?.[1],
    body: (open[2] ?? "").trim(),
  }
}

/**
 * Walk upward via `parentID` from `sessionID` to locate the root session of this task.
 * Protected against cycles and missing intermediate entries.
 */
export function findRootSessionID(
  sessionID: string,
  sessions: ReadonlyMap<string, SessionInfo>,
): string {
  let current = sessionID
  const visited = new Set<string>([current])
  while (true) {
    const info = sessions.get(current)
    const parent = info?.parentID
    if (!parent || visited.has(parent)) return current
    if (!sessions.has(parent)) return parent
    visited.add(parent)
    current = parent
  }
}

/**
 * Discover any child session IDs mentioned in a session's native `subagent` tool calls or reports,
 * so the syncer can pull them even if a child list page missed them.
 */
export function discoverMentionedChildIDs(messages: readonly SessionMessageInfo[]): string[] {
  const ids = new Set<string>()
  for (const message of messages) {
    if (message.type === "assistant") {
      for (const part of message.content) {
        if (part.type !== "tool" || part.name !== "subagent") continue
        const state = part.state
        if ("metadata" in state && isRecord(state.metadata)) {
          const id = asString(state.metadata.sessionID)
          if (id) ids.add(id)
        }
        if ("input" in state && isRecord(state.input)) {
          const id = asString(state.input.sessionID)
          if (id) ids.add(id)
        }
        if ("content" in state && state.content) {
          const id = extractSessionIDFromText(toolContentText(state.content))
          if (id) ids.add(id)
        }
      }
    } else if (message.type === "synthetic") {
      const meta = isRecord(message.metadata) ? message.metadata : undefined
      if (asString(meta?.source) === "subagent") {
        const id = asString(meta?.childID) ?? asString(meta?.sessionID) ?? extractBackgroundResult(message.text)?.sessionID
        if (id) ids.add(id)
      }
    }
  }
  return [...ids]
}

type PendingSubagentCall = {
  readonly id: string
  readonly created: number
  readonly completed?: number
  readonly durationMs?: number
  readonly status: string
  readonly agent?: string
  readonly description?: string
  readonly prompt?: string
  readonly explicitTarget?: string
  readonly isFollowup: boolean
}

export type ParentCommResult = {
  readonly eventsByChild: Map<string, CommEvent[]>
  readonly agentHintByChild: Map<string, string>
  readonly descriptionHintByChild: Map<string, string>
  readonly handoffs: CommEvent[]
}

/**
 * Extract official OpenCode native system communications from a parent session's messages:
 * - `subagent` tool calls (initial delegation + follow-up with `sessionID`)
 * - `<background-result kind="subagent">` synthetic reports
 * - `handoff_to` native system handoff calls
 */
export function extractParentCommunications(
  parentID: string,
  messages: readonly SessionMessageInfo[],
  directChildren: readonly SessionInfo[],
): ParentCommResult {
  const eventsByChild = new Map<string, CommEvent[]>()
  const agentHintByChild = new Map<string, string>()
  const descriptionHintByChild = new Map<string, string>()
  const handoffs: CommEvent[] = []

  const pushChildEvent = (childID: string, event: CommEvent) => {
    const list = eventsByChild.get(childID)
    if (list) list.push(event)
    else eventsByChild.set(childID, [event])
  }

  const pendingCalls: PendingSubagentCall[] = []

  for (const message of messages) {
    if (message.type === "assistant") {
      for (const part of message.content) {
        if (part.type !== "tool") continue

        if (part.name === "subagent") {
          const state = part.state
          const input = "input" in state && isRecord(state.input) ? state.input : undefined
          const metadata = "metadata" in state && isRecord(state.metadata) ? state.metadata : undefined
          const inputSessionID = asString(input?.sessionID)
          const metadataSessionID = asString(metadata?.sessionID)
          const contentSessionID =
            "content" in state && state.content ? extractSessionIDFromText(toolContentText(state.content)) : undefined

          const explicitTarget = metadataSessionID ?? inputSessionID ?? contentSessionID
          const durationMs =
            part.time.ran !== undefined && part.time.completed !== undefined
              ? Math.max(0, part.time.completed - part.time.ran)
              : undefined

          pendingCalls.push({
            id: `call:${message.id}:${part.id}`,
            created: part.time.created,
            completed: part.time.completed,
            durationMs,
            status: state.status,
            agent: asString(input?.agent),
            description: asString(input?.description),
            prompt: asString(input?.prompt),
            explicitTarget,
            isFollowup: Boolean(inputSessionID),
          })
        } else if (part.name === "handoff_to") {
          const state = part.state
          const input = "input" in state && isRecord(state.input) ? state.input : undefined
          const targetAgent = asString(input?.agent) ?? asString(input?.target)
          const body = asString(input?.prompt) ?? asString(input?.summary) ?? asString(input?.message)
          handoffs.push({
            id: `handoff:${message.id}:${part.id}`,
            kind: "handoff",
            fromID: parentID,
            toID: targetAgent ?? "handoff",
            time: part.time.created,
            agent: targetAgent,
            description: asString(input?.description) ?? targetAgent,
            body,
            state: state.status,
          })
        }
      }
    } else if (message.type === "synthetic") {
      const meta = isRecord(message.metadata) ? message.metadata : undefined
      const source = asString(meta?.source)
      const parsed = extractBackgroundResult(message.text)
      if (source === "subagent" || parsed !== null) {
        const childID = asString(meta?.childID) ?? asString(meta?.sessionID) ?? parsed?.sessionID
        if (!childID) continue
        const agent = asString(meta?.agent)
        const description = asString(message.description) ?? parsed?.description
        const state = asString(meta?.state) ?? parsed?.state ?? "completed"
        if (agent && !agentHintByChild.has(childID)) agentHintByChild.set(childID, agent)
        if (description && !descriptionHintByChild.has(childID)) descriptionHintByChild.set(childID, description)

        pushChildEvent(childID, {
          id: `report:${message.id}`,
          kind: "report",
          fromID: childID,
          toID: parentID,
          time: message.time.created,
          agent,
          description,
          body: parsed?.body || message.text.trim(),
          state,
        })
      }
    }
  }

  // Pair `subagent` calls with target child sessions: explicit ID first, timestamp proximity fallback.
  const matchedChildren = new Set<string>()
  const unmatchedCalls: PendingSubagentCall[] = []

  for (const call of pendingCalls) {
    if (call.explicitTarget) {
      matchedChildren.add(call.explicitTarget)
      if (call.agent && !agentHintByChild.has(call.explicitTarget)) agentHintByChild.set(call.explicitTarget, call.agent)
      if (call.description && !descriptionHintByChild.has(call.explicitTarget)) {
        descriptionHintByChild.set(call.explicitTarget, call.description)
      }
      pushChildEvent(call.explicitTarget, {
        id: call.id,
        kind: call.isFollowup ? "followup" : "delegate",
        fromID: parentID,
        toID: call.explicitTarget,
        time: call.created,
        agent: call.agent,
        description: call.description,
        body: call.prompt,
        state: call.status,
        durationMs: call.durationMs,
      })
    } else {
      unmatchedCalls.push(call)
    }
  }

  // Fallback matching by creation timestamp when older tool payloads lack explicit sessionID.
  const remainingCalls = new Set(unmatchedCalls)
  for (const child of directChildren) {
    if (!child.id || matchedChildren.has(child.id)) continue
    let best: PendingSubagentCall | undefined
    let bestGap = Number.POSITIVE_INFINITY
    for (const candidate of remainingCalls) {
      const anchor = candidate.completed ?? candidate.created
      const gap = child.time.created - anchor
      if (gap < -150 || gap > SUBCALL_WINDOW_MS) continue
      if (Math.abs(gap) < bestGap) {
        best = candidate
        bestGap = Math.abs(gap)
      }
    }
    if (!best) continue
    remainingCalls.delete(best)
    if (best.agent && !agentHintByChild.has(child.id)) agentHintByChild.set(child.id, best.agent)
    if (best.description && !descriptionHintByChild.has(child.id)) {
      descriptionHintByChild.set(child.id, best.description)
    }
    pushChildEvent(child.id, {
      id: best.id,
      kind: best.isFollowup ? "followup" : "delegate",
      fromID: parentID,
      toID: child.id,
      time: best.created,
      agent: best.agent,
      description: best.description,
      body: best.prompt,
      state: best.status,
      durationMs: best.durationMs,
    })
  }

  for (const list of eventsByChild.values()) {
    list.sort((a, b) => a.time - b.time)
  }

  return { eventsByChild, agentHintByChild, descriptionHintByChild, handoffs }
}

function inferAgentFromMessages(messages: readonly SessionMessageInfo[]): string | undefined {
  for (const message of messages) {
    if (message.type === "assistant" && message.agent) return message.agent
  }
  return undefined
}

function inferModelFromMessages(
  messages: readonly SessionMessageInfo[],
): { readonly providerID: string; readonly id: string; readonly variant?: string } | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]
    if (message?.type === "assistant" && message.model) return message.model
  }
  return undefined
}

function resolveStatus(info: SessionInfo | undefined, liveStatus: "idle" | "running"): NodeStatus {
  if (liveStatus === "running") return "running"
  if (info?.outcome === "failed") return "failed"
  if (info?.outcome === "interrupted") return "interrupted"
  if (info?.outcome === "succeeded") return "succeeded"
  return "idle"
}

function resolveDuration(info: SessionInfo | undefined, status: NodeStatus): number | undefined {
  if (!info) return undefined
  if (status === "running") {
    const start = info.time.busy ?? info.time.created
    return Math.max(0, Date.now() - start)
  }
  const end = info.time.idle ?? info.time.updated
  if (end > info.time.created) return end - info.time.created
  return undefined
}

/** Derive whether a session shows an actual USD cost, a reference USD cost, a subscription plan label, or nothing. */
export function resolveBilling(
  cost: number,
  tokens: TokenUsageInfo | undefined,
  price?: ModelPrice,
): ResolvedCost {
  return resolveCost({ officialCost: cost, tokens, price })
}

/**
 * Compute each node's token share over the full tree, or omit nodes with nothing to show
 * (root in `"nested"` mode, unloaded root/parent placeholder, zero or missing denominator, or zero numerator).
 */
export function tokenShares(graph: TopologyGraph, mode: TokenShareMode): ReadonlyMap<string, TokenShare> {
  const result = new Map<string, TokenShare>()
  if (mode === "global") {
    const root = graph.nodes.get(graph.rootID)
    if (!root || root.tokens === undefined) return result
    const denominator = graph.stats.totalTokens
    if (!Number.isFinite(denominator) || denominator <= 0) return result
    for (const node of graph.nodes.values()) {
      const numerator = node.totalTokens
      if (!Number.isFinite(numerator) || numerator <= 0) continue
      result.set(node.id, {
        numerator,
        denominator,
        percent: Math.round((numerator / denominator) * 100),
      })
    }
    return result
  }

  for (const node of graph.nodes.values()) {
    if (node.isRoot || !node.parentID) continue
    const parent = graph.nodes.get(node.parentID)
    if (!parent || parent.tokens === undefined) continue
    const denominator = parent.subtreeTokens
    if (!Number.isFinite(denominator) || denominator <= 0) continue
    const numerator = node.subtreeTokens
    if (!Number.isFinite(numerator) || numerator <= 0) continue
    result.set(node.id, {
      numerator,
      denominator,
      percent: Math.round((numerator / denominator) * 100),
    })
  }
  return result
}

/**
 * The reasoning effort a session is set to. Official OpenCode stores it as the model's variant; an unset variant
 * and the placeholder `default` both mean the model's own default, which has nothing to show.
 */
export function reasoningVariant(variant: string | undefined): string | undefined {
  const value = variant?.trim()
  if (!value || value === "default") return undefined
  return value
}

export type BuildTopologyInput = {
  readonly currentSessionID: string
  readonly sessions: readonly SessionInfo[]
  readonly statusOf: (sessionID: string) => "idle" | "running"
  readonly messagesOf: (sessionID: string) => readonly SessionMessageInfo[]
  /** Resolves a project ID to its canonical repository directory so re-hashed project IDs of the same repo still match. */
  readonly projectCanonicalOf?: (projectID: string) => string | undefined
  /** Active user-configured reference unit prices for a model; omitted or undefined means no reference price applies. */
  readonly priceOf?: (model: ModelPriceRef) => ModelPrice | undefined
  readonly untitledLabel: string
}

/**
 * Build the complete Root -> Child -> Grandchild (...) session topology graph.
 */
export function buildTopology(input: BuildTopologyInput): TopologyGraph {
  const sessionMap = new Map<string, SessionInfo>()
  for (const item of input.sessions) {
    if (!item?.id) continue
    sessionMap.set(item.id, item)
  }

  const rootID = findRootSessionID(input.currentSessionID, sessionMap)

  // Group direct children by parentID, sorted chronologically by creation time.
  const childrenByParent = new Map<string, SessionInfo[]>()
  for (const item of sessionMap.values()) {
    if (!item.parentID || item.parentID === item.id) continue
    const list = childrenByParent.get(item.parentID)
    if (list) list.push(item)
    else childrenByParent.set(item.parentID, [item])
  }
  for (const list of childrenByParent.values()) {
    list.sort((a, b) => a.time.created - b.time.created || a.id.localeCompare(b.id))
  }

  // BFS from root to collect all reachable descendants without cycles.
  const orderedNodeIDs: string[] = []
  const depthById = new Map<string, number>()
  const visited = new Set<string>()
  const queue: Array<{ id: string; depth: number }> = [{ id: rootID, depth: 0 }]

  while (queue.length > 0) {
    const next = queue.shift()!
    if (visited.has(next.id)) continue
    visited.add(next.id)
    orderedNodeIDs.push(next.id)
    depthById.set(next.id, next.depth)

    const kids = childrenByParent.get(next.id) ?? []
    for (const child of kids) {
      if (!visited.has(child.id)) {
        queue.push({ id: child.id, depth: next.depth + 1 })
      }
    }
  }

  // Extract native parent->child and child->parent communications for every node in the tree.
  const commByParent = new Map<string, ParentCommResult>()
  for (const nodeID of orderedNodeIDs) {
    const kids = childrenByParent.get(nodeID) ?? []
    const msgs = input.messagesOf(nodeID)
    if (kids.length > 0 || msgs.length > 0) {
      commByParent.set(nodeID, extractParentCommunications(nodeID, msgs, kids))
    }
  }

  // Compute descendant counts and full-tree subtree token totals bottom-up.
  const ownTokensById = new Map<string, number>()
  for (const id of orderedNodeIDs) {
    ownTokensById.set(id, sumTokens(sessionMap.get(id)?.tokens))
  }
  const descendantCountById = new Map<string, number>()
  const subtreeTokensById = new Map<string, number>()
  for (let i = orderedNodeIDs.length - 1; i >= 0; i--) {
    const id = orderedNodeIDs[i]!
    const kids = (childrenByParent.get(id) ?? []).filter((child) => visited.has(child.id))
    let total = 0
    let subtree = ownTokensById.get(id) ?? 0
    for (const child of kids) {
      total += 1 + (descendantCountById.get(child.id) ?? 0)
      subtree += subtreeTokensById.get(child.id) ?? 0
    }
    descendantCountById.set(id, total)
    subtreeTokensById.set(id, subtree)
  }

  const nodes = new Map<string, TopologyNode>()
  const edges: TopologyEdge[] = []
  const edgeByChild = new Map<string, TopologyEdge>()

  let running = 0
  let succeeded = 0
  let failed = 0
  let maxDepth = 0
  let actualCost = 0
  let referenceCost = 0
  let totalTokens = 0

  // Where each session runs, against the root's directory. The root's own working tree needs no marker; every
  // other directory takes the next hue the first time it appears, so one hue always names one directory.
  const rootInfo = sessionMap.get(rootID)
  const mainDirectory = directoryOf(rootInfo)
  const mainKey = mainDirectory === undefined ? undefined : normalizeDirectory(mainDirectory)
  const mainProject = rootInfo?.projectID
  const mainCanonicalRaw =
    mainProject !== undefined && mainProject !== "global" ? input.projectCanonicalOf?.(mainProject) : undefined
  const mainCanonical = mainCanonicalRaw ? normalizeDirectory(mainCanonicalRaw) : undefined
  const toneByKey = new Map<string, number>()

  const isSameProject = (projectID: string | undefined): boolean => {
    if (mainProject === undefined || mainProject === "global" || projectID === undefined || projectID === "global") {
      return false
    }
    if (projectID === mainProject) return true
    if (!mainCanonical) return false
    const canonical = input.projectCanonicalOf?.(projectID)
    return canonical !== undefined && normalizeDirectory(canonical) === mainCanonical
  }

  const workspaceOf = (info: SessionInfo | undefined): WorkspaceInfo => {
    const directory = directoryOf(info)
    // Until the root's directory is known, nothing can be called separate from it.
    if (directory === undefined || mainKey === undefined || mainDirectory === undefined) {
      return { kind: "main", directory, label: "", tone: -1 }
    }
    const key = normalizeDirectory(directory)
    if (key === mainKey) return { kind: "main", directory, label: directoryLabel(directory), tone: -1 }
    if (key.startsWith(`${mainKey}/`)) {
      const relative = directory.slice(mainDirectory.length).replace(/^[\\/]+/, "")
      return { kind: "subfolder", directory, label: relative || directoryLabel(directory), tone: -1 }
    }
    const kind: WorkspaceKind = isSameProject(info?.projectID) ? "worktree" : "other"
    let tone = toneByKey.get(key)
    if (tone === undefined) {
      tone = toneByKey.size
      toneByKey.set(key, tone)
    }
    return { kind, directory, label: directoryLabel(directory), tone }
  }

  for (const id of orderedNodeIDs) {
    const info = sessionMap.get(id)
    const depth = depthById.get(id) ?? 0
    const parentID = id === rootID ? undefined : info?.parentID
    const parentComm = parentID ? commByParent.get(parentID) : undefined
    const ownComm = commByParent.get(id)
    const eventsWithParent = parentComm?.eventsByChild.get(id) ?? []

    const delegateCount = eventsWithParent.filter((e) => e.kind === "delegate" || e.kind === "followup").length
    const reportCount = eventsWithParent.filter((e) => e.kind === "report").length

    const status = resolveStatus(info, input.statusOf(id))
    const agent =
      asString(info?.agent) ?? parentComm?.agentHintByChild.get(id) ?? inferAgentFromMessages(input.messagesOf(id))
    const title =
      asString(info?.title) ?? parentComm?.descriptionHintByChild.get(id) ?? agent ?? input.untitledLabel

    const childIDs = (childrenByParent.get(id) ?? [])
      .filter((child) => visited.has(child.id))
      .map((child) => child.id)

    const nodeTokens = ownTokensById.get(id) ?? 0
    const modelRef = info?.model ?? inferModelFromMessages(input.messagesOf(id))
    const price = modelRef ? input.priceOf?.({ providerID: modelRef.providerID, modelID: modelRef.id }) : undefined
    const resolved = resolveBilling(info?.cost ?? 0, info?.tokens, price)

    const node: TopologyNode = {
      id,
      parentID,
      depth,
      isRoot: id === rootID,
      isCurrent: id === input.currentSessionID,
      title,
      agent,
      providerID: modelRef?.providerID,
      model: modelRef?.id,
      variant: reasoningVariant(modelRef?.variant),
      workspace: workspaceOf(info),
      status,
      created: info?.time.created ?? 0,
      updated: info?.time.updated ?? 0,
      durationMs: resolveDuration(info, status),
      cost: resolved.amount,
      billing: resolved.kind,
      tokens: info?.tokens,
      totalTokens: nodeTokens,
      subtreeTokens: subtreeTokensById.get(id) ?? nodeTokens,
      children: childIDs,
      descendantCount: descendantCountById.get(id) ?? 0,
      delegateCount,
      reportCount,
      handoffs: ownComm?.handoffs ?? [],
    }

    nodes.set(id, node)
    if (status === "running") running += 1
    else if (status === "succeeded") succeeded += 1
    else if (status === "failed") failed += 1
    if (depth > maxDepth) maxDepth = depth
    if (resolved.kind === "actual") actualCost += resolved.amount
    else if (resolved.kind === "reference") referenceCost += resolved.amount
    totalTokens += nodeTokens

    if (parentID && nodes.has(parentID)) {
      const parentDirectory = nodes.get(parentID)!.workspace.directory
      const leavesTree = node.workspace.kind === "worktree" || node.workspace.kind === "other"
      const edge: TopologyEdge = {
        id: `${parentID}->${id}`,
        parentID,
        childID: id,
        delegateCount: Math.max(delegateCount, 1),
        reportCount,
        active: status === "running",
        failed: status === "failed" || eventsWithParent.some((e) => e.state === "error"),
        changesWorkspace:
          leavesTree &&
          (parentDirectory === undefined ||
            normalizeDirectory(parentDirectory) !== normalizeDirectory(node.workspace.directory ?? "")),
        events: eventsWithParent,
      }
      edges.push(edge)
      edgeByChild.set(id, edge)
    }
  }

  return {
    rootID,
    currentID: input.currentSessionID,
    mainDirectory,
    nodes,
    orderedNodeIDs,
    edges,
    edgeByChild,
    workspaces: workspaceLegend(nodes.values()),
    stats: {
      total: orderedNodeIDs.length,
      running,
      succeeded,
      failed,
      maxDepth,
      actualCost,
      referenceCost,
      totalTokens,
    },
  }
}

/**
 * Filter a topology graph while keeping tree connectivity intact:
 * in `"running"` mode, retain every running node plus all of its ancestors up to the root.
 */
export function filterTopology(graph: TopologyGraph, filter: FilterMode): TopologyGraph {
  if (filter === "all") return graph

  const keep = new Set<string>()
  for (const node of graph.nodes.values()) {
    if (node.status !== "running") continue
    let cursor: TopologyNode | undefined = node
    while (cursor) {
      keep.add(cursor.id)
      cursor = cursor.parentID ? graph.nodes.get(cursor.parentID) : undefined
    }
  }

  if (keep.size === 0) {
    return {
      ...graph,
      nodes: new Map(),
      orderedNodeIDs: [],
      edges: [],
      edgeByChild: new Map(),
      workspaces: [],
    }
  }

  // Hues count only the workspaces still on screen, so the legend never lists one whose every session is hidden.
  const toneByKey = new Map<string, number>()
  const nodes = new Map<string, TopologyNode>()
  const orderedNodeIDs: string[] = []
  for (const id of graph.orderedNodeIDs) {
    if (!keep.has(id)) continue
    const orig = graph.nodes.get(id)!
    orderedNodeIDs.push(id)
    const { workspace } = orig
    if (workspace.tone < 0 || workspace.directory === undefined) {
      nodes.set(id, { ...orig, children: orig.children.filter((cid) => keep.has(cid)) })
      continue
    }
    const key = normalizeDirectory(workspace.directory)
    let tone = toneByKey.get(key)
    if (tone === undefined) {
      tone = toneByKey.size
      toneByKey.set(key, tone)
    }
    nodes.set(id, {
      ...orig,
      workspace: { ...workspace, tone },
      children: orig.children.filter((cid) => keep.has(cid)),
    })
  }

  const edges = graph.edges.filter((edge) => keep.has(edge.parentID) && keep.has(edge.childID))
  const edgeByChild = new Map<string, TopologyEdge>()
  for (const edge of edges) edgeByChild.set(edge.childID, edge)

  return {
    ...graph,
    nodes,
    orderedNodeIDs,
    edges,
    edgeByChild,
    workspaces: workspaceLegend(nodes.values()),
  }
}

/**
 * Compute clean hierarchical tree coordinates for either LR (left-to-right) or TB (top-to-bottom).
 */
export function layoutTopology(graph: TopologyGraph, direction: LayoutDirection): TopologyLayout {
  const root = graph.nodes.get(graph.rootID)
  if (!root) {
    return { direction, width: 0, height: 0, nodes: [], nodeById: new Map(), edges: [] }
  }

  const primarySpan = direction === "lr" ? NODE_WIDTH : NODE_HEIGHT
  const primaryGap = direction === "lr" ? LR_GAP_X : TB_GAP_Y
  const secondarySpan = direction === "lr" ? NODE_HEIGHT : NODE_WIDTH
  const secondaryGap = direction === "lr" ? LR_GAP_Y : TB_GAP_X

  // Measure the secondary-axis extent of each subtree.
  const subtreeExtent = new Map<string, number>()
  const measure = (id: string): number => {
    const node = graph.nodes.get(id)
    if (!node || node.children.length === 0) {
      subtreeExtent.set(id, secondarySpan)
      return secondarySpan
    }
    let total = 0
    for (let i = 0; i < node.children.length; i++) {
      if (i > 0) total += secondaryGap
      total += measure(node.children[i]!)
    }
    const extent = Math.max(secondarySpan, total)
    subtreeExtent.set(id, extent)
    return extent
  }
  measure(graph.rootID)

  // Assign coordinates top-down, centering each parent against its children's span.
  const placed: PositionedNode[] = []
  const nodeById = new Map<string, PositionedNode>()

  const place = (id: string, depth: number, secondaryStart: number) => {
    const node = graph.nodes.get(id)
    if (!node) return
    const extent = subtreeExtent.get(id) ?? secondarySpan
    const primaryPos = CANVAS_PAD + depth * (primarySpan + primaryGap)
    const secondaryCenter = secondaryStart + extent / 2
    const secondaryPos = secondaryCenter - secondarySpan / 2

    const item: PositionedNode =
      direction === "lr"
        ? { node, x: primaryPos, y: secondaryPos, width: NODE_WIDTH, height: NODE_HEIGHT }
        : { node, x: secondaryPos, y: primaryPos, width: NODE_WIDTH, height: NODE_HEIGHT }

    placed.push(item)
    nodeById.set(id, item)

    if (node.children.length === 0) return

    let childrenTotal = 0
    for (let i = 0; i < node.children.length; i++) {
      if (i > 0) childrenTotal += secondaryGap
      childrenTotal += subtreeExtent.get(node.children[i]!) ?? secondarySpan
    }
    let cursor = secondaryCenter - childrenTotal / 2
    for (const childID of node.children) {
      const childExtent = subtreeExtent.get(childID) ?? secondarySpan
      place(childID, depth + 1, cursor)
      cursor += childExtent + secondaryGap
    }
  }

  place(graph.rootID, 0, CANVAS_PAD)

  let maxX = 0
  let maxY = 0
  for (const item of placed) {
    if (item.x + item.width > maxX) maxX = item.x + item.width
    if (item.y + item.height > maxY) maxY = item.y + item.height
  }

  // Build smooth cubic Bezier curves between parent and child anchors.
  const edges: PositionedEdge[] = []
  for (const edge of graph.edges) {
    const from = nodeById.get(edge.parentID)
    const to = nodeById.get(edge.childID)
    if (!from || !to) continue

    if (direction === "lr") {
      const x1 = from.x + from.width
      const y1 = from.y + from.height / 2
      const x2 = to.x
      const y2 = to.y + to.height / 2
      const bend = Math.max(32, (x2 - x1) * 0.48)
      const path = `M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`
      edges.push({
        edge,
        path,
        labelX: (x1 + x2) / 2,
        labelY: (y1 + y2) / 2,
        targetX: x2,
        targetY: y2,
      })
    } else {
      const x1 = from.x + from.width / 2
      const y1 = from.y + from.height
      const x2 = to.x + to.width / 2
      const y2 = to.y
      const bend = Math.max(28, (y2 - y1) * 0.48)
      const path = `M ${x1} ${y1} C ${x1} ${y1 + bend}, ${x2} ${y2 - bend}, ${x2} ${y2}`
      edges.push({
        edge,
        path,
        labelX: (x1 + x2) / 2,
        labelY: (y1 + y2) / 2,
        targetX: x2,
        targetY: y2,
      })
    }
  }

  return {
    direction,
    width: maxX + CANVAS_PAD,
    height: maxY + CANVAS_PAD,
    nodes: placed,
    nodeById,
    edges,
  }
}

export type ViewportTransform = {
  readonly x: number
  readonly y: number
  readonly zoom: number
}

/**
 * Compute viewport pan & zoom to fit the laid-out tree inside `viewport`,
 * anchoring the tree's content bounding box either to the top-left margin or centered.
 */
export function computeFitTransform(
  layout: TopologyLayout,
  viewport: { readonly width: number; readonly height: number },
  align: ViewportAlign,
  options?: { readonly minZoom?: number; readonly maxZoom?: number; readonly pad?: number },
): ViewportTransform {
  const pad = options?.pad ?? 28
  const minZoom = options?.minZoom ?? 0.35
  const maxZoom = options?.maxZoom ?? 1

  if (layout.nodes.length === 0 || viewport.width <= 0 || viewport.height <= 0) {
    return { x: pad, y: pad, zoom: 1 }
  }

  let minX = Number.POSITIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY
  for (const item of layout.nodes) {
    if (item.x < minX) minX = item.x
    if (item.y < minY) minY = item.y
    if (item.x + item.width > maxX) maxX = item.x + item.width
    if (item.y + item.height > maxY) maxY = item.y + item.height
  }

  const contentW = Math.max(1, maxX - minX)
  const contentH = Math.max(1, maxY - minY)
  const availW = Math.max(120, viewport.width - pad * 2)
  const availH = Math.max(120, viewport.height - pad * 2)
  const rawZoom = Math.min(availW / contentW, availH / contentH, maxZoom)
  const zoom = Math.min(maxZoom, Math.max(minZoom, rawZoom))

  if (align === "top-left") {
    return {
      x: pad - minX * zoom,
      y: pad - minY * zoom,
      zoom,
    }
  }

  return {
    x: (viewport.width - contentW * zoom) / 2 - minX * zoom,
    y: (viewport.height - contentH * zoom) / 2 - minY * zoom,
    zoom,
  }
}

/**
 * Compute the next viewport pan & zoom for a zoom step.
 * - With an explicit pointer `anchor` (wheel zoom), keeps that pointer point fixed on screen.
 * - Without an anchor (toolbar `+`/`-` buttons), anchors on the tree itself (its top-left corner while visible in
 *   `top-left` alignment, else the center of its visible portion) and keeps a fitting tree inside the viewport so
 *   repeated zoom-in clicks never slide the tree off-screen.
 */
export function computeZoomTransform(input: {
  readonly layout: TopologyLayout
  readonly viewport: { readonly width: number; readonly height: number }
  readonly current: ViewportTransform
  readonly align: ViewportAlign
  readonly factor: number
  readonly anchor?: { readonly x: number; readonly y: number }
  readonly minZoom?: number
  readonly maxZoom?: number
  readonly pad?: number
}): ViewportTransform {
  const minZoom = input.minZoom ?? 0.35
  const maxZoom = input.maxZoom ?? 1.8
  const pad = input.pad ?? 28
  const prev = input.current.zoom
  const next = Math.min(maxZoom, Math.max(minZoom, prev * input.factor))
  if (next === prev) return input.current

  const ratio = next / prev
  if (input.anchor !== undefined) {
    return {
      x: input.anchor.x - (input.anchor.x - input.current.x) * ratio,
      y: input.anchor.y - (input.anchor.y - input.current.y) * ratio,
      zoom: next,
    }
  }

  const { layout, viewport, current, align } = input
  if (layout.nodes.length === 0 || viewport.width <= 0 || viewport.height <= 0) {
    const cx = viewport.width / 2
    const cy = viewport.height / 2
    return {
      x: cx - (cx - current.x) * ratio,
      y: cy - (cy - current.y) * ratio,
      zoom: next,
    }
  }

  let minX = Number.POSITIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY
  for (const item of layout.nodes) {
    if (item.x < minX) minX = item.x
    if (item.y < minY) minY = item.y
    if (item.x + item.width > maxX) maxX = item.x + item.width
    if (item.y + item.height > maxY) maxY = item.y + item.height
  }

  const zoomAxis = (pan: number, min: number, max: number, vpSize: number): number => {
    const sStart = pan + min * prev
    const sEnd = pan + max * prev
    const overlaps = sEnd > 0 && sStart < vpSize
    let anchor = vpSize / 2
    if (align === "top-left" && sStart >= 0 && sStart < vpSize) {
      anchor = sStart
    } else if (overlaps) {
      anchor = (Math.max(0, sStart) + Math.min(vpSize, sEnd)) / 2
    }

    let nextPan = anchor - (anchor - pan) * ratio
    if (!overlaps) return nextPan

    const nStart = nextPan + min * next
    const nEnd = nextPan + max * next
    const nSpan = nEnd - nStart
    const margin = Math.min(pad, vpSize / 4)

    if (nSpan <= vpSize - margin * 2) {
      if (nStart < margin) nextPan += margin - nStart
      else if (nEnd > vpSize - margin) nextPan -= nEnd - (vpSize - margin)
    } else {
      if (nEnd < margin) nextPan += margin - nEnd
      else if (nStart > vpSize - margin) nextPan -= nStart - (vpSize - margin)
    }
    return nextPan
  }

  return {
    x: zoomAxis(current.x, minX, maxX, viewport.width),
    y: zoomAxis(current.y, minY, maxY, viewport.height),
    zoom: next,
  }
}

export function formatDuration(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms)) return "—"
  if (ms < 1_000) return `${Math.round(ms)}ms`
  const seconds = ms / 1_000
  if (seconds < 60) return `${seconds.toFixed(seconds < 10 ? 1 : 0)}s`
  const mins = Math.floor(seconds / 60)
  const rem = Math.round(seconds % 60)
  if (mins < 60) return rem > 0 ? `${mins}m ${rem}s` : `${mins}m`
  const hours = Math.floor(mins / 60)
  const remMins = mins % 60
  return remMins > 0 ? `${hours}h ${remMins}m` : `${hours}h`
}

export function formatCost(cost: number): string {
  if (!Number.isFinite(cost) || cost <= 0) return "$0"
  if (cost < 0.001) return `<$0.001`
  if (cost < 0.1) return `$${cost.toFixed(3)}`
  return `$${cost.toFixed(2)}`
}

export function sumTokens(tokens: TokenUsageInfo | undefined): number {
  if (!tokens) return 0
  const total = tokens.input + tokens.output + tokens.reasoning + tokens.cache.read + tokens.cache.write
  return Number.isFinite(total) && total > 0 ? total : 0
}

export function formatTokenCount(total: number): string {
  if (!Number.isFinite(total) || total <= 0) return "—"
  if (total < 1_000) return `${Math.round(total)}`
  if (total < 1_000_000) return `${(total / 1_000).toFixed(1)}k`
  return `${(total / 1_000_000).toFixed(2)}M`
}

export function formatTokens(tokens: TokenUsageInfo | undefined): string {
  return formatTokenCount(sumTokens(tokens))
}

/**
 * The time of day of `timestamp`. Without `locale` it is a fixed `HH:mm:ss` clock; with `locale` it follows the
 * interface language, e.g. `3:04:05 PM` for `en-US`.
 */
export function formatClock(timestamp: number, locale?: string): string {
  if (!timestamp || !Number.isFinite(timestamp)) return "—"
  if (locale) {
    return new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit", second: "2-digit" }).format(
      new Date(timestamp),
    )
  }
  const d = new Date(timestamp)
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

/** The variant as the app's own timeline shows it next to a model: `low` reads `Low`. */
export function formatVariant(variant: string): string {
  return variant.charAt(0).toUpperCase() + variant.slice(1)
}
