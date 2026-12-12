import {
  For,
  Show,
  createMemo,
  createSignal,
  createUniqueId,
  onCleanup,
  onMount,
} from "solid-js"
import { createKeyed, usePlugin, type MountedSession } from "@opencode/plugin/gui"
import type { SessionInfo } from "@opencode/client/promise"
import type definition from "./index"
import {
  WORKSPACE_HUES,
  buildTopology,
  computeFitTransform,
  computeZoomTransform,
  directoryLabel,
  discoverMentionedChildIDs,
  filterTopology,
  formatClock,
  formatCost,
  formatDuration,
  formatTokenCount,
  formatTokens,
  formatVariant,
  layoutTopology,
  tokenShares,
  type CommEvent,
  type FilterMode,
  type LayoutDirection,
  type NodeStatus,
  type PositionedEdge,
  type PositionedNode,
  type TokenShare,
  type TokenShareMode,
  type TopologyEdge,
  type TopologyNode,
  type ViewportAlign,
  type WorkspaceKind,
} from "./topology"

type Selection =
  | { readonly kind: "node"; readonly id: string }
  | { readonly kind: "edge"; readonly childID: string }
  | null

const MIN_ZOOM = 0.35
const MAX_ZOOM = 1.8
const MAX_ANCESTOR_HOPS = 32
const MAX_TREE_SYNC_NODES = 200

async function copyText(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // Fallback below for non-secure HTTP LAN origins.
  }
  if (typeof document === "undefined") return false
  const area = document.createElement("textarea")
  area.value = text
  area.setAttribute("readonly", "")
  area.style.position = "fixed"
  area.style.opacity = "0"
  document.body.appendChild(area)
  area.select()
  let ok = false
  try {
    ok = document.execCommand("copy")
  } catch {
    ok = false
  }
  document.body.removeChild(area)
  return ok
}

