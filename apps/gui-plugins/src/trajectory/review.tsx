import { For, Show, createMemo, createSignal, onCleanup } from "solid-js"
import { createStore } from "solid-js/store"
import { createKeyed, usePlugin, type MountedSession } from "@opencode/plugin/gui"
import { Icon } from "@opt-harness/ui/icon"
import { DecisionReviewRpc } from "@opt-harness/plugin-decision-review/rpc"
import type definition from "./index"
import {
  decodeActionAnswer,
  decodeChanged,
  decodeDiscussAnswer,
  decodeSnapshotAnswer,
  type ReviewFailure,
  type ReviewRow,
  type ReviewSnapshot,
  type ReviewStored,
} from "./review-codec"
import {
  ALL_TRAIL,
  FLAGGED_TRAIL,
  countTrailRows,
  durationParts,
  filterEquals,
  filterRuns,
  flaggedRowIds,
  formatClock,
  formatEpochDateTime,
  formatEpochTime,
  passesTrailFilter,
  phaseOptions,
  phaseText,
  reviewView,
  rowTimestampShort,
  rowTimestampText,
  splitEvidence,
  splitRuns,
  stepStates,
  type ReviewView,
  type TrailFilter,
} from "./review-model"

export type TrajectorySubview = "process" | "review"

type CopyState = { readonly key: string; readonly ok: boolean }

type ReviewUiState = {
  filter: { readonly key: number; readonly value: TrailFilter } | undefined
  copied: CopyState | undefined
  dismissedError: string | undefined
  cancelledKey: string | undefined
  action: { readonly key: string; readonly epoch: number; readonly kind: "start" | "cancel" } | undefined
  discuss: { readonly key: string; readonly epoch: number } | undefined
  actionError: { readonly key: string; readonly title: string; readonly detail?: string } | undefined
}

const VIEW_TABS = [
  { view: "process", labelKey: "view.process" },
  { view: "review", labelKey: "view.review" },
] as const

const STEPS = [
  { labelKey: "review.step.record.label", tagKey: "review.step.record.tag", hintKey: "review.step.record.hint" },
  { labelKey: "review.step.reflect.label", tagKey: "review.step.reflect.tag", hintKey: "review.step.reflect.hint" },
] as const

const REQUEST_TIMEOUT_MS = 15_000
const CLOCK_INTERVAL_MS = 500
const COPY_RESET_MS = 1_600
const FLASH_MS = 1_900

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches
}

function errorText(error: unknown): string | undefined {
  if (error instanceof Error && error.message) return error.message
  if (typeof error === "string" && error) return error
  return undefined
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (
      typeof window !== "undefined" &&
      window.isSecureContext &&
      typeof navigator !== "undefined" &&
      navigator.clipboard
    ) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // fall through to the selection copy
  }
  if (typeof document === "undefined") return false
  const area = document.createElement("textarea")
  area.value = text
  area.setAttribute("readonly", "")
  area.style.cssText = "position:fixed;opacity:0"
  document.body.appendChild(area)
  area.select()
  let ok = false
  try {
    ok = document.execCommand("copy")
  } catch {
    ok = false
  }
  area.remove()
  return ok
}

/** The secondary view switch inside 轨迹: 过程 (the existing trajectory) or 决策复盘. */
export function ViewSwitch(props: { view: TrajectorySubview; onChange: (view: TrajectorySubview) => void }) {
  const ctx = usePlugin<typeof definition>()
  const buttons: Partial<Record<TrajectorySubview, HTMLButtonElement>> = {}

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight" && event.key !== "Home" && event.key !== "End") return
    const index = VIEW_TABS.findIndex((item) => item.view === props.view)
    let nextIndex = index
    if (event.key === "ArrowRight") nextIndex = (index + 1) % VIEW_TABS.length
    else if (event.key === "ArrowLeft") nextIndex = (index - 1 + VIEW_TABS.length) % VIEW_TABS.length
    else if (event.key === "Home") nextIndex = 0
    else nextIndex = VIEW_TABS.length - 1
    event.preventDefault()
    const next = VIEW_TABS[nextIndex]!
    if (next.view === props.view) {
      buttons[next.view]?.focus()
      return
    }
    props.onChange(next.view)
  }

  return (
    <div class="rv-view-switch" role="tablist" aria-label={ctx.t("view.switch.aria")} onKeyDown={onKeyDown}>
      <For each={VIEW_TABS}>
        {(item) => (
          <button
            type="button"
            role="tab"
            class="rv-view-tab"
            data-rv-view-tab={item.view}
            aria-selected={props.view === item.view}
            tabIndex={props.view === item.view ? 0 : -1}
            ref={(el) => {
              buttons[item.view] = el
            }}
            onClick={() => {
              if (item.view !== props.view) props.onChange(item.view)
            }}
          >
            {ctx.t(item.labelKey)}
          </button>
        )}
      </For>
    </div>
  )
}

function StepList(props: { step: 0 | 1 }) {
  const ctx = usePlugin<typeof definition>()
  const states = createMemo(() => stepStates(props.step))

  return (
    <ol class="rv-steps">
      <For each={STEPS}>
        {(item, index) => {
          const state = () => states()[index()]
          return (
            <li class="rv-step" data-state={state()} aria-current={state() === "current" ? "step" : undefined}>
              <span class="rv-step-dot" aria-hidden="true">
                <Show when={state() === "done"}>
                  <Icon name="check" size="small" />
                </Show>
                <Show when={state() === "current"}>
                  <span class="rv-spinner rv-spinner-dot" />
                </Show>
              </span>
              <span class="rv-step-body">
                <span class="rv-step-label">
                  <span>{ctx.t(item.labelKey)}</span>
                  <span class="rv-step-tag rv-mono">{ctx.t(item.tagKey)}</span>
                </span>
                <span class="rv-step-hint">{ctx.t(item.hintKey)}</span>
              </span>
            </li>
          )
        }}
      </For>
    </ol>
  )
}

