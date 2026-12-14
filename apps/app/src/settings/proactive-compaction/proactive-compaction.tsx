import { Button } from "@opt-harness/ui/button"
import { Loader } from "@opt-harness/ui/loader"
import { Select } from "@opt-harness/ui/select"
import { Switch } from "@opt-harness/ui/switch"
import {
  DEFAULT_CONFIG,
  LIMITS,
  normalizeConfig,
  sanitizeConfigResponse,
  type ProactiveCompactionConfig,
  type ReminderPresetSelection,
  type SummaryPresetSelection,
  type ThresholdMode,
} from "opencode-proactive-compaction/config"
import {
  DEFAULT_REMINDER_PRESET,
  DEFAULT_SUMMARY_PRESET,
  findReminderPreset,
  findSummaryPreset,
  REMINDER_PLACEHOLDERS,
  REMINDER_PRESETS,
  SUMMARY_PRESETS,
} from "opencode-proactive-compaction/presets"
import { ProactiveCompaction } from "opencode-proactive-compaction/rpc"
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  Match,
  onCleanup,
  Show,
  Switch as SolidSwitch,
  untrack,
  type Component,
} from "solid-js"
import { useLanguage } from "@/runtime/i18n/language"
import { useServerSDK } from "@/runtime/server/client"
import { errorMessage } from "@/shell/layout/helpers"
import { showToast } from "@/shell/notifications/toast"
import { SettingsList } from "@/settings/list"
import { SettingsRow } from "@/settings/row"
import {
  createProactiveCompactionPageState,
  initialLoadEffect,
  selectDisplayedConfig,
  selectSaving,
  transitionProactiveCompactionPage,
  type ProactiveCompactionPageEffect,
  type ProactiveCompactionPageEvent,
} from "./machine"
import "@/settings/settings.css"
import "./proactive-compaction.css"

function NumericField(props: {
  action: string
  value: number
  min: number
  max: number
  unit: string
  disabled: boolean
  ariaLabel: string
  onCommit: (value: number) => void
}) {
  const [draft, setDraft] = createSignal(String(props.value))
  const [invalid, setInvalid] = createSignal(false)

  createEffect(() => {
    setDraft(String(props.value))
    setInvalid(false)
  })

  const commit = () => {
    const parsed = Number(draft().trim())
    if (!Number.isFinite(parsed) || parsed < props.min || parsed > props.max) {
      setInvalid(true)
      return
    }
    setInvalid(false)
    const rounded = Math.round(parsed)
    setDraft(String(rounded))
    if (rounded !== props.value) props.onCommit(rounded)
  }

  return (
    <div
      class="settings-proactive-compaction-number"
      data-action={props.action}
      data-invalid={invalid() ? "true" : undefined}
      data-disabled={props.disabled ? "true" : undefined}
    >
      <input
        type="text"
        inputMode="numeric"
        aria-label={props.ariaLabel}
        value={draft()}
        disabled={props.disabled}
        onInput={(e) => {
          setDraft(e.currentTarget.value)
          setInvalid(false)
        }}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault()
            commit()
          } else if (e.key === "Escape") {
            setDraft(String(props.value))
            setInvalid(false)
          }
        }}
      />
      <span class="settings-proactive-compaction-unit">{props.unit}</span>
    </div>
  )
}

