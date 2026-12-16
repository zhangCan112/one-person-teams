import { For, Show, createMemo, createSignal, createUniqueId, getOwner, onCleanup, onMount, runWithOwner } from "solid-js"
import { createStore } from "solid-js/store"
import { render } from "solid-js/web"
import { Icon } from "@opt-harness/ui/icon"
import { Loader } from "@opt-harness/ui/loader"
import { DiagramPreview } from "@opt-harness/ui/diagram-preview"
import { useDialog } from "@opt-harness/ui/context/dialog"
import { Markdown } from "@opt-harness/session-ui/markdown"
import { MarkdownProvider, type MarkdownCodeBlocks } from "@opt-harness/session-ui/context/markdown"
import { createKeyed, usePlugin, type MountedSession } from "@opencode/plugin/gui"
import { uuid } from "@opencode/util/uuid"
import type definition from "./index"
import {
  addressedPointCount,
  agreedPointCount,
  annotationCount,
  answeredChoiceCount,
  buildFeedbackAnswer,
  choiceAnswered,
  choiceAnswerOf,
  choiceMatchesRecommendation,
  draftIsEmpty,
  pointAgreed,
  recommendedOptionIDs,
  sameDiagramTarget,
  selectionsOf,
  unannotatedCount,
  type PinpointChoiceDraft,
  type PinpointChoices,
  type PinpointDiagramAnnotation,
  type PinpointPoint,
  type PinpointReview,
  type PinpointSelectionAnnotation,
  type PinpointUnannotated,
} from "./codec"
import { draftOf } from "./drafts"
import { PinpointMermaid } from "./mermaid-block"
import { mermaidBlocks } from "./mermaid-source"
import {
  INITIAL_REVIEW_STATE,
  reviewBusy,
  reviewError,
  reviewSending,
  transitionReview,
  type ReviewEffect,
  type ReviewEvent,
  type ReviewState,
} from "./review-machine"

const REQUEST_TIMEOUT_MS = 30_000

type EditableAnswer = { selected: string[]; custom: string; customSelected: boolean }

type EditableDraft = {
  overall: string
  points: Record<string, string>
  selections?: Record<
    string,
    Array<{ id: string; quote: string; comment: string; diagram?: PinpointDiagramAnnotation }>
  >
  answers?: Record<string, EditableAnswer | undefined>
  agreed?: Record<string, boolean | undefined>
  unannotated: PinpointUnannotated
}

type SelectionFocus = { readonly id: string; readonly token: number }

type PendingSelection = {
  readonly pointID: string
  readonly quote: string
  readonly left: number
  readonly top: number
  readonly above: boolean
}

function formatNumber(index: number) {
  return String(index + 1).padStart(2, "0")
}

function causeMessage(cause: unknown): string | undefined {
  if (cause instanceof Error && cause.message.trim()) return cause.message.trim().slice(0, 300)
  if (typeof cause === "string" && cause.trim()) return cause.trim().slice(0, 300)
  return undefined
}