function TrailRow(props: {
  row: ReviewRow
  flagged: boolean
  runEnd: boolean
  copied: () => CopyState | undefined
  onCopy: (key: string, text: string) => void
  onJumpFlag: (rowId: string) => void
  rowRef: (id: string, el: HTMLLIElement) => void
}) {
  const ctx = usePlugin<typeof definition>()
  const pointers = createMemo(() => splitEvidence(props.row.evidence))

  return (
    <li
      class="rv-row"
      data-flagged={props.flagged ? "true" : undefined}
      data-start={props.row.phase === "start" ? "true" : undefined}
      data-run-end={props.runEnd ? "true" : undefined}
      data-rv-row={props.row.id}
      tabIndex={-1}
      ref={(el) => props.rowRef(props.row.id, el)}
    >
      <div class="rv-gutter">
        <span class="rv-time rv-mono" title={props.row.ts}>
          {rowTimestampShort(props.row.ts)}
        </span>
        <span class="rv-phase-chip" data-start={props.row.phase === "start" ? "true" : undefined}>
          {phaseText(props.row.phase, ctx.t("review.phase.start"))}
        </span>
      </div>
      <div class="rv-main">
        <p class="rv-decision">
          <span>{props.row.decision}</span>
          <Show when={props.flagged}>
            <button
              type="button"
              class="rv-flag-tag"
              title={ctx.t("review.row.flagTitle")}
              aria-label={ctx.t("review.row.flagAria", { id: props.row.id })}
              onClick={() => props.onJumpFlag(props.row.id)}
            >
              {ctx.t("review.row.flagTag")}
            </button>
          </Show>
        </p>
        <p class="rv-why">{props.row.why}</p>
        <p class="rv-evidence">
          <span class="rv-field-label">{ctx.t("review.column.evidence")}</span>
          <Show when={pointers().length > 0} fallback={<span class="rv-ev-none">{"—"}</span>}>
            <span class="rv-ev-list">
              <For each={pointers()}>
                {(text, index) => {
                  const key = () => `${props.row.id}:${index()}`
                  const state = () => {
                    const current = props.copied()
                    return current && current.key === key() ? current : undefined
                  }
                  return (
                    <button
                      type="button"
                      class="rv-ev"
                      data-copied={state() === undefined ? undefined : state()?.ok ? "true" : "failed"}
                      title={
                        state() === undefined
                          ? ctx.t("review.evidence.copyTitle")
                          : state()?.ok
                            ? ctx.t("review.evidence.copied")
                            : ctx.t("review.evidence.copyFailed")
                      }
                      aria-label={
                        state()?.ok
                          ? ctx.t("review.evidence.copied")
                          : ctx.t("review.evidence.copyAria", { text })
                      }
                      onClick={() => props.onCopy(key(), text)}
                    >
                      <code class="rv-mono">{text}</code>
                      <span class="rv-ev-copy" aria-hidden="true">
                        <Icon name={state()?.ok ? "check" : "copy"} size="small" />
                      </span>
                    </button>
                  )
                }}
              </For>
            </span>
          </Show>
        </p>
      </div>
      <p class="rv-result" data-kind={props.row.outcome}>
        <span class="rv-result-dot" aria-hidden="true" />
        <span>{props.row.result}</span>
      </p>
    </li>
  )
}

