import { For, Show, createMemo, createSignal, onCleanup, onMount } from "solid-js"
import { createKeyed, usePlugin, type MountedSession } from "@opencode/plugin/gui"
import type definition from "./index"
import { AgentTeamCanvas } from "./canvas"
import { hueClass, workspaceTitle } from "./labels"
import { AgentTeamInspector } from "./inspector"
import { layoutTopology } from "./layout"
import { createServerDataSync, createSessionSync } from "./session-sync"
import {
  buildTopology,
  directoryLabel,
  filterTopology,
  formatClock,
  formatCost,
  formatTokenCount,
  tokenShares,
  type CommEvent,
  type FilterMode,
  type TokenShare,
  type TokenShareMode,
} from "./topology"
import {
  FIT_PAD,
  MAX_ZOOM,
  MIN_ZOOM,
  computeFitTransform,
  computeFocusTransform,
  computeZoomTransform,
  type ViewportAlign,
} from "./viewport"

/** One selection: a node to inspect, a parent→child hierarchy edge, or a main-agent peer pair. */
export type Selection =
  | { readonly kind: "node"; readonly id: string }
  | { readonly kind: "edge"; readonly childID: string }
  | { readonly kind: "peer"; readonly pairID: string }
  | null

/** The relation kind emphasized in the canvas, or null for no emphasis. */
export type RelationEmphasis = "hierarchy" | "spawn" | "message" | null

type TimelineScope = "all" | "current"

type RailEvent = {
  readonly event: CommEvent
  readonly pairID: string
  readonly fromTitle: string
  readonly toTitle: string
}

