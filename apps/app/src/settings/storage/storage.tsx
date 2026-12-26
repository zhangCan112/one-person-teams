import { isSessionNotFoundError } from "@opencode/client/promise"
import { Button } from "@opt-harness/ui/button"
import { Dialog, DialogFooter, DialogHeader, DialogTitleGroup } from "@opt-harness/ui/dialog"
import { useDialog, useDialogLayer } from "@opt-harness/ui/context/dialog"
import { Loader } from "@opt-harness/ui/loader"
import { Select } from "@opt-harness/ui/select"
import { createEffect, createMemo, createSignal, Match, onCleanup, Show, Switch, untrack, type Component } from "solid-js"
import { useLanguage } from "@/runtime/i18n/language"
import { withBasePath } from "@/runtime/platform/base-path"
import { useServer } from "@/runtime/server/current"
import { useServerSDK } from "@/runtime/server/client"
import { useGlobal } from "@/runtime/server/runtime"
import { listAllSessions } from "@/session/list"
import { errorMessage } from "@/shell/layout/helpers"
import { notifySessionsDeleted } from "@/shell/state/session-cleanup"
import { SettingsList } from "@/settings/list"
import { SettingsRow } from "@/settings/row"
import {
  createStorageCleanupState,
  DEFAULT_RETENTION_DAYS,
  estimateStorage,
  formatBytes,
  initialScanEffect,
  isValidRetentionDays,
  planCleanup,
  readStorageUsage,
  STORAGE_DELETE_TIMEOUT_MS,
  transitionStorageCleanup,
  type CleanupPlan,
  type StorageCleanupEffect,
  type StorageCleanupEvent,
  type StorageCleanupState,
  type StorageUsage,
} from "./machine"
import "@/settings/settings.css"
import "./storage.css"

async function fetchStorageUsage(signal: AbortSignal, refresh: boolean): Promise<StorageUsage | undefined> {
  try {
    const path = withBasePath("/local/storage-usage")
    const response = await fetch(refresh ? `${path}?refresh=1` : path, {
      signal,
      headers: { accept: "application/json" },
    })
    if (!response.ok) return undefined
    return readStorageUsage(await response.json())
  } catch {
    return undefined
  }
}

const RETENTION_PRESETS = [7, 14, 30, 60, 90, 180, 365] as const

function ResultBanner(props: { result: NonNullable<StorageCleanupState["lastResult"]> }) {
  const language = useLanguage()

  return (
    <div class="settings-storage-result" role="status">
      <Show when={props.result.deletedSessions > 0}>
        <span class="settings-storage-result-title">
          {language.plural("settings.storage.result.deleted", props.result.deletedSessions)}
        </span>
      </Show>
      <Show when={props.result.failedRoots > 0}>
        <span class="settings-storage-result-title">
          {language.plural("settings.storage.result.failed", props.result.failedRoots)}
        </span>
        <span class="settings-storage-result-error">
          {language.t("settings.storage.result.error", {
            message: props.result.firstError || language.t("common.requestFailed"),
          })}
        </span>
      </Show>
    </div>
  )
}

function DeleteOldSessionsDialog(props: { plan: CleanupPlan; onConfirm: () => void }) {
  const language = useLanguage()
  const dialog = useDialog()
  const layer = useDialogLayer()

  const close = () => dialog.close(layer?.id)

  const confirm = () => {
    if (dialog.closing) return
    close()
    props.onConfirm()
  }

  return (
    <Dialog fit>
      <DialogHeader hideClose>
        <DialogTitleGroup
          title={language.t("settings.storage.confirm.title")}
          description={
            <div class="flex flex-col gap-2">
              <div>{language.plural("settings.storage.preview.roots", props.plan.rootCount)}</div>
              <div>{language.plural("settings.storage.preview.sessions", props.plan.sessionCount)}</div>
              <div>{language.t("settings.storage.confirm.warning")}</div>
            </div>
          }
        />
      </DialogHeader>
      <DialogFooter>
        <Button variant="ghost" autofocus disabled={dialog.closing} onClick={close}>
          {language.t("common.cancel")}
        </Button>
        <Button variant="danger" disabled={dialog.closing} onClick={confirm}>
          {language.t("settings.storage.confirm.delete")}
        </Button>
      </DialogFooter>
    </Dialog>
  )
}

