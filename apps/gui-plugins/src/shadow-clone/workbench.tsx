import { For, Show, createMemo, createSignal, onCleanup } from "solid-js"
import { createKeyed, usePlugin, type MountedSession } from "@opencode/plugin/gui"
import type { SessionInfo } from "@opencode/client/promise"
import { ShadowCloneRpc } from "@opt-harness/plugin-shadow-clone/rpc"
import { decodeChanged, decodeModeAnswer, type ShadowCloneSnapshot } from "./codec"
import type definition from "./index"
import { buildWorkbenchModel, formatClock, formatTokenCount, type WorkbenchModel } from "./workbench-model"
import {
  buildTimelineModel,
  formatTimelineDuration,
  isTimelineActive,
  timelineTickLabel,
  type TimelineAttentionItem,
  type TimelineBranch,
  type TimelineBranchEvent,
  type TimelineMainEvent,
  type TimelineModel,
  type TimelineReceipt,
} from "./workbench-timeline"
import { createWorkbenchDataSync, createWorkbenchSync } from "./workbench-sync"

const CLOCK_INTERVAL_MS = 30_000

function collectShadowCloneIDs(snapshot: ShadowCloneSnapshot, sessions: readonly SessionInfo[]): string[] {
  const ids = new Set<string>([snapshot.rootSessionID, ...snapshot.members.map((member) => member.sessionID)])
  const map = new Map<string, SessionInfo>()
  for (const session of sessions) if (session.id) map.set(session.id, session)
  for (const session of sessions) {
    if (!session.id || ids.has(session.id)) continue
    let current: string | undefined = session.id
    const seen = new Set<string>()
    while (current && !seen.has(current)) {
      if (ids.has(current)) {
        ids.add(session.id)
        break
      }
      seen.add(current)
      current = map.get(current)?.parentID ?? undefined
    }
  }
  return [...ids]
}