export default function AgentTeamTab(props: { session: MountedSession }) {
  const ctx = usePlugin<typeof definition>()

  const [filter, setFilter] = createSignal<FilterMode>("all")
  const [selection, setSelection] = createSignal<Selection>(null)
  const [syncing, setSyncing] = createSignal(false)
  // Solid stores do not always wake a memo whose builder first read a session before its messages landed; bumping
  // this revision after each sync pass rebuilds the topology once the syncer has finished writing every session.
  const [syncRevision, setSyncRevision] = createSignal(0)
  const [refreshTick, setRefreshTick] = createSignal(0)
  const [clockNow, setClockNow] = createSignal(Date.now())
  const [focusMode, setFocusMode] = createSignal(false)
  const [focusMain, setFocusMain] = createSignal<string | null>(null)
  const [timelineOpen, setTimelineOpen] = createSignal(false)
  const [timelineScope, setTimelineScope] = createSignal<TimelineScope>("all")
  const [emphasis, setEmphasis] = createSignal<RelationEmphasis>(null)

  const [pan, setPan] = createSignal({ x: 24, y: 24 })
  const [zoom, setZoom] = createSignal(1)
  const [canvasSize, setCanvasSize] = createSignal({ width: 0, height: 0 })

  let autoFittedKey = ""

  const data = () => props.session.server.data
  const serverID = () => props.session.server.id
  const sessionID = () => props.session.id
  const sessionKey = () => props.session.key

  const cacheKey = (id: string) => `${serverID()}\n${id}`
  const isAborted = (local: AbortSignal) => ctx.signal.aborted || local.aborted

  // The session family syncer over this session's server store, with its own sync cache.
  const sync = createSessionSync({ client: createServerDataSync(data), keyOf: cacheKey })

  // Sync the session family whenever the routed session changes or the user triggers refresh.
  createKeyed(
    () => `${sessionKey()}#${refreshTick()}`,
    () => {
      const id = sessionID()
      if (!id) return
      const force = refreshTick() > 0
      const controller = new AbortController()
      onCleanup(() => controller.abort())
      if (force) sync.reset()
      const location = props.session.directory ? { directory: props.session.directory } : undefined
      setSyncing(true)
      void sync.syncFamily(id, { location, force, signal: controller.signal }).finally(() => {
        if (isAborted(controller.signal)) return
        setSyncing(false)
        setSyncRevision((revision) => revision + 1)
      })
    },
  )

  const fullGraph = createMemo(() => {
    const id = sessionID()
    void syncRevision()
    if (!id) return null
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

  // Pull newly created subagents, descendants and peer main agents automatically as live SSE events update.
  const liveNodeSignature = createMemo(() => {
    const graph = fullGraph()
    if (!graph) return ""
    return `${serverID()}:${graph.orderedNodeIDs.join(",")}`
  })

  createKeyed(liveNodeSignature, () => {
    const graph = fullGraph()
    if (!graph) return
    const parentIDs = graph.orderedNodeIDs.filter((id) => {
      const node = graph.nodes.get(id)
      return node !== undefined && (node.isMain || node.children.length > 0)
    })
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    void sync.catchUp({ nodeIDs: graph.orderedNodeIDs, parentIDs }, controller.signal).finally(() => {
      if (!isAborted(controller.signal)) setSyncRevision((revision) => revision + 1)
    })
  })

  // Refresh the wall clock once per second only while at least one node is actively running.
  const hasRunning = createMemo(() => (fullGraph()?.stats.running ?? 0) > 0)
  createKeyed(hasRunning, (running) => {
    if (!running) return
    setClockNow(Date.now())
    const timer = setInterval(() => setClockNow(Date.now()), 1_000)
    onCleanup(() => clearInterval(timer))
  })

  const visibleGraph = createMemo(() => {
    const graph = fullGraph()
    if (!graph) return null
    return filterTopology(graph, filter())
  })

  const focusedMainID = createMemo(() => {
    const graph = fullGraph()
    if (!graph) return undefined
    const chosen = focusMain()
    if (chosen && graph.nodes.get(chosen)?.isMain) return chosen
    return graph.mainIDs[0] ?? graph.rootID
  })

  const focusedMain = createMemo(() => {
    const graph = fullGraph()
    const id = focusedMainID()
    return id ? graph?.nodes.get(id) : undefined
  })

  const layout = createMemo(() => {
    const graph = visibleGraph()
    if (!graph) return null
    return layoutTopology(graph, { focusMainID: focusMode() ? focusedMainID() : null })
  })

  const align = (): ViewportAlign => ctx.stores.viewport.value.align
  const shareMode = (): TokenShareMode => ctx.stores.viewport.value.shareMode

  // Percentages always reflect the full tree, unaffected by the "running only" filter or focus mode.
  const shares = createMemo<ReadonlyMap<string, TokenShare>>(() => {
    const graph = fullGraph()
    if (!graph) return new Map()
    return tokenShares(graph, shareMode())
  })

  const railAllEvents = createMemo<RailEvent[]>(() => {
    const graph = fullGraph()
    if (!graph) return []
    return graph.peerEvents.map((event) => {
      const [aID, bID] = event.fromID < event.toID ? [event.fromID, event.toID] : [event.toID, event.fromID]
      const pairID = `${aID}<->${bID}`
      return {
        event,
        pairID: graph.pairById.get(pairID)?.id ?? pairID,
        fromTitle: graph.nodes.get(event.fromID)?.title ?? event.fromID,
        toTitle: graph.nodes.get(event.toID)?.title ?? event.toID,
      }
    })
  })

  const railEvents = createMemo(() => {
    const all = railAllEvents()
    if (timelineScope() !== "current") return all
    const subject = focusedMainID()
    if (!subject) return all
    return all.filter(({ event }) => event.fromID === subject || event.toID === subject)
  })

  const hierarchyRelationCount = createMemo(() => fullGraph()?.edges.length ?? 0)
  const spawnRelationCount = createMemo(
    () => fullGraph()?.peerEvents.filter((event) => event.kind === "spawn").length ?? 0,
  )
  const messageRelationCount = createMemo(
    () => fullGraph()?.peerEvents.filter((event) => event.kind === "message").length ?? 0,
  )

  const handleSelect = (next: Selection) => {
    setSelection(next)
    if (next?.kind === "node") {
      const node = fullGraph()?.nodes.get(next.id)
      if (node?.isMain) setFocusMain(node.id)
    }
  }

  const fitToView = (targetAlign: ViewportAlign = align()) => {
    const lay = layout()
    const size = canvasSize()
    if (!lay || lay.nodes.length === 0 || size.width <= 0 || size.height <= 0) return

    const next = computeFitTransform(lay, size, targetAlign, { minZoom: MIN_ZOOM, maxZoom: 1, pad: FIT_PAD })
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
    const next = computeFocusTransform(lay, size, nodeID, zoom())
    if (!next) return
    setZoom(next.zoom)
    setPan({ x: next.x, y: next.y })
  }

  onMount(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && selection() !== null) {
        setSelection(null)
      }
    }
    window.addEventListener("keydown", onKeyDown)
    onCleanup(() => window.removeEventListener("keydown", onKeyDown))
  })

  // Auto-fit once per (root session, filter mode, focus target) when canvas dimensions are ready.
  createKeyed(
    () => {
      const lay = layout()
      const size = canvasSize()
      const root = fullGraph()?.rootID ?? ""
      if (!lay || lay.nodes.length === 0 || size.width <= 0 || size.height <= 0) return ""
      const focusKey = focusMode() ? `focus:${focusedMainID() ?? ""}` : "all"
      return `${root}|${filter()}|${focusKey}|${lay.nodes.length > 1 ? "multi" : "single"}`
    },
    (fitKey) => {
      if (!fitKey || fitKey === autoFittedKey) return
      autoFittedKey = fitKey
      fitToView()
    },
  )

  // Reset inspector selection and focus target when navigating to a different root session family.
  createKeyed(
    () => fullGraph()?.rootID ?? "",
    () => {
      setSelection(null)
      setFocusMain(null)
    },
  )

  const openSession = (targetSessionID: string) => {
    if (!targetSessionID) return
    ctx.tabs.open({ server: serverID(), id: targetSessionID }, { focus: true })
  }

  const zoomAt = (factor: number, anchor?: { readonly x: number; readonly y: number }) => {
    const lay = layout()
    if (!lay) return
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
      pad: FIT_PAD,
    })
    if (next.zoom === zoom() && next.x === currentPan.x && next.y === currentPan.y) return
    setPan({ x: next.x, y: next.y })
    setZoom(next.zoom)
  }

  const toggleEmphasis = (kind: Exclude<RelationEmphasis, null>) => {
    setEmphasis((prev) => (prev === kind ? null : kind))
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
                    <span class="at-stat at-ws-legend" title={workspaceTitle(ctx.t, "main", directory())}>
                      <ctx.ui.Icon name="workspace" size="small" />
                      <span class="at-ws-label">{directoryLabel(directory())}</span>
                    </span>
                  )}
                </Show>
                <For each={visibleGraph()?.workspaces}>
                  {(workspace) => (
                    <span
                      class={`at-stat at-ws-legend${hueClass(workspace.tone)}`}
                      title={workspaceTitle(ctx.t, workspace.kind, workspace.directory)}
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

                <div class="at-legend" role="group" aria-label={ctx.t("toolbar.legend.label")}>
                  <button
                    type="button"
                    class="at-legend-btn"
                    data-active={emphasis() === "hierarchy" ? "true" : undefined}
                    title={ctx.t("toolbar.legend.tip", { kind: ctx.t("toolbar.legend.hierarchy") })}
                    onClick={() => toggleEmphasis("hierarchy")}
                  >
                    <span class="at-legend-swatch" data-kind="hierarchy" aria-hidden="true" />
                    {ctx.t("toolbar.legend.hierarchy")}
                    <b>{hierarchyRelationCount()}</b>
                  </button>
                  <button
                    type="button"
                    class="at-legend-btn"
                    data-active={emphasis() === "spawn" ? "true" : undefined}
                    title={ctx.t("toolbar.legend.tip", { kind: ctx.t("toolbar.legend.spawn") })}
                    onClick={() => toggleEmphasis("spawn")}
                  >
                    <span class="at-legend-swatch" data-kind="spawn" aria-hidden="true" />
                    {ctx.t("toolbar.legend.spawn")}
                    <b>{spawnRelationCount()}</b>
                  </button>
                  <button
                    type="button"
                    class="at-legend-btn"
                    data-active={emphasis() === "message" ? "true" : undefined}
                    title={ctx.t("toolbar.legend.tip", { kind: ctx.t("toolbar.legend.message") })}
                    onClick={() => toggleEmphasis("message")}
                  >
                    <span class="at-legend-swatch" data-kind="message" aria-hidden="true" />
                    {ctx.t("toolbar.legend.message")}
                    <b>{messageRelationCount()}</b>
                  </button>
                </div>

                <div class="at-segmented" role="group" aria-label={ctx.t("toolbar.focus.label")}>
                  <button
                    type="button"
                    class="at-seg-btn"
                    data-active={!focusMode() ? "true" : undefined}
                    title={ctx.t("toolbar.focus.allTip")}
                    onClick={() => setFocusMode(false)}
                  >
                    {ctx.t("toolbar.focus.all")}
                  </button>
                  <button
                    type="button"
                    class="at-seg-btn at-focus-btn"
                    data-active={focusMode() ? "true" : undefined}
                    title={ctx.t("toolbar.focus.oneTip")}
                    onClick={() => setFocusMode(true)}
                  >
                    {ctx.t("toolbar.focus.one", { main: focusedMain()?.title ?? focusedMainID() ?? "" })}
                  </button>
                </div>

                <ctx.ui.Tooltip value={ctx.t("toolbar.timeline.toggleTip")}>
                  <button
                    type="button"
                    class="at-timeline-btn"
                    data-active={timelineOpen() ? "true" : undefined}
                    aria-pressed={timelineOpen()}
                    aria-label={ctx.t("toolbar.timeline")}
                    onClick={() => setTimelineOpen((open) => !open)}
                  >
                    <ctx.ui.Icon name="sidebar" size="small" />
                    <span>{ctx.t("toolbar.timeline")}</span>
                    <b class="at-timeline-count">{graph().peerEvents.length}</b>
                  </button>
                </ctx.ui.Tooltip>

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
              <AgentTeamCanvas
                layout={layout}
                shares={shares}
                pan={pan}
                zoom={zoom}
                clockNow={clockNow}
                selection={selection}
                showSoloBanner={() => graph().stats.total === 1 && filter() === "all"}
                focusedMainID={focusedMainID}
                focusedMainTitle={() => focusedMain()?.title}
                focusMode={focusMode}
                emphasis={emphasis}
                onSelect={handleSelect}
                onOpenSession={openSession}
                onShowAll={() => setFilter("all")}
                onPan={setPan}
                onZoom={zoomAt}
                onFit={() => fitToView()}
                onResize={setCanvasSize}
              />
              <Show when={timelineOpen()}>
                <aside class="at-rail" aria-label={ctx.t("rail.title")}>
                  <div class="at-rail-head">
                    <div class="at-rail-title-row">
                      <span class="at-rail-title">{ctx.t("rail.title")}</span>
                      <span class="at-rail-count">{railAllEvents().length}</span>
                      <button
                        type="button"
                        class="at-icon-btn"
                        aria-label={ctx.t("rail.collapse")}
                        title={ctx.t("rail.collapse")}
                        onClick={() => setTimelineOpen(false)}
                      >
                        <ctx.ui.Icon name="close-small" size="small" />
                      </button>
                    </div>
                    <div class="at-rail-sub">{ctx.plural("rail.events", railAllEvents().length)}</div>
                    <div class="at-segmented at-rail-scope" role="group" aria-label={ctx.t("rail.scope.label")}>
                      <button
                        type="button"
                        class="at-seg-btn"
                        data-active={timelineScope() === "all" ? "true" : undefined}
                        onClick={() => setTimelineScope("all")}
                      >
                        {ctx.t("rail.scope.all")}
                      </button>
                      <button
                        type="button"
                        class="at-seg-btn"
                        data-active={timelineScope() === "current" ? "true" : undefined}
                        title={ctx.t("rail.scope.currentTip")}
                        onClick={() => setTimelineScope("current")}
                      >
                        {ctx.t("rail.scope.current")}
                      </button>
                    </div>
                  </div>
                  <div class="at-rail-list" data-scrollable="">
                    <Show
                      when={railEvents().length > 0}
                      fallback={
                        <p class="at-rail-empty">
                          {timelineScope() === "current" ? ctx.t("rail.empty.current") : ctx.t("rail.empty.all")}
                        </p>
                      }
                    >
                      <For each={railEvents()}>
                        {(item) => {
                          const isSelected = () => {
                            const sel = selection()
                            return sel?.kind === "peer" && sel.pairID === item.pairID
                          }
                          const snippet = () => item.event.description ?? item.event.body ?? ""
                          return (
                            <button
                              type="button"
                              class="at-rail-row"
                              data-interactive="true"
                              data-kind={item.event.kind}
                              data-selected={isSelected() ? "true" : undefined}
                              title={ctx.t("peer.inspect", { a: item.fromTitle, b: item.toTitle })}
                              onClick={() => handleSelect({ kind: "peer", pairID: item.pairID })}
                            >
                              <span class="at-rail-time">
                                {formatClock(item.event.time, ctx.locale.locale())}
                              </span>
                              <span class="at-rail-body">
                                <span class="at-rail-line">
                                  <span class="at-peer-pill" data-kind={item.event.kind}>
                                    <ctx.ui.Icon
                                      name={item.event.kind === "spawn" ? "plus" : "comment"}
                                      size="small"
                                    />
                                    {item.event.kind === "spawn"
                                      ? ctx.t("peer.spawn")
                                      : ctx.t("peer.message")}
                                  </span>
                                  <b class="at-rail-name">{item.fromTitle}</b>
                                  <span class="at-rail-target">
                                    <span class="at-rail-arrow" aria-hidden="true">
                                      {"→"}
                                    </span>
                                    <b class="at-rail-name">{item.toTitle}</b>
                                  </span>
                                </span>
                                <Show when={snippet().length > 0}>
                                  <span class="at-rail-desc">{snippet()}</span>
                                </Show>
                              </span>
                            </button>
                          )
                        }}
                      </For>
                    </Show>
                  </div>
                  <div class="at-rail-foot">{ctx.t("rail.foot")}</div>
                </aside>
              </Show>
              <AgentTeamInspector
                graph={graph}
                selection={selection}
                shares={shares}
                clockNow={clockNow}
                onSelect={handleSelect}
                onOpenSession={openSession}
                onFocusNode={focusNode}
                parentHasMore={(parentID) => Boolean(parentID && data().session.message.more(parentID))}
                onLoadOlderParentMessages={(parentID) =>
                  sync.loadOlderParentMessages(parentID, ctx.signal).finally(() => {
                    if (!ctx.signal.aborted) setSyncRevision((revision) => revision + 1)
                  })
                }
              />
            </div>
          </>
        )}
      </Show>
    </div>
  )
}
