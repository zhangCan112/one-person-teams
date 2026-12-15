import { For, Show, createMemo, createSignal, onCleanup } from "solid-js"
import { usePlugin } from "@opencode/plugin/gui"
import type definition from "./index"
import {
  billingTagLabel,
  commKindLabel,
  commStateLabel,
  effortLabel,
  hasNodeCost,
  nodeRoleLabel,
  peerDirectionGlyph,
  peerMessageDirections,
  peerRelativePills,
  shareRatio,
  statusLabel,
  workspaceKindLabel,
} from "./labels"
import {
  formatClock,
  formatCost,
  formatDuration,
  formatTokenCount,
  nodeDurationMs,
  sumTokens,
  type CommEvent,
  type TokenShare,
  type TopologyGraph,
  type TopologyNode,
} from "./topology"
import type { Selection } from "./tab"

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

/** One communication record card in the inspector's lists, expandable when its body runs long. */
function CommCard(props: {
  event: CommEvent
  expanded: () => boolean
  onToggle: (eventID: string) => void
  /** Optional direction line, e.g. `Main A → Main B` for a main-agent peer event. */
  direction?: () => string | undefined
}) {
  const ctx = usePlugin<typeof definition>()

  const expanded = () => props.expanded()
  const bodyText = () => props.event.body ?? ""
  const isLong = () => bodyText().length > 260 || bodyText().split("\n").length > 6
  const stateText = () => commStateLabel(ctx.t, props.event.state)
  const timeText = () =>
    props.event.durationMs !== undefined
      ? `${formatClock(props.event.time, ctx.locale.locale())} (${formatDuration(props.event.durationMs)})`
      : formatClock(props.event.time, ctx.locale.locale())

  return (
    <div class="at-comm-card">
      <div class="at-comm-head">
        <span class="at-comm-head-left">
          <span class="at-comm-badge" data-kind={props.event.kind}>
            {commKindLabel(ctx.t, props.event.kind)}
            <Show when={stateText()}>{(st) => <span>{`· ${st()}`}</span>}</Show>
          </span>
          <Show when={props.direction?.()}>
            {(dir) => (
              <span class="at-comm-dir" title={dir()}>
                {dir()}
              </span>
            )}
          </Show>
        </span>
        <span class="at-comm-time">{timeText()}</span>
      </div>
      <Show when={props.event.description}>{(desc) => <div class="at-comm-desc">{desc()}</div>}</Show>
      <Show when={bodyText().length > 0}>
        <pre class="at-comm-body" data-clamped={isLong() && !expanded() ? "true" : undefined}>
          {bodyText()}
        </pre>
        <Show when={isLong()}>
          <button type="button" class="at-link-btn" onClick={() => props.onToggle(props.event.id)}>
            {expanded() ? ctx.t("comm.collapse") : ctx.t("comm.expand")}
          </button>
        </Show>
      </Show>
    </div>
  )
}

/**
 * The cost a node shows: the plan note when its session has no real spend yet, else the dollar amount with its
 * `Actual` / `Ref` tag. The amount's class follows the surface: `amountClass` is `at-node-cost-amount` on node
 * cards and `at-kv-mono` in the inspector's key-value rows.
 */
export function CostReadout(props: { node: () => TopologyNode; amountClass: string }) {
  const ctx = usePlugin<typeof definition>()

  return (
    <Show
      when={props.node().billing === "plan"}
      fallback={
        <>
          <span class={props.amountClass}>{formatCost(props.node().cost)}</span>
          <Show when={billingTagLabel(ctx.t, props.node())}>
            {(tag) => (
              <span class="at-cost-tag" data-billing={props.node().billing}>
                {tag()}
              </span>
            )}
          </Show>
        </>
      }
    >
      {ctx.t("cost.plan")}
    </Show>
  )
}

/** The inspector's "load older parent messages" link, shown only while the parent has more messages to load. */
function LoadMoreParentButton(props: {
  parentID: () => string
  hasMore: () => boolean
  loadingID: () => string | null
  onLoad: (parentID: string) => void
}) {
  const ctx = usePlugin<typeof definition>()

  return (
    <Show when={props.hasMore()}>
      <button
        type="button"
        class="at-link-btn"
        disabled={props.loadingID() === props.parentID()}
        onClick={() => props.onLoad(props.parentID())}
      >
        {props.loadingID() === props.parentID() ? ctx.t("inspector.loadingMore") : ctx.t("inspector.loadMoreParent")}
      </button>
    </Show>
  )
}