function formatElapsed(totalMs: number): string {
  const seconds = Math.max(0, Math.floor(totalMs / 1000))
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  const remainder = seconds % 60
  const mm = String(minutes).padStart(2, "0")
  const ss = String(remainder).padStart(2, "0")
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`
}

function alignOf(position: number): "start" | "mid" | "end" {
  return position > 84 ? "end" : position < 14 ? "start" : "mid"
}

export default function ShadowCloneWorkbench(props: { readonly session: MountedSession }) {
  const ctx = usePlugin<typeof definition>()

  const serverID = () => props.session.server.id
  const sessionID = () => props.session.id
  const directory = () => props.session.directory
  const data = () => props.session.server.data
  const locale = () => ctx.locale.locale()

  const [snapshot, setSnapshot] = createSignal<ShadowCloneSnapshot>()
  const [phase, setPhase] = createSignal<"loading" | "ready" | "failed">("loading")
  const [loadError, setLoadError] = createSignal<string>()
  const [refreshTick, setRefreshTick] = createSignal(0)
  const [syncRevision, setSyncRevision] = createSignal(0)
  const [syncing, setSyncing] = createSignal(false)
  const [selectedID, setSelectedID] = createSignal<string>()
  const [clock, setClock] = createSignal(0)

  // Re-attaches when the routed session, its location, connection state or refresh generation changes.
  createKeyed(
    () => `${serverID()}\n${sessionID()}\n${directory()}\n${props.session.server.connected ? "1" : "0"}#${refreshTick()}`,
    () => {
      const targetServer = serverID()
      const targetSession = sessionID()
      const targetDirectory = directory()
      const targetClient = ctx.servers.get(targetServer)?.client
      const controller = new AbortController()
      onCleanup(() => controller.abort())
      setSnapshot(undefined)
      setPhase("loading")
      setLoadError(undefined)
      if (!targetClient) {
        setPhase("failed")
        setLoadError(ctx.t("workbench.error.server"))
        return
      }
      const off = targetClient.rpc(ShadowCloneRpc).events.on("changed", (event) => {
        const changed = decodeChanged(event.data)
        if (!changed?.snapshot) return
        const next = changed.snapshot
        const current = snapshot()
        const matches =
          next.sessionID === targetSession ||
          next.rootSessionID === targetSession ||
          (current !== undefined &&
            (changed.sessionID === current.rootSessionID || next.rootSessionID === current.rootSessionID))
        if (matches) {
          setSnapshot(next)
          setPhase("ready")
        }
      })
      onCleanup(off)
      void (async () => {
        try {
          const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)])
          const raw = await targetClient
            .rpc(ShadowCloneRpc)
            .snapshot({ sessionID: targetSession }, { location: { directory: targetDirectory }, signal })
          if (controller.signal.aborted) return
          const answer = decodeModeAnswer(raw)
          if (!answer?.ok) {
            setPhase("failed")
            setLoadError(answer?.detail ?? ctx.t("workbench.error.load"))
            return
          }
          setSnapshot(answer.snapshot)
          setPhase("ready")
        } catch (error) {
          if (controller.signal.aborted) return
          setPhase("failed")
          setLoadError(error instanceof Error && error.message ? error.message : ctx.t("workbench.error.load"))
        }
      })()
    },
  )

  const sync = createWorkbenchSync({
    client: createWorkbenchDataSync(data),
    keyOf: (id) => `${serverID()}\n${id}`,
  })
  let forceNextSync = false

  const syncKey = createMemo(() => {
    const snap = snapshot()
    if (!snap) return ""
    const memberIDs = snap.members.map((member) => member.sessionID).join(",")
    const sessions = data()
      .session.list()
      .map((session) => `${session.id}:${session.parentID ?? ""}`)
      .join(",")
    return `${snap.rootSessionID}|${memberIDs}|${sessions}`
  })

  // Pulls explicit member sessions and their direct children into the server data store.
  createKeyed(syncKey, () => {
    const snap = snapshot()
    if (!snap) return
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    const force = forceNextSync
    forceNextSync = false
    const ids = collectShadowCloneIDs(snap, data().session.list())
    setSyncing(true)
    void sync
      .syncShadowClone(snap.rootSessionID, ids, {
        location: { directory: directory() },
        force,
        signal: controller.signal,
      })
      .catch(() => undefined)
      .finally(() => {
        if (controller.signal.aborted) return
        setSyncing(false)
        setSyncRevision((value) => value + 1)
      })
  })

  const model = createMemo<WorkbenchModel | undefined>(() => {
    void syncRevision()
    const snap = snapshot()
    if (!snap) return undefined
    const scope = { server: serverID(), directory: directory() }
    const serverData = data()
    return buildWorkbenchModel({
      snapshot: snap,
      currentSessionID: sessionID(),
      sessions: serverData.session.list(),
      statusOf: (id) => serverData.session.status(id),
      messagesOf: (id) => serverData.session.message.list(id),
      priceOf: (ref) => ctx.pricing.get(ref, scope),
      untitledLabel: ctx.t("workbench.untitled"),
    })
  })

  const activeTask = createMemo(() => {
    const current = model()
    return current ? isTimelineActive(current) : false
  })

  // Only a running task advances toward the current time; an ended task stays frozen on its recorded timestamps.
  createKeyed(activeTask, () => {
    const timer = setInterval(() => setClock((value) => value + 1), CLOCK_INTERVAL_MS)
    onCleanup(() => clearInterval(timer))
  })

  const timeline = createMemo<TimelineModel | undefined>(() => {
    const snap = snapshot()
    const current = model()
    if (!snap || !current) return undefined
    if (activeTask()) clock()
    return buildTimelineModel({ model: current, snapshot: snap })
  })

  createKeyed(
    () => snapshot()?.rootSessionID ?? "",
    () => setSelectedID(undefined),
  )

  const selectedBranch = createMemo<TimelineBranch | undefined>(() => {
    const current = timeline()
    if (!current) return undefined
    const chosen = selectedID()
    return (chosen ? current.branchByID.get(chosen) : undefined) ?? current.branches[0]
  })

  const selectBranch = (id: string) => setSelectedID(id)
  const openSession = (id: string) =>
    ctx.tabs.open({ server: serverID(), id }, { focus: true, conversation: true })

  const refresh = () => {
    sync.reset()
    forceNextSync = true
    setRefreshTick((value) => value + 1)
  }

  const liveCount = (current: TimelineModel) =>
    current.branches.filter((branch) => branch.status === "running" || branch.status === "waiting").length

  const mainStatus = (current: TimelineModel) =>
    current.attention.length > 0 ? "waiting" : liveCount(current) > 0 ? "running" : "idle"

  const mainLine = (current: TimelineModel) => {
    if (current.attention.length > 0) return ctx.plural("workbench.timeline.mainLine.needs", current.attention.length)
    const live = liveCount(current)
    if (live > 0) return ctx.plural("workbench.timeline.mainLine.waiting", live)
    return ctx.t("workbench.timeline.mainLine.quiet")
  }

  const kindLabel = (kind: TimelineBranch["kind"]) =>
    ctx.t(kind === "fork" ? "workbench.timeline.kind.fork" : "workbench.timeline.kind.fresh")

  const statusLabel = (branch: TimelineBranch) => {
    if (branch.status === "succeeded") {
      return ctx.t(branch.kind === "fork" ? "workbench.timeline.status.returned" : "workbench.timeline.status.completed")
    }
    return ctx.t(`workbench.timeline.status.${branch.status}`)
  }

  const eventLabel = (event: TimelineBranchEvent) => ctx.t(`workbench.timeline.event.${event.kind}`)

  const mainEventLabel = (event: TimelineMainEvent) => {
    if (event.kind === "fork") return ctx.plural("workbench.timeline.main.forked", event.count ?? 0)
    return ctx.t(
      event.kind === "completion" ? "workbench.timeline.main.completion" : "workbench.timeline.main.message",
    )
  }

  const receiptLabel = (receipt: TimelineReceipt) =>
    ctx.t(
      receipt.kind === "completion" ? "workbench.timeline.packet.completion" : "workbench.timeline.packet.message",
    )

  const gapLabel = (gap: { readonly omittedMs: number }) =>
    ctx.t("workbench.timeline.gap.omitted", { duration: formatTimelineDuration(gap.omittedMs) })

  const gapTitle = (gap: { readonly startAt: number; readonly endAt: number; readonly omittedMs: number }) =>
    ctx.t("workbench.timeline.gap.title", {
      duration: formatTimelineDuration(gap.omittedMs),
      start: formatClock(gap.startAt, locale()),
      end: formatClock(gap.endAt, locale()),
    })

  const gapAlign = (gap: { readonly startRatio: number; readonly endRatio: number }) => {
    const mid = (gap.startRatio + gap.endRatio) / 2
    return mid < 12 ? "start" : mid > 88 ? "end" : "mid"
  }

  // Greedily stack gap badges into rows so neighboring breaks never overlap in the axis.
  const gapBadges = createMemo(() => {
    const current = timeline()
    if (!current) return { rows: 1, items: [] as [] }
    const rowEnds: number[] = []
    const items = current.gaps.map((gap) => {
      const label = gapLabel(gap)
      const mid = (gap.startRatio + gap.endRatio) / 2
      const estimatedWidth = Math.min(18, Math.max(4, label.length * 1.15 + 1.5))
      let row = 0
      while (row < rowEnds.length && mid - estimatedWidth / 2 < rowEnds[row]! + 1) row++
      rowEnds[row] = mid + estimatedWidth / 2
      return {
        gap,
        label,
        mid,
        row,
        align: gapAlign(gap),
      }
    })
    return { rows: Math.max(1, rowEnds.length), items }
  })

  const trackGuides = (current: TimelineModel) => (
    <>
      <For each={current.tickPositions.slice(1, -1)}>
        {(position) => <span class="tmw-grid-line" style={{ left: `${position}%` }} />}
      </For>
      <For each={current.gaps}>
        {(gap) => {
          const width = Math.max(0, gap.endRatio - gap.startRatio)
          return (
            <span class="tmw-gap-band" style={{ left: `${gap.startRatio}%`, width: `${width}%` }} />
          )
        }}
      </For>
    </>
  )

  const attentionLabel = (item: TimelineAttentionItem) => {
    if (item.kind === "failed") return ctx.t("workbench.timeline.attention.failedLabel")
    if (item.kind === "interrupted") return ctx.t("workbench.timeline.attention.interruptedLabel")
    return ctx.t("workbench.timeline.attention.messageLabel")
  }

  const attentionTone = (item: TimelineAttentionItem) => (item.kind === "message" ? "message" : "danger")

  const attentionBody = (item: TimelineAttentionItem) => {
    if (item.content) return item.content
    if (item.kind === "failed") return ctx.t("workbench.timeline.attention.noContentFailed")
    if (item.kind === "interrupted") return ctx.t("workbench.timeline.attention.noContentInterrupted")
    return ctx.t("workbench.timeline.attention.messageLabel")
  }

  const attentionNote = (item: TimelineAttentionItem) => {
    if (item.kind === "failed") return ctx.t("workbench.timeline.attention.failedNote")
    if (item.kind === "interrupted") return ctx.t("workbench.timeline.attention.interruptedNote")
    return ctx.t("workbench.timeline.attention.messageNote")
  }

  const laneNowText = (branch: TimelineBranch) => {
    const latest = branch.events[branch.events.length - 1]
    if (latest?.content && (latest.kind === "message" || latest.kind === "completion")) return latest.content
    if (branch.status === "running") return ctx.t("workbench.timeline.now.running")
    if (branch.status === "waiting") return ctx.t("workbench.timeline.now.waiting")
    if (branch.status === "idle") return ctx.t("workbench.timeline.now.idle")
    if (branch.status === "failed") return ctx.t("workbench.timeline.now.failed")
    if (branch.status === "interrupted") return ctx.t("workbench.timeline.now.interrupted")
    return ctx.t(
      branch.kind === "fork" ? "workbench.timeline.now.returned" : "workbench.timeline.now.completed",
    )
  }

  const laneNowAt = (branch: TimelineBranch) =>
    branch.events[branch.events.length - 1]?.at ?? branch.startAt

  const sourcePill = (branch: TimelineBranch) =>
    ctx.t(branch.kind === "fork" ? "workbench.timeline.kind.fork" : "workbench.timeline.kind.fresh") +
    " · " +
    ctx.t(branch.kind === "fork" ? "workbench.timeline.ghost.fork" : "workbench.timeline.ghost.fresh")

  const sourceDetail = (branch: TimelineBranch) => {
    if (branch.kind === "fork") {
      return branch.boundaryMessageID
        ? ctx.t("workbench.timeline.source.forkBoundary", { boundary: branch.boundaryMessageID })
        : ctx.t("workbench.timeline.source.fork")
    }
    return branch.parentName
      ? ctx.t("workbench.timeline.source.freshFrom", { parent: branch.parentName })
      : ctx.t("workbench.timeline.source.fresh")
  }

  const latestReceipt = (branchID: string): TimelineReceipt | undefined => {
    const list = timeline()?.receipts.filter((receipt) => receipt.branchID === branchID) ?? []
    return list[list.length - 1]
  }

  const isTerminal = (branch: TimelineBranch) =>
    branch.status === "succeeded" || branch.status === "failed" || branch.status === "interrupted"

  const hideLastNode = (branch: TimelineBranch, index: number) => {
    if (!isTerminal(branch) || index !== branch.events.length - 1) return false
    const last = branch.events[index]
    return last !== undefined && Math.abs(last.position - branch.endRatio) < 0.75
  }

  const renderLane = (branch: TimelineBranch, current: TimelineModel) => {
    const attention = branch.status === "waiting" || branch.status === "failed" || branch.status === "interrupted"
    const terminal = isTerminal(branch)
    const beacon = branch.status === "running" || branch.status === "waiting"
    return (
      <button
        type="button"
        class="tmw-lane"
        data-selected={selectedBranch()?.id === branch.id ? "true" : "false"}
        data-attention={attention ? "true" : "false"}
        data-status={branch.status}
        data-archived={branch.archived ? "true" : "false"}
        onClick={() => selectBranch(branch.id)}
      >
        <span class="tmw-lane-label">
          <span class="tmw-glyph" data-kind={branch.kind}>
            <Show
              when={branch.kind === "fork"}
              fallback={<ctx.ui.Icon name={ctx.icons.fresh} size="small" />}
            >
              <ctx.ui.Icon name="fork" size="small" />
            </Show>
          </span>
          <span class="tmw-lane-copy">
            <span class="tmw-lane-title">
              <span class="tmw-lane-name">{branch.name}</span>
              <span class="tmw-kind" data-kind={branch.kind}>
                {kindLabel(branch.kind)}
              </span>
              <Show when={branch.archived}>
                <span class="tmw-archived-chip" title={ctx.t("workbench.timeline.archivedHint")}>
                  <ctx.ui.Icon name="archive" size="small" />
                  {ctx.t("workbench.timeline.archived")}
                </span>
              </Show>
              <span class="tmw-lane-elapsed">{formatElapsed(branch.elapsedMs)}</span>
            </span>
            <Show when={branch.subtitle}>
              <span class="tmw-lane-objective">{branch.subtitle}</span>
            </Show>
            <span class="tmw-lane-now" data-status={branch.status}>
              <i class="tmw-status-dot" data-status={branch.status} />
              <span class="tmw-lane-now-text">{laneNowText(branch)}</span>
              <span class="tmw-lane-now-at">{formatClock(laneNowAt(branch), locale())}</span>
            </span>
          </span>
        </span>
        <span class="tmw-track">
          {trackGuides(current)}
          <Show when={branch.ghost}>
            <span
              class="tmw-ghost"
              data-kind={branch.kind}
              style={{
                left: `${branch.ghostStartRatio}%`,
                width: `${Math.max(0, branch.ghostEndRatio - branch.ghostStartRatio)}%`,
              }}
            >
              <i>{ctx.t(branch.kind === "fork" ? "workbench.timeline.ghost.fork" : "workbench.timeline.ghost.fresh")}</i>
            </span>
          </Show>
          <span
            class="tmw-band"
            data-kind={branch.kind}
            data-status={branch.status}
            style={{
              left: `${branch.startRatio}%`,
              width: `${Math.max(1.5, branch.endRatio - branch.startRatio)}%`,
            }}
          />
          <For each={branch.events}>
            {(event, index) => (
              <>
                <span
                  class="tmw-event-label"
                  data-tone={event.tone}
                  data-align={alignOf(event.position)}
                  data-strong={index() === branch.events.length - 1 ? "true" : "false"}
                  style={{ left: `${event.position}%` }}
                  title={event.content ?? undefined}
                >
                  {eventLabel(event)}
                </span>
                <Show when={!hideLastNode(branch, index())}>
                  <span
                    class="tmw-event-node"
                    data-tone={event.tone}
                    data-last={index() === branch.events.length - 1 ? "true" : "false"}
                    style={{ left: `${event.position}%` }}
                  />
                </Show>
              </>
            )}
          </For>
          <Show when={beacon}>
            <span
              class="tmw-beacon"
              data-status={branch.status}
              data-kind={branch.kind}
              style={{ left: `${branch.status === "waiting" ? branch.endRatio : current.nowRatio}%` }}
            />
          </Show>
          <Show when={terminal}>
            <span class="tmw-cap" data-tone={branch.status === "succeeded" ? "success" : "danger"} style={{ left: `${branch.endRatio}%` }}>
              <Show
                when={branch.status === "succeeded"}
                fallback={<ctx.ui.Icon name="warning" size="small" />}
              >
                <ctx.ui.Icon name="check-small" size="small" />
              </Show>
            </span>
          </Show>
        </span>
      </button>
    )
  }

  return (
    <div class="tmw-root" data-scrollable="">
      <Show
        when={timeline()}
        fallback={
          <div class="tmw-center">
            <Show
              when={phase() === "failed"}
              fallback={
                <>
                  <ctx.ui.Loader />
                  <span>{ctx.t("workbench.loading")}</span>
                </>
              }
            >
              <span>{loadError() ?? ctx.t("workbench.error.load")}</span>
              <button type="button" class="tmw-btn" onClick={refresh}>
                {ctx.t("workbench.retry")}
              </button>
            </Show>
          </div>
        }
      >
        {(current) => (
          <div class="tmw-page">
            <header class="tmw-head">
              <div class="tmw-head-copy">
                <div class="tmw-title-row">
                  <h1 class="tmw-title">{ctx.t("workbench.title")}</h1>
                  <span class="tmw-mode-badge">{ctx.t("workbench.modeBadge")}</span>
                </div>
                <p class="tmw-sub">{ctx.t("workbench.timeline.subtitle")}</p>
              </div>
              <div class="tmw-head-right">
                <span class="tmw-count-chip" data-tone="blue">
                  <i />
                  {ctx.plural("workbench.timeline.count.active", current().counts.active)}
                </span>
                <span class="tmw-count-chip" data-tone="amber">
                  <i />
                  {ctx.plural("workbench.timeline.count.attention", current().counts.attention)}
                </span>
                <span class="tmw-count-chip" data-tone="green">
                  <i />
                  {ctx.plural("workbench.timeline.count.returned", current().counts.returned)}
                </span>
                <span class="tmw-count-chip" data-tone="fork">
                  <i />
                  {ctx.plural("workbench.timeline.count.forks", current().counts.forks)}
                </span>
                <span class="tmw-count-chip" data-tone="fresh">
                  <i />
                  {ctx.plural("workbench.timeline.count.fresh", current().counts.fresh)}
                </span>
                <Show when={syncing()}>
                  <span class="tmw-syncing">{ctx.t("workbench.syncing")}</span>
                </Show>
                <button
                  type="button"
                  class="tmw-icon-btn"
                  aria-label={ctx.t("workbench.refresh")}
                  title={ctx.t("workbench.refresh")}
                  onClick={refresh}
                >
                  <ctx.ui.Icon name="outline-rotate-clockwise" size="small" />
                </button>
              </div>
            </header>

            <div class="tmw-hero">
              <section class="tmw-shield" aria-label={ctx.t("workbench.timeline.shield.title")}>
                <div class="tmw-shield-top">
                  <span class="tmw-shield-icon">
                    <ctx.ui.Icon name="shield" size="small" />
                  </span>
                  <div class="tmw-shield-title">
                    <b>{ctx.t("workbench.timeline.shield.title")}</b>
                    <span>{ctx.t("workbench.timeline.shield.role")}</span>
                  </div>
                  <span class="tmw-shield-quiet">{ctx.t("workbench.timeline.shield.quiet")}</span>
                </div>
                <div class="tmw-shield-stats">
                  <div class="tmw-stat">
                    <b>{current().receipts.length}</b>
                    <span>
                      {ctx.t("workbench.timeline.shield.receiptsLabel")}
                      <em>{ctx.t("workbench.timeline.shield.receiptsHint")}</em>
                    </span>
                  </div>
                  <span class="tmw-stat-sep" />
                  <div class="tmw-stat">
                    <b>{current().branchTokens > 0 ? formatTokenCount(current().branchTokens) : "0"}</b>
                    <span>
                      {ctx.t("workbench.timeline.shield.staysLabel")}
                      <em>{ctx.t("workbench.timeline.shield.staysHint")}</em>
                    </span>
                  </div>
                  <div class="tmw-intake">
                    <div class="tmw-intake-label">{ctx.t("workbench.timeline.shield.gate")}</div>
                    <div class="tmw-packets">
                      <Show
                        when={current().receipts.length > 0}
                        fallback={<span class="tmw-gate-empty">{ctx.t("workbench.timeline.shield.gateEmpty")}</span>}
                      >
                        <For each={current().receipts.slice(-3)}>
                          {(receipt) => (
                            <span
                              class="tmw-packet"
                              data-kind={receipt.kind}
                              data-delivered={receipt.delivered ? "true" : "false"}
                              title={receipt.content ?? receiptLabel(receipt)}
                            >
                              <i />
                              {receiptLabel(receipt)}
                              <Show when={receipt.content}>
                                {(content) => <span class="tmw-packet-preview">{content()}</span>}
                              </Show>
                            </span>
                          )}
                        </For>
                      </Show>
                    </div>
                  </div>
                </div>
              </section>

              <section class="tmw-attn" data-clear={current().attention.length === 0 ? "true" : "false"}>
                <Show
                  when={current().attention.length > 0}
                  fallback={
                    <>
                      <div class="tmw-attn-clear-title">
                        <i class="tmw-status-dot" data-status="succeeded" />
                        {ctx.t("workbench.timeline.attention.clear")}
                      </div>
                      <div class="tmw-attn-clear-text">{ctx.t("workbench.timeline.attention.clearHint")}</div>
                    </>
                  }
                >
                  <div class="tmw-attn-head">
                    <b>{ctx.t("workbench.timeline.attention.title")}</b>
                    <span class="tmw-attn-count">{current().attention.length}</span>
                    <span class="tmw-attn-hint">{ctx.t("workbench.timeline.attention.hint")}</span>
                  </div>
                  <For each={current().attention}>
                    {(item) => (
                      <button type="button" class="tmw-attn-item" onClick={() => selectBranch(item.branchID)}>
                        <span class="tmw-attn-row">
                          <span class="tmw-tag" data-tone={attentionTone(item)}>
                            {attentionLabel(item)}
                          </span>
                          <b>{item.branchName}</b>
                          <span class="tmw-attn-time">{formatClock(item.at, locale())}</span>
                          <span class="tmw-arrow">{"→"}</span>
                        </span>
                        <span class="tmw-attn-q">{attentionBody(item)}</span>
                        <Show when={current().attention.length === 1}>
                          <span class="tmw-attn-note">{attentionNote(item)}</span>
                        </Show>
                      </button>
                    )}
                  </For>
                </Show>
              </section>
            </div>

            <section class="tmw-console" aria-label={ctx.t("workbench.timeline.console.title")}>
              <div class="tmw-console-head">
                <div class="tmw-console-title">
                  <b>{ctx.t("workbench.timeline.console.title")}</b>
                  <span>{ctx.t("workbench.timeline.console.hint")}</span>
                </div>
                <div class="tmw-legend">
                  <span>
                    <i class="tmw-legend-bar" data-kind="fork" />
                    {ctx.t("workbench.timeline.legend.fork")}
                  </span>
                  <span>
                    <i class="tmw-legend-bar" data-kind="fresh" />
                    {ctx.t("workbench.timeline.legend.fresh")}
                  </span>
                  <span>
                    <i class="tmw-legend-dot" data-tone="success" />
                    {ctx.t("workbench.timeline.legend.return")}
                  </span>
                  <span>
                    <i class="tmw-legend-dot" data-tone="waiting" />
                    {ctx.t("workbench.timeline.legend.waiting")}
                  </span>
                  <span>
                    <i class="tmw-legend-gap" />
                    {ctx.t("workbench.timeline.legend.gap")}
                  </span>
                </div>
              </div>
              <div class="tmw-scroll" data-scrollable="">
                <div class="tmw-board">
                  <div
                    class="tmw-axis-row"
                    style={{ height: `${Math.max(42, 20 + gapBadges().rows * 20)}px` }}
                  >
                    <div class="tmw-axis-label">{ctx.t("workbench.timeline.axis.label")}</div>
                    <div class="tmw-axis-track">
                      <For each={current().ticks}>
                        {(_tick, index) => (
                          <span
                            class="tmw-axis-tick"
                            classList={{
                              "tmw-axis-first": index() === 0,
                              "tmw-axis-end":
                                current().ticks.length > 1 && index() === current().ticks.length - 1,
                            }}
                            style={{ left: `${current().tickPositions[index()] ?? 0}%` }}
                          >
                            {timelineTickLabel(current(), index(), locale())}
                          </span>
                        )}
                      </For>
                      <For each={gapBadges().items}>
                        {(badge) => (
                          <span
                            class="tmw-gap-badge"
                            data-align={badge.align}
                            style={{ left: `${badge.mid}%`, top: `${4 + badge.row * 18}px` }}
                            title={gapTitle(badge.gap)}
                          >
                            {badge.label}
                          </span>
                        )}
                      </For>
                    </div>
                  </div>

                  <div class="tmw-main-lane">
                    <div class="tmw-lane-label">
                      <span class="tmw-glyph" data-kind="lead">
                        <ctx.ui.Icon name="branch" size="small" />
                      </span>
                      <div class="tmw-lane-copy">
                        <div class="tmw-lane-title">
                          <span class="tmw-lane-name">{ctx.t("workbench.timeline.main.name")}</span>
                          <span class="tmw-kind" data-kind="lead">
                            {ctx.t("workbench.kind.lead")}
                          </span>
                        </div>
                        <div class="tmw-lane-objective">{ctx.t("workbench.timeline.main.subtitle")}</div>
                        <div class="tmw-lane-now" data-status={mainStatus(current())}>
                          <i class="tmw-status-dot" data-status={mainStatus(current())} />
                          <span class="tmw-lane-now-text">{mainLine(current())}</span>
                        </div>
                      </div>
                    </div>
                    <div class="tmw-track tmw-main-track">
                      {trackGuides(current())}
                      <span class="tmw-rail tmw-rail-main" />
                      <For each={current().forkPositions}>
                        {(position) => <span class="tmw-rail-fork" style={{ left: `${position}%` }} />}
                      </For>
                      <For each={current().mainEvents}>
                        {(event) => (
                          <>
                            <span
                              class="tmw-event-label"
                              data-tone={event.tone}
                              data-align={alignOf(event.position)}
                              data-strong="true"
                              data-row={event.row}
                              style={{ left: `${event.position}%` }}
                              title={event.content ?? undefined}
                            >
                              {mainEventLabel(event)}
                            </span>
                            <span
                              class="tmw-event-node"
                              data-tone={event.tone}
                              style={{ left: `${event.position}%` }}
                            />
                          </>
                        )}
                      </For>
                    </div>
                  </div>

                  <Show
                    when={current().branches.length > 0}
                    fallback={
                      <div class="tmw-empty">
                        <ctx.ui.Icon name="branch-out" size="large" />
                        <b>{ctx.t("workbench.timeline.empty.title")}</b>
                        <span>{ctx.t("workbench.timeline.empty.body")}</span>
                      </div>
                    }
                  >
                    <For each={current().branches}>{(branch) => renderLane(branch, current())}</For>
                  </Show>
                </div>
              </div>
            </section>

            <Show when={selectedBranch()}>
              {(branch) => (
                <section
                  class="tmw-lens"
                  data-kind={branch().kind}
                  data-status={branch().status}
                  data-archived={branch().archived ? "true" : "false"}
                  aria-label={ctx.t("workbench.timeline.lens.kicker")}
                >
                  <div class="tmw-focus" aria-label={ctx.t("workbench.timeline.focus.title")}>
                    <div class="tmw-focus-head">
                      <div class="tmw-focus-title">
                        <b>{ctx.t("workbench.timeline.focus.title")}</b>
                        <span>{ctx.t("workbench.timeline.focus.hint")}</span>
                      </div>
                      <div class="tmw-focus-stats">
                        <span>
                          {ctx.t("workbench.timeline.focus.active", {
                            duration: formatTimelineDuration(current().activeDurationMs),
                          })}
                        </span>
                        <Show when={current().gaps.length > 0}>
                          <span data-tone="gap">
                            {ctx.t("workbench.timeline.focus.omitted", {
                              duration: formatTimelineDuration(current().omittedDurationMs),
                            })}
                          </span>
                        </Show>
                        <span>
                          {ctx.t("workbench.timeline.focus.wall", {
                            duration: formatTimelineDuration(current().wallDurationMs),
                          })}
                        </span>
                      </div>
                    </div>
                    <div class="tmw-focus-track">
                      <div class="tmw-focus-bars">
                        <For each={current().overview.segments}>
                          {(segment) => (
                            <span
                              class="tmw-focus-segment"
                              style={{
                                left: `${segment.startRatio}%`,
                                width: `${Math.max(0, segment.endRatio - segment.startRatio)}%`,
                              }}
                              title={ctx.t("workbench.timeline.focus.segmentTitle", {
                                start: formatClock(segment.startAt, locale()),
                                end: formatClock(segment.endAt, locale()),
                                duration: formatTimelineDuration(segment.durationMs),
                              })}
                            />
                          )}
                        </For>
                        <For each={current().overview.gaps}>
                          {(gap) => (
                            <span
                              class="tmw-focus-gap"
                              style={{
                                left: `${gap.startRatio}%`,
                                width: `${Math.max(0, gap.endRatio - gap.startRatio)}%`,
                              }}
                              title={gapTitle(gap)}
                            />
                          )}
                        </For>
                      </div>
                      <For each={current().overview.forkPositions}>
                        {(position) => (
                          <span
                            class="tmw-focus-fork"
                            style={{ left: `${position}%` }}
                            title={ctx.t("workbench.timeline.focus.fork")}
                          />
                        )}
                      </For>
                      <For each={current().overview.returnPositions}>
                        {(position) => (
                          <span
                            class="tmw-focus-return"
                            style={{ left: `${position}%` }}
                            title={ctx.t("workbench.timeline.focus.return")}
                          />
                        )}
                      </For>
                    </div>
                    <div class="tmw-focus-axis">
                      <span>{formatClock(current().windowStart, locale())}</span>
                      <span>{formatClock(current().windowEnd, locale())}</span>
                    </div>
                    <Show when={current().overview.gaps.length > 0}>
                      <div class="tmw-focus-gaps">
                        <For each={current().overview.gaps}>
                          {(gap) => (
                            <span class="tmw-focus-gap-chip" title={gapTitle(gap)}>
                              <i />
                              {gapLabel(gap)}
                              <em>
                                {formatClock(gap.startAt, locale())}
                                {" – "}
                                {formatClock(gap.endAt, locale())}
                              </em>
                            </span>
                          )}
                        </For>
                      </div>
                    </Show>
                  </div>
                  <div class="tmw-lens-head">
                    <div class="tmw-lens-title">
                      <span class="tmw-glyph" data-kind={branch().kind}>
                        <Show
                          when={branch().kind === "fork"}
                          fallback={<ctx.ui.Icon name={ctx.icons.fresh} size="small" />}
                        >
                          <ctx.ui.Icon name="fork" size="small" />
                        </Show>
                      </span>
                      <b class="tmw-lens-name">{branch().name}</b>
                      <span class="tmw-kind" data-kind={branch().kind}>
                        {kindLabel(branch().kind)}
                      </span>
                      <Show when={branch().archived}>
                        <span class="tmw-archived-chip" title={ctx.t("workbench.timeline.archivedHint")}>
                          <ctx.ui.Icon name="archive" size="small" />
                          {ctx.t("workbench.timeline.archived")}
                        </span>
                      </Show>
                      <Show when={branch().subtitle}>
                        <span class="tmw-lens-objective">{branch().subtitle}</span>
                      </Show>
                    </div>
                    <div class="tmw-lens-right">
                      <span class="tmw-lens-readonly">{ctx.t("workbench.timeline.lens.readonly")}</span>
                      <span class="tmw-status-chip" data-status={branch().status}>
                        <i class="tmw-status-dot" data-status={branch().status} />
                        {statusLabel(branch())}
                      </span>
                      <span class="tmw-lens-elapsed">{formatElapsed(branch().elapsedMs)}</span>
                      <button type="button" class="tmw-btn primary" onClick={() => openSession(branch().id)}>
                        {ctx.t("workbench.conversation.open")}
                        <ctx.ui.Icon name="arrow-up-right" size="small" />
                      </button>
                    </div>
                  </div>
                  <div class="tmw-lens-grid">
                    <div class="tmw-lens-col">
                      <div class="tmw-section-title">{ctx.t("workbench.timeline.lens.assignment")}</div>
                      <p class="tmw-lens-p">{branch().subtitle || branch().name}</p>
                      <span class="tmw-source-pill" data-kind={branch().kind}>
                        {sourcePill(branch())}
                      </span>
                      <div class="tmw-lens-impact">{sourceDetail(branch())}</div>
                      <div class="tmw-lens-meta">
                        <Show when={branch().model}>
                          <span class="tmw-mono">{branch().model}</span>
                          <span class="tmw-sep">{"·"}</span>
                        </Show>
                        <span>
                          {ctx.t("workbench.unit.tokens", {
                            value: branch().tokens > 0 ? formatTokenCount(branch().tokens) : "—",
                          })}
                        </span>
                        <span class="tmw-sep">{"·"}</span>
                        <span>{branch().workspaceLabel ?? ctx.t("workbench.workspace.shared")}</span>
                      </div>
                    </div>
                    <div class="tmw-lens-col">
                      <div class="tmw-section-title">
                        {ctx.t("workbench.timeline.lens.recent")}
                        <em>{ctx.t("workbench.timeline.lens.recentHint")}</em>
                      </div>
                      <Show
                        when={branch().events.length > 0}
                        fallback={<div class="tmw-empty-note">{ctx.t("workbench.timeline.lens.noEvents")}</div>}
                      >
                        <div class="tmw-lens-events">
                          <For each={branch().events.slice(-4)}>
                            {(event) => (
                              <div class="tmw-lens-event" data-tone={event.tone}>
                                <i class="tmw-lens-event-dot" />
                                <span class="tmw-lens-event-time">{formatClock(event.at, locale())}</span>
                                <span class="tmw-lens-event-label">{eventLabel(event)}</span>
                                <Show when={event.content}>
                                  <span class="tmw-lens-event-text">{event.content}</span>
                                </Show>
                              </div>
                            )}
                          </For>
                        </div>
                      </Show>
                    </div>
                    <div class="tmw-lens-col">
                      <div class="tmw-section-title">{ctx.t("workbench.timeline.lens.returnEdge")}</div>
                      <Show
                        when={latestReceipt(branch().id)}
                        fallback={
                          <div class="tmw-empty-note">
                            {ctx.t(
                              branch().kind === "fresh"
                                ? "workbench.timeline.lens.freshNoReceipt"
                                : "workbench.timeline.lens.noReceipt",
                            )}
                          </div>
                        }
                      >
                        {(receipt) => (
                          <div class="tmw-receipt-card" data-kind={receipt().kind}>
                            <div class="tmw-receipt-head">
                              <span
                                class="tmw-tag"
                                data-tone={receipt().kind === "completion" ? "success" : "message"}
                              >
                                {receiptLabel(receipt())}
                              </span>
                              <span class="tmw-receipt-status">
                                {ctx.t(
                                  receipt().delivered
                                    ? "workbench.timeline.lens.delivered"
                                    : "workbench.timeline.lens.pending",
                                )}
                              </span>
                              <span class="tmw-receipt-time">{formatClock(receipt().at, locale())}</span>
                            </div>
                            <Show when={receipt().content}>
                              <p class="tmw-receipt-text">{receipt().content}</p>
                            </Show>
                          </div>
                        )}
                      </Show>
                    </div>
                  </div>
                </section>
              )}
            </Show>
          </div>
        )}
      </Show>
    </div>
  )
}