/** The stored result: flow strip, review report, decision record, attention flags and the filterable trail. */
function ReadyReview(props: {
  result: ReviewStored
  filter: () => TrailFilter
  onFilter: (filter: TrailFilter) => void
  flagged: ReadonlySet<string>
  copied: () => CopyState | undefined
  onCopy: (key: string, text: string) => void
  onJumpRow: (rowId: string) => void
  onJumpFlag: (rowId: string) => void
  onRowRef: (id: string, el: HTMLLIElement) => void
  flagRef: (index: number, el: HTMLLIElement) => void
  flagButtonRef: (index: number, el: HTMLButtonElement) => void
  reportRef: (el: HTMLElement) => void
  recordRef: (el: HTMLElement) => void
  onScrollTo: (target: "report" | "record") => void
  busy: () => "start" | "cancel" | undefined
  discussing: () => boolean
  onDiscuss: () => void
}) {
  const ctx = usePlugin<typeof definition>()
  const rows = () => props.result.rows
  const report = () => props.result.report
  const attention = () => props.result.attention
  const audit = () => props.result.audit

  const phases = createMemo(() => phaseOptions(rows()))
  const runs = createMemo(() => splitRuns(rows()))
  const visibleRuns = createMemo(() => filterRuns(runs(), props.filter(), props.flagged))

  const countText = () => {
    const current = props.filter()
    if (current.kind === "all") return ctx.plural("review.count.rows", rows().length)
    return ctx.t("review.trail.countFiltered", {
      shown: countTrailRows(rows(), current, props.flagged),
      total: rows().length,
    })
  }

  const chips = createMemo(() => {
    const list: { filter: TrailFilter; label: string; count: number; flagged: boolean }[] = [
      {
        filter: ALL_TRAIL,
        label: ctx.t("review.filter.all"),
        count: rows().length,
        flagged: false,
      },
      {
        filter: FLAGGED_TRAIL,
        label: ctx.t("review.filter.flagged"),
        count: countTrailRows(rows(), FLAGGED_TRAIL, props.flagged),
        flagged: true,
      },
    ]
    for (const phase of phases()) {
      const filter: TrailFilter = { kind: "phase", phase }
      list.push({
        filter,
        label: phaseText(phase, ctx.t("review.phase.start")),
        count: countTrailRows(rows(), filter, props.flagged),
        flagged: false,
      })
    }
    return list
  })

  return (
    <main class="rv-content">
      <ol class="rv-flow" aria-label={ctx.t("review.flow.aria")}>
        <li>
          <button type="button" class="rv-flow-step" onClick={() => props.onScrollTo("record")}>
            <span class="rv-flow-check" aria-hidden="true">
              <Icon name="check" size="small" />
            </span>
            <span class="rv-flow-text">
              <span class="rv-flow-title">{ctx.t("review.step.record.label")}</span>
              <span class="rv-flow-sub">
                <span>{ctx.t("review.step.record.tag")}</span>
                <span aria-hidden="true">{" · "}</span>
                <span>{ctx.plural("review.count.decisions", rows().length)}</span>
              </span>
            </span>
          </button>
        </li>
        <li class="rv-flow-arrow" aria-hidden="true">
          <Icon name="arrow-right" size="small" />
        </li>
        <li>
          <button type="button" class="rv-flow-step" onClick={() => props.onScrollTo("report")}>
            <span class="rv-flow-check" aria-hidden="true">
              <Icon name="check" size="small" />
            </span>
            <span class="rv-flow-text">
              <span class="rv-flow-title">{ctx.t("review.step.reflect.label")}</span>
              <span class="rv-flow-sub">
                <span>{ctx.t("review.step.reflect.tag")}</span>
                <span aria-hidden="true">{" · "}</span>
                <span>{ctx.plural("review.count.accepted", report().accepted.length)}</span>
                <span aria-hidden="true">{" · "}</span>
                <span>{ctx.plural("review.count.backlog", report().backlog.length)}</span>
              </span>
            </span>
          </button>
        </li>
      </ol>

      <section class="rv-card rv-report-card" ref={props.reportRef} aria-label={ctx.t("review.step.reflect.label")}>
        <div class="rv-report-head">
          <div class="rv-report-title-wrap">
            <span class="rv-report-ico" aria-hidden="true">
              <Icon name="outline-list-changelog" size="small" />
            </span>
            <h2 class="rv-section-title">{ctx.t("review.step.reflect.label")}</h2>
            <span class="rv-report-tag rv-mono">{ctx.t("review.step.reflect.tag")}</span>
          </div>
          <button
            type="button"
            class="rv-btn rv-btn-primary rv-btn-sm"
            disabled={props.discussing() || props.busy() !== undefined}
            onClick={props.onDiscuss}
          >
            <Show
              when={props.discussing()}
              fallback={<Icon name="new-session" size="small" />}
            >
              <span class="rv-spinner rv-spinner-on-primary" aria-hidden="true" />
            </Show>
            {ctx.t("review.action.discuss")}
          </button>
        </div>
        <Show when={report().summary.trim() !== ""}>
          <p class="rv-report-summary">{report().summary}</p>
        </Show>

        <div class="rv-report-group">
          <div class="rv-group-head">
            <span class="rv-group-dot rv-group-dot-green" aria-hidden="true" />
            <h3 class="rv-group-title">{ctx.t("review.report.accepted")}</h3>
            <span class="rv-count">{report().accepted.length}</span>
          </div>
          <Show
            when={report().accepted.length > 0}
            fallback={<p class="rv-group-empty">{ctx.t("review.report.none.accepted")}</p>}
          >
            <ul class="rv-suggestions">
              <For each={report().accepted}>
                {(item, index) => (
                  <li class="rv-suggestion">
                    <div class="rv-suggestion-head">
                      <span class="rv-suggestion-key rv-mono">
                        {"A"}
                        {index() + 1}
                      </span>
                      <span class="rv-suggestion-target">
                        <span class="rv-field-k">{ctx.t("review.report.field.target")}</span>
                        <code class="rv-mono">{item.target}</code>
                      </span>
                    </div>
                    <p class="rv-suggestion-line">
                      <span class="rv-field-k">{ctx.t("review.report.field.problem")}</span>
                      <span>{item.problem}</span>
                    </p>
                    <p class="rv-suggestion-line rv-suggestion-proposal">
                      <span class="rv-field-k">{ctx.t("review.report.field.proposal")}</span>
                      <span>{item.proposal}</span>
                    </p>
                  </li>
                )}
              </For>
            </ul>
          </Show>
        </div>

        <div class="rv-report-group">
          <div class="rv-group-head">
            <span class="rv-group-dot" aria-hidden="true" />
            <h3 class="rv-group-title">{ctx.t("review.report.backlog")}</h3>
            <span class="rv-count">{report().backlog.length}</span>
          </div>
          <Show
            when={report().backlog.length > 0}
            fallback={<p class="rv-group-empty">{ctx.t("review.report.none.backlog")}</p>}
          >
            <ul class="rv-backlog">
              <For each={report().backlog}>
                {(item) => (
                  <li class="rv-backlog-item">
                    <span class="rv-backlog-dot" aria-hidden="true" />
                    <span class="rv-backlog-body">
                      <span class="rv-backlog-title">{item.title}</span>
                      <span class="rv-backlog-note">{item.note}</span>
                    </span>
                  </li>
                )}
              </For>
            </ul>
          </Show>
        </div>

        <div class="rv-report-group">
          <div class="rv-group-head">
            <span class="rv-group-dot" aria-hidden="true" />
            <h3 class="rv-group-title">{ctx.t("review.report.rejected")}</h3>
            <span class="rv-count">{report().rejected.length}</span>
          </div>
          <Show
            when={report().rejected.length > 0}
            fallback={<p class="rv-group-empty">{ctx.t("review.report.none.rejected")}</p>}
          >
            <ul class="rv-rejected">
              <For each={report().rejected}>
                {(item) => (
                  <li class="rv-rejected-item">
                    <span class="rv-rejected-badge">{ctx.t("review.report.rejectedTag")}</span>
                    <span class="rv-rejected-finding">{item.finding}</span>
                    <span class="rv-rejected-reason">{item.reason}</span>
                  </li>
                )}
              </For>
            </ul>
          </Show>
        </div>
      </section>

      <section class="rv-record-zone" ref={props.recordRef} aria-label={ctx.t("review.record.aria")}>
        <div class="rv-record-head">
          <span class="rv-record-num rv-mono" aria-hidden="true">
            {"1"}
          </span>
          <h2 class="rv-section-title">{ctx.t("review.step.record.label")}</h2>
          <span class="rv-record-tag rv-mono">{ctx.t("review.step.record.tag")}</span>
          <span class="rv-record-meta">
            <span>{ctx.plural("review.count.decisions", rows().length)}</span>
            <span aria-hidden="true">{" · "}</span>
            <span>{ctx.plural("review.count.attention", attention().length)}</span>
          </span>
        </div>

        <section class="rv-card rv-review-card" aria-label={ctx.t("review.attention.title")}>
          <div class="rv-review-head">
            <div class="rv-review-title-wrap">
              <span class="rv-review-ico" aria-hidden="true">
                <Icon name="circle-exclamation" size="small" />
              </span>
              <h2 class="rv-section-title">{ctx.t("review.attention.title")}</h2>
              <span class="rv-review-count">{ctx.plural("review.count.attention", attention().length)}</span>
            </div>
            <Show when={props.result.reviewedBy}>
              <span class="rv-attn-reviewer">
                {ctx.t("review.attention.reviewer")}{" "}
                <span class="rv-mono">{props.result.reviewedBy}</span>
              </span>
            </Show>
          </div>
          <Show
            when={attention().length > 0}
            fallback={<p class="rv-flags-empty">{ctx.t("review.attention.empty")}</p>}
          >
            <ul class="rv-flags">
              <For each={attention()}>
                {(flag, index) => {
                  const target = () => (flag.rowId ? rows().find((item) => item.id === flag.rowId) : undefined)
                  return (
                    <li class="rv-flag-item" ref={(el) => props.flagRef(index(), el)}>
                      <Show
                        when={target()}
                        fallback={
                          <div class="rv-flag-static">
                            <span class="rv-flag-note">{flag.note}</span>
                          </div>
                        }
                      >
                        {(row) => (
                          <button
                            type="button"
                            class="rv-flag-jump"
                            ref={(el) => props.flagButtonRef(index(), el)}
                            aria-label={ctx.t("review.attention.jumpAria", { decision: row().decision })}
                            onClick={() => props.onJumpRow(row().id)}
                          >
                            <span class="rv-flag-target">
                              <span class="rv-flag-decision">{row().decision}</span>
                              <span class="rv-flag-ref">
                                <span
                                  class="rv-phase-chip"
                                  data-start={row().phase === "start" ? "true" : undefined}
                                >
                                  {phaseText(row().phase, ctx.t("review.phase.start"))}
                                </span>
                                <span class="rv-mono">{rowTimestampShort(row().ts)}</span>
                              </span>
                            </span>
                            <span class="rv-flag-go">
                              {ctx.t("review.attention.jump")}
                              <Icon name="arrow-down-to-line" size="small" />
                            </span>
                            <span class="rv-flag-note">{flag.note}</span>
                          </button>
                        )}
                      </Show>
                    </li>
                  )
                }}
              </For>
            </ul>
          </Show>
          <p class="rv-audit">
            <span class="rv-audit-ico" aria-hidden="true">
              <Icon name="check" size="small" />
            </span>
            <span>
              {ctx.plural("review.audit.checkedRows", audit().checkedRows)}
              <Show when={audit().summary}>
                <span>
                  {" · "}
                  {audit().summary}
                </span>
              </Show>
            </span>
          </p>
        </section>

        <section class="rv-trail" aria-label={ctx.t("review.trail.title")}>
          <div class="rv-trail-head">
            <div class="rv-trail-title-wrap">
              <h2 class="rv-section-title">{ctx.t("review.trail.title")}</h2>
              <span class="rv-trail-count">{countText()}</span>
            </div>
            <div class="rv-chips" role="group" aria-label={ctx.t("review.filter.aria")}>
              <For each={chips()}>
                {(chip) => (
                  <button
                    type="button"
                    class="rv-chip"
                    aria-pressed={filterEquals(props.filter(), chip.filter)}
                    onClick={() => props.onFilter(chip.filter)}
                  >
                    <Show when={chip.flagged}>
                      <span class="rv-chip-dot" aria-hidden="true" />
                    </Show>
                    <span>{chip.label}</span>
                    <span class="rv-chip-count">{chip.count}</span>
                  </button>
                )}
              </For>
            </div>
          </div>

          <div class="rv-cols" aria-hidden="true">
            <span class="rv-col rv-col-time">{ctx.t("review.column.time")}</span>
            <span class="rv-col rv-col-phase">{ctx.t("review.column.phase")}</span>
            <span class="rv-col rv-col-decision">{ctx.t("review.column.decision")}</span>
            <span class="rv-col rv-col-why">{ctx.t("review.column.why")}</span>
            <span class="rv-col rv-col-evidence">{ctx.t("review.column.evidence")}</span>
            <span class="rv-col rv-col-result">{ctx.t("review.column.result")}</span>
          </div>

          <ol class="rv-rows">
            <For each={visibleRuns()}>
              {(visible, visibleIndex) => (
                <>
                  <li class="rv-run-head" role="presentation">
                    <span class="rv-run-dot" aria-hidden="true" />
                    <span class="rv-run-title">
                      {ctx.t("review.run.title", { index: visible.run.index + 1 })}
                    </span>
                    <span class="rv-run-ts rv-mono">
                      {ctx.t("review.run.started", { time: rowTimestampText(visible.run.first.ts) })}
                    </span>
                    <Show when={visible.run.prior}>
                      {(prior) => (
                        <span class="rv-run-note">
                          {ctx.plural("review.run.priorRows", prior().count, {
                            from: prior().fromID,
                            to: prior().toID,
                          })}
                        </span>
                      )}
                    </Show>
                  </li>
                  <For each={visible.entries}>
                    {(entry, entryIndex) => (
                      <TrailRow
                        row={entry.row}
                        flagged={props.flagged.has(entry.row.id)}
                        runEnd={
                          visibleIndex() < visibleRuns().length - 1 &&
                          entryIndex() === visible.entries.length - 1
                        }
                        copied={props.copied}
                        onCopy={props.onCopy}
                        onJumpFlag={props.onJumpFlag}
                        rowRef={props.onRowRef}
                      />
                    )}
                  </For>
                </>
              )}
            </For>
            <Show when={visibleRuns().length === 0}>
              <li class="rv-rows-empty">{ctx.t("review.filter.empty")}</li>
            </Show>
          </ol>
        </section>
      </section>
    </main>
  )
}

