import {
  WORKSPACE_HUES,
  formatTokenCount,
  formatVariant,
  type CommEvent,
  type NodeStatus,
  type PeerEdge,
  type PeerPair,
  type TokenShare,
  type TopologyEdge,
  type TopologyNode,
  type WorkspaceKind,
} from "./topology"

/** The plugin's translator, `ctx.t`: label helpers take it so they stay pure functions over the catalog. */
export type Translate = (key: string, params?: Record<string, string | number | boolean>) => string

/** The plugin's count-sensitive translator, `ctx.plural`. */
export type Plural = (key: string, count: number, params?: Record<string, string | number | boolean>) => string

export const statusLabel = (t: Translate, status: NodeStatus): string => {
  switch (status) {
    case "running":
      return t("status.running")
    case "succeeded":
      return t("status.succeeded")
    case "failed":
      return t("status.failed")
    case "interrupted":
      return t("status.interrupted")
    default:
      return t("status.idle")
  }
}

export const commKindLabel = (t: Translate, kind: CommEvent["kind"]): string => {
  switch (kind) {
    case "delegate":
      return t("comm.delegate")
    case "followup":
      return t("comm.followup")
    case "report":
      return t("comm.report")
    case "handoff":
      return t("comm.handoff")
    case "spawn":
      return t("comm.spawn")
    case "message":
      return t("comm.message")
  }
}

export const commStateLabel = (t: Translate, state: string | undefined): string | undefined => {
  if (!state) return undefined
  switch (state) {
    case "completed":
      return t("comm.state.completed")
    case "error":
      return t("comm.state.error")
    case "cancelled":
      return t("comm.state.cancelled")
    case "running":
      return t("comm.state.running")
    case "streaming":
      return t("comm.state.streaming")
    default:
      return state
  }
}

export const edgeBadgeText = (t: Translate, plural: Plural, edge: TopologyEdge): string => {
  const parts: string[] = []
  if (edge.delegateCount > 1) parts.push(t("edge.delegates", { count: edge.delegateCount }))
  else parts.push(t("edge.delegate"))
  if (edge.reportCount > 0) parts.push(plural("edge.reports", edge.reportCount))
  return parts.join(" · ")
}

/** A peer edge's badge copy: the spawn label or `Message ×N`. */
export const peerEdgeBadgeText = (t: Translate, edge: PeerEdge): string => {
  if (edge.kind === "spawn") return t("peer.spawn")
  return t("peer.messageCount", { count: edge.count })
}

export const nodeRoleLabel = (t: Translate, node: TopologyNode): string => {
  if (node.isMain) return t("node.root")
  if (node.agent) return node.agent
  return t("node.subagentFallback")
}

/** `glm-5.4 · Low`: the model with its thinking effort; either half is omitted when the session does not report it. */
export const modelLabel = (node: TopologyNode): string => {
  if (!node.model) return ""
  return node.variant ? `${node.model} · ${formatVariant(node.variant)}` : node.model
}

/** The inspector's thinking effort: the variant, or the model's default when the session sets none. */
export const effortLabel = (t: Translate, variant: string | undefined): string =>
  variant ? formatVariant(variant) : t("inspector.meta.effortDefault")

/** The class that gives an element its workspace's hue; none inside the root's working tree. */
export const hueClass = (tone: number): string => (tone >= 0 ? ` at-hue-${tone % WORKSPACE_HUES}` : "")

export const workspaceKindLabel = (t: Translate, kind: WorkspaceKind): string => {
  switch (kind) {
    case "subfolder":
      return t("workspace.kind.subfolder")
    case "worktree":
      return t("workspace.kind.worktree")
    case "other":
      return t("workspace.kind.other")
    default:
      return t("workspace.kind.main")
  }
}

export const workspaceIcon = (
  kind: WorkspaceKind,
): "workspace" | "folder" | "outline-worktree" | "workspace-isolated" => {
  switch (kind) {
    case "subfolder":
      return "folder"
    case "worktree":
      return "outline-worktree"
    case "other":
      return "workspace-isolated"
    default:
      return "workspace"
  }
}

/** Numerator and denominator behind a node's token share, e.g. `40.0k / 130.0k`. */
export const shareRatio = (share: TokenShare | undefined): string | undefined =>
  share ? `${formatTokenCount(share.numerator)} / ${formatTokenCount(share.denominator)}` : undefined

/** Whether a node has any cost information to show (`actual`, `reference`, or `plan`). */
export const hasNodeCost = (node: TopologyNode): boolean => node.billing !== "none"

/** Short tag accompanying a dollar amount (`Actual` / `Ref`), undefined for `plan` / `none`. */
export const billingTagLabel = (t: Translate, node: TopologyNode): string | undefined => {
  if (node.billing === "actual") return t("cost.actual")
  if (node.billing === "reference") return t("cost.reference")
  return undefined
}

/** What a workspace chip says when rested on: how it stands to the main agent, then where it is. */
export const workspaceTitle = (t: Translate, kind: WorkspaceKind, directory: string | undefined): string =>
  [workspaceKindLabel(t, kind), directory].filter(Boolean).join(" · ")

/** One relative peer-relation pill in the inspector and timeline. */
export type PeerPill = {
  readonly kind: "spawn" | "message"
  readonly label: string
}

/** The compact arrow beside a peer relation, relative to `subjectID`: outgoing, incoming or two-way. */
export const peerDirectionGlyph = (pair: PeerPair, subjectID: string): "→" | "←" | "⇄" => {
  let outgoing = false
  let incoming = false
  for (const event of pair.events) {
    if (event.fromID === subjectID) outgoing = true
    if (event.toID === subjectID) incoming = true
  }
  if (outgoing && incoming) return "⇄"
  return outgoing ? "→" : "←"
}

/** Relative pills for one main agent's interest in a peer pair: spawn direction plus sent/received message counts. */
export const peerRelativePills = (t: Translate, pair: PeerPair, subjectID: string): PeerPill[] => {
  const pills: PeerPill[] = []
  if (pair.spawnEdge) {
    pills.push({
      kind: "spawn",
      label: pair.spawnEdge.fromID === subjectID ? t("peer.pill.spawnOut") : t("peer.pill.spawnIn"),
    })
  }
  if (pair.messageCount > 0) {
    let sent = 0
    let received = 0
    for (const event of pair.events) {
      if (event.kind !== "message") continue
      if (event.fromID === subjectID) sent += 1
      if (event.toID === subjectID) received += 1
    }
    const label =
      sent > 0 && received > 0
        ? t("peer.pill.messageBoth", { sent, received })
        : sent > 0
          ? t("peer.pill.messageOut", { count: sent })
          : t("peer.pill.messageIn", { count: received })
    pills.push({ kind: "message", label })
  }
  return pills
}

/** One line per message direction of a pair, e.g. `Main A → Main B · 2`. */
export const peerMessageDirections = (
  t: Translate,
  pair: PeerPair,
  titleOf: (id: string) => string,
): string[] => {
  const counts = new Map<string, { readonly fromID: string; readonly toID: string; count: number }>()
  for (const event of pair.events) {
    if (event.kind !== "message") continue
    const key = `${event.fromID}>${event.toID}`
    const entry = counts.get(key)
    if (entry) entry.count += 1
    else counts.set(key, { fromID: event.fromID, toID: event.toID, count: 1 })
  }
  return [...counts.values()].map((entry) =>
    t("peer.messageDirection", {
      from: titleOf(entry.fromID),
      to: titleOf(entry.toID),
      count: entry.count,
    }),
  )
}
