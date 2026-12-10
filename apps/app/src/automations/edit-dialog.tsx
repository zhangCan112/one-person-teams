import { Button } from "@opt-harness/ui/button"
import { useDialog, useDialogLayer } from "@opt-harness/ui/context/dialog"
import { Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitleGroup } from "@opt-harness/ui/dialog"
import { Field } from "@opt-harness/ui/field"
import { Loader } from "@opt-harness/ui/loader"
import { SegmentedControl, SegmentedControlItem } from "@opt-harness/ui/segmented-control"
import { TextInput } from "@opt-harness/ui/text-input"
import { Textarea } from "@opt-harness/ui/textarea"
import { createMemo, createSignal, For, Match, onCleanup, Show, Switch, untrack } from "solid-js"
import { useLanguage } from "@/runtime/i18n/language"
import { formatServerError } from "@/runtime/server/errors"
import { showToast } from "@/shell/notifications/toast"
import {
  draftChanged,
  draftProblems,
  initialDraft,
  type EditDraft,
  type EditProblem,
  type EditScheduleKind,
  type EditableEntry,
} from "./edit"
import {
  EDIT_SAVE_TIMEOUT,
  transitionEditSave,
  type EditSaveEffect,
  type EditSaveEvent,
  type EditSaveState,
} from "./edit-machine"
import type { AutomationItem } from "./model"

const KINDS: EditScheduleKind[] = ["at", "every", "cron"]

function isScheduleKind(value: string | null): value is EditScheduleKind {
  return value === "at" || value === "every" || value === "cron"
}

const ERROR = {
  at: "automations.edit.error.at",
  every: "automations.edit.error.every",
  cron: "automations.edit.error.cron",
  text: "automations.edit.error.text",
} as const

function Problem(props: { problem?: EditProblem }) {
  const language = useLanguage()

  return (
    <Show when={props.problem}>
      {(problem) => (
        <p role="alert" class="text-[12px] leading-[var(--line-height-compact)] text-v2-state-fg-danger">
          {language.t(ERROR[problem()])}
        </p>
      )}
    </Show>
  )
}

/**
 * Edits an automation's schedule and prompt. The server has no update call, so saving recreates it; the dialog says so
 * rather than leaving the reset run count to be discovered later.
 */
