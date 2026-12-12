import { For, Show, createSignal, createUniqueId, onCleanup, onMount } from "solid-js"
import { usePlugin } from "@opencode/plugin/gui"
import type definition from "./index"
import { CostReadout } from "./inspector"
import {
  edgeBadgeText,
  hasNodeCost,
  hueClass,
  modelLabel,
  nodeRoleLabel,
  shareRatio,
  statusLabel,
  workspaceIcon,
  workspaceTitle,
} from "./labels"
import type { PositionedEdge, PositionedNode, TopologyLayout } from "./layout"
import { formatDuration, formatTokenCount, nodeDurationMs, type TokenShare } from "./topology"
import type { Selection } from "./tab"

/** The topology canvas surface: SVG edges, edge badges, node cards, empty states and the pan / zoom gestures. */
export function AgentTeamCanvas(props: {
  /** The laid-out tree; the stage is sized and placed from it. */
  layout: () => TopologyLayout | null
  /** Token shares over the full tree, keyed by node id. */
  shares: () => ReadonlyMap<string, TokenShare>
  /** The viewport's pan, in CSS pixels. */
  pan: () => { readonly x: number; readonly y: number }
  /** The viewport's zoom factor. */
  zoom: () => number
  /** Seconds counter while any node runs, so live durations keep moving. */
  clockTick: () => number
  /** The current selection, for the edge and node highlights. */
  selection: () => Selection
  /** Whether the solo-session banner shows: exactly one node with no filter on. */
  showSoloBanner: () => boolean
  onSelect: (selection: Selection) => void
  onOpenSession: (sessionID: string) => void
  /** Clears the running-only filter, from the empty state's "show all" button. */
  onShowAll: () => void
  /** Pans the viewport while the user drags the canvas. */
  onPan: (pan: { x: number; y: number }) => void
  /** Zooms by `factor`, keeping `anchor` (canvas-local CSS pixels) fixed when a wheel gesture gives one. */
  onZoom: (factor: number, anchor?: { readonly x: number; readonly y: number }) => void
  /** Fits the tree to the viewport, from double-clicking empty canvas. */
  onFit: () => void
  /** Reports the canvas element's size whenever it resizes. */
  onResize: (size: { readonly width: number; readonly height: number }) => void
}) {
  const ctx = usePlugin<typeof definition>()

  const arrowId = `at-arrow-${createUniqueId()}`
  const arrowActiveId = `at-arrow-active-${createUniqueId()}`
  const arrowErrorId = `at-arrow-error-${createUniqueId()}`

  const [panning, setPanning] = createSignal(false)

  let canvasEl: HTMLDivElement | undefined
  let dragOrigin: { pointerId: number; startX: number; startY: number; panX: number; panY: number } | null = null

  onMount(() => {
    if (!canvasEl || typeof ResizeObserver === "undefined") return
    const update = () => {
      if (!canvasEl) return
      const rect = canvasEl.getBoundingClientRect()
      props.onResize({ width: Math.round(rect.width), height: Math.round(rect.height) })
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(canvasEl)
    onCleanup(() => observer.disconnect())
  })

  const canvasAnchor = (clientX: number, clientY: number): { readonly x: number; readonly y: number } | undefined => {
    if (!canvasEl) return undefined
    const rect = canvasEl.getBoundingClientRect()
    return { x: clientX - rect.left, y: clientY - rect.top }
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
      panX: props.pan().x,
      panY: props.pan().y,
    }
    setPanning(true)
  }

  const handleCanvasPointerMove = (event: PointerEvent) => {
    if (!dragOrigin || dragOrigin.pointerId !== event.pointerId) return
    props.onPan({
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
    props.onZoom(factor, canvasAnchor(event.clientX, event.clientY))
  }

  return (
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
        if (!target?.closest("[data-interactive='true']")) props.onFit()
      }}
    >
      <Show
        when={(props.layout()?.nodes.length ?? 0) > 0}
        fallback={
          <div class="at-center-empty">
            <span>{ctx.t("empty.noRunning")}</span>
            <button type="button" class="at-icon-btn" data-interactive="true" onClick={() => props.onShowAll()}>
              {ctx.t("empty.showAll")}
            </button>
          </div>
        }
      >
        <div
          class="at-stage"
          style={{
            width: `${props.layout()!.width}px`,
            height: `${props.layout()!.height}px`,
            transform: `translate3d(${props.pan().x}px, ${props.pan().y}px, 0) scale(${props.zoom()})`,
          }}
        >
          <svg
            class="at-edges-svg"
            width={props.layout()!.width}
            height={props.layout()!.height}
            viewBox={`0 0 ${props.layout()!.width} ${props.layout()!.height}`}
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

            <For each={props.layout()!.edges}>
              {(item: PositionedEdge) => {
                const isSelected = () => {
                  const sel = props.selection()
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
                      onClick={() => props.onSelect({ kind: "edge", childID: item.edge.childID })}
                    />
                  </g>
                )
              }}
            </For>
          </svg>

          <For each={props.layout()!.edges}>
            {(item: PositionedEdge) => {
              const isSelected = () => {
                const sel = props.selection()
                return sel?.kind === "edge" && sel.childID === item.edge.childID
              }
              const childNode = () => props.layout()?.nodeById.get(item.edge.childID)?.node
              const parentTitle = () =>
                props.layout()?.nodeById.get(item.edge.parentID)?.node.title ?? item.edge.parentID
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
                    props.onSelect({ kind: "edge", childID: item.edge.childID })
                  }}
                >
                  <Show when={item.edge.changesWorkspace}>
                    <ctx.ui.Icon name={workspaceIcon(childNode()?.workspace.kind ?? "other")} size="small" />
                  </Show>
                  {edgeBadgeText(ctx.t, ctx.plural, item.edge)}
                </button>
              )
            }}
          </For>

          <For each={props.layout()!.nodes}>
            {(item: PositionedNode) => {
              const node = () => item.node
              const nodeShare = () => props.shares().get(node().id)
              const isSelected = () => {
                const sel = props.selection()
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
                    props.onSelect({ kind: "node", id: node().id })
                  }}
                  onDblClick={(event) => {
                    event.stopPropagation()
                    props.onOpenSession(node().id)
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault()
                      props.onOpenSession(node().id)
                    } else if (event.key === " ") {
                      event.preventDefault()
                      props.onSelect({ kind: "node", id: node().id })
                    }
                  }}
                >
                  <div class="at-node-head">
                    <div class="at-node-tags">
                      <span
                        class="at-pill"
                        data-kind={node().isRoot ? "root" : "agent"}
                        title={nodeRoleLabel(ctx.t, node())}
                      >
                        {nodeRoleLabel(ctx.t, node())}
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
                        aria-label={node().isCurrent ? ctx.t("node.currentSession") : ctx.t("node.openSession")}
                        disabled={node().isCurrent}
                        onClick={(event) => {
                          event.stopPropagation()
                          props.onOpenSession(node().id)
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
                          title={workspaceTitle(ctx.t, node().workspace.kind, node().workspace.directory)}
                        >
                          <ctx.ui.Icon name={workspaceIcon(node().workspace.kind)} size="small" />
                          <span>{node().workspace.label}</span>
                        </span>
                      </div>
                    </Show>

                    <Show when={node().totalTokens > 0 || nodeShare() || hasNodeCost(node())}>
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
                        <Show when={hasNodeCost(node())}>
                          <span
                            class="at-node-cost"
                            data-billing={node().billing}
                            title={node().billing === "reference" ? ctx.t("cost.reference.tip") : undefined}
                          >
                            <CostReadout node={node} amountClass="at-node-cost-amount" />
                          </span>
                        </Show>
                      </div>
                    </Show>

                    <div class="at-node-foot">
                      <span class="at-status-chip">
                        <span class="at-status-dot" data-status={node().status} />
                        {statusLabel(ctx.t, node().status)}
                      </span>
                      <span class="at-node-meta">
                        <Show when={node().children.length > 0}>
                          <span>{ctx.plural("node.childrenCount", node().children.length)}</span>
                        </Show>
                        <span>{formatDuration(nodeDurationMs(node(), props.clockTick()))}</span>
                      </span>
                    </div>
                  </div>
                </div>
              )
            }}
          </For>
        </div>
      </Show>

      <Show when={props.showSoloBanner()}>
        <div class="at-empty-banner">
          <span class="at-empty-title">{ctx.t("empty.soloTitle")}</span>
          <span class="at-empty-body">{ctx.t("empty.soloBody")}</span>
        </div>
      </Show>

      <Show when={(props.layout()?.nodes.length ?? 0) > 0}>
        <div class="at-canvas-hint">{ctx.t("node.doubleClickHint")}</div>
      </Show>
    </div>
  )
}