function PromptEditor(props: {
  value: string
  disabled: boolean
  saving: boolean
  ariaLabel: string
  sourceNote?: string
  placeholders?: readonly string[]
  saveLabel: string
  resetLabel: string
  onSave: (value: string) => void
  onReset: () => void
}) {
  const [draft, setDraft] = createSignal(props.value)

  createEffect(() => {
    setDraft(props.value)
  })

  const dirty = createMemo(() => draft().trim() !== props.value.trim() && draft().trim().length > 0)

  const commit = () => {
    const trimmed = draft().trim()
    if (!trimmed) {
      setDraft(props.value)
      return
    }
    if (trimmed !== props.value.trim()) props.onSave(trimmed)
  }

  return (
    <div class="settings-proactive-compaction-editor-row">
      <div class="settings-proactive-compaction-editor-head">
        <Show when={props.sourceNote}>
          {(note) => <span class="settings-proactive-compaction-source">{note()}</span>}
        </Show>
        <div class="settings-proactive-compaction-actions">
          <Button size="small" variant="neutral" disabled={props.disabled || props.saving} onClick={props.onReset}>
            {props.resetLabel}
          </Button>
          <Button size="small" variant="neutral" disabled={props.disabled || props.saving || !dirty()} onClick={commit}>
            {props.saveLabel}
          </Button>
        </div>
      </div>
      <textarea
        class="settings-proactive-compaction-textarea"
        aria-label={props.ariaLabel}
        value={draft()}
        disabled={props.disabled}
        maxLength={LIMITS.maxPromptChars}
        onInput={(e) => setDraft(e.currentTarget.value)}
        onBlur={commit}
      />
      <Show when={props.placeholders && props.placeholders.length > 0}>
        <div class="settings-proactive-compaction-placeholders">
          <For each={props.placeholders}>{(token) => <code>{token}</code>}</For>
        </div>
      </Show>
    </div>
  )
}