export default function ReviewPanel(props: { session: MountedSession; review: PinpointReview }) {
  const ctx = usePlugin<typeof definition>()

  const store = () => ctx.stores.drafts(props.session)
  const draft = createMemo(() => draftOf(store().value, props.review.formID))
  const notes = createMemo(() => annotationCount(props.review, draft()))
  const answered = createMemo(() => answeredChoiceCount(props.review, draft()))
  const agreed = createMemo(() => agreedPointCount(props.review, draft()))
  const addressedPoints = createMemo(() => addressedPointCount(props.review, draft()))
  const remaining = createMemo(() => unannotatedCount(props.review, draft()))
  const progress = createMemo(() => {
    const total = props.review.points.length
    return total === 0 ? 0 : Math.round((addressedPoints() / total) * 100)
  })
  const title = () => props.review.title.trim() || ctx.t("header.fallbackTitle")

  const [state, setState] = createSignal<ReviewState>(INITIAL_REVIEW_STATE)
  const [editors, setEditors] = createStore<Record<string, boolean | undefined>>({})
  const [pendingSelection, setPendingSelection] = createSignal<PendingSelection | undefined>()
  const [focusSelection, setFocusSelection] = createSignal<SelectionFocus | undefined>()
  const timers = new Map<number, ReturnType<typeof setTimeout>>()
  let focusToken = 0
  let rootRef: HTMLDivElement | undefined

  const requestFocus = (id: string) => {
    setFocusSelection({ id, token: ++focusToken })
  }

  const busy = () => reviewBusy(state())
  const error = () => reviewError(state())
  const sending = () => reviewSending(state())

  const mutateDraft = (mutate: (entry: EditableDraft) => void) => {
    store().update((value) => {
      const reviews = value.reviews as Record<string, EditableDraft>
      let entry = reviews[props.review.formID]
      if (!entry) {
        entry = { overall: "", points: {}, selections: {}, answers: {}, agreed: {}, unannotated: "undecided" }
        reviews[props.review.formID] = entry
      }
      mutate(entry)
    })
  }

  const clearDraft = (formID: string) => {
    store().update((value) => {
      delete (value.reviews as Record<string, unknown>)[formID]
    })
  }

  const settle = (effect: ReviewEffect, event: ReviewEvent) => {
    if (!timers.has(effect.attempt)) return
    const timer = timers.get(effect.attempt)
    if (timer !== undefined) clearTimeout(timer)
    timers.delete(effect.attempt)
    dispatch(event)
  }

  const send = (effect: ReviewEffect) => {
    const session = props.session
    const review = props.review
    const answeredFrom = draftOf(ctx.stores.drafts(session).value, review.formID)
    const timer = setTimeout(() => {
      if (!timers.has(effect.attempt)) return
      timers.delete(effect.attempt)
      dispatch({ type: "failed", attempt: effect.attempt, action: effect.action, error: ctx.t("error.timeout") })
    }, REQUEST_TIMEOUT_MS)
    timers.set(effect.attempt, timer)

    const request =
      effect.action === "submit"
        ? session.server.data.session.form.reply({
            sessionID: session.id,
            formID: review.formID,
            answer: buildFeedbackAnswer(review, answeredFrom),
          })
        : session.server.data.session.form.cancel({
            sessionID: session.id,
            formID: review.formID,
            message: "cancelled by user",
          })

    void Promise.resolve(request).then(
      () => settle(effect, { type: "succeeded", attempt: effect.attempt, action: effect.action }),
      (cause: unknown) =>
        settle(effect, {
          type: "failed",
          attempt: effect.attempt,
          action: effect.action,
          error: causeMessage(cause) ?? ctx.t("error.requestFailed"),
        }),
    )
  }

  const dispatch = (event: ReviewEvent) => {
    const previous = state()
    const next = transitionReview(previous, event)
    if (next.state !== previous) setState(next.state)
    if (next.state.status === "resolved" && previous.status !== "resolved") clearDraft(props.review.formID)
    for (const effect of next.effects) send(effect)
  }

  const clearPendingSelection = () => {
    if (pendingSelection()) setPendingSelection(undefined)
  }

  const handleSelectionChange = () => {
    const selection = window.getSelection()
    if (!selection || selection.isCollapsed) clearPendingSelection()
  }

  onCleanup(() => {
    for (const timer of timers.values()) clearTimeout(timer)
    timers.clear()
    document.removeEventListener("selectionchange", handleSelectionChange)
    dispatch({ type: "disposed" })
  })

  onMount(() => {
    // The floating action is tied to a transient selection; clear it when the browser selection collapses.
    document.addEventListener("selectionchange", handleSelectionChange)
  })

  const setNote = (pointID: string, value: string) => {
    mutateDraft((entry) => {
      if (value) entry.points[pointID] = value
      else delete entry.points[pointID]
    })
  }

  const removeNote = (pointID: string) => {
    mutateDraft((entry) => {
      delete entry.points[pointID]
    })
    setEditors(pointID, false)
  }

  const addSelection = (pointID: string, quote: string) => {
    const id = uuid()
    mutateDraft((entry) => {
      const selections = (entry.selections ??= {})
      const list = selections[pointID] ?? []
      list.push({ id, quote, comment: "" })
      selections[pointID] = list
    })
    requestFocus(id)
    setPendingSelection(undefined)
    window.getSelection()?.removeAllRanges()
  }

  const openDiagramAnnotation = (pointID: string, target: PinpointDiagramAnnotation, quote: string) => {
    if (state().status !== "editing") return
    const existing = selectionsOf(draft(), pointID).find((item) => item.diagram && sameDiagramTarget(item.diagram, target))
    if (existing) {
      requestFocus(existing.id)
      return
    }
    const id = uuid()
    mutateDraft((entry) => {
      const selections = (entry.selections ??= {})
      const list = selections[pointID] ?? []
      list.push({ id, quote, comment: "", diagram: target })
      selections[pointID] = list
    })
    requestFocus(id)
  }

  const setSelectionNote = (pointID: string, id: string, value: string) => {
    mutateDraft((entry) => {
      const item = entry.selections?.[pointID]?.find((entry) => entry.id === id)
      if (item) item.comment = value
    })
  }

  const removeSelectionNote = (pointID: string, id: string) => {
    mutateDraft((entry) => {
      const selections = entry.selections
      if (!selections) return
      const list = selections[pointID]
      if (!list) return
      const next = list.filter((item) => item.id !== id)
      if (next.length > 0) selections[pointID] = next
      else delete selections[pointID]
    })
  }

  const captureSelection = () => {
    const root = rootRef
    const selection = window.getSelection()
    if (!root || !selection || selection.isCollapsed || selection.rangeCount === 0) {
      clearPendingSelection()
      return
    }
    const range = selection.getRangeAt(0)
    const startNode = range.startContainer
    const endNode = range.endContainer
    const startElement = startNode instanceof Element ? startNode : startNode.parentElement
    const endElement = endNode instanceof Element ? endNode : endNode.parentElement
    const startHost = startElement?.closest<HTMLElement>('[data-slot="pinpoint-point-content"]')
    const endHost = endElement?.closest<HTMLElement>('[data-slot="pinpoint-point-content"]')
    const pointID = startHost?.dataset.pointId
    if (!startHost || !endHost || startHost !== endHost || !pointID || !root.contains(startHost)) {
      clearPendingSelection()
      return
    }
    const quote = selection.toString().replace(/\s+/g, " ").trim().slice(0, 1_000)
    if (!quote) {
      clearPendingSelection()
      return
    }
    const rect = range.getBoundingClientRect()
    const rootRect = root.getBoundingClientRect()
    if (rect.width === 0 && rect.height === 0) {
      clearPendingSelection()
      return
    }
    const center = rect.left - rootRect.left + rect.width / 2
    const left = Math.min(Math.max(center, 72), rootRect.width - 72)
    const below = rect.bottom - rootRect.top + 8
    const above = rect.top - rootRect.top - 8
    const canPlaceBelow = below + 36 <= rootRect.height - 96
    setPendingSelection({
      pointID,
      quote,
      left,
      top: canPlaceBelow ? below : above,
      above: !canPlaceBelow,
    })
  }

  const setAgreed = (pointID: string, next: boolean) => {
    mutateDraft((entry) => {
      const agreedPoints = (entry.agreed ??= {})
      if (next) agreedPoints[pointID] = true
      else delete agreedPoints[pointID]
    })
  }

  const setOverall = (value: string) => {
    mutateDraft((entry) => {
      entry.overall = value
    })
  }

  const setUnannotated = (value: PinpointUnannotated) => {
    mutateDraft((entry) => {
      entry.unannotated = value
    })
  }

  const answerEntry = (entry: EditableDraft, pointID: string): EditableAnswer => {
    const answers = (entry.answers ??= {})
    let answer = answers[pointID]
    if (!answer) {
      answer = { selected: [], custom: "", customSelected: false }
      answers[pointID] = answer
    }
    return answer
  }

  const pickChoice = (point: PinpointPoint, optionID: string) => {
    mutateDraft((entry) => {
      const answer = answerEntry(entry, point.id)
      if (point.choices?.multiple) {
        if (answer.selected.includes(optionID)) answer.selected = answer.selected.filter((id) => id !== optionID)
        else answer.selected.push(optionID)
        return
      }
      answer.selected = [optionID]
      answer.customSelected = false
    })
  }

  const setChoiceCustomSelected = (point: PinpointPoint, selected: boolean) => {
    mutateDraft((entry) => {
      const answer = answerEntry(entry, point.id)
      answer.customSelected = selected
      if (selected && !point.choices?.multiple) answer.selected = []
    })
  }

  const setChoiceCustomText = (point: PinpointPoint, value: string) => {
    mutateDraft((entry) => {
      const answer = answerEntry(entry, point.id)
      answer.custom = value
      if (value.trim() && !answer.customSelected) {
        answer.customSelected = true
        if (!point.choices?.multiple) answer.selected = []
      }
    })
  }

  const toggleRecommendation = (point: PinpointPoint) => {
    const choices = point.choices
    if (!choices) return
    const recommended = recommendedOptionIDs(choices)
    if (recommended.length === 0) return
    mutateDraft((entry) => {
      const answer = answerEntry(entry, point.id)
      if (choiceMatchesRecommendation(choices, answer)) {
        answer.selected = []
        return
      }
      answer.selected = [...recommended]
      answer.customSelected = false
    })
  }

  const footerSummary = () => {
    const parts: string[] = []
    if (notes() > 0) parts.push(ctx.plural("footer.notes", notes()))
    if (answered() > 0) parts.push(ctx.plural("footer.answers", answered()))
    if (agreed() > 0) parts.push(ctx.plural("footer.agreed", agreed()))
    return parts.length > 0 ? parts.join(" · ") : ctx.t("footer.noNotes")
  }

  const submit = () => {
    if (state().status !== "editing") return
    dispatch({ type: "submit" })
  }

  const cancel = () => {
    if (state().status !== "editing") return
    if (!draftIsEmpty(props.review, draft())) {
      void ctx.dialogs
        .confirm({
          title: ctx.t("actions.confirmCancelTitle"),
          description: ctx.t("actions.confirmCancelDescription"),
          confirm: ctx.t("actions.confirmCancelConfirm"),
          cancel: ctx.t("actions.confirmCancelKeep"),
          danger: true,
        })
        .then((confirmed) => {
          if (confirmed && state().status === "editing") dispatch({ type: "cancel" })
        })
        .catch(() => undefined)
      return
    }
    dispatch({ type: "cancel" })
  }

  const primaryLabel = () => {
    if (sending()?.action === "submit") return ctx.t("actions.sending")
    if (draft().unannotated === "agreed" && draftIsEmpty(props.review, draft())) return ctx.t("actions.approveAll")
    if (draftIsEmpty(props.review, draft())) return ctx.t("actions.submitNoNotes")
    return ctx.t("actions.submit")
  }

  const editorOpen = (pointID: string, note: string) => !!editors[pointID] || note.trim().length > 0

  const radioName = createUniqueId()
  const overallID = `${radioName}-overall`
  const overallLabelID = `${overallID}-label`

  return (
    <div
      class="pp-root"
      data-component="pinpoint-review"
      ref={rootRef}
      onMouseUp={captureSelection}
      onKeyUp={captureSelection}
      onTouchEnd={() => setTimeout(captureSelection, 0)}
      onKeyDown={(event) => {
        if (event.defaultPrevented || event.isComposing) return
        if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
          event.preventDefault()
          submit()
        }
      }}
    >
      <header class="pp-header">
        <div class="pp-header-inner">
          <div class="pp-kicker">
            <span class="pp-mark" aria-hidden="true">
              <Icon name={ctx.icons.pinpoint} size="small" />
            </span>
            <span class="pp-kicker-text">{ctx.t("header.kicker")}</span>
          </div>
          <h1 class="pp-title" dir="auto">
            {title()}
          </h1>
          <Show when={props.review.summary}>
            {(summary) => (
              <p class="pp-summary" dir="auto">
                {summary()}
              </p>
            )}
          </Show>
          <div class="pp-meta">
            <span class="pp-meta-counts">
              <span>{ctx.plural("header.points", props.review.points.length)}</span>
              <Show when={notes() > 0}>
                <span class="pp-meta-sep" aria-hidden="true">
                  ·
                </span>
                <span>{ctx.plural("header.notes", notes())}</span>
              </Show>
              <Show when={answered() > 0}>
                <span class="pp-meta-sep" aria-hidden="true">
                  ·
                </span>
                <span>{ctx.plural("header.answers", answered())}</span>
              </Show>
              <Show when={agreed() > 0}>
                <span class="pp-meta-sep" aria-hidden="true">
                  ·
                </span>
                <span>{ctx.plural("header.agreed", agreed())}</span>
              </Show>
            </span>
            <span class="pp-meter" aria-hidden="true">
              <span class="pp-meter-fill" style={{ width: `${progress()}%` }} />
            </span>
          </div>
        </div>
      </header>

      <div class="pp-scroll" data-scrollable onScroll={clearPendingSelection}>
        <div class="pp-sheet">
          <For each={props.review.points}>
            {(point, index) => {
              const note = () => draft().points[point.id] ?? ""
              const selections = () => selectionsOf(draft(), point.id)
              const annotated = () =>
                note().trim().length > 0 || selections().some((item) => item.comment.trim().length > 0)
              const answered = () => point.choices !== undefined && choiceAnswered(draft(), point.id)
              const agreed = () => point.choices === undefined && pointAgreed(draft(), point.id)
              return (
                <PointSection
                  point={point}
                  index={index()}
                  note={note()}
                  selections={selections()}
                  answer={choiceAnswerOf(draft(), point.id)}
                  addressed={annotated() || answered() || agreed()}
                  agreed={agreed()}
                  focusSelection={focusSelection()}
                  open={editorOpen(point.id, note())}
                  autofocus={!!editors[point.id] && note().trim().length === 0}
                  disabled={busy()}
                  onOpen={() => setEditors(point.id, true)}
                  onRemove={() => removeNote(point.id)}
                  onInput={(value) => setNote(point.id, value)}
                  onToggleAgree={() => setAgreed(point.id, !agreed())}
                  onChoicePick={(optionID) => pickChoice(point, optionID)}
                  onChoiceRecommend={() => toggleRecommendation(point)}
                  onChoiceCustomSelected={(selected) => setChoiceCustomSelected(point, selected)}
                  onChoiceCustomInput={(value) => setChoiceCustomText(point, value)}
                  onDiagramAnnotate={(target, quote) => openDiagramAnnotation(point.id, target, quote)}
                  onSelectionInput={(id, value) => setSelectionNote(point.id, id, value)}
                  onSelectionRemove={(id) => removeSelectionNote(point.id, id)}
                />
              )
            }}
          </For>

          <section class="pp-overall" aria-labelledby={overallLabelID}>
            <div class="pp-overall-head">
              <label id={overallLabelID} class="pp-overall-label" for={overallID}>
                {ctx.t("overall.label")}
              </label>
            </div>
            <textarea
              id={overallID}
              class="pp-overall-input"
              rows={3}
              dir="auto"
              placeholder={ctx.t("overall.placeholder")}
              aria-label={ctx.t("overall.aria")}
              value={draft().overall}
              disabled={busy()}
              onInput={(event) => setOverall(event.currentTarget.value)}
            />
          </section>
        </div>
      </div>

      <footer class="pp-footer">
        <div class="pp-footer-inner">
          <div class="pp-footer-top">
            <div class="pp-footer-stat">
              <Icon name="comment" size="small" />
              <span>{footerSummary()}</span>
            </div>
            <Show
              when={remaining() > 0}
              fallback={
                <div class="pp-footer-done">
                  <Icon name="circle-check" size="small" />
                  <span>{ctx.t("unannotated.none")}</span>
                </div>
              }
            >
              <div class="pp-choice" title={ctx.t("unannotated.hint")}>
                <span class="pp-choice-label">{ctx.t("unannotated.label")}</span>
                <div class="pp-seg" role="radiogroup" aria-label={ctx.t("unannotated.label")}>
                  <label class="pp-seg-item" data-active={draft().unannotated === "undecided" || undefined}>
                    <input
                      class="pp-sr-only"
                      type="radio"
                      name={`${radioName}-unannotated`}
                      value="undecided"
                      checked={draft().unannotated === "undecided"}
                      disabled={busy()}
                      onChange={() => setUnannotated("undecided")}
                    />
                    <span>{ctx.t("unannotated.undecided")}</span>
                  </label>
                  <label class="pp-seg-item" data-active={draft().unannotated === "agreed" || undefined}>
                    <input
                      class="pp-sr-only"
                      type="radio"
                      name={`${radioName}-unannotated`}
                      value="agreed"
                      checked={draft().unannotated === "agreed"}
                      disabled={busy()}
                      onChange={() => setUnannotated("agreed")}
                    />
                    <span>{ctx.t("unannotated.agreed")}</span>
                  </label>
                </div>
              </div>
            </Show>
          </div>

          <Show when={error()}>
            {(message) => (
              <div class="pp-footer-error" role="alert">
                <Icon name="circle-exclamation" size="small" />
                <span>{message()}</span>
              </div>
            )}
          </Show>

          <div class="pp-footer-actions">
            <button
              type="button"
              class="pp-button pp-button--ghost"
              disabled={busy()}
              onClick={cancel}
              data-action="pinpoint-cancel"
            >
              <Show when={sending()?.action === "cancel"}>
                <Loader class="pp-loader" width={14} height={14} />
              </Show>
              <span>{sending()?.action === "cancel" ? ctx.t("actions.cancelling") : ctx.t("actions.cancel")}</span>
            </button>
            <button
              type="button"
              class="pp-button pp-button--primary"
              disabled={busy()}
              onClick={submit}
              data-action="pinpoint-submit"
            >
              <Show when={sending()?.action === "submit"}>
                <Loader class="pp-loader" width={14} height={14} />
              </Show>
              <span>{primaryLabel()}</span>
            </button>
          </div>
        </div>
      </footer>

      <Show when={pendingSelection()}>
        {(pending) => (
          <button
            type="button"
            class="pp-selection-action"
            data-above={pending().above || undefined}
            style={{ left: `${pending().left}px`, top: `${pending().top}px` }}
            onPointerDown={(event) => event.preventDefault()}
            onClick={() => addSelection(pending().pointID, pending().quote)}
            data-action="pinpoint-annotate-selection"
          >
            <Icon name="comment" size="small" />
            <span>{ctx.t("selection.annotate")}</span>
          </button>
        )}
      </Show>
    </div>
  )
}