export function AutomationEditDialog(props: {
  entry: EditableEntry<AutomationItem>
  onSave: (draft: EditDraft) => Promise<void>
}) {
  const language = useLanguage()
  const dialog = useDialog()
  const layer = useDialogLayer()

  const row = () => props.entry.row
  const initial = initialDraft(row(), Date.now())

  const [save, setSave] = createSignal<EditSaveState>({ status: "editing", draft: initial, attempt: 0 })

  const draft = () => save().draft
  const saving = () => save().status === "saving"
  const problems = createMemo(() => draftProblems(draft(), row(), Date.now()))
  const changed = createMemo(() => draftChanged(draft(), initial))
  const canSubmit = () => !saving() && changed() && !problems().schedule && !problems().text

  const timers = new Map<number, ReturnType<typeof setTimeout>>()

  const dispatch = (event: EditSaveEvent) =>
    untrack(() => {
      const previous = save()
      const next = transitionEditSave(previous, event)

      if (next.state !== previous) setSave(next.state)
      next.effects.forEach(run)
    })

  const run = (effect: EditSaveEffect) => {
    if (effect.type === "close") return dialog.close(layer?.id)

    if (effect.type === "failed") {
      const fallback = language.t("common.requestFailed")

      return showToast({
        variant: "error",
        title: fallback,
        description: effect.error ? formatServerError(effect.error, language.t) : fallback,
      })
    }

    if (effect.type === "timer.clear") {
      clearTimeout(timers.get(effect.attempt))
      timers.delete(effect.attempt)

      return
    }

    timers.set(
      effect.attempt,
      setTimeout(() => dispatch({ type: "save.timed-out", attempt: effect.attempt }), EDIT_SAVE_TIMEOUT),
    )
    void Promise.try(() => props.onSave(effect.draft)).then(
      () => dispatch({ type: "save.succeeded", attempt: effect.attempt }),
      (error) => dispatch({ type: "save.failed", attempt: effect.attempt, error }),
    )
  }

  onCleanup(() => {
    timers.forEach((timer) => clearTimeout(timer))
    dispatch({ type: "disposed" })
  })

  const edit = (patch: Partial<EditDraft>) => dispatch({ type: "draft.changed", draft: { ...draft(), ...patch } })

  const submit = (event: SubmitEvent) => {
    event.preventDefault()
    if (!canSubmit()) return
    dispatch({ type: "submitted" })
  }

  return (
    <Dialog fit>
      <DialogHeader hideClose>
        <DialogTitleGroup
          title={language.t("automations.edit.title")}
          description={language.t("automations.edit.description")}
        />
      </DialogHeader>
      <form class="contents" onSubmit={submit}>
        <DialogBody class="flex flex-col gap-5 px-4">
          <Field invalid={!!problems().schedule}>
            <Field.Label>{language.t("automations.edit.schedule")}</Field.Label>
            <Field.Prefix>{language.t("automations.edit.zone", { zone: row().tz })}</Field.Prefix>
            <SegmentedControl
              class="segmented-control-v2--full-width"
              value={draft().kind}
              disabled={saving()}
              aria-label={language.t("automations.edit.schedule")}
              onChange={(kind) => isScheduleKind(kind) && edit({ kind })}
            >
              <For each={KINDS}>
                {(kind) => (
                  <SegmentedControlItem value={kind}>
                    {language.t(`automations.edit.kind.${kind}`)}
                  </SegmentedControlItem>
                )}
              </For>
            </SegmentedControl>
            <div class="w-full">
              <Switch>
                <Match when={draft().kind === "at"}>
                  <TextInput
                    type="datetime-local"
                    appearance="large"
                    class="!w-full"
                    value={draft().at}
                    disabled={saving()}
                    invalid={!!problems().schedule}
                    aria-label={language.t("automations.edit.schedule")}
                    onInput={(event) => edit({ at: event.currentTarget.value })}
                  />
                </Match>
                <Match when={draft().kind === "every"}>
                  <TextInput
                    appearance="large"
                    class="!w-full"
                    value={draft().every}
                    placeholder={language.t("automations.edit.everyPlaceholder")}
                    disabled={saving()}
                    invalid={!!problems().schedule}
                    spellcheck={false}
                    autocomplete="off"
                    aria-label={language.t("automations.edit.schedule")}
                    onInput={(event) => edit({ every: event.currentTarget.value })}
                  />
                </Match>
                <Match when={draft().kind === "cron"}>
                  <TextInput
                    appearance="large"
                    class="!w-full"
                    value={draft().cron}
                    placeholder={language.t("automations.edit.cronPlaceholder")}
                    disabled={saving()}
                    invalid={!!problems().schedule}
                    spellcheck={false}
                    autocomplete="off"
                    aria-label={language.t("automations.edit.schedule")}
                    onInput={(event) => edit({ cron: event.currentTarget.value })}
                  />
                </Match>
              </Switch>
            </div>
            <Problem problem={problems().schedule} />
          </Field>

          <Field invalid={!!problems().text}>
            <Field.Label>{language.t("automations.edit.text")}</Field.Label>
            <Textarea
              class="!w-full"
              rows={6}
              value={draft().text}
              placeholder={language.t("automations.edit.textPlaceholder")}
              disabled={saving()}
              invalid={!!problems().text}
              aria-label={language.t("automations.edit.text")}
              onInput={(event) => edit({ text: event.currentTarget.value })}
            />
            <Problem problem={problems().text} />
          </Field>
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={() => dialog.close(layer?.id)}>
            {language.t("common.cancel")}
          </Button>
          <Button type="submit" variant={saving() ? "loading" : "contrast"} disabled={!canSubmit()}>
            <Show when={saving()}>
              <Loader class="size-3.5 shrink-0" />
            </Show>
            {language.t("common.save")}
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  )
}