export const SettingsProactiveCompaction: Component = () => {
  const language = useLanguage()
  const serverSdk = useServerSDK()
  const serverKey = () => serverSdk.url

  const [state, setState] = createSignal(createProactiveCompactionPageState(serverKey()))
  const timers = new Map<number, ReturnType<typeof setTimeout>>()
  const controllers = new Map<number, AbortController>()

  const cleanupAttempt = (attempt: number) => {
    clearTimeout(timers.get(attempt))
    timers.delete(attempt)
    controllers.get(attempt)?.abort()
    controllers.delete(attempt)
  }

  onCleanup(() => {
    for (const attempt of [...timers.keys(), ...controllers.keys()]) cleanupAttempt(attempt)
  })

  const dispatch = (event: ProactiveCompactionPageEvent) =>
    untrack(() => {
      const prev = state()
      const next = transitionProactiveCompactionPage(prev, event)
      if (next.state !== prev) setState(next.state)
      for (const effect of next.effects) run(effect)
    })

  function run(effect: ProactiveCompactionPageEffect) {
    if (effect.type === "notify.error") {
      showToast({
        variant: "error",
        title: language.t("common.requestFailed"),
        description:
          effect.failure.kind === "timeout"
            ? language.t("home.sessions.load.timeout")
            : effect.failure.message || language.t("common.requestFailed"),
      })
      return
    }

    const attempt = effect.attempt
    const controller = new AbortController()
    controllers.set(attempt, controller)

    const settle = (event: ProactiveCompactionPageEvent) => {
      clearTimeout(timers.get(attempt))
      timers.delete(attempt)
      controllers.delete(attempt)
      dispatch(event)
    }

    timers.set(
      attempt,
      setTimeout(() => {
        controller.abort()
        settle({ type: effect.type === "load" ? "load.timed-out" : "save.timed-out", attempt })
      }, effect.timeoutMs),
    )

    if (effect.type === "load") {
      void serverSdk.api
        .rpc(ProactiveCompaction)
        .getConfig({}, { signal: controller.signal })
        .then(
          (res) => {
            const config = sanitizeConfigResponse(res)
            if (!config) return settle({ type: "load.failed", attempt, message: "unexpected config shape" })
            settle({ type: "load.succeeded", attempt, config })
          },
          (cause) => settle({ type: "load.failed", attempt, message: errorMessage(cause, "") }),
        )
      return
    }

    void serverSdk.api
      .rpc(ProactiveCompaction)
      .setConfig(effect.config, { signal: controller.signal })
      .then(
        (res) => {
          const config = sanitizeConfigResponse(res) ?? effect.config
          settle({ type: "save.succeeded", attempt, config })
        },
        (cause) => settle({ type: "save.failed", attempt, message: errorMessage(cause, "") }),
      )
  }

  for (const effect of initialLoadEffect(state())) run(effect)

  createEffect(() => {
    dispatch({ type: "server.synced", serverKey: serverKey() })
  })

  const config = createMemo(() => selectDisplayedConfig(state()) ?? DEFAULT_CONFIG)
  const saving = createMemo(() => selectSaving(state()))
  const active = createMemo(() => config().enabled)

  const patchConfig = (patch: Partial<ProactiveCompactionConfig>) => {
    const next = normalizeConfig(patch, config())
    dispatch({ type: "save.requested", next })
  }

  const thresholdModeOptions = createMemo((): { value: ThresholdMode; label: string }[] => [
    { value: "percent", label: language.t("settings.proactiveCompaction.mode.percent") },
    { value: "tokens", label: language.t("settings.proactiveCompaction.mode.tokens") },
  ])

  const reminderPresetOptions = createMemo((): { value: ReminderPresetSelection; label: string }[] => [
    ...REMINDER_PRESETS.map((item) => ({
      value: item.id as ReminderPresetSelection,
      label: language.t(`settings.proactiveCompaction.reminderPreset.${item.id}` as Parameters<typeof language.t>[0]),
    })),
    { value: "custom", label: language.t("settings.proactiveCompaction.preset.custom") },
  ])

  const summaryPresetOptions = createMemo((): { value: SummaryPresetSelection; label: string }[] => [
    ...SUMMARY_PRESETS.map((item) => ({
      value: item.id as SummaryPresetSelection,
      label: language.t(`settings.proactiveCompaction.summaryPreset.${item.id}` as Parameters<typeof language.t>[0]),
    })),
    { value: "custom", label: language.t("settings.proactiveCompaction.preset.custom") },
  ])

  const nudgeSourceNote = createMemo(() => {
    const preset = findReminderPreset(config().reminderPreset)
    return preset
      ? language.t("settings.proactiveCompaction.presetSource", { source: preset.source })
      : language.t("settings.proactiveCompaction.customHint")
  })

  const summarySourceNote = createMemo(() => {
    const preset = findSummaryPreset(config().summaryPreset)
    return preset
      ? language.t("settings.proactiveCompaction.presetSource", { source: preset.source })
      : language.t("settings.proactiveCompaction.customHint")
  })

  return (
    <>
      <div class="settings-tab-header">
        <div class="settings-tab-header-row">
          <div class="flex flex-col gap-1">
            <h2 class="settings-tab-title">{language.t("settings.proactiveCompaction.title")}</h2>
            <span class="text-11-regular text-v2-text-text-muted">
              {language.t("settings.proactiveCompaction.description")}
            </span>
          </div>
        </div>
      </div>

      <div class="settings-tab-body settings-proactive-compaction">
        <SolidSwitch>
          <Match when={state().status === "loading"}>
            <div class="settings-proactive-compaction-loading">
              <Loader width={16} height={16} />
              <span>{language.t("settings.proactiveCompaction.loading")}</span>
            </div>
          </Match>

          <Match when={state().status === "unavailable"}>
            <div class="settings-proactive-compaction-banner">
              <span class="settings-proactive-compaction-banner-title">
                {language.t("settings.proactiveCompaction.unavailable.title")}
              </span>
              <span>{language.t("settings.proactiveCompaction.unavailable.description")}</span>
              <div>
                <Button
                  size="small"
                  variant="neutral"
                  onClick={() => dispatch({ type: "retry.requested" })}
                >
                  {language.t("settings.proactiveCompaction.unavailable.retry")}
                </Button>
              </div>
            </div>
          </Match>

          <Match when={state().status === "ready"}>
            <section class="settings-section">
              <h3 class="settings-section-title">{language.t("settings.proactiveCompaction.section.trigger")}</h3>
              <SettingsList>
                <SettingsRow
                  title={language.t("settings.proactiveCompaction.enabled.title")}
                  description={language.t("settings.proactiveCompaction.enabled.description")}
                >
                  <div data-action="settings-proactive-compaction-enabled">
                    <Switch
                      checked={config().enabled}
                      onChange={(checked) => patchConfig({ enabled: checked })}
                      hideLabel
                    >
                      {language.t("settings.proactiveCompaction.enabled.title")}
                    </Switch>
                  </div>
                </SettingsRow>

                <SettingsRow
                  title={language.t("settings.proactiveCompaction.thresholdMode.title")}
                  description={language.t("settings.proactiveCompaction.thresholdMode.description")}
                >
                  <Select
                    data-action="settings-proactive-compaction-threshold-mode"
                    options={thresholdModeOptions()}
                    current={thresholdModeOptions().find((opt) => opt.value === config().thresholdMode)}
                    value={(opt) => opt.value}
                    label={(opt) => opt.label}
                    disabled={!active()}
                    placement="bottom-end"
                    gutter={6}
                    onSelect={(opt) => opt && patchConfig({ thresholdMode: opt.value })}
                  />
                </SettingsRow>

                <Show
                  when={config().thresholdMode === "percent"}
                  fallback={
                    <SettingsRow
                      title={language.t("settings.proactiveCompaction.thresholdTokens.title")}
                      description={language.t("settings.proactiveCompaction.thresholdTokens.description", {
                        min: LIMITS.thresholdTokens.min.toLocaleString(),
                        max: LIMITS.thresholdTokens.max.toLocaleString(),
                      })}
                    >
                      <NumericField
                        action="settings-proactive-compaction-threshold-tokens"
                        value={config().thresholdTokens}
                        min={LIMITS.thresholdTokens.min}
                        max={LIMITS.thresholdTokens.max}
                        unit="tokens"
                        disabled={!active()}
                        ariaLabel={language.t("settings.proactiveCompaction.thresholdTokens.title")}
                        onCommit={(thresholdTokens) => patchConfig({ thresholdTokens })}
                      />
                    </SettingsRow>
                  }
                >
                  <SettingsRow
                    title={language.t("settings.proactiveCompaction.thresholdPercent.title")}
                    description={language.t("settings.proactiveCompaction.thresholdPercent.description", {
                      min: String(LIMITS.thresholdPercent.min),
                      max: String(LIMITS.thresholdPercent.max),
                    })}
                  >
                    <NumericField
                      action="settings-proactive-compaction-threshold-percent"
                      value={config().thresholdPercent}
                      min={LIMITS.thresholdPercent.min}
                      max={LIMITS.thresholdPercent.max}
                      unit="%"
                      disabled={!active()}
                      ariaLabel={language.t("settings.proactiveCompaction.thresholdPercent.title")}
                      onCommit={(thresholdPercent) => patchConfig({ thresholdPercent })}
                    />
                  </SettingsRow>
                </Show>

                <SettingsRow
                  title={language.t("settings.proactiveCompaction.cooldown.title")}
                  description={language.t("settings.proactiveCompaction.cooldown.description")}
                >
                  <NumericField
                    action="settings-proactive-compaction-cooldown"
                    value={config().cooldownSteps}
                    min={LIMITS.cooldownSteps.min}
                    max={LIMITS.cooldownSteps.max}
                    unit={language.t("settings.proactiveCompaction.unit.steps")}
                    disabled={!active()}
                    ariaLabel={language.t("settings.proactiveCompaction.cooldown.title")}
                    onCommit={(cooldownSteps) => patchConfig({ cooldownSteps })}
                  />
                </SettingsRow>

                <SettingsRow
                  title={language.t("settings.proactiveCompaction.keepRecent.title")}
                  description={language.t("settings.proactiveCompaction.keepRecent.description")}
                >
                  <NumericField
                    action="settings-proactive-compaction-keep-recent"
                    value={config().keepRecentMessages}
                    min={LIMITS.keepRecentMessages.min}
                    max={LIMITS.keepRecentMessages.max}
                    unit={language.t("settings.proactiveCompaction.unit.messages")}
                    disabled={!active()}
                    ariaLabel={language.t("settings.proactiveCompaction.keepRecent.title")}
                    onCommit={(keepRecentMessages) => patchConfig({ keepRecentMessages })}
                  />
                </SettingsRow>
              </SettingsList>
            </section>

            <section class="settings-section settings-proactive-compaction-section" data-disabled={!active() ? "true" : undefined}>
              <h3 class="settings-section-title">{language.t("settings.proactiveCompaction.section.reminderPrompt")}</h3>
              <SettingsList>
                <SettingsRow
                  title={language.t("settings.proactiveCompaction.reminderPreset.title")}
                  description={language.t("settings.proactiveCompaction.reminderPreset.description")}
                >
                  <Select
                    data-action="settings-proactive-compaction-preset"
                    options={reminderPresetOptions()}
                    current={reminderPresetOptions().find((opt) => opt.value === config().reminderPreset)}
                    value={(opt) => opt.value}
                    label={(opt) => opt.label}
                    disabled={!active()}
                    placement="bottom-end"
                    gutter={6}
                    onSelect={(opt) => {
                      if (!opt || opt.value === "custom") return
                      patchConfig({ reminderPreset: opt.value })
                    }}
                  />
                </SettingsRow>

                <PromptEditor
                  value={config().reminderPrompt}
                  disabled={!active()}
                  saving={saving()}
                  ariaLabel={language.t("settings.proactiveCompaction.section.reminderPrompt")}
                  sourceNote={nudgeSourceNote()}
                  placeholders={REMINDER_PLACEHOLDERS}
                  saveLabel={language.t("settings.proactiveCompaction.action.save")}
                  resetLabel={language.t("settings.proactiveCompaction.action.resetDefault")}
                  onSave={(reminderPrompt) => patchConfig({ reminderPrompt })}
                  onReset={() => patchConfig({ reminderPreset: DEFAULT_REMINDER_PRESET })}
                />
              </SettingsList>
            </section>

            <section class="settings-section settings-proactive-compaction-section" data-disabled={!active() ? "true" : undefined}>
              <h3 class="settings-section-title">{language.t("settings.proactiveCompaction.section.summaryPrompt")}</h3>
              <SettingsList>
                <SettingsRow
                  title={language.t("settings.proactiveCompaction.summaryPreset.title")}
                  description={language.t("settings.proactiveCompaction.summaryPreset.description")}
                >
                  <Select
                    data-action="settings-proactive-compaction-summary-preset"
                    options={summaryPresetOptions()}
                    current={summaryPresetOptions().find((opt) => opt.value === config().summaryPreset)}
                    value={(opt) => opt.value}
                    label={(opt) => opt.label}
                    disabled={!active()}
                    placement="bottom-end"
                    gutter={6}
                    onSelect={(opt) => {
                      if (!opt || opt.value === "custom") return
                      patchConfig({ summaryPreset: opt.value })
                    }}
                  />
                </SettingsRow>

                <PromptEditor
                  value={config().summaryPrompt}
                  disabled={!active()}
                  saving={saving()}
                  ariaLabel={language.t("settings.proactiveCompaction.section.summaryPrompt")}
                  sourceNote={summarySourceNote()}
                  saveLabel={language.t("settings.proactiveCompaction.action.save")}
                  resetLabel={language.t("settings.proactiveCompaction.action.resetDefault")}
                  onSave={(summaryPrompt) => patchConfig({ summaryPrompt })}
                  onReset={() => patchConfig({ summaryPreset: DEFAULT_SUMMARY_PRESET })}
                />
              </SettingsList>
            </section>
          </Match>
        </SolidSwitch>
      </div>
    </>
  )
}