function PointSection(props: {
  point: PinpointPoint
  index: number
  note: string
  selections: readonly PinpointSelectionAnnotation[]
  answer: PinpointChoiceDraft
  addressed: boolean
  agreed: boolean
  focusSelection?: SelectionFocus
  open: boolean
  autofocus: boolean
  disabled: boolean
  onOpen: () => void
  onRemove: () => void
  onInput: (value: string) => void
  onToggleAgree: () => void
  onChoicePick: (optionID: string) => void
  onChoiceRecommend: () => void
  onChoiceCustomSelected: (selected: boolean) => void
  onChoiceCustomInput: (value: string) => void
  onDiagramAnnotate: (target: PinpointDiagramAnnotation, quote: string) => void
  onSelectionInput: (id: string, value: string) => void
  onSelectionRemove: (id: string) => void
}) {
  const ctx = usePlugin<typeof definition>()
  const dialog = useDialog()
  const owner = getOwner()
  const diagrams = mermaidBlocks(props.point.content)
  const diagramMatch = { render: new Set(["mermaid"]), actions: new Set<string>() }
  const usedDiagramSources = new Map<string, number>()
  const codeBlocks: MarkdownCodeBlocks = {
    current: () => diagramMatch,
    actions: () => [],
    render: (target, block, fallback) => {
      if (block.language !== "mermaid") return undefined
      const candidates = diagrams
        .map((candidate, index) => ({ candidate, index: index + 1 }))
        .filter((entry) => entry.candidate.source === block.code)
      const seen = usedDiagramSources.get(block.code) ?? 0
      usedDiagramSources.set(block.code, seen + 1)
      const initialBlock = candidates[Math.min(seen, candidates.length - 1)]?.index ?? 1
      return runWithOwner(owner, () =>
        render(
          () => (
            <PinpointMermaid
              ctx={ctx}
              source={block.code}
              blocks={diagrams}
              initialBlock={initialBlock}
              fallback={fallback}
              annotations={() => props.selections}
              disabled={props.disabled}
              onAnnotate={(target, quote) => props.onDiagramAnnotate(target, quote)}
              onMaximize={(svg) => {
                const clone = svg.cloneNode(true) as SVGSVGElement
                dialog.show(() => <DiagramPreview svg={clone} />)
              }}
            />
          ),
          target,
        ),
      )
    },
  }

  return (
    <section class="pp-point" data-annotated={props.addressed || undefined} data-slot="pinpoint-point">
      <div class="pp-point-rail" aria-hidden="true">
        <span class="pp-point-number">{formatNumber(props.index)}</span>
      </div>
      <div class="pp-point-main">
        <Show when={props.point.title}>
          {(heading) => (
            <h2 class="pp-point-title" dir="auto">
              {heading()}
            </h2>
          )}
        </Show>
        <div class="pp-point-content" data-slot="pinpoint-point-content" data-point-id={props.point.id} dir="auto">
          <MarkdownProvider codeBlocks={codeBlocks}>
            <Markdown text={props.point.content} />
          </MarkdownProvider>
        </div>
        <Show when={props.point.choices}>
          {(choices) => (
            <ChoiceGroup
              number={formatNumber(props.index)}
              choices={choices()}
              answer={props.answer}
              disabled={props.disabled}
              onPick={props.onChoicePick}
              onRecommend={props.onChoiceRecommend}
              onCustomSelected={props.onChoiceCustomSelected}
              onCustomInput={props.onChoiceCustomInput}
            />
          )}
        </Show>
        <div class="pp-note">
          <For each={props.selections}>
            {(item) => (
              <SelectionNote
                item={item}
                focus={props.focusSelection}
                disabled={props.disabled}
                onInput={(value) => props.onSelectionInput(item.id, value)}
                onRemove={() => props.onSelectionRemove(item.id)}
              />
            )}
          </For>
          <Show when={props.point.choices === undefined || !props.open}>
            <div class="pp-point-actions">
              <Show when={props.point.choices === undefined}>
                <button
                  type="button"
                  class="pp-agree"
                  data-active={props.agreed || undefined}
                  aria-pressed={props.agreed}
                  disabled={props.disabled}
                  onClick={props.onToggleAgree}
                  data-action="pinpoint-agree"
                >
                  <Icon name="circle-check" size="small" />
                  <span>{props.agreed ? ctx.t("point.agreed") : ctx.t("point.agree")}</span>
                </button>
              </Show>
              <Show when={!props.open}>
                <button
                  type="button"
                  class="pp-note-trigger"
                  disabled={props.disabled}
                  onClick={props.onOpen}
                  data-action="pinpoint-add-note"
                >
                  <Icon name="comment" size="small" />
                  <span>{ctx.t("point.addNote")}</span>
                </button>
              </Show>
            </div>
          </Show>
          <Show when={props.open}>
            <NoteEditor
              number={formatNumber(props.index)}
              note={props.note}
              autofocus={props.autofocus}
              disabled={props.disabled}
              onInput={props.onInput}
              onRemove={props.onRemove}
            />
          </Show>
        </div>
      </div>
    </section>
  )
}