/** The 决策复盘 view of a session: loads the snapshot, follows its `changed` events and drives the RPC actions. */
export default function DecisionReviewView(props: {
  session: MountedSession
  onViewChange: (view: TrajectorySubview) => void
}) {
  const ctx = usePlugin<typeof definition>()
  const serverID = () => props.session.server.id
  const sessionID = () => props.session.id
  const directory = () => props.session.directory
  const locale = () => ctx.locale.locale()
  const currentKey = () => `${serverID()}\n${sessionID()}\n${directory()}`

  const [snapshot, setSnapshot] = createSignal<ReviewSnapshot>()
  const [load, setLoad] = createSignal<"loading" | "ready" | "failed">("loading")
  const [loadError, setLoadError] = createSignal<string>()
  const [refreshTick, setRefreshTick] = createSignal(0)
  const [clockTick, setClockTick] = createSignal(0)
  const [ui, setUi] = createStore<ReviewUiState>({
    filter: undefined,
    copied: undefined,
    dismissedError: undefined,
    cancelledKey: undefined,
    action: undefined,
    discuss: undefined,
    actionError: undefined,
  })

  let alive = true
  let actionEpoch = 0
  let actionAbort: AbortController | undefined
  let flashTimer: ReturnType<typeof setTimeout> | undefined
  let flashed: HTMLElement | undefined
  let copyTimer: ReturnType<typeof setTimeout> | undefined
  const rowEls = new Map<string, HTMLElement>()
  const flagEls = new Map<number, HTMLElement>()
  const flagButtonEls = new Map<number, HTMLButtonElement>()
  let reportSection: HTMLElement | undefined
  let recordSection: HTMLElement | undefined

  onCleanup(() => {
    alive = false
    actionEpoch += 1
    actionAbort?.abort()
    actionAbort = undefined
    if (flashTimer !== undefined) clearTimeout(flashTimer)
    if (copyTimer !== undefined) clearTimeout(copyTimer)
  })

  const view = createMemo<ReviewView | undefined>(() => reviewView(snapshot()))
  const result = () => snapshot()?.result
  const run = () => snapshot()?.run
  const flagged = createMemo(() => flaggedRowIds(result()?.attention ?? []))

  const filter = (): TrailFilter => {
    const state = ui.filter
    return state && state.key === result()?.analyzedAt ? state.value : ALL_TRAIL
  }
  const busy = () => (ui.action && ui.action.key === currentKey() ? ui.action.kind : undefined)
  const discussing = () => ui.discuss?.key === currentKey()
  const actionFailure = () => (ui.actionError && ui.actionError.key === currentKey() ? ui.actionError : undefined)
  const cancelled = () => ui.cancelledKey === currentKey()

  const snapshotErrorKey = (snap: ReviewSnapshot) => `${snap.sessionID}\n${snap.updatedAt}`
  const updateFailure = createMemo(() => {
    const snap = snapshot()
    if (!snap || view() !== "update-failed" || actionFailure()) return undefined
    const failure = snap.error
    if (!failure || ui.dismissedError === snapshotErrorKey(snap)) return undefined
    return { snapshot: snap, failure }
  })

  const elapsed = () => {
    clockTick()
    const active = run()
    return active ? formatClock(Date.now() - active.startedAt) : "0:00"
  }

  const durationLabel = (seconds: number) => {
    const parts = durationParts(seconds)
    if (parts.kind === "seconds") return ctx.t("review.duration.seconds", { seconds: parts.seconds })
    if (parts.kind === "minutesSeconds")
      return ctx.t("review.duration.minutesSeconds", { minutes: parts.minutes, seconds: parts.seconds })
    return ctx.t("review.duration.minutes", { minutes: parts.minutes })
  }
  const stepLabel = (step: 0 | 1) => ctx.t(STEPS[step].labelKey)
  const stepTag = (step: 0 | 1) => ctx.t(STEPS[step].tagKey)
  const failureReason = (failure: ReviewFailure) => {
    const step = failure.step ?? 0
    const params = { step: step + 1, label: stepLabel(step) }
    switch (failure.code) {
      case "fork":
        return ctx.t("review.fail.fork")
      case "stale":
        return ctx.t("review.fail.stale")
      case "step-failed":
        return ctx.t("review.fail.stepFailed", params)
      case "timeout":
        return ctx.t("review.fail.timeout", params)
      case "no-text":
        return ctx.t("review.fail.noText", params)
      case "parse":
        return ctx.t("review.fail.parse", params)
      case "unknown":
        return ctx.t("review.fail.unknown")
    }
  }
  const failureDetail = (failure: ReviewFailure) =>
    failure.detail ?? (failure.code === "unknown" ? failure.message : undefined)

  const applySnapshot = (next: ReviewSnapshot) => {
    if (next.sessionID !== sessionID()) return false
    const current = snapshot()
    if (current && current.sessionID === next.sessionID && next.updatedAt < current.updatedAt) return false
    setSnapshot(next)
    setLoad("ready")
    setLoadError(undefined)
    return true
  }

  createKeyed(
    () =>
      `${serverID()}\n${sessionID()}\n${directory()}\n${props.session.server.connected === false ? "0" : "1"}#${refreshTick()}`,
    () => {
      const targetServer = serverID()
      const targetSession = sessionID()
      const targetDirectory = directory()
      const targetClient = ctx.servers.get(targetServer)?.client
      const controller = new AbortController()
      onCleanup(() => controller.abort())
      setSnapshot(undefined)
      setLoad("loading")
      setLoadError(undefined)
      if (!targetClient) {
        setLoad("failed")
        setLoadError(ctx.t("review.error.server"))
        return
      }
      let received = false
      const off = targetClient.rpc(DecisionReviewRpc).events.on("changed", (event) => {
        if (controller.signal.aborted) return
        const changed = decodeChanged(event.data)
        if (!changed || changed.sessionID !== targetSession) return
        const previous = snapshot()
        if (!applySnapshot(changed.snapshot)) return
        received = true
        if (
          previous?.run &&
          !changed.snapshot.run &&
          changed.snapshot.result &&
          changed.snapshot.result.analyzedAt !== previous.result?.analyzedAt
        ) {
          ctx.toast.show({ variant: "success", title: ctx.t("review.toast.completed") })
        }
      })
      onCleanup(off)
      void (async () => {
        try {
          const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)])
          const raw = await targetClient
            .rpc(DecisionReviewRpc)
            .get({ sessionID: targetSession }, { location: { directory: targetDirectory }, signal })
          if (controller.signal.aborted) return
          const answer = decodeSnapshotAnswer(raw)
          if (!answer || !answer.ok) {
            if (!received) {
              setLoad("failed")
              setLoadError(
                answer && !answer.ok
                  ? (answer.detail ?? answer.code ?? ctx.t("review.error.load"))
                  : ctx.t("review.error.load"),
              )
            }
            return
          }
          if (answer.snapshot.sessionID !== targetSession) {
            if (!received) {
              setLoad("failed")
              setLoadError(ctx.t("review.error.load"))
            }
            return
          }
          received = true
          applySnapshot(answer.snapshot)
        } catch (error) {
          if (controller.signal.aborted || received) return
          setLoad("failed")
          setLoadError(errorText(error) ?? ctx.t("review.error.load"))
        }
      })()
    },
  )

  // Only a running analysis advances the elapsed clock; the timer stops when the run ends or this view goes away.
  createKeyed(
    () => snapshot()?.run?.startedAt,
    (startedAt) => {
      if (startedAt === undefined) return
      const timer = setInterval(() => setClockTick((value) => value + 1), CLOCK_INTERVAL_MS)
      onCleanup(() => clearInterval(timer))
    },
  )

  const openBranch = (id: string | undefined) => {
    if (!id) return
    ctx.tabs.open({ server: serverID(), id }, { focus: true, conversation: true })
  }

  const requestAction = (kind: "start" | "cancel") => {
    if (busy() !== undefined || discussing()) return
    if (kind === "start" && run() !== undefined) return
    const key = currentKey()
    const targetSession = sessionID()
    const targetServer = serverID()
    const targetDirectory = directory()
    const targetLocale = locale()
    const epoch = ++actionEpoch
    const errorTitleKey = kind === "start" ? "review.error.start" : "review.error.cancel"
    const client = ctx.servers.get(targetServer)?.client
    actionAbort?.abort()
    setUi("actionError", undefined)
    const fail = (detail: string | undefined) => {
      setUi("actionError", { key, title: ctx.t(errorTitleKey), ...(detail ? { detail } : {}) })
    }
    if (!client) {
      fail(ctx.t("review.error.server"))
      return
    }
    if (kind === "start") setUi("cancelledKey", undefined)
    const controller = new AbortController()
    actionAbort = controller
    setUi("action", { key, epoch, kind })
    const current = () => alive && epoch === actionEpoch && key === currentKey() && !controller.signal.aborted
    const signal = () => AbortSignal.any([controller.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)])
    const sync = async () => {
      try {
        const raw = await client
          .rpc(DecisionReviewRpc)
          .get({ sessionID: targetSession }, { location: { directory: targetDirectory }, signal: signal() })
        if (!current()) return
        const answer = decodeSnapshotAnswer(raw)
        if (answer?.ok && answer.snapshot.sessionID === targetSession) applySnapshot(answer.snapshot)
      } catch {
        // Keep the failure already shown; the next get or changed event reconciles the snapshot.
      }
    }
    const location = { directory: targetDirectory }
    void (async () => {
      try {
        const request =
          kind === "start"
            ? client
                .rpc(DecisionReviewRpc)
                .start({ sessionID: targetSession, locale: targetLocale }, { location, signal: signal() })
            : client.rpc(DecisionReviewRpc).cancel({ sessionID: targetSession }, { location, signal: signal() })
        const raw = await request
        if (!current()) return
        const answer = decodeActionAnswer(raw)
        if (!answer || !answer.ok) {
          fail(answer && !answer.ok ? (answer.detail ?? answer.code) : ctx.t("review.error.load"))
          await sync()
          return
        }
        if (kind === "cancel") {
          const kept =
            (answer.snapshot?.sessionID === targetSession ? answer.snapshot.result : undefined) ?? snapshot()?.result
          setUi("cancelledKey", kept ? undefined : key)
          ctx.toast.show({ title: ctx.t(kept ? "review.toast.cancelledKept" : "review.toast.cancelledEmpty") })
        }
        if (answer.snapshot && answer.snapshot.sessionID === targetSession) applySnapshot(answer.snapshot)
        else await sync()
      } catch (error) {
        if (!current()) return
        fail(errorText(error))
        await sync()
      } finally {
        if (alive && ui.action?.epoch === epoch) setUi("action", undefined)
        if (actionAbort === controller) actionAbort = undefined
      }
    })()
  }

  const discuss = () => {
    if (discussing() || busy() !== undefined) return
    const key = currentKey()
    const targetSession = sessionID()
    const targetServer = serverID()
    const targetDirectory = directory()
    const epoch = ++actionEpoch
    const client = ctx.servers.get(targetServer)?.client
    actionAbort?.abort()
    setUi("actionError", undefined)
    if (!client) {
      setUi("actionError", { key, title: ctx.t("review.error.discuss"), detail: ctx.t("review.error.server") })
      return
    }
    const controller = new AbortController()
    actionAbort = controller
    setUi("discuss", { key, epoch })
    void (async () => {
      try {
        const raw = await client
          .rpc(DecisionReviewRpc)
          .discuss(
            { sessionID: targetSession, locale: locale() },
            {
              location: { directory: targetDirectory },
              signal: AbortSignal.any([controller.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
            },
          )
        if (!alive || epoch !== actionEpoch || controller.signal.aborted) return
        const answer = decodeDiscussAnswer(raw)
        if (!answer || !answer.ok) {
          const detail = answer && !answer.ok ? (answer.detail ?? answer.code) : ctx.t("review.error.load")
          setUi("actionError", {
            key,
            title: ctx.t("review.error.discuss"),
            ...(detail ? { detail } : {}),
          })
          return
        }
        ctx.tabs.open({ server: targetServer, id: answer.sessionID }, { focus: true, conversation: true })
      } catch (error) {
        if (!alive || epoch !== actionEpoch || controller.signal.aborted) return
        const detail = errorText(error)
        setUi("actionError", {
          key,
          title: ctx.t("review.error.discuss"),
          ...(detail ? { detail } : {}),
        })
      } finally {
        if (alive && ui.discuss?.epoch === epoch) setUi("discuss", undefined)
        if (actionAbort === controller) actionAbort = undefined
      }
    })()
  }

  const selectFilter = (value: TrailFilter) => {
    const current = result()
    if (!current) return
    setUi("filter", { key: current.analyzedAt, value })
  }

  const flashElement = (el: HTMLElement) => {
    if (flashTimer !== undefined) clearTimeout(flashTimer)
    if (flashed) delete flashed.dataset.flash
    flashed = el
    delete el.dataset.flash
    void el.offsetWidth
    el.dataset.flash = ""
    flashTimer = setTimeout(() => {
      if (flashed === el) delete el.dataset.flash
      flashed = undefined
      flashTimer = undefined
    }, FLASH_MS)
  }

  const scrollToElement = (el: HTMLElement, block: ScrollLogicalPosition) => {
    el.scrollIntoView({ block, behavior: prefersReducedMotion() ? "auto" : "smooth" })
  }

  const jumpToRow = (rowId: string) => {
    const current = result()
    if (!current) return
    const row = current.rows.find((item) => item.id === rowId)
    if (!row) return
    if (!passesTrailFilter(row, filter(), flagged())) selectFilter(ALL_TRAIL)
    queueMicrotask(() => {
      const el = rowEls.get(rowId)
      if (!el || !el.isConnected) return
      scrollToElement(el, "center")
      el.focus({ preventScroll: true })
      flashElement(el)
    })
  }

  const jumpToFlag = (rowId: string) => {
    const index = result()?.attention.findIndex((item) => item.rowId === rowId) ?? -1
    if (index < 0) return
    const el = flagEls.get(index)
    if (!el || !el.isConnected) return
    scrollToElement(el, "center")
    const button = flagButtonEls.get(index)
    ;(button ?? el).focus({ preventScroll: true })
    flashElement(el)
  }

  const scrollToSection = (target: "report" | "record") => {
    const el = target === "report" ? reportSection : recordSection
    if (el) scrollToElement(el, "start")
  }

  const copyEvidence = (key: string, text: string) => {
    void copyText(text).then((ok) => {
      if (!alive) return
      setUi("copied", { key, ok })
      if (copyTimer !== undefined) clearTimeout(copyTimer)
      copyTimer = setTimeout(() => {
        if (alive && ui.copied?.key === key) setUi("copied", undefined)
        copyTimer = undefined
      }, COPY_RESET_MS)
    })
  }

  const setRowRef = (id: string, el: HTMLLIElement) => {
    rowEls.set(id, el)
  }
  const setFlagRef = (index: number, el: HTMLLIElement) => {
    flagEls.set(index, el)
  }
  const setFlagButtonRef = (index: number, el: HTMLButtonElement) => {
    flagButtonEls.set(index, el)
  }

  return (
    <div class="rv-root">
      <header class="rv-head">
        <div class="rv-head-row">
          <ViewSwitch view="review" onChange={props.onViewChange} />
          <Show
            when={view() === "ready" || view() === "updating" || view() === "update-failed" ? result() : undefined}
          >
            {(res) => (
              <div class="rv-head-extra">
                <div class="rv-meta">
                  <span class="rv-meta-line1">
                    {ctx.t("review.meta.updated", {
                      time: formatEpochDateTime(res().analyzedAt, locale()),
                      duration: durationLabel(res().durationSeconds),
                    })}
                  </span>
                  <span class="rv-meta-line2">
                    <i class="rv-saved-dot" aria-hidden="true" />
                    <span>{ctx.t("review.meta.saved")}</span>
                  </span>
                </div>
                <button
                  type="button"
                  class="rv-branch-chip"
                  title={ctx.t("review.branch.openTitle")}
                  onClick={() => openBranch(res().branchSessionID)}
                >
                  <span>{ctx.t("review.branch.label")}</span>
                  <code class="rv-mono">{res().branchSessionID}</code>
                </button>
                <button
                  type="button"
                  class="rv-btn rv-btn-primary rv-btn-sm"
                  disabled={run() !== undefined || busy() !== undefined || discussing()}
                  onClick={() => requestAction("start")}
                >
                  <Show
                    when={run() !== undefined || busy() === "start"}
                    fallback={
                      <>
                        <Icon name="outline-rotate-clockwise" size="small" />
                        {ctx.t("review.action.restart")}
                      </>
                    }
                  >
                    <span class="rv-spinner rv-spinner-on-primary" aria-hidden="true" />
                    {ctx.t("review.action.analyzing")}
                  </Show>
                </button>
              </div>
            )}
          </Show>
        </div>

        <Show when={view() === "updating" ? run() : undefined}>
          {(active) => (
            <aside class="rv-banner rv-banner-running" role="status">
              <span class="rv-spinner" aria-hidden="true" />
              <span class="rv-banner-text">
                <span class="rv-banner-title">{ctx.t("review.banner.updating.title")}</span>
                <span class="rv-banner-sub">
                  {ctx.t("review.banner.updating.detail", {
                    step: active().step + 1,
                    total: STEPS.length,
                    label: stepLabel(active().step),
                    tag: stepTag(active().step),
                    elapsed: elapsed(),
                  })}
                </span>
              </span>
              <span class="rv-banner-actions">
                <button
                  type="button"
                  class="rv-btn"
                  disabled={busy() === "cancel" || discussing()}
                  onClick={() => requestAction("cancel")}
                >
                  {ctx.t("review.action.cancel")}
                </button>
              </span>
            </aside>
          )}
        </Show>

        <Show when={updateFailure()}>
          {(info) => (
            <aside class="rv-banner rv-banner-failed" role="alert">
              <span class="rv-banner-ico" aria-hidden="true">
                <Icon name="circle-exclamation" size="small" />
              </span>
              <span class="rv-banner-text">
                <span class="rv-banner-title">{ctx.t("review.banner.failed.title")}</span>
                <span class="rv-banner-sub">
                  <span>{failureReason(info().failure)}</span>
                  <Show when={failureDetail(info().failure)}>
                    {(detail) => <code class="rv-code rv-mono">{detail()}</code>}
                  </Show>
                  <span>
                    {" "}
                    {ctx.t("review.banner.failed.kept", {
                      time: formatEpochTime(
                        info().snapshot.result?.analyzedAt ?? info().snapshot.updatedAt,
                        locale(),
                      ),
                    })}
                  </span>
                </span>
              </span>
              <span class="rv-banner-actions">
                <button
                  type="button"
                  class="rv-btn"
                  disabled={busy() === "start" || discussing()}
                  onClick={() => requestAction("start")}
                >
                  {ctx.t("review.action.retry")}
                </button>
                <button
                  type="button"
                  class="rv-btn rv-btn-quiet"
                  onClick={() => setUi("dismissedError", snapshotErrorKey(info().snapshot))}
                >
                  {ctx.t("review.action.dismiss")}
                </button>
              </span>
            </aside>
          )}
        </Show>

        <Show when={actionFailure()}>
          {(info) => (
            <aside class="rv-banner rv-banner-failed" role="alert">
              <span class="rv-banner-ico" aria-hidden="true">
                <Icon name="circle-exclamation" size="small" />
              </span>
              <span class="rv-banner-text">
                <span class="rv-banner-title">{info().title}</span>
                <Show when={info().detail}>
                  {(detail) => (
                    <span class="rv-banner-sub">
                      <code class="rv-code rv-mono">{detail()}</code>
                    </span>
                  )}
                </Show>
              </span>
              <span class="rv-banner-actions">
                <button
                  type="button"
                  class="rv-btn rv-btn-quiet"
                  onClick={() => setUi("actionError", undefined)}
                >
                  {ctx.t("review.action.dismiss")}
                </button>
              </span>
            </aside>
          )}
        </Show>
      </header>

      <div class="rv-scroll min-h-0 flex-1 overflow-y-auto" data-scrollable>
        <Show when={load() === "loading"}>
          <div class="rv-state" role="status">
            <div class="rv-loading">
              <ctx.ui.Loader />
              <span>{ctx.t("review.loading")}</span>
            </div>
          </div>
        </Show>

        <Show when={load() === "failed"}>
          <div class="rv-state">
            <div class="rv-state-card rv-fail-card">
              <div class="rv-fail-head">
                <span class="rv-fail-ico" aria-hidden="true">
                  <Icon name="circle-exclamation" size="small" />
                </span>
                <h2 class="rv-state-title">{ctx.t("review.error.load")}</h2>
              </div>
              <Show when={loadError()}>
                {(message) => (
                  <p class="rv-fail-detail">
                    <code class="rv-mono">{message()}</code>
                  </p>
                )}
              </Show>
              <div class="rv-state-actions">
                <button
                  type="button"
                  class="rv-btn rv-btn-primary"
                  onClick={() => setRefreshTick((value) => value + 1)}
                >
                  <Icon name="outline-rotate-clockwise" size="small" />
                  {ctx.t("review.action.retry")}
                </button>
              </div>
            </div>
          </div>
        </Show>

        <Show when={load() === "ready" ? snapshot() : undefined}>
          {(snap) => (
            <>
              <Show when={view() === "empty"}>
                <section class="rv-state">
                  <div class="rv-state-card rv-empty-card">
                    <span class="rv-empty-ico" aria-hidden="true">
                      <Icon name="file-document" size="large" />
                    </span>
                    <h2 class="rv-state-title">{ctx.t("review.empty.title")}</h2>
                    <p class="rv-state-lead">{ctx.t("review.empty.lead")}</p>
                    <p class="rv-state-note">{ctx.t("review.empty.note")}</p>
                    <Show when={cancelled()}>
                      <p class="rv-state-note" role="status">
                        {ctx.t("review.empty.cancelled")}
                      </p>
                    </Show>
                    <div class="rv-state-actions">
                      <button
                        type="button"
                        class="rv-btn rv-btn-primary rv-btn-lg"
                        disabled={busy() === "start" || discussing()}
                        onClick={() => requestAction("start")}
                      >
                        <Show
                          when={busy() === "start"}
                          fallback={ctx.t("review.action.start")}
                        >
                          <span class="rv-spinner rv-spinner-on-primary" aria-hidden="true" />
                          {ctx.t("review.action.analyzing")}
                        </Show>
                      </button>
                    </div>
                    <div class="rv-state-foot">{ctx.t("review.empty.foot")}</div>
                  </div>
                </section>
              </Show>

              <Show when={view() === "running" ? snap().run : undefined}>
                {(active) => (
                  <section class="rv-state">
                    <div class="rv-state-card rv-live-card">
                      <div class="rv-live-head">
                        <span class="rv-spinner rv-spinner-lg" aria-hidden="true" />
                        <div class="rv-live-head-text">
                          <h2 class="rv-state-title" role="status">
                            {ctx.t("review.running.title")}
                          </h2>
                          <p class="rv-live-sub">
                            {ctx.t("review.running.branchLead")}{" "}
                            <button
                              type="button"
                              class="rv-link rv-mono"
                              title={ctx.t("review.branch.openTitle")}
                              onClick={() => openBranch(active().branchSessionID)}
                            >
                              {active().branchSessionID}
                            </button>{" "}
                            {ctx.t("review.running.branchTail")}
                          </p>
                        </div>
                      </div>
                      <StepList step={active().step} />
                      <div class="rv-live-foot">
                        <span class="rv-live-foot-note">
                          {ctx.t("review.running.elapsed", { elapsed: elapsed() })}
                        </span>
                        <button
                          type="button"
                          class="rv-btn"
                          disabled={busy() === "cancel" || discussing()}
                          onClick={() => requestAction("cancel")}
                        >
                          {ctx.t("review.action.cancelAnalysis")}
                        </button>
                      </div>
                    </div>
                  </section>
                )}
              </Show>

              <Show when={view() === "failed" ? snap().error : undefined}>
                {(failureInfo) => (
                  <section class="rv-state">
                    <div class="rv-state-card rv-fail-card">
                      <div class="rv-fail-head">
                        <span class="rv-fail-ico" aria-hidden="true">
                          <Icon name="circle-exclamation" size="small" />
                        </span>
                        <h2 class="rv-state-title">{ctx.t("review.failed.title")}</h2>
                      </div>
                      <p class="rv-fail-text">{failureReason(failureInfo())}</p>
                      <Show when={failureDetail(failureInfo())}>
                        {(detail) => (
                          <p class="rv-fail-detail">
                            <code class="rv-mono">{detail()}</code>
                          </p>
                        )}
                      </Show>
                      <Show when={failureInfo().branchSessionID}>
                        {(branchID) => (
                          <p class="rv-fail-branch">
                            {ctx.t("review.branch.label")}{" "}
                            <button
                              type="button"
                              class="rv-link rv-mono"
                              title={ctx.t("review.branch.openTitle")}
                              onClick={() => openBranch(branchID())}
                            >
                              {branchID()}
                            </button>{" "}
                            {ctx.t("review.failed.branchTail")}
                          </p>
                        )}
                      </Show>
                      <div class="rv-state-actions">
                        <button
                          type="button"
                          class="rv-btn rv-btn-primary"
                          disabled={busy() === "start" || discussing()}
                          onClick={() => requestAction("start")}
                        >
                          <Show when={busy() === "start"}>
                            <span class="rv-spinner rv-spinner-on-primary" aria-hidden="true" />
                          </Show>
                          {ctx.t("review.action.retry")}
                        </button>
                        <span class="rv-fail-hint">{ctx.t("review.failed.retryHint")}</span>
                      </div>
                    </div>
                  </section>
                )}
              </Show>

              <Show when={snap().result} keyed>
                {(stored) => (
                  <ReadyReview
                    result={stored}
                    filter={filter}
                    onFilter={selectFilter}
                    flagged={flagged()}
                    copied={() => ui.copied}
                    onCopy={copyEvidence}
                    onJumpRow={jumpToRow}
                    onJumpFlag={jumpToFlag}
                    onRowRef={setRowRef}
                    flagRef={setFlagRef}
                    flagButtonRef={setFlagButtonRef}
                    reportRef={(el) => {
                      reportSection = el
                    }}
                    recordRef={(el) => {
                      recordSection = el
                    }}
                    onScrollTo={scrollToSection}
                    busy={busy}
                    discussing={discussing}
                    onDiscuss={discuss}
                  />
                )}
              </Show>
            </>
          )}
        </Show>
      </div>
    </div>
  )
}