export default function AgentTeamTab(props: { session: MountedSession }) {
  const ctx = usePlugin<typeof definition>()

  const arrowId = `at-arrow-${createUniqueId()}`
  const arrowActiveId = `at-arrow-active-${createUniqueId()}`
  const arrowErrorId = `at-arrow-error-${createUniqueId()}`

  const [direction, setDirection] = createSignal<LayoutDirection>("lr")
  const [filter, setFilter] = createSignal<FilterMode>("all")
  const [selection, setSelection] = createSignal<Selection>(null)
  const [syncing, setSyncing] = createSignal(false)
  const [refreshTick, setRefreshTick] = createSignal(0)
  const [clockTick, setClockTick] = createSignal(0)
  const [expandedEvents, setExpandedEvents] = createSignal<ReadonlySet<string>>(new Set())
  const [copiedId, setCopiedId] = createSignal<string | null>(null)
  const [loadingMoreFor, setLoadingMoreFor] = createSignal<string | null>(null)

  const [pan, setPan] = createSignal({ x: 24, y: 24 })
  const [zoom, setZoom] = createSignal(1)
  const [panning, setPanning] = createSignal(false)
  const [canvasSize, setCanvasSize] = createSignal({ width: 0, height: 0 })

  let canvasEl: HTMLDivElement | undefined
  let dragOrigin: { pointerId: number; startX: number; startY: number; panX: number; panY: number } | null = null
  let autoFittedKey = ""
  let copyResetTimer: ReturnType<typeof setTimeout> | undefined

  const syncedChildren = new Set<string>()
  const syncedMessages = new Set<string>()

  const data = () => props.session.server.data
  const serverID = () => props.session.server.id
  const sessionID = () => props.session.id
  const sessionKey = () => props.session.key

  const cacheKey = (id: string) => `${serverID()}\n${id}`
  const isAborted = (local: AbortSignal) => ctx.signal.aborted || local.aborted

  /**
   * Synchronize the full session family:
   * 1. Walk upward via `parentID` to locate the true root session.
   * 2. BFS downward via `session.sync(id, { children: true })` to cover all nested subagents (child -> grandchild -> ...).
   * 3. Sync messages on parent sessions so native `subagent` delegations & `<background-result>` reports appear.
   */
  const syncFullFamily = async (startID: string, force: boolean, signal: AbortSignal) => {
    const serverData = data()
    if (!startID) return

    setSyncing(true)
    try {
      if (force || serverData.project.list().length === 0) {
        await serverData.project.sync().catch(() => undefined)
        if (isAborted(signal)) return
      }
      const loc = props.session.directory ? { directory: props.session.directory } : undefined
      if (serverData.location.model.list(loc) === undefined) {
        void serverData.location.model.sync(loc).catch(() => undefined)
      }

      const lookup = (id: string): SessionInfo | undefined =>
        serverData.session.list().find((item) => item.id === id)

      let rootID = startID
      const seenAncestors = new Set<string>([rootID])
      for (let hop = 0; hop < MAX_ANCESTOR_HOPS; hop++) {
        if (isAborted(signal)) return
        let info = lookup(rootID)
        if (!info || force) {
          await serverData.session.sync(rootID).catch(() => undefined)
          if (isAborted(signal)) return
          info = lookup(rootID)
        }
        const parent = info?.parentID
        if (!parent || seenAncestors.has(parent)) break
        seenAncestors.add(parent)
        rootID = parent
      }

      const queue: string[] = [rootID]
      const visited = new Set<string>()

      while (queue.length > 0 && visited.size < MAX_TREE_SYNC_NODES) {
        if (isAborted(signal)) return
        const current = queue.shift()!
        if (!current || visited.has(current)) continue
        visited.add(current)

        const cKey = cacheKey(current)
        if (force || !syncedChildren.has(cKey)) {
          await serverData.session.sync(current, { children: true }).catch(() => undefined)
          if (isAborted(signal)) return
          syncedChildren.add(cKey)
        }

        const directChildren = serverData.session
          .list()
          .filter((item) => item.id && item.parentID === current)

        const mKey = cacheKey(current)
        if (
          (directChildren.length > 0 || current === rootID || current === startID) &&
          (force || !syncedMessages.has(mKey))
        ) {
          await serverData.session.message.sync(current).catch(() => undefined)
          if (isAborted(signal)) return
          syncedMessages.add(mKey)
        }

        for (const child of directChildren) {
          if (!visited.has(child.id)) queue.push(child.id)
        }

        const mentioned = discoverMentionedChildIDs(serverData.session.message.list(current))
        for (const mentionedID of mentioned) {
          if (!visited.has(mentionedID)) queue.push(mentionedID)
        }
      }
    } finally {
      if (!isAborted(signal)) setSyncing(false)
    }
  }

  // Sync the session family whenever the routed session changes or the user triggers refresh.
  createKeyed(
    () => `${sessionKey()}#${refreshTick()}`,
    () => {
      const id = sessionID()
      if (!id) return
      const force = refreshTick() > 0
      const controller = new AbortController()
      onCleanup(() => controller.abort())
      if (force) {
        syncedChildren.clear()
        syncedMessages.clear()
      }
      void syncFullFamily(id, force, controller.signal)
    },
  )

  const fullGraph = createMemo(() => {
    const id = sessionID()
    if (!id) return null
    void clockTick()
    const serverData = data()
    const scope = { server: serverID(), directory: props.session.directory }
    return buildTopology({
      currentSessionID: id,
      sessions: serverData.session.list(),
      statusOf: (sid) => serverData.session.status(sid),
      messagesOf: (sid) => serverData.session.message.list(sid),
      projectCanonicalOf: (projectID) => serverData.project.get(projectID)?.canonical,
      priceOf: (model) => ctx.pricing.get(model, scope),
      untitledLabel: ctx.t("node.untitled"),
    })
  })

  // Pull newly created subagents & grandchildren automatically as live SSE events update `session.list()`.
  const liveNodeSignature = createMemo(() => {
    const graph = fullGraph()
    if (!graph) return ""
    return `${serverID()}:${graph.orderedNodeIDs.join(",")}`
  })

  createKeyed(liveNodeSignature, () => {
    const graph = fullGraph()
    if (!graph) return
    const serverData = data()
    const missingChildren = graph.orderedNodeIDs.filter((id) => !syncedChildren.has(cacheKey(id)))
    const parentsMissingMessages = graph.orderedNodeIDs.filter((id) => {
      const node = graph.nodes.get(id)
      return Boolean(node && node.children.length > 0 && !syncedMessages.has(cacheKey(id)))
    })
    if (missingChildren.length === 0 && parentsMissingMessages.length === 0) return

    const controller = new AbortController()
    onCleanup(() => controller.abort())

    void (async () => {
      for (const id of missingChildren) {
        if (isAborted(controller.signal)) return
        syncedChildren.add(cacheKey(id))
        await serverData.session.sync(id, { children: true }).catch(() => undefined)
      }
      for (const id of parentsMissingMessages) {
        if (isAborted(controller.signal)) return
        syncedMessages.add(cacheKey(id))
        await serverData.session.message.sync(id).catch(() => undefined)
      }
    })()
  })

  // Tick once per second only while at least one node is actively running.
  const hasRunning = createMemo(() => (fullGraph()?.stats.running ?? 0) > 0)
  createKeyed(hasRunning, (running) => {
    if (!running) return
    const timer = setInterval(() => setClockTick((n) => n + 1), 1_000)
    onCleanup(() => clearInterval(timer))
  })

  const visibleGraph = createMemo(() => {
    const graph = fullGraph()
    if (!graph) return null
    return filterTopology(graph, filter())
  })

  const layout = createMemo(() => {
    const graph = visibleGraph()
    if (!graph) return null
    return layoutTopology(graph, direction())
  })

  const align = (): ViewportAlign => ctx.stores.viewport.value.align
  const shareMode = (): TokenShareMode => ctx.stores.viewport.value.shareMode

  // Percentages always reflect the full tree, unaffected by the "running only" filter.
  const shares = createMemo<ReadonlyMap<string, TokenShare>>(() => {
    const graph = fullGraph()
    if (!graph) return new Map()
    return tokenShares(graph, shareMode())
  })

  const fitToView = (targetAlign: ViewportAlign = align()) => {
    const lay = layout()
    const size = canvasSize()
    if (!lay || lay.nodes.length === 0 || size.width <= 0 || size.height <= 0) return

    const next = computeFitTransform(lay, size, targetAlign, { minZoom: MIN_ZOOM, maxZoom: 1, pad: 28 })
    setZoom(next.zoom)
    setPan({ x: next.x, y: next.y })
  }

  const selectAlign = (next: ViewportAlign) => {
    ctx.stores.viewport.update((draft) => {
      draft.align = next
    })
    fitToView(next)
  }

  const selectShareMode = (next: TokenShareMode) => {
    ctx.stores.viewport.update((draft) => {
      draft.shareMode = next
    })
  }

  const focusNode = (nodeID: string) => {
    const lay = layout()
    const size = canvasSize()
    if (!lay || size.width <= 0 || size.height <= 0) return
    const target = lay.nodeById.get(nodeID)
    if (!target) return
    const z = zoom()
    const centerX = target.x + target.width / 2
    const centerY = target.y + target.height / 2
    setPan({
      x: size.width / 2 - centerX * z,
      y: size.height / 2 - centerY * z,
    })
  }

  onMount(() => {
    if (!canvasEl || typeof ResizeObserver === "undefined") return
    const update = () => {
      if (!canvasEl) return
      const rect = canvasEl.getBoundingClientRect()
      setCanvasSize({ width: Math.round(rect.width), height: Math.round(rect.height) })
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(canvasEl)
    onCleanup(() => observer.disconnect())
  })

  onMount(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && selection() !== null) {
        setSelection(null)
      }
    }
    window.addEventListener("keydown", onKeyDown)
    onCleanup(() => window.removeEventListener("keydown", onKeyDown))
  })

  onCleanup(() => {
    if (copyResetTimer) clearTimeout(copyResetTimer)
  })

  // Auto-fit once per (root session, layout direction, filter mode) when canvas dimensions are ready.
  createKeyed(
    () => {
      const lay = layout()
      const size = canvasSize()
      const root = fullGraph()?.rootID ?? ""
      if (!lay || lay.nodes.length === 0 || size.width <= 0 || size.height <= 0) return ""
      return `${root}|${direction()}|${filter()}|${lay.nodes.length > 1 ? "multi" : "single"}`
    },
    (fitKey) => {
      if (!fitKey || fitKey === autoFittedKey) return
      autoFittedKey = fitKey
      fitToView()
    },
  )

  // Reset inspector selection when navigating to a different root session family.
  createKeyed(
    () => fullGraph()?.rootID ?? "",
    () => {
      setSelection(null)
    },
  )

  const openSession = (targetSessionID: string) => {
    if (!targetSessionID) return
    ctx.tabs.open({ server: serverID(), id: targetSessionID }, { focus: true })
  }

  const zoomAt = (factor: number, clientX?: number, clientY?: number) => {
    const lay = layout()
    if (!lay) return
    let anchor: { readonly x: number; readonly y: number } | undefined
    if (canvasEl && clientX !== undefined && clientY !== undefined) {
      const rect = canvasEl.getBoundingClientRect()
      anchor = { x: clientX - rect.left, y: clientY - rect.top }
    }
    const currentPan = pan()
    const next = computeZoomTransform({
      layout: lay,
      viewport: canvasSize(),
      current: { x: currentPan.x, y: currentPan.y, zoom: zoom() },
      align: align(),
      factor,
      anchor,
      minZoom: MIN_ZOOM,
      maxZoom: MAX_ZOOM,
      pad: 28,
    })
    if (next.zoom === zoom() && next.x === currentPan.x && next.y === currentPan.y) return
    setPan({ x: next.x, y: next.y })
    setZoom(next.zoom)
  }

  const handleCanvasPointerDown = (event: PointerEvent) => {
    if (event.button !== 0) return
    const target = event.target as HTMLElement | null
    if (target?.closest("[data-interactive='true']")) return
    if (!canvasEl) return

    canvasEl.setPointerCapture(event.pointerId)
    dragOrigin = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      panX: pan().x,
      panY: pan().y,
    }
    setPanning(true)
  }

  const handleCanvasPointerMove = (event: PointerEvent) => {
    if (!dragOrigin || dragOrigin.pointerId !== event.pointerId) return
    setPan({
      x: dragOrigin.panX + (event.clientX - dragOrigin.startX),
      y: dragOrigin.panY + (event.clientY - dragOrigin.startY),
    })
  }

  const handleCanvasPointerUp = (event: PointerEvent) => {
    if (!dragOrigin || dragOrigin.pointerId !== event.pointerId) return
    dragOrigin = null
    setPanning(false)
    if (canvasEl?.hasPointerCapture(event.pointerId)) {
      canvasEl.releasePointerCapture(event.pointerId)
    }
  }

  const handleCanvasWheel = (event: WheelEvent) => {
    event.preventDefault()
    const factor = event.deltaY < 0 ? 1.1 : 1 / 1.1
    zoomAt(factor, event.clientX, event.clientY)
  }

  const handleCopySessionID = async (id: string) => {
    const ok = await copyText(id)
    if (!ok) return
    setCopiedId(id)
    if (copyResetTimer) clearTimeout(copyResetTimer)
    copyResetTimer = setTimeout(() => setCopiedId(null), 1_600)
  }

  const toggleExpanded = (eventID: string) => {
    setExpandedEvents((prev) => {
      const next = new Set(prev)
      if (next.has(eventID)) next.delete(eventID)
      else next.add(eventID)
      return next
    })
  }

  const loadOlderParentMessages = async (parentID: string) => {
    if (!parentID || loadingMoreFor() === parentID) return
    setLoadingMoreFor(parentID)
    try {
      await data().session.message.loadMore(parentID, { signal: ctx.signal })
      if (ctx.signal.aborted) return
      const mentioned = discoverMentionedChildIDs(data().session.message.list(parentID))
      for (const id of mentioned) {
        if (ctx.signal.aborted) return
        if (!syncedChildren.has(cacheKey(id))) {
          syncedChildren.add(cacheKey(id))
          await data().session.sync(id, { children: true }).catch(() => undefined)
        }
      }
    } catch {
      // Ignore cancellation or transient network errors.
    } finally {
      if (!ctx.signal.aborted) setLoadingMoreFor(null)
    }
  }

  const statusLabel = (status: NodeStatus): string => {
    switch (status) {
      case "running":
        return ctx.t("status.running")
      case "succeeded":
        return ctx.t("status.succeeded")
      case "failed":
        return ctx.t("status.failed")
      case "interrupted":
        return ctx.t("status.interrupted")
      default:
        return ctx.t("status.idle")
    }
  }

  const commKindLabel = (kind: CommEvent["kind"]): string => {
    switch (kind) {
      case "delegate":
        return ctx.t("comm.delegate")
      case "followup":
        return ctx.t("comm.followup")
      case "report":
        return ctx.t("comm.report")
      case "handoff":
        return ctx.t("comm.handoff")
    }
  }

  const commStateLabel = (state: string | undefined): string | undefined => {
    if (!state) return undefined
    switch (state) {
      case "completed":
        return ctx.t("comm.state.completed")
      case "error":
        return ctx.t("comm.state.error")
      case "cancelled":
        return ctx.t("comm.state.cancelled")
      case "running":
        return ctx.t("comm.state.running")
      case "streaming":
        return ctx.t("comm.state.streaming")
      default:
        return state
    }
  }

  const edgeBadgeText = (edge: TopologyEdge): string => {
    const parts: string[] = []
    if (edge.delegateCount > 1) parts.push(ctx.t("edge.delegates", { count: edge.delegateCount }))
    else parts.push(ctx.t("edge.delegate"))
    if (edge.reportCount > 0) parts.push(ctx.plural("edge.reports", edge.reportCount))
    return parts.join(" · ")
  }

  const nodeRoleLabel = (node: TopologyNode): string => {
    if (node.agent) return node.agent
    return node.isRoot ? ctx.t("node.root") : ctx.t("node.subagentFallback")
  }

  /** `glm-5.4 · Low`: the model with its thinking effort; either half is omitted when the session does not report it. */
  const modelLabel = (node: TopologyNode): string => {
    if (!node.model) return ""
    return node.variant ? `${node.model} · ${formatVariant(node.variant)}` : node.model
  }

  /** The inspector's thinking effort: the variant, or the model's default when the session sets none. */
  const effortLabel = (variant: string | undefined): string =>
    variant ? formatVariant(variant) : ctx.t("inspector.meta.effortDefault")

  /** The class that gives an element its workspace's hue; none inside the root's working tree. */
  const hueClass = (tone: number): string => (tone >= 0 ? ` at-hue-${tone % WORKSPACE_HUES}` : "")

  const workspaceKindLabel = (kind: WorkspaceKind): string => {
    switch (kind) {
      case "subfolder":
        return ctx.t("workspace.kind.subfolder")
      case "worktree":
        return ctx.t("workspace.kind.worktree")
      case "other":
        return ctx.t("workspace.kind.other")
      default:
        return ctx.t("workspace.kind.main")
    }
  }

  const workspaceIcon = (kind: WorkspaceKind): "workspace" | "folder" | "outline-worktree" | "workspace-isolated" => {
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
  const shareRatio = (share: TokenShare | undefined): string | undefined =>
    share ? `${formatTokenCount(share.numerator)} / ${formatTokenCount(share.denominator)}` : undefined

  /** Whether a node has any cost information to show (`actual`, `reference`, or `plan`). */
  const hasNodeCost = (node: TopologyNode): boolean => node.billing !== "none"

  /** Short tag accompanying a dollar amount (`Actual` / `Ref`), undefined for `plan` / `none`. */
  const billingTagLabel = (node: TopologyNode): string | undefined => {
    if (node.billing === "actual") return ctx.t("cost.actual")
    if (node.billing === "reference") return ctx.t("cost.reference")
    return undefined
  }

  /** What a workspace chip says when rested on: how it stands to the main agent, then where it is. */
  const workspaceTitle = (kind: WorkspaceKind, directory: string | undefined): string =>
    [workspaceKindLabel(kind), directory].filter(Boolean).join(" · ")

  const selectedNode = createMemo<TopologyNode | null>(() => {
    const sel = selection()
    if (!sel || sel.kind !== "node") return null
    return fullGraph()?.nodes.get(sel.id) ?? null
  })

  const selectedEdge = createMemo<TopologyEdge | null>(() => {
    const sel = selection()
    if (!sel || sel.kind !== "edge") return null
    return fullGraph()?.edgeByChild.get(sel.childID) ?? null
  })

  const renderCommCard = (event: CommEvent) => {
    const expanded = () => expandedEvents().has(event.id)
    const bodyText = () => event.body ?? ""
    const isLong = () => bodyText().length > 260 || bodyText().split("\n").length > 6
    const stateText = () => commStateLabel(event.state)
    const timeText = () =>
      event.durationMs !== undefined
        ? `${formatClock(event.time, ctx.locale.locale())} (${formatDuration(event.durationMs)})`
        : formatClock(event.time, ctx.locale.locale())

    return (
      <div class="at-comm-card">
        <div class="at-comm-head">
          <span class="at-comm-badge" data-kind={event.kind}>
            {commKindLabel(event.kind)}
            <Show when={stateText()}>{(st) => <span>{`· ${st()}`}</span>}</Show>
          </span>
          <span class="at-comm-time">{timeText()}</span>
        </div>
        <Show when={event.description}>{(desc) => <div class="at-comm-desc">{desc()}</div>}</Show>
        <Show when={bodyText().length > 0}>
          <pre class="at-comm-body" data-clamped={isLong() && !expanded() ? "true" : undefined}>
            {bodyText()}
          </pre>
          <Show when={isLong()}>
            <button type="button" class="at-link-btn" onClick={() => toggleExpanded(event.id)}>
              {expanded() ? ctx.t("comm.collapse") : ctx.t("comm.expand")}
            </button>
          </Show>
        </Show>
      </div>
    )
  }

  return (
    <div class="at-root">
      <Show
        when={fullGraph()}
        fallback={
          <div class="at-center-empty">
            <ctx.ui.Icon name="branch-out" size="large" />
            <span>{ctx.t("empty.noSession")}</span>
          </div>
        }
      >
        {(graph) => (
          <>
            <div class="at-toolbar">
              <div class="at-toolbar-group">
                <span class="at-stat">
                  <ctx.ui.Icon name="branch-out" size="small" />
                  {ctx.plural("toolbar.nodes", graph().stats.total)}
                </span>
                <Show when={graph().stats.running > 0}>
                  <span class="at-stat" data-tone="running">
                    <span class="at-status-dot" data-status="running" />
                    {ctx.plural("toolbar.running", graph().stats.running)}
                  </span>
                </Show>
                <Show when={graph().stats.failed > 0}>
                  <span class="at-stat" data-tone="failed">
                    <span class="at-status-dot" data-status="failed" />
                    {ctx.plural("toolbar.failed", graph().stats.failed)}
                  </span>
                </Show>
                <Show when={graph().stats.maxDepth > 0}>
                  <span class="at-stat">{ctx.plural("toolbar.depth", graph().stats.maxDepth + 1)}</span>
                </Show>
                <Show when={graph().stats.totalTokens > 0}>
                  <span class="at-stat" data-mono="true">
                    {ctx.t("unit.tokens", { value: formatTokenCount(graph().stats.totalTokens) })}
                  </span>
                </Show>
                <Show when={graph().stats.actualCost > 0}>
                  <span class="at-stat" data-mono="true" data-billing="actual">
                    {ctx.t("toolbar.cost.actual", { amount: formatCost(graph().stats.actualCost) })}
                  </span>
                </Show>
                <Show when={graph().stats.referenceCost > 0}>
                  <span
                    class="at-stat"
                    data-mono="true"
                    data-billing="reference"
                    title={ctx.t("cost.reference.tip")}
                  >
                    {ctx.t("toolbar.cost.reference", { amount: formatCost(graph().stats.referenceCost) })}
                  </span>
                </Show>
                <Show when={syncing()}>
                  <span class="at-stat">
                    <ctx.ui.Loader size="small" />
                    {ctx.t("toolbar.syncing")}
                  </span>
                </Show>
                {/* The root's directory once, so "the same workspace" has a reference; then one chip per other one. */}
                <Show when={visibleGraph()?.mainDirectory}>
                  {(directory) => (
                    <span class="at-stat at-ws-legend" title={workspaceTitle("main", directory())}>
                      <ctx.ui.Icon name="workspace" size="small" />
                      <span class="at-ws-label">{directoryLabel(directory())}</span>
                    </span>
                  )}
                </Show>
                <For each={visibleGraph()?.workspaces}>
                  {(workspace) => (
                    <span
                      class={`at-stat at-ws-legend${hueClass(workspace.tone)}`}
                      title={workspaceTitle(workspace.kind, workspace.directory)}
                    >
                      <span class="at-ws-swatch" aria-hidden="true" />
                      <span class="at-ws-label">{workspace.label}</span>
                      <Show when={workspace.count > 1}>
                        <span class="at-ws-count">{workspace.count}</span>
                      </Show>
                    </span>
                  )}
                </For>
              </div>

              <div class="at-toolbar-group">
                <div class="at-segmented" role="group">
                  <button
                    type="button"
                    class="at-seg-btn"
                    data-active={filter() === "all" ? "true" : undefined}
                    onClick={() => setFilter("all")}
                  >
                    {ctx.t("toolbar.filter.all")}
                  </button>
                  <button
                    type="button"
                    class="at-seg-btn"
                    data-active={filter() === "running" ? "true" : undefined}
                    onClick={() => setFilter("running")}
                  >
                    {ctx.t("toolbar.filter.running")}
                  </button>
                </div>

                <div class="at-segmented" role="group">
                  <button
                    type="button"
                    class="at-seg-btn"
                    data-active={direction() === "lr" ? "true" : undefined}
                    onClick={() => setDirection("lr")}
                  >
                    {ctx.t("toolbar.layout.lr")}
                  </button>
                  <button
                    type="button"
                    class="at-seg-btn"
                    data-active={direction() === "tb" ? "true" : undefined}
                    onClick={() => setDirection("tb")}
                  >
                    {ctx.t("toolbar.layout.tb")}
                  </button>
                </div>

                <div class="at-segmented" role="group">
                  <button
                    type="button"
                    class="at-seg-btn"
                    data-active={align() === "top-left" ? "true" : undefined}
                    onClick={() => selectAlign("top-left")}
                  >
                    {ctx.t("toolbar.align.topLeft")}
                  </button>
                  <button
                    type="button"
                    class="at-seg-btn"
                    data-active={align() === "center" ? "true" : undefined}
                    onClick={() => selectAlign("center")}
                  >
                    {ctx.t("toolbar.align.center")}
                  </button>
                </div>

                <div class="at-segmented" role="group" aria-label={ctx.t("toolbar.share.label")}>
                  <button
                    type="button"
                    class="at-seg-btn"
                    data-active={shareMode() === "global" ? "true" : undefined}
                    onClick={() => selectShareMode("global")}
                  >
                    {ctx.t("toolbar.share.global")}
                  </button>
                  <button
                    type="button"
                    class="at-seg-btn"
                    data-active={shareMode() === "nested" ? "true" : undefined}
                    onClick={() => selectShareMode("nested")}
                  >
                    {ctx.t("toolbar.share.nested")}
                  </button>
                </div>

                <ctx.ui.Tooltip value={ctx.t("toolbar.zoomOut")}>
                  <button
                    type="button"
                    class="at-icon-btn"
                    aria-label={ctx.t("toolbar.zoomOut")}
                    onClick={() => zoomAt(1 / 1.2)}
                  >
                    <ctx.ui.Icon name="outline-magnifier-minus" size="small" />
                  </button>
                </ctx.ui.Tooltip>
                <span class="at-zoom-readout">{`${Math.round(zoom() * 100)}%`}</span>
                <ctx.ui.Tooltip value={ctx.t("toolbar.zoomIn")}>
                  <button
                    type="button"
                    class="at-icon-btn"
                    aria-label={ctx.t("toolbar.zoomIn")}
                    onClick={() => zoomAt(1.2)}
                  >
                    <ctx.ui.Icon name="outline-magnifier-plus" size="small" />
                  </button>
                </ctx.ui.Tooltip>
                <ctx.ui.Tooltip value={ctx.t("toolbar.fit")}>
                  <button
                    type="button"
                    class="at-icon-btn"
                    aria-label={ctx.t("toolbar.fit")}
                    onClick={() => fitToView()}
                  >
                    <ctx.ui.Icon name="outline-maximize" size="small" />
                  </button>
                </ctx.ui.Tooltip>
                <ctx.ui.Tooltip value={ctx.t("toolbar.locate")}>
                  <button
                    type="button"
                    class="at-icon-btn"
                    aria-label={ctx.t("toolbar.locate")}
                    onClick={() => focusNode(sessionID())}
                  >
                    <ctx.ui.Icon name="eye" size="small" />
                  </button>
                </ctx.ui.Tooltip>
                <ctx.ui.Tooltip value={ctx.t("toolbar.refresh")}>
                  <button
                    type="button"
                    class="at-icon-btn"
                    aria-label={ctx.t("toolbar.refresh")}
                    disabled={syncing()}
                    onClick={() => setRefreshTick((n) => n + 1)}
                  >
                    <ctx.ui.Icon name="outline-rotate-clockwise" size="small" />
                  </button>
                </ctx.ui.Tooltip>
              </div>
            </div>

            <div class="at-body">
              <div
                ref={canvasEl}
                class="at-canvas"
                data-panning={panning() ? "true" : undefined}
                onPointerDown={handleCanvasPointerDown}
                onPointerMove={handleCanvasPointerMove}
                onPointerUp={handleCanvasPointerUp}
                onPointerCancel={handleCanvasPointerUp}
                onWheel={handleCanvasWheel}
                onDblClick={(event) => {
                  const target = event.target as HTMLElement | null
                  if (!target?.closest("[data-interactive='true']")) fitToView()
                }}
              >
                <Show
                  when={(layout()?.nodes.length ?? 0) > 0}
                  fallback={
                    <div class="at-center-empty">
                      <span>{ctx.t("empty.noRunning")}</span>
                      <button
                        type="button"
                        class="at-icon-btn"
                        data-interactive="true"
                        onClick={() => setFilter("all")}
                      >
                        {ctx.t("empty.showAll")}
                      </button>
                    </div>
                  }
                >
                  <div
                    class="at-stage"
                    style={{
                      width: `${layout()!.width}px`,
                      height: `${layout()!.height}px`,
                      transform: `translate3d(${pan().x}px, ${pan().y}px, 0) scale(${zoom()})`,
                    }}
                  >
                    <svg
                      class="at-edges-svg"
                      width={layout()!.width}
                      height={layout()!.height}
                      viewBox={`0 0 ${layout()!.width} ${layout()!.height}`}
                    >
                      <defs>
                        <marker
                          id={arrowId}
                          viewBox="0 0 10 10"
                          refX="8"
                          refY="5"
                          markerWidth="6"
                          markerHeight="6"
                          orient="auto"
                        >
                          <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill="var(--border-base, var(--border-weak-base))" />
                        </marker>
                        <marker
                          id={arrowActiveId}
                          viewBox="0 0 10 10"
                          refX="8"
                          refY="5"
                          markerWidth="6"
                          markerHeight="6"
                          orient="auto"
                        >
                          <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill="var(--text-interactive-base)" />
                        </marker>
                        <marker
                          id={arrowErrorId}
                          viewBox="0 0 10 10"
                          refX="8"
                          refY="5"
                          markerWidth="6"
                          markerHeight="6"
                          orient="auto"
                        >
                          <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill="var(--icon-critical-base)" />
                        </marker>
                      </defs>

                      <For each={layout()!.edges}>
                        {(item: PositionedEdge) => {
                          const isSelected = () => {
                            const sel = selection()
                            return sel?.kind === "edge" && sel.childID === item.edge.childID
                          }
                          const markerEnd = () => {
                            if (isSelected() || item.edge.active) return `url(#${arrowActiveId})`
                            if (item.edge.failed) return `url(#${arrowErrorId})`
                            return `url(#${arrowId})`
                          }
                          return (
                            <g>
                              <path
                                class="at-edge-path"
                                d={item.path}
                                data-active={item.edge.active ? "true" : undefined}
                                data-failed={item.edge.failed ? "true" : undefined}
                                data-selected={isSelected() ? "true" : undefined}
                                marker-end={markerEnd()}
                              />
                              <path
                                class="at-edge-hit"
                                data-interactive="true"
                                d={item.path}
                                onClick={() => setSelection({ kind: "edge", childID: item.edge.childID })}
                              />
                            </g>
                          )
                        }}
                      </For>
                    </svg>

                    <For each={layout()!.edges}>
                      {(item: PositionedEdge) => {
                        const isSelected = () => {
                          const sel = selection()
                          return sel?.kind === "edge" && sel.childID === item.edge.childID
                        }
                        const childNode = () => layout()?.nodeById.get(item.edge.childID)?.node
                        const parentTitle = () =>
                          layout()?.nodeById.get(item.edge.parentID)?.node.title ?? item.edge.parentID
                        const childTitle = () => childNode()?.title ?? item.edge.childID
                        return (
                          <button
                            type="button"
                            class={`at-edge-badge${
                              item.edge.changesWorkspace ? hueClass(childNode()?.workspace.tone ?? -1) : ""
                            }`}
                            data-interactive="true"
                            data-ws={item.edge.changesWorkspace ? "true" : undefined}
                            data-active={item.edge.active ? "true" : undefined}
                            data-selected={isSelected() ? "true" : undefined}
                            style={{ left: `${item.labelX}px`, top: `${item.labelY}px` }}
                            title={ctx.t("edge.inspect", { parent: parentTitle(), child: childTitle() })}
                            onClick={(event) => {
                              event.stopPropagation()
                              setSelection({ kind: "edge", childID: item.edge.childID })
                            }}
                          >
                            <Show when={item.edge.changesWorkspace}>
                              <ctx.ui.Icon
                                name={workspaceIcon(childNode()?.workspace.kind ?? "other")}
                                size="small"
                              />
                            </Show>
                            {edgeBadgeText(item.edge)}
                          </button>
                        )
                      }}
                    </For>

                    <For each={layout()!.nodes}>
                      {(item: PositionedNode) => {
                        const node = () => item.node
                        const nodeShare = () => shares().get(node().id)
                        const showNodeCost = () => hasNodeCost(node())
                        const isSelected = () => {
                          const sel = selection()
                          return sel?.kind === "node" && sel.id === node().id
                        }
                        return (
                          <div
                            class={`at-node${hueClass(node().workspace.tone)}`}
                            role="button"
                            tabIndex={0}
                            data-interactive="true"
                            data-status={node().status}
                            data-current={node().isCurrent ? "true" : undefined}
                            data-selected={isSelected() ? "true" : undefined}
                            data-ws={node().workspace.tone >= 0 ? "true" : undefined}
                            style={{
                              left: `${item.x}px`,
                              top: `${item.y}px`,
                              width: `${item.width}px`,
                              height: `${item.height}px`,
                            }}
                            onClick={(event) => {
                              event.stopPropagation()
                              setSelection({ kind: "node", id: node().id })
                            }}
                            onDblClick={(event) => {
                              event.stopPropagation()
                              openSession(node().id)
                            }}
                            onKeyDown={(event) => {
                              if (event.key === "Enter") {
                                event.preventDefault()
                                openSession(node().id)
                              } else if (event.key === " ") {
                                event.preventDefault()
                                setSelection({ kind: "node", id: node().id })
                              }
                            }}
                          >
                            <div class="at-node-head">
                              <div class="at-node-tags">
                                <span
                                  class="at-pill"
                                  data-kind={node().isRoot ? "root" : "agent"}
                                  title={nodeRoleLabel(node())}
                                >
                                  {nodeRoleLabel(node())}
                                </span>
                                <Show when={node().isCurrent}>
                                  <span class="at-pill" data-kind="current">
                                    {ctx.t("node.current")}
                                  </span>
                                </Show>
                              </div>
                              <ctx.ui.Tooltip
                                value={node().isCurrent ? ctx.t("node.currentSession") : ctx.t("node.openSession")}
                              >
                                <button
                                  type="button"
                                  class="at-node-jump"
                                  data-interactive="true"
                                  aria-label={
                                    node().isCurrent ? ctx.t("node.currentSession") : ctx.t("node.openSession")
                                  }
                                  disabled={node().isCurrent}
                                  onClick={(event) => {
                                    event.stopPropagation()
                                    openSession(node().id)
                                  }}
                                >
                                  <ctx.ui.Icon name="arrow-up-right" size="small" />
                                </button>
                              </ctx.ui.Tooltip>
                            </div>

                            <div class="at-node-title" title={node().title}>
                              {node().title}
                            </div>

                            <div class="at-node-lower">
                              <Show when={modelLabel(node())}>
                                {(label) => (
                                  <div class="at-node-model" title={label()}>
                                    <ctx.ui.Icon name="models" size="small" />
                                    <span class="at-node-model-name">{label()}</span>
                                  </div>
                                )}
                              </Show>
                              <Show when={node().workspace.kind !== "main"}>
                                <div class="at-node-workspace">
                                  <span
                                    class={`at-ws-chip${hueClass(node().workspace.tone)}`}
                                    title={workspaceTitle(node().workspace.kind, node().workspace.directory)}
                                  >
                                    <ctx.ui.Icon name={workspaceIcon(node().workspace.kind)} size="small" />
                                    <span>{node().workspace.label}</span>
                                  </span>
                                </div>
                              </Show>

                              <Show when={node().totalTokens > 0 || nodeShare() || showNodeCost()}>
                                <div class="at-node-usage">
                                  <Show when={node().totalTokens > 0 || nodeShare()} fallback={<span />}>
                                    <span class="at-node-tokens" title={shareRatio(nodeShare())}>
                                      <Show when={node().totalTokens > 0}>
                                        <span>{ctx.t("unit.tokens", { value: formatTokenCount(node().totalTokens) })}</span>
                                      </Show>
                                      <Show when={nodeShare()}>
                                        {(share) => (
                                          <>
                                            <Show when={node().totalTokens > 0}>
                                              <span aria-hidden="true">{"·"}</span>
                                            </Show>
                                            <span class="at-node-share">{`${share().percent}%`}</span>
                                          </>
                                        )}
                                      </Show>
                                    </span>
                                  </Show>
                                  <Show when={showNodeCost()}>
                                    <span
                                      class="at-node-cost"
                                      data-billing={node().billing}
                                      title={node().billing === "reference" ? ctx.t("cost.reference.tip") : undefined}
                                    >
                                      <Show
                                        when={node().billing === "plan"}
                                        fallback={
                                          <>
                                            <span class="at-node-cost-amount">{formatCost(node().cost)}</span>
                                            <Show when={billingTagLabel(node())}>
                                              {(tag) => (
                                                <span class="at-cost-tag" data-billing={node().billing}>
                                                  {tag()}
                                                </span>
                                              )}
                                            </Show>
                                          </>
                                        }
                                      >
                                        {ctx.t("cost.plan")}
                                      </Show>
                                    </span>
                                  </Show>
                                </div>
                              </Show>

                              <div class="at-node-foot">
                                <span class="at-status-chip">
                                  <span class="at-status-dot" data-status={node().status} />
                                  {statusLabel(node().status)}
                                </span>
                                <span class="at-node-meta">
                                  <Show when={node().children.length > 0}>
                                    <span>{ctx.plural("node.childrenCount", node().children.length)}</span>
                                  </Show>
                                  <span>{formatDuration(node().durationMs)}</span>
                                </span>
                              </div>
                            </div>
                          </div>
                        )
                      }}
                    </For>
                  </div>
                </Show>

                <Show when={graph().stats.total === 1 && filter() === "all"}>
                  <div class="at-empty-banner">
                    <span class="at-empty-title">{ctx.t("empty.soloTitle")}</span>
                    <span class="at-empty-body">{ctx.t("empty.soloBody")}</span>
                  </div>
                </Show>

                <Show when={(layout()?.nodes.length ?? 0) > 0}>
                  <div class="at-canvas-hint">{ctx.t("node.doubleClickHint")}</div>
                </Show>
              </div>

              <Show when={selectedNode() || selectedEdge()}>
                <aside class="at-inspector">
                  <div class="at-inspector-head">
                    <span class="at-inspector-heading">
                      {selectedNode() ? ctx.t("inspector.nodeTitle") : ctx.t("inspector.edgeTitle")}
                    </span>
                    <button
                      type="button"
                      class="at-icon-btn"
                      aria-label={ctx.t("inspector.close")}
                      onClick={() => setSelection(null)}
                    >
                      <ctx.ui.Icon name="close-small" size="small" />
                    </button>
                  </div>

                  <div class="at-inspector-scroll" data-scrollable="">
                    <Show when={selectedNode()}>
                      {(node) => {
                        const parentEdge = () => graph().edgeByChild.get(node().id)
                        const parentHasMore = () => {
                          const pid = node().parentID
                          return Boolean(pid && data().session.message.more(pid))
                        }
                        const childNodes = () =>
                          node()
                            .children.map((cid) => graph().nodes.get(cid))
                            .filter((item): item is TopologyNode => item !== undefined)

                        return (
                          <>
                            <div class="at-hero-card">
                              <div class="at-node-tags">
                                <span class="at-pill" data-kind={node().isRoot ? "root" : "agent"}>
                                  {nodeRoleLabel(node())}
                                </span>
                                <span class="at-status-chip">
                                  <span class="at-status-dot" data-status={node().status} />
                                  {statusLabel(node().status)}
                                </span>
                                <Show when={node().isCurrent}>
                                  <span class="at-pill" data-kind="current">
                                    {ctx.t("node.current")}
                                  </span>
                                </Show>
                              </div>
                              <div class="at-hero-title">{node().title}</div>
                              <div class="at-hero-actions">
                                <button
                                  type="button"
                                  class="at-primary-btn"
                                  disabled={node().isCurrent}
                                  onClick={() => openSession(node().id)}
                                >
                                  <ctx.ui.Icon name="arrow-up-right" size="small" />
                                  {node().isCurrent ? ctx.t("inspector.alreadyHere") : ctx.t("inspector.openSession")}
                                </button>
                                <Show when={node().parentID}>
                                  {(pid) => (
                                    <button
                                      type="button"
                                      class="at-icon-btn"
                                      onClick={() => {
                                        setSelection({ kind: "node", id: pid() })
                                        focusNode(pid())
                                      }}
                                    >
                                      {ctx.t("inspector.openParent")}
                                    </button>
                                  )}
                                </Show>
                              </div>
                            </div>

                            <dl class="at-kv-list">
                              <dt>{ctx.t("inspector.meta.level")}</dt>
                              <dd>
                                {node().isRoot
                                  ? ctx.t("inspector.meta.levelRoot")
                                  : ctx.t("inspector.meta.levelChild", { depth: node().depth })}
                              </dd>

                              <Show when={node().workspace.directory}>
                                {(directory) => (
                                  <>
                                    <dt>{ctx.t("inspector.meta.workspace")}</dt>
                                    <dd class="at-kv-workspace">
                                      <span>{workspaceKindLabel(node().workspace.kind)}</span>
                                      <span class="at-kv-path at-kv-mono" title={directory()}>
                                        {directory()}
                                      </span>
                                    </dd>
                                  </>
                                )}
                              </Show>

                              <Show when={node().model}>
                                {(model) => (
                                  <>
                                    <dt>{ctx.t("inspector.meta.model")}</dt>
                                    <dd class="at-kv-mono" title={model()}>
                                      {model()}
                                    </dd>
                                    <dt>{ctx.t("inspector.meta.effort")}</dt>
                                    <dd class="at-kv-mono">{effortLabel(node().variant)}</dd>
                                  </>
                                )}
                              </Show>

                              <dt>{ctx.t("inspector.meta.duration")}</dt>
                              <dd class="at-kv-mono">{formatDuration(node().durationMs)}</dd>

                              <dt>{ctx.t("inspector.meta.created")}</dt>
                              <dd class="at-kv-mono">{formatClock(node().created, ctx.locale.locale())}</dd>

                              <Show when={hasNodeCost(node())}>
                                <dt>{ctx.t("inspector.meta.cost")}</dt>
                                <dd
                                  class={node().billing === "plan" ? undefined : "at-kv-cost"}
                                  title={node().billing === "reference" ? ctx.t("cost.reference.tip") : undefined}
                                >
                                  <Show
                                    when={node().billing === "plan"}
                                    fallback={
                                      <>
                                        <span class="at-kv-mono">{formatCost(node().cost)}</span>
                                        <Show when={billingTagLabel(node())}>
                                          {(tag) => (
                                            <span class="at-cost-tag" data-billing={node().billing}>
                                              {tag()}
                                            </span>
                                          )}
                                        </Show>
                                      </>
                                    }
                                  >
                                    {ctx.t("cost.plan")}
                                  </Show>
                                </dd>
                              </Show>

                              <Show when={formatTokens(node().tokens) !== "—"}>
                                <dt>{ctx.t("inspector.meta.tokens")}</dt>
                                <dd class="at-kv-mono">{formatTokens(node().tokens)}</dd>
                              </Show>

                              <Show when={shares().get(node().id)}>
                                {(share) => (
                                  <>
                                    <dt>{ctx.t("inspector.meta.tokenShare")}</dt>
                                    <dd class="at-kv-mono" title={shareRatio(share())}>
                                      {`${share().percent}% (${shareRatio(share())})`}
                                    </dd>
                                  </>
                                )}
                              </Show>

                              <dt>{ctx.t("inspector.meta.sessionId")}</dt>
                              <dd>
                                <span class="at-id-row">
                                  <span class="at-id-text at-kv-mono" title={node().id}>
                                    {node().id}
                                  </span>
                                  <button
                                    type="button"
                                    class="at-node-jump"
                                    aria-label={ctx.t("inspector.copyId")}
                                    title={copiedId() === node().id ? ctx.t("inspector.copied") : ctx.t("inspector.copyId")}
                                    onClick={() => void handleCopySessionID(node().id)}
                                  >
                                    <ctx.ui.Icon
                                      name={copiedId() === node().id ? "check-small" : "outline-copy"}
                                      size="small"
                                    />
                                  </button>
                                </span>
                              </dd>
                            </dl>

                            <Show when={!node().isRoot}>
                              <section class="at-section">
                                <div class="at-section-head">
                                  <h3 class="at-section-title">{ctx.t("inspector.section.fromParent")}</h3>
                                  <Show when={parentHasMore()}>
                                    <button
                                      type="button"
                                      class="at-link-btn"
                                      disabled={loadingMoreFor() === node().parentID}
                                      onClick={() => {
                                        const pid = node().parentID
                                        if (pid) void loadOlderParentMessages(pid)
                                      }}
                                    >
                                      {loadingMoreFor() === node().parentID
                                        ? ctx.t("inspector.loadingMore")
                                        : ctx.t("inspector.loadMoreParent")}
                                    </button>
                                  </Show>
                                </div>
                                <Show
                                  when={(parentEdge()?.events.length ?? 0) > 0}
                                  fallback={<p class="at-muted">{ctx.t("inspector.noParentComm")}</p>}
                                >
                                  <div class="at-comm-list">
                                    <For each={parentEdge()!.events}>{(ev) => renderCommCard(ev)}</For>
                                  </div>
                                </Show>
                              </section>
                            </Show>

                            <section class="at-section">
                              <h3 class="at-section-title">
                                {ctx.plural("inspector.section.children", childNodes().length)}
                              </h3>
                              <Show
                                when={childNodes().length > 0}
                                fallback={<p class="at-muted">{ctx.t("inspector.noChildren")}</p>}
                              >
                                <div class="at-comm-list">
                                  <For each={childNodes()}>
                                    {(child) => (
                                      <div
                                        class="at-child-row"
                                        role="button"
                                        tabIndex={0}
                                        onClick={() => {
                                          setSelection({ kind: "node", id: child.id })
                                          focusNode(child.id)
                                        }}
                                        onKeyDown={(event) => {
                                          if (event.key === "Enter" || event.key === " ") {
                                            event.preventDefault()
                                            setSelection({ kind: "node", id: child.id })
                                            focusNode(child.id)
                                          }
                                        }}
                                      >
                                        <div class="at-child-main">
                                          <span class="at-status-dot" data-status={child.status} />
                                          <span class="at-child-title" title={child.title}>
                                            {child.title}
                                          </span>
                                        </div>
                                        <span class="at-child-sub">{nodeRoleLabel(child)}</span>
                                        <button
                                          type="button"
                                          class="at-node-jump"
                                          aria-label={ctx.t("node.openSession")}
                                          title={ctx.t("node.openSession")}
                                          onClick={(event) => {
                                            event.stopPropagation()
                                            openSession(child.id)
                                          }}
                                        >
                                          <ctx.ui.Icon name="arrow-up-right" size="small" />
                                        </button>
                                      </div>
                                    )}
                                  </For>
                                </div>
                              </Show>
                            </section>

                            <Show when={node().handoffs.length > 0}>
                              <section class="at-section">
                                <h3 class="at-section-title">{ctx.t("inspector.section.handoffs")}</h3>
                                <div class="at-comm-list">
                                  <For each={node().handoffs}>{(ev) => renderCommCard(ev)}</For>
                                </div>
                              </section>
                            </Show>
                          </>
                        )
                      }}
                    </Show>

                    <Show when={selectedEdge()}>
                      {(edge) => {
                        const parentNode = () => graph().nodes.get(edge().parentID)
                        const childNode = () => graph().nodes.get(edge().childID)
                        const parentHasMore = () => data().session.message.more(edge().parentID)

                        return (
                          <>
                            <div class="at-hero-card">
                              <div class="at-hero-title">
                                {ctx.t("edge.title", {
                                  parent: parentNode()?.title ?? edge().parentID,
                                  child: childNode()?.title ?? edge().childID,
                                })}
                              </div>
                              <div class="at-hero-actions">
                                <button
                                  type="button"
                                  class="at-icon-btn"
                                  onClick={() => openSession(edge().parentID)}
                                >
                                  <ctx.ui.Icon name="arrow-up-right" size="small" />
                                  {ctx.t("inspector.openParent")}
                                </button>
                                <button
                                  type="button"
                                  class="at-primary-btn"
                                  onClick={() => openSession(edge().childID)}
                                >
                                  <ctx.ui.Icon name="arrow-up-right" size="small" />
                                  {ctx.t("inspector.openChild")}
                                </button>
                              </div>
                            </div>

                            <section class="at-section">
                              <div class="at-section-head">
                                <h3 class="at-section-title">
                                  {ctx.plural("inspector.section.edgeEvents", edge().events.length)}
                                </h3>
                                <Show when={parentHasMore()}>
                                  <button
                                    type="button"
                                    class="at-link-btn"
                                    disabled={loadingMoreFor() === edge().parentID}
                                    onClick={() => void loadOlderParentMessages(edge().parentID)}
                                  >
                                    {loadingMoreFor() === edge().parentID
                                      ? ctx.t("inspector.loadingMore")
                                      : ctx.t("inspector.loadMoreParent")}
                                  </button>
                                </Show>
                              </div>

                              <Show
                                when={edge().events.length > 0}
                                fallback={<p class="at-muted">{ctx.t("inspector.noEdgeEvents")}</p>}
                              >
                                <div class="at-comm-list">
                                  <For each={edge().events}>{(ev) => renderCommCard(ev)}</For>
                                </div>
                              </Show>
                            </section>
                          </>
                        )
                      }}
                    </Show>
                  </div>
                </aside>
              </Show>
            </div>
          </>
        )}
      </Show>
    </div>
  )
}