function ChoiceGroup(props: {
  number: string
  choices: PinpointChoices
  answer: PinpointChoiceDraft
  disabled: boolean
  onPick: (optionID: string) => void
  onRecommend: () => void
  onCustomSelected: (selected: boolean) => void
  onCustomInput: (value: string) => void
}) {
  const ctx = usePlugin<typeof definition>()
  const radioName = createUniqueId()
  const customSelected = () => props.answer.customSelected
  const hasRecommendation = recommendedOptionIDs(props.choices).length > 0
  const recommendationActive = () => choiceMatchesRecommendation(props.choices, props.answer)

  return (
    <div class="pp-choices" data-multiple={props.choices.multiple || undefined}>
      <div class="pp-choices-head">
        <div class="pp-choices-mode">
          {props.choices.multiple ? ctx.t("choice.multiHint") : ctx.t("choice.singleHint")}
        </div>
        <Show when={hasRecommendation}>
          <button
            type="button"
            class="pp-agree pp-choice-recommend"
            data-active={recommendationActive() || undefined}
            aria-pressed={recommendationActive()}
            disabled={props.disabled}
            onClick={props.onRecommend}
            data-action="pinpoint-agree-recommendation"
          >
            <Icon name="circle-check" size="small" />
            <span>
              {recommendationActive() ? ctx.t("choice.agreedRecommended") : ctx.t("choice.agreeRecommended")}
            </span>
          </button>
        </Show>
      </div>
      <div
        class="pp-choice-list"
        role={props.choices.multiple ? "group" : "radiogroup"}
        aria-label={ctx.t("choice.aria", { number: props.number })}
      >
        <For each={props.choices.options}>
          {(option) => {
            const picked = () => props.answer.selected.includes(option.id)
            return (
              <label
                class="pp-choice-option"
                data-picked={picked() || undefined}
                data-disabled={props.disabled || undefined}
                data-action="pinpoint-choice-option"
                data-option-id={option.id}
              >
                <input
                  class="pp-sr-only"
                  type={props.choices.multiple ? "checkbox" : "radio"}
                  name={props.choices.multiple ? undefined : `${radioName}-choice`}
                  value={option.id}
                  checked={picked()}
                  disabled={props.disabled}
                  onChange={() => props.onPick(option.id)}
                />
                <span class="pp-choice-mark" aria-hidden="true" />
                <span class="pp-choice-copy">
                  <span class="pp-choice-heading">
                    <span class="pp-choice-text" dir="auto">
                      {option.label}
                    </span>
                    <Show when={option.recommended}>
                      <span class="pp-choice-recommended">{ctx.t("choice.recommended")}</span>
                    </Show>
                  </span>
                  <Show when={option.description}>
                    {(description) => (
                      <span class="pp-choice-description" dir="auto">
                        {description()}
                      </span>
                    )}
                  </Show>
                </span>
              </label>
            )
          }}
        </For>
        <div
          class="pp-choice-option pp-choice-other"
          data-picked={customSelected() || undefined}
          data-disabled={props.disabled || undefined}
        >
          <label class="pp-choice-other-head">
            <input
              class="pp-sr-only"
              type={props.choices.multiple ? "checkbox" : "radio"}
              name={props.choices.multiple ? undefined : `${radioName}-choice`}
              value="__custom__"
              checked={customSelected()}
              disabled={props.disabled}
              onChange={(event) => props.onCustomSelected(event.currentTarget.checked)}
            />
            <span class="pp-choice-mark" aria-hidden="true" />
            <span class="pp-choice-copy">
              <span class="pp-choice-text">{ctx.t("choice.other")}</span>
              <span class="pp-choice-description">{ctx.t("choice.otherHint")}</span>
            </span>
          </label>
          <textarea
            class="pp-choice-other-input"
            rows={1}
            dir="auto"
            value={props.answer.custom}
            disabled={props.disabled}
            placeholder={ctx.t("choice.customPlaceholder")}
            aria-label={ctx.t("choice.customAria", { number: props.number })}
            data-action="pinpoint-choice-custom"
            onInput={(event) => props.onCustomInput(event.currentTarget.value)}
          />
        </div>
      </div>
    </div>
  )
}