/** The inspector drawer over the canvas: the selected node's details, or the selected edge's communication. */
export function AgentTeamInspector(props: {
  /** The full topology of this session's family; the selection is looked up in it. */
  graph: () => TopologyGraph
  /** The current selection; nothing renders without one. */
  selection: () => Selection
  /** Token shares over the full tree, keyed by node id. */
  shares: () => ReadonlyMap<string, TokenShare>
  /** Wall-clock milliseconds refreshed while any node runs, so live durations keep moving. */
  clockNow: () => number
  onSelect: (selection: Selection) => void
  onOpenSession: (sessionID: string) => void
  onFocusNode: (nodeID: string) => void
  /** Whether the parent session has messages older than the loaded ones; no id means no. */
  parentHasMore: (parentID: string | undefined) => boolean
  /** Loads one parent's older messages; the load link's spinner is kept here. */
  onLoadOlderParentMessages: (parentID: string) => Promise<void>
}) {
  const ctx = usePlugin<typeof definition>()

  const [expandedEvents, setExpandedEvents] = createSignal<ReadonlySet<string>>(new Set())
  const [copiedId, setCopiedId] = createSignal<string | null>(null)
  const [loadingMoreFor, setLoadingMoreFor] = createSignal<string | null>(null)

  let copyResetTimer: ReturnType<typeof setTimeout> | undefined

  const selectedNode = createMemo<TopologyNode | null>(() => {
    const sel = props.selection()
    if (!sel || sel.kind !== "node") return null
    return props.graph().nodes.get(sel.id) ?? null
  })

  const selectedEdge = createMemo(() => {
    const sel = props.selection()
    if (!sel || sel.kind !== "edge") return null
    return props.graph().edgeByChild.get(sel.childID) ?? null
  })

  const selectedPeer = createMemo(() => {
    const sel = props.selection()
    if (!sel || sel.kind !== "peer") return null
    return props.graph().pairById.get(sel.pairID) ?? null
  })

  const titleOf = (id: string): string => props.graph().nodes.get(id)?.title ?? id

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

  const loadOlderParentMessages = (parentID: string) => {
    if (!parentID || loadingMoreFor() === parentID) return
    setLoadingMoreFor(parentID)
    void props.onLoadOlderParentMessages(parentID).finally(() => {
      if (!ctx.signal.aborted) setLoadingMoreFor(null)
    })
  }

  onCleanup(() => {
    if (copyResetTimer) clearTimeout(copyResetTimer)
  })

  return (
    <Show when={selectedNode() || selectedEdge() || selectedPeer()}>
      <aside class="at-inspector">
        <div class="at-inspector-head">
          <span class="at-inspector-heading">
            {selectedNode()
              ? ctx.t("inspector.nodeTitle")
              : selectedEdge()
                ? ctx.t("inspector.edgeTitle")
                : ctx.t("inspector.peerTitle")}
          </span>
          <button
            type="button"
            class="at-icon-btn"
            aria-label={ctx.t("inspector.close")}
            onClick={() => props.onSelect(null)}
          >
            <ctx.ui.Icon name="close-small" size="small" />
          </button>
        </div>

        <div class="at-inspector-scroll" data-scrollable="">
          <Show when={selectedNode()}>
            {(node) => {
              const parentEdge = () => props.graph().edgeByChild.get(node().id)
              const parentHasMore = () => props.parentHasMore(node().parentID)
              const childNodes = () =>
                node()
                  .children.map((cid) => props.graph().nodes.get(cid))
                  .filter((item): item is TopologyNode => item !== undefined)
              const relatedPairs = () =>
                props
                  .graph()
                  .peerPairs.filter((pair) => pair.aID === node().id || pair.bID === node().id)
                  .sort((a, b) => b.lastTime - a.lastTime || a.id.localeCompare(b.id))

              return (
                <>
                  <div class="at-hero-card">
                    <div class="at-node-tags">
                      <span class="at-pill" data-kind={node().isMain ? "root" : "agent"}>
                        {nodeRoleLabel(ctx.t, node())}
                      </span>
                      <span class="at-status-chip">
                        <span class="at-status-dot" data-status={node().status} />
                        {statusLabel(ctx.t, node().status)}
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
                        onClick={() => props.onOpenSession(node().id)}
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
                              props.onSelect({ kind: "node", id: pid() })
                              props.onFocusNode(pid())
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
                      {node().isMain
                        ? ctx.t("inspector.meta.levelRoot")
                        : ctx.t("inspector.meta.levelChild", { depth: node().depth })}
                    </dd>

                    <Show when={node().workspace.directory}>
                      {(directory) => (
                        <>
                          <dt>{ctx.t("inspector.meta.workspace")}</dt>
                          <dd class="at-kv-workspace">
                            <span>{workspaceKindLabel(ctx.t, node().workspace.kind)}</span>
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
                          <dd class="at-kv-mono">{effortLabel(ctx.t, node().variant)}</dd>
                        </>
                      )}
                    </Show>

                    <dt>{ctx.t("inspector.meta.duration")}</dt>
                    <dd class="at-kv-mono">{formatDuration(nodeDurationMs(node(), props.clockNow()))}</dd>

                    <dt>{ctx.t("inspector.meta.created")}</dt>
                    <dd class="at-kv-mono">{formatClock(node().created, ctx.locale.locale())}</dd>

                    <Show when={hasNodeCost(node())}>
                      <dt>{ctx.t("inspector.meta.cost")}</dt>
                      <dd
                        class={node().billing === "plan" ? undefined : "at-kv-cost"}
                        title={node().billing === "reference" ? ctx.t("cost.reference.tip") : undefined}
                      >
                        <CostReadout node={node} amountClass="at-kv-mono" />
                      </dd>
                    </Show>

                    <Show when={formatTokenCount(sumTokens(node().tokens)) !== "—"}>
                      <dt>{ctx.t("inspector.meta.tokens")}</dt>
                      <dd class="at-kv-mono">{formatTokenCount(sumTokens(node().tokens))}</dd>
                    </Show>

                    <Show when={props.shares().get(node().id)}>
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

                  <Show when={!node().isMain}>
                    <section class="at-section">
                      <div class="at-section-head">
                        <h3 class="at-section-title">{ctx.t("inspector.section.fromParent")}</h3>
                        <LoadMoreParentButton
                          parentID={() => node().parentID ?? ""}
                          hasMore={parentHasMore}
                          loadingID={loadingMoreFor}
                          onLoad={loadOlderParentMessages}
                        />
                      </div>
                      <Show
                        when={(parentEdge()?.events.length ?? 0) > 0}
                        fallback={<p class="at-muted">{ctx.t("inspector.noParentComm")}</p>}
                      >
                        <div class="at-comm-list">
                          <For each={parentEdge()!.events}>
                            {(ev) => (
                              <CommCard
                                event={ev}
                                expanded={() => expandedEvents().has(ev.id)}
                                onToggle={toggleExpanded}
                              />
                            )}
                          </For>
                        </div>
                      </Show>
                    </section>
                  </Show>

                  <Show when={node().isMain}>
                    <section class="at-section">
                      <h3 class="at-section-title">
                        {ctx.t("inspector.section.peerRelations", { count: relatedPairs().length })}
                      </h3>
                      <Show
                        when={relatedPairs().length > 0}
                        fallback={<p class="at-muted">{ctx.t("inspector.noPeerRelations")}</p>}
                      >
                        <div class="at-comm-list">
                          <For each={relatedPairs()}>
                            {(pair) => {
                              const other = () =>
                                props.graph().nodes.get(pair.aID === node().id ? pair.bID : pair.aID)
                              const pills = () => peerRelativePills(ctx.t, pair, node().id)
                              return (
                                <button
                                  type="button"
                                  class="at-peer-row"
                                  title={ctx.t("peer.inspect", {
                                    a: titleOf(pair.aID),
                                    b: titleOf(pair.bID),
                                  })}
                                  onClick={() => props.onSelect({ kind: "peer", pairID: pair.id })}
                                >
                                  <span class="at-peer-top">
                                    <span class="at-peer-glyph">
                                      {peerDirectionGlyph(pair, node().id)}
                                    </span>
                                    <span class="at-peer-name">
                                      {other()?.title ?? (pair.aID === node().id ? pair.bID : pair.aID)}
                                    </span>
                                    <Show when={other()}>
                                      {(target) => <span class="at-status-dot" data-status={target().status} />}
                                    </Show>
                                  </span>
                                  <span class="at-peer-pills">
                                    <For each={pills()}>
                                      {(pill) => (
                                        <span class="at-peer-pill" data-kind={pill.kind}>
                                          {pill.label}
                                        </span>
                                      )}
                                    </For>
                                  </span>
                                </button>
                              )
                            }}
                          </For>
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
                                props.onSelect({ kind: "node", id: child.id })
                                props.onFocusNode(child.id)
                              }}
                              onKeyDown={(event) => {
                                if (event.key === "Enter" || event.key === " ") {
                                  event.preventDefault()
                                  props.onSelect({ kind: "node", id: child.id })
                                  props.onFocusNode(child.id)
                                }
                              }}
                            >
                              <div class="at-child-main">
                                <span class="at-status-dot" data-status={child.status} />
                                <span class="at-child-title" title={child.title}>
                                  {child.title}
                                </span>
                              </div>
                              <span class="at-child-sub">{nodeRoleLabel(ctx.t, child)}</span>
                              <button
                                type="button"
                                class="at-node-jump"
                                aria-label={ctx.t("node.openSession")}
                                title={ctx.t("node.openSession")}
                                onClick={(event) => {
                                  event.stopPropagation()
                                  props.onOpenSession(child.id)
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
                        <For each={node().handoffs}>
                          {(ev) => (
                            <CommCard
                              event={ev}
                              expanded={() => expandedEvents().has(ev.id)}
                              onToggle={toggleExpanded}
                            />
                          )}
                        </For>
                      </div>
                    </section>
                  </Show>
                </>
              )
            }}
          </Show>

          <Show when={selectedEdge()}>
            {(edge) => {
              const parentNode = () => props.graph().nodes.get(edge().parentID)
              const childNode = () => props.graph().nodes.get(edge().childID)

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
                        onClick={() => props.onOpenSession(edge().parentID)}
                      >
                        <ctx.ui.Icon name="arrow-up-right" size="small" />
                        {ctx.t("inspector.openParent")}
                      </button>
                      <button
                        type="button"
                        class="at-primary-btn"
                        onClick={() => props.onOpenSession(edge().childID)}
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
                      <LoadMoreParentButton
                        parentID={() => edge().parentID}
                        hasMore={() => props.parentHasMore(edge().parentID)}
                        loadingID={loadingMoreFor}
                        onLoad={loadOlderParentMessages}
                      />
                    </div>

                    <Show
                      when={edge().events.length > 0}
                      fallback={<p class="at-muted">{ctx.t("inspector.noEdgeEvents")}</p>}
                    >
                      <div class="at-comm-list">
                        <For each={edge().events}>
                          {(ev) => (
                            <CommCard
                              event={ev}
                              expanded={() => expandedEvents().has(ev.id)}
                              onToggle={toggleExpanded}
                            />
                          )}
                        </For>
                      </div>
                    </Show>
                  </section>
                </>
              )
            }}
          </Show>

          <Show when={selectedPeer()}>
            {(pair) => {
              const aNode = () => props.graph().nodes.get(pair().aID)
              const bNode = () => props.graph().nodes.get(pair().bID)
              const bidirectional = () =>
                Boolean(pair().spawnEdge?.bidirectional || pair().messageEdge?.bidirectional)
              const pairTitle = () => {
                const spawn = pair().spawnEdge
                if (spawn) {
                  return ctx.t("edge.title", { parent: titleOf(spawn.fromID), child: titleOf(spawn.toID) })
                }
                if (bidirectional()) {
                  return ctx.t("peer.titleBidirectional", { a: titleOf(pair().aID), b: titleOf(pair().bID) })
                }
                const first = pair().events[0]
                return first
                  ? ctx.t("edge.title", { parent: titleOf(first.fromID), child: titleOf(first.toID) })
                  : ctx.t("peer.titleBidirectional", { a: titleOf(pair().aID), b: titleOf(pair().bID) })
              }
              const messageDirections = () => peerMessageDirections(ctx.t, pair(), titleOf)
              const firstTime = () => pair().events[0]?.time
              const lastTime = () => pair().events[pair().events.length - 1]?.time

              return (
                <>
                  <div class="at-hero-card">
                    <div class="at-node-tags at-hero-pills">
                      <Show when={pair().spawnCount > 0}>
                        <span class="at-peer-pill" data-kind="spawn">
                          {ctx.t("peer.spawnCount", { count: pair().spawnCount })}
                        </span>
                      </Show>
                      <Show when={pair().messageCount > 0}>
                        <span class="at-peer-pill" data-kind="message">
                          {ctx.t("peer.messageCountPill", { count: pair().messageCount })}
                        </span>
                      </Show>
                      <Show when={bidirectional()}>
                        <span class="at-pill" data-kind="agent">
                          {ctx.t("peer.bidirectional")}
                        </span>
                      </Show>
                      <span class="at-pill" data-kind="root">
                        {ctx.t("inspector.peerTitle")}
                      </span>
                    </div>
                    <div class="at-hero-title">{pairTitle()}</div>
                    <div class="at-hero-actions">
                      <Show when={aNode()}>
                        {(node) => (
                          <button
                            type="button"
                            class="at-secondary-btn"
                            onClick={() => props.onOpenSession(node().id)}
                          >
                            <ctx.ui.Icon name="arrow-up-right" size="small" />
                            {ctx.t("inspector.openMain", { main: node().title })}
                          </button>
                        )}
                      </Show>
                      <Show when={bNode()}>
                        {(node) => (
                          <button
                            type="button"
                            class="at-primary-btn"
                            onClick={() => props.onOpenSession(node().id)}
                          >
                            <ctx.ui.Icon name="arrow-up-right" size="small" />
                            {ctx.t("inspector.openMain", { main: node().title })}
                          </button>
                        )}
                      </Show>
                    </div>
                  </div>

                  <dl class="at-kv-list">
                    <Show when={pair().spawnEdge}>
                      {(edge) => (
                        <>
                          <dt>{ctx.t("inspector.meta.spawn")}</dt>
                          <dd class="at-kv-mono at-kv-lines">
                            <span>
                              {ctx.t("peer.direction", {
                                from: titleOf(edge().fromID),
                                to: titleOf(edge().toID),
                              })}
                              {` · ${formatClock(edge().events[0]?.time ?? 0, ctx.locale.locale())}`}
                            </span>
                          </dd>
                        </>
                      )}
                    </Show>
                    <Show when={pair().messageCount > 0}>
                      <dt>{ctx.t("inspector.meta.messageDirections")}</dt>
                      <dd class="at-kv-lines">
                        <For each={messageDirections()}>{(line) => <span>{line}</span>}</For>
                      </dd>
                    </Show>
                    <dt>{ctx.t("inspector.meta.firstRecord")}</dt>
                    <dd class="at-kv-mono">
                      {firstTime() !== undefined ? formatClock(firstTime()!, ctx.locale.locale()) : "—"}
                    </dd>
                    <dt>{ctx.t("inspector.meta.lastRecord")}</dt>
                    <dd class="at-kv-mono">
                      {lastTime() !== undefined ? formatClock(lastTime()!, ctx.locale.locale()) : "—"}
                    </dd>
                  </dl>

                  <section class="at-section">
                    <h3 class="at-section-title">
                      {ctx.plural("inspector.section.peerRecords", pair().events.length)}
                    </h3>
                    <Show
                      when={pair().events.length > 0}
                      fallback={<p class="at-muted">{ctx.t("inspector.noPeerRecords")}</p>}
                    >
                      <div class="at-comm-list">
                        <For each={pair().events}>
                          {(ev) => (
                            <CommCard
                              event={ev}
                              direction={() =>
                                ctx.t("peer.direction", {
                                  from: titleOf(ev.fromID),
                                  to: titleOf(ev.toID),
                                })
                              }
                              expanded={() => expandedEvents().has(ev.id)}
                              onToggle={toggleExpanded}
                            />
                          )}
                        </For>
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
  )
}