export const SettingsStorage: Component = () => {
  const language = useLanguage()
  const dialog = useDialog()
  const server = useServer()
  const serverSdk = useServerSDK()
  const global = useGlobal()
  const serverKey = () => serverSdk.url
  const local = () => server.isLocal

  const [days, setDays] = createSignal(DEFAULT_RETENTION_DAYS)
  const [state, setState] = createSignal(createStorageCleanupState(serverKey(), DEFAULT_RETENTION_DAYS))
  const controllers = new Map<number, AbortController>()
  const timers = new Map<number, ReturnType<typeof setTimeout>>()

  const clear = (attempt: number) => {
    const timer = timers.get(attempt)
    if (timer !== undefined) clearTimeout(timer)
    timers.delete(attempt)
    controllers.get(attempt)?.abort()
    controllers.delete(attempt)
  }

  onCleanup(() => {
    for (const attempt of new Set([...timers.keys(), ...controllers.keys()])) clear(attempt)
  })

  const dispatch = (event: StorageCleanupEvent) =>
    untrack(() => {
      const previous = state()
      const next = transitionStorageCleanup(previous, event)
      if (next.state !== previous) setState(next.state)
      next.effects.forEach(run)
    })

  function run(effect: StorageCleanupEffect) {
    const attempt = effect.attempt
    const controller = new AbortController()
    controllers.set(attempt, controller)

    const settle = (event: StorageCleanupEvent) => {
      clear(attempt)
      dispatch(event)
    }

    if (effect.type === "scan") {
      timers.set(
        attempt,
        setTimeout(() => {
          controller.abort()
          settle({ type: "scan.timed-out", attempt })
        }, effect.timeoutMs),
      )

      void Promise.all([
        listAllSessions(serverSdk.api.session, { limit: 500, order: "desc" }, { signal: controller.signal }),
        serverSdk.api.session.active({ signal: controller.signal }),
        local() ? fetchStorageUsage(controller.signal, effect.refreshUsage) : Promise.resolve(undefined),
      ]).then(
        ([sessions, active, usage]) => {
          const plan = planCleanup({ sessions, active, days: effect.days, now: Date.now() })
          settle({ type: "scan.succeeded", attempt, plan, ...(usage ? { usage } : {}) })
        },
        (cause) => settle({ type: "scan.failed", attempt, message: errorMessage(cause, "") }),
      )
      return
    }

    const current = untrack(state)
    const members =
      (current.status === "running"
        ? current.plan.targets.find((item) => item.sessionID === effect.sessionID)?.members
        : undefined) ?? [{ sessionID: effect.sessionID }]
    const forgetLocal = () => {
      notifySessionsDeleted({ server: server.key, sessions: members })
      for (const member of members) global.sessionPreferences.forget(server.key, member.sessionID)
    }

    timers.set(
      attempt,
      setTimeout(() => {
        controller.abort()
        settle({ type: "delete.failed", attempt, sessionID: effect.sessionID, message: "" })
      }, STORAGE_DELETE_TIMEOUT_MS),
    )

    void serverSdk.api.session.remove({ sessionID: effect.sessionID }, { signal: controller.signal }).then(
      () => {
        settle({ type: "delete.succeeded", attempt, sessionID: effect.sessionID })
        forgetLocal()
      },
      (cause) => {
        if (isSessionNotFoundError(cause)) {
          settle({ type: "delete.succeeded", attempt, sessionID: effect.sessionID })
          forgetLocal()
          return
        }
        settle({ type: "delete.failed", attempt, sessionID: effect.sessionID, message: errorMessage(cause, "") })
      },
    )
  }

  for (const effect of initialScanEffect(state())) run(effect)

  createEffect(() => {
    dispatch({ type: "server.synced", serverKey: serverKey() })
  })

  const plan = createMemo(() => {
    const current = state()
    return current.status === "ready" ? current.plan : undefined
  })
  const running = createMemo(() => {
    const current = state()
    return current.status === "running" ? current : undefined
  })
  const unavailable = createMemo(() => {
    const current = state()
    return current.status === "unavailable" ? current : undefined
  })
  const result = createMemo(() => state().lastResult)
  const usage = createMemo(() => state().usage)
  const activePlan = createMemo(() => {
    const current = state()
    return current.status === "ready" || current.status === "running" ? current.plan : undefined
  })
  const estimate = createMemo(() => {
    const current = activePlan()
    return current ? estimateStorage(current, usage()) : undefined
  })
  const usagePercent = createMemo(() => {
    const current = activePlan()
    if (!current || current.totalSessionCount <= 0) return 0
    return Math.round((current.sessionCount / current.totalSessionCount) * 100)
  })
  const statsLoading = createMemo(() => state().status === "loading")

  const dayOptions = createMemo(() => {
    const current = days()
    const values: number[] = [...RETENTION_PRESETS]
    if (!values.includes(current)) values.push(current)
    return values.sort((left, right) => left - right)
  })

  const changeDays = (next: number) => {
    if (!isValidRetentionDays(next) || next === days()) return
    setDays(next)
    dispatch({ type: "days.changed", days: next })
  }

  const openConfirm = () => {
    const current = plan()
    if (!current || current.rootCount === 0 || running()) return
    void dialog.show(() => (
      <DeleteOldSessionsDialog
        plan={current}
        onConfirm={() => dispatch({ type: "cleanup.started" })}
      />
    ))
  }

  const currentDetail = () => {
    if (!local()) return language.t("settings.storage.stats.localOnly")
    const current = usage()
    if (current) {
      return language.t("settings.storage.stats.currentDetail", {
        database: formatBytes(current.databaseBytes),
        snapshots: formatBytes(current.snapshotBytes),
        other: formatBytes(current.otherBytes),
      })
    }
    return statsLoading() ? language.t("settings.storage.stats.loading") : language.t("settings.storage.stats.unavailable")
  }

  const projectDetail = (detail: "cleanableDetail" | "remainingDetail") => {
    if (!local()) return language.t("settings.storage.stats.localOnly")
    if (estimate()) {
      return language.t(
        detail === "cleanableDetail"
          ? "settings.storage.stats.cleanableDetail"
          : "settings.storage.stats.remainingDetail",
        { percent: usagePercent() },
      )
    }
    if (statsLoading()) return language.t("settings.storage.stats.loading")
    if (state().status === "unavailable") return language.t("settings.storage.stats.unavailable")
    return language.t("settings.storage.stats.pending")
  }

  return (
    <>
      <div class="settings-tab-header">
        <div class="settings-tab-header-row">
          <div class="flex flex-col gap-1">
            <h2 class="settings-tab-title">{language.t("settings.storage.title")}</h2>
            <span class="text-11-regular text-v2-text-text-muted">{language.t("settings.storage.description")}</span>
          </div>
        </div>
      </div>

      <div class="settings-tab-body settings-storage">
        <section class="settings-storage-summary" aria-label={language.t("settings.storage.stats.label")}>
          <div class="settings-storage-summary-cell">
            <span class="settings-storage-summary-label">{language.t("settings.storage.stats.current")}</span>
            <span class="settings-storage-summary-value" data-stat="current">
              {usage() ? formatBytes(usage()!.totalBytes) : "—"}
            </span>
            <span class="settings-storage-summary-sub">{currentDetail()}</span>
          </div>
          <div class="settings-storage-summary-cell">
            <span class="settings-storage-summary-label">{language.t("settings.storage.stats.cleanable")}</span>
            <span class="settings-storage-summary-value clean" data-stat="cleanable">
              {estimate() ? formatBytes(estimate()!.cleanableBytes) : "—"}
            </span>
            <span class="settings-storage-summary-sub">{projectDetail("cleanableDetail")}</span>
          </div>
          <div class="settings-storage-summary-cell">
            <span class="settings-storage-summary-label">{language.t("settings.storage.stats.remaining")}</span>
            <span class="settings-storage-summary-value remain" data-stat="remaining">
              {estimate() ? formatBytes(estimate()!.diskAfterBytes) : "—"}
            </span>
            <span class="settings-storage-summary-sub">{projectDetail("remainingDetail")}</span>
          </div>
        </section>

        <Show when={result()}>{(value) => <ResultBanner result={value()} />}</Show>

        <section class="settings-section">
          <h3 class="settings-section-title">{language.t("settings.storage.section.title")}</h3>
          <SettingsList>
            <SettingsRow
              title={language.t("settings.storage.retention.title")}
              description={language.t("settings.storage.retention.description")}
            >
              <Select
                data-action="settings-storage-days"
                options={dayOptions()}
                current={days()}
                value={(value) => String(value)}
                label={(value) => language.plural("settings.storage.days", value)}
                disabled={running() !== undefined}
                placement="bottom-end"
                gutter={6}
                onSelect={(value) => value !== null && changeDays(value)}
              />
            </SettingsRow>

            <SettingsRow
              title={language.t("settings.storage.preview.title")}
              align="start"
              description={
                <Switch>
                  <Match when={state().status === "loading"}>{language.t("settings.storage.loading")}</Match>
                  <Match when={unavailable()}>
                    {(value) =>
                      value().failure.kind === "timeout"
                        ? language.t("settings.storage.unavailable.timeout")
                        : language.t("settings.storage.unavailable.description")
                    }
                  </Match>
                  <Match when={running()}>
                    {(value) => (
                      <div class="settings-storage-preview">
                        <span class="settings-storage-preview-radix">
                          {language.t("settings.storage.deleting", {
                            done: value().completed,
                            total: value().plan.rootCount,
                          })}
                        </span>
                        <span class="settings-storage-preview-detail">
                          {language.plural("settings.storage.deleting.sessions", value().deletedSessions)}
                        </span>
                        <Show when={value().failed > 0}>
                          <span class="settings-storage-preview-muted">
                            {language.plural("settings.storage.result.failed", value().failed)}
                          </span>
                        </Show>
                      </div>
                    )}
                  </Match>
                  <Match when={plan()}>
                    {(value) =>
                      value().rootCount > 0 ? (
                        <div class="settings-storage-preview">
                          <span class="settings-storage-preview-radix">
                            {language.plural("settings.storage.preview.roots", value().rootCount)}
                          </span>
                          <span class="settings-storage-preview-detail">
                            {language.plural("settings.storage.preview.sessions", value().sessionCount)}
                          </span>
                          <Show when={value().skippedActiveRoots > 0}>
                            <span class="settings-storage-preview-muted">
                              {language.plural("settings.storage.preview.activeSkipped", value().skippedActiveRoots)}
                            </span>
                          </Show>
                        </div>
                      ) : (
                        <span class="settings-storage-empty">
                          {language.t("settings.storage.empty", { days: days() })}
                        </span>
                      )
                    }
                  </Match>
                </Switch>
              }
            >
              <Switch>
                <Match when={plan()?.rootCount}>
                  <Button variant="danger" data-action="settings-storage-delete" onClick={openConfirm}>
                    {language.t("settings.storage.delete")}
                  </Button>
                </Match>
                <Match when={unavailable()}>
                  <Button
                    size="small"
                    variant="neutral"
                    data-action="settings-storage-retry"
                    onClick={() => dispatch({ type: "retry.requested" })}
                  >
                    {language.t("settings.storage.unavailable.retry")}
                  </Button>
                </Match>
                <Match when={state().status === "loading" || running()}>
                  <Loader width={16} height={16} />
                </Match>
              </Switch>
            </SettingsRow>
          </SettingsList>
        </section>

        <section class="settings-section">
          <h3 class="settings-section-title">{language.t("settings.storage.notes.title")}</h3>
          <ul class="settings-storage-scope">
            <li>{language.t("settings.storage.notes.scope")}</li>
            <li>{language.t("settings.storage.notes.keep")}</li>
            <li>{language.t("settings.storage.notes.limits")}</li>
            <li>{language.t("settings.storage.notes.estimate")}</li>
          </ul>
        </section>
      </div>
    </>
  )
}