function SelectionNote(props: {
  item: PinpointSelectionAnnotation
  focus?: SelectionFocus
  disabled: boolean
  onInput: (value: string) => void
  onRemove: () => void
}) {
  const ctx = usePlugin<typeof definition>()
  let textarea: HTMLTextAreaElement | undefined
  let card: HTMLDivElement | undefined

  createKeyed(
    () => (props.focus?.id === props.item.id ? props.focus.token : 0),
    (token) => {
      if (!token) return
      textarea?.focus({ preventScroll: true })
      card?.scrollIntoView({
        block: "nearest",
        behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
      })
    },
  )

  const diagram = () => props.item.diagram
  const meta = () => {
    const target = diagram()
    if (!target) return ""
    if (target.line !== undefined) {
      const label = target.label || target.id || target.kind || ""
      if (label) {
        return ctx.t("diagram.cardElement", {
          block: String(target.block),
          line: String(target.line),
          label,
        })
      }
      return ctx.t("diagram.cardLine", { block: String(target.block), line: String(target.line) })
    }
    const label = target.label || target.id || target.kind || ""
    if (label) return ctx.t("diagram.cardElementOnly", { block: String(target.block), label })
    return ctx.t("diagram.cardWhole", { block: String(target.block) })
  }

  return (
    <div
      class="pp-selection-card"
      data-slot="pinpoint-selection"
      data-diagram={diagram() ? "true" : undefined}
      ref={card}
    >
      <div class="pp-selection-quote">
        <span class="pp-selection-rule" aria-hidden="true" />
        <Show
          when={diagram()}
          fallback={
            <span class="pp-selection-text" dir="auto">
              {props.item.quote}
            </span>
          }
        >
          <span class="pp-selection-copy">
            <span class="pp-selection-meta" dir="auto">
              {meta()}
            </span>
            <span class="pp-selection-text pp-selection-text--code" dir="ltr">
              {props.item.quote}
            </span>
          </span>
        </Show>
        <button
          type="button"
          class="pp-note-remove"
          disabled={props.disabled}
          onClick={props.onRemove}
          data-action="pinpoint-remove-selection"
        >
          {ctx.t("point.removeNote")}
        </button>
      </div>
      <textarea
        ref={textarea}
        class="pp-selection-input"
        rows={2}
        dir="auto"
        value={props.item.comment}
        disabled={props.disabled}
        placeholder={diagram() ? ctx.t("diagram.placeholder") : ctx.t("selection.placeholder")}
        aria-label={diagram() ? ctx.t("diagram.aria") : ctx.t("selection.aria")}
        onInput={(event) => props.onInput(event.currentTarget.value)}
      />
    </div>
  )
}

function NoteEditor(props: {
  number: string
  note: string
  autofocus: boolean
  disabled: boolean
  onInput: (value: string) => void
  onRemove: () => void
}) {
  const ctx = usePlugin<typeof definition>()
  let textarea: HTMLTextAreaElement | undefined

  onMount(() => {
    if (props.autofocus) textarea?.focus({ preventScroll: true })
  })

  return (
    <div class="pp-note-editor">
      <div class="pp-note-head">
        <span class="pp-note-label">
          <Icon name="comment" size="small" />
          <span>{ctx.t("point.noteLabel", { number: props.number })}</span>
        </span>
        <button
          type="button"
          class="pp-note-remove"
          disabled={props.disabled}
          onClick={props.onRemove}
          data-action="pinpoint-remove-note"
        >
          {ctx.t("point.removeNote")}
        </button>
      </div>
      <textarea
        ref={textarea}
        class="pp-note-input"
        rows={2}
        dir="auto"
        value={props.note}
        disabled={props.disabled}
        placeholder={ctx.t("point.notePlaceholder")}
        aria-label={ctx.t("point.noteAria", { number: props.number })}
        onInput={(event) => props.onInput(event.currentTarget.value)}
      />
    </div>
  )
}
