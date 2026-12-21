import { Button } from "@opt-harness/ui/button"
import { Loader } from "@opt-harness/ui/loader"
import { Select } from "@opt-harness/ui/select"
import { Switch } from "@opt-harness/ui/switch"
import {
  addCustomPreset,
  applyConfigPatch,
  DEFAULT_CONFIG,
  deleteCustomPreset,
  LIMITS,
  promptPresetOptions,
  promptPresetSourceNote,
  promptSlot,
  resetPromptPreset,
  sanitizeConfigResponse,
  selectPromptPreset,
  updateCustomPreset,
  type CustomPromptPreset,
  type ProactiveCompactionConfig,
  type PromptKind,
  type ThresholdMode,
} from "opencode-proactive-compaction/config"
import { ProactiveCompaction } from "opencode-proactive-compaction/rpc"
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  Match,
  on,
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

type PresetNameDialogState =
  | { readonly type: "idle" }
  | { readonly type: "save-as"; readonly name: string }
  | { readonly type: "rename"; readonly name: string }

interface PromptEditorLabels {
  readonly save: string
  readonly saveAsPreset: string
  readonly saveAsNew: string
  readonly rename: string
  readonly delete: string
  readonly discard: string
  readonly resetDefault: string
  readonly namePlaceholder: string
  readonly confirm: string
  readonly cancel: string
}

function PromptEditor(props: {
  presetKey: string
  value: string
  disabled: boolean
  saving: boolean
  ariaLabel: string
  sourceNote?: string
  placeholders?: readonly string[]
  activeCustomPreset?: CustomPromptPreset
  canCreateCustom: boolean
  isDefaultPreset: boolean
  isLegacyCustom: boolean
  suggestedName: string
  labels: PromptEditorLabels
  onUpdateCustom: (prompt: string) => void
  onCreateCustom: (name: string, prompt: string) => void
  onRenameCustom: (name: string) => void
  onDeleteCustom: () => void
  onResetDefault: () => void
}) {
  const [draft, setDraft] = createSignal(props.value)
  const [nameDialog, setNameDialog] = createSignal<PresetNameDialogState>({ type: "idle" })
  let nameInputRef: HTMLInputElement | undefined

  createEffect(() => {
    setDraft(props.value)
  })

  createEffect(() => {
    void props.presetKey
    setNameDialog({ type: "idle" })
  })

  const nameDialogType = createMemo(() => nameDialog().type)

  createEffect(
    on(nameDialogType, (type) => {
      if (type !== "idle") {
        queueMicrotask(() => {
          nameInputRef?.focus({ preventScroll: true })
          nameInputRef?.select()
        })
      }
    }),
  )

  const trimmedDraft = createMemo(() => draft().trim())
  const dirty = createMemo(() => trimmedDraft().length > 0 && trimmedDraft() !== props.value.trim())
  const busy = createMemo(() => props.disabled || props.saving)

  const openSaveAs = () => {
    if (!props.canCreateCustom || trimmedDraft().length === 0) return
    setNameDialog({ type: "save-as", name: props.suggestedName })
  }

  const openRename = () => {
    const active = props.activeCustomPreset
    if (!active) return
    setNameDialog({ type: "rename", name: active.name })
  }

  const dialogName = createMemo(() => {
    const current = nameDialog()
    return current.type === "idle" ? "" : current.name
  })

  const canConfirmName = createMemo(() => {
    const current = nameDialog()
    if (current.type === "idle") return false
    const trimmedName = current.name.trim()
    if (!trimmedName) return false
    if (current.type === "save-as") return props.canCreateCustom && trimmedDraft().length > 0
    return props.activeCustomPreset !== undefined && trimmedName !== props.activeCustomPreset.name
  })

  const confirmNameDialog = () => {
    const current = nameDialog()
    if (current.type === "idle" || !canConfirmName()) return
    const trimmedName = current.name.trim()
    setNameDialog({ type: "idle" })
    if (current.type === "save-as") {
      props.onCreateCustom(trimmedName, trimmedDraft())
    } else {
      props.onRenameCustom(trimmedName)
    }
  }

  return (
    <div class="settings-proactive-compaction-editor-row">
      <div class="settings-proactive-compaction-editor-head">
        <Show when={props.sourceNote}>
          {(note) => <span class="settings-proactive-compaction-source">{note()}</span>}
        </Show>
        <div class="settings-proactive-compaction-actions">
          <Show
            when={props.activeCustomPreset}
            fallback={
              <>
                <Show
                  when={dirty()}
                  fallback={
                    <Button
                      size="small"
                      variant="neutral"
                      disabled={busy() || (props.isDefaultPreset && !props.isLegacyCustom)}
                      onClick={props.onResetDefault}
                    >
                      {props.labels.resetDefault}
                    </Button>
                  }
                >
                  <Button size="small" variant="neutral" disabled={busy()} onClick={() => setDraft(props.value)}>
                    {props.labels.discard}
                  </Button>
                </Show>
                <Button
                  size="small"
                  variant={dirty() || props.isLegacyCustom ? "contrast" : "neutral"}
                  disabled={busy() || !props.canCreateCustom || trimmedDraft().length === 0}
                  onClick={openSaveAs}
                >
                  {props.labels.saveAsPreset}
                </Button>
              </>
            }
          >
            <Show
              when={dirty()}
              fallback={
                <>
                  <Button size="small" variant="neutral" disabled={busy()} onClick={openRename}>
                    {props.labels.rename}
                  </Button>
                  <Button size="small" variant="ghost-danger" disabled={busy()} onClick={props.onDeleteCustom}>
                    {props.labels.delete}
                  </Button>
                </>
              }
            >
              <Button size="small" variant="neutral" disabled={busy()} onClick={() => setDraft(props.value)}>
                {props.labels.discard}
              </Button>
            </Show>
            <Button
              size="small"
              variant="neutral"
              disabled={busy() || !props.canCreateCustom || trimmedDraft().length === 0}
              onClick={openSaveAs}
            >
              {props.labels.saveAsNew}
            </Button>
            <Button
              size="small"
              variant={dirty() ? "contrast" : "neutral"}
              disabled={busy() || !dirty()}
              onClick={() => props.onUpdateCustom(trimmedDraft())}
            >
              {props.labels.save}
            </Button>
          </Show>
        </div>
      </div>

      <Show when={nameDialogType() !== "idle"}>
        <div class="settings-proactive-compaction-name-bar">
          <input
            ref={nameInputRef}
            type="text"
            class="settings-proactive-compaction-name-input"
            aria-label={props.labels.namePlaceholder}
            placeholder={props.labels.namePlaceholder}
            maxLength={LIMITS.maxCustomPresetNameChars}
            value={dialogName()}
            disabled={busy()}
            onInput={(e) => {
              const current = nameDialog()
              if (current.type === "idle") return
              setNameDialog({ ...current, name: e.currentTarget.value })
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault()
                confirmNameDialog()
              } else if (e.key === "Escape") {
                e.preventDefault()
                setNameDialog({ type: "idle" })
              }
            }}
          />
          <Button size="small" variant="neutral" disabled={busy()} onClick={() => setNameDialog({ type: "idle" })}>
            {props.labels.cancel}
          </Button>
          <Button size="small" variant="contrast" disabled={busy() || !canConfirmName()} onClick={confirmNameDialog}>
            {props.labels.confirm}
          </Button>
        </div>
      </Show>

      <textarea
        class="settings-proactive-compaction-textarea"
        aria-label={props.ariaLabel}
        value={draft()}
        disabled={props.disabled}
        maxLength={LIMITS.maxPromptChars}
        onInput={(e) => setDraft(e.currentTarget.value)}
      />
      <Show when={props.placeholders && props.placeholders.length > 0}>
        <div class="settings-proactive-compaction-placeholders">
          <For each={props.placeholders}>{(token) => <code>{token}</code>}</For>
        </div>
      </Show>
    </div>
  )
}

const PROMPT_SECTION_I18N = {
  reminder: {
    sectionTitle: "settings.proactiveCompaction.section.reminderPrompt",
    presetTitle: "settings.proactiveCompaction.reminderPreset.title",
    presetDescription: "settings.proactiveCompaction.reminderPreset.description",
    presetAction: "settings-proactive-compaction-preset",
    builtInLabel: "settings.proactiveCompaction.reminderPreset",
    customNameKey: "settings.proactiveCompaction.defaultCustomName.reminder",
  },
  summary: {
    sectionTitle: "settings.proactiveCompaction.section.summaryPrompt",
    presetTitle: "settings.proactiveCompaction.summaryPreset.title",
    presetDescription: "settings.proactiveCompaction.summaryPreset.description",
    presetAction: "settings-proactive-compaction-summary-preset",
    builtInLabel: "settings.proactiveCompaction.summaryPreset",
    customNameKey: "settings.proactiveCompaction.defaultCustomName.summary",
  },
} as const

function PromptSection(props: {
  readonly kind: PromptKind
  readonly config: ProactiveCompactionConfig
  readonly disabled: boolean
  readonly saving: boolean
  readonly labels: PromptEditorLabels
  readonly onApply: (next: ProactiveCompactionConfig) => void
}) {
  const language = useLanguage()
  const keys = () => PROMPT_SECTION_I18N[props.kind]
  const slot = createMemo(() => promptSlot(props.config, props.kind))
  const options = createMemo(() =>
    promptPresetOptions(props.config, props.kind, {
      customGroup: language.t("settings.proactiveCompaction.presetGroup.custom"),
      builtInGroup: language.t("settings.proactiveCompaction.presetGroup.builtin"),
      custom: language.t("settings.proactiveCompaction.preset.custom"),
      builtIn: (kind, id) =>
        language.t(`${PROMPT_SECTION_I18N[kind].builtInLabel}.${id}` as Parameters<typeof language.t>[0]),
    }),
  )
  const sourceNote = createMemo(() =>
    promptPresetSourceNote(props.config, props.kind, {
      custom: (name) => language.t("settings.proactiveCompaction.customPresetSource", { name }),
      builtIn: (source) => language.t("settings.proactiveCompaction.presetSource", { source }),
      fallback: language.t("settings.proactiveCompaction.customHint"),
    }),
  )

  const nextCustomName = () => {
    const existing = slot().customPresets
    const taken = new Set(existing.map((item) => item.name))
    const key = PROMPT_SECTION_I18N[props.kind].customNameKey
    for (let n = 1; n <= existing.length + 1; n++) {
      const candidate = language.t(key, { n: String(n) })
      if (!taken.has(candidate)) return candidate
    }
    return language.t(key, { n: String(existing.length + 1) })
  }

  const updatePrompt = (prompt: string) => {
    const current = slot().activeCustomPreset
    if (current) props.onApply(updateCustomPreset(props.config, props.kind, current.id, { prompt }))
  }

  const createPreset = (name: string, prompt: string) =>
    props.onApply(addCustomPreset(props.config, props.kind, { name, prompt }))

  const renamePreset = (name: string) => {
    const current = slot().activeCustomPreset
    if (current) props.onApply(updateCustomPreset(props.config, props.kind, current.id, { name }))
  }

  const deletePreset = () => {
    const current = slot().activeCustomPreset
    if (current) props.onApply(deleteCustomPreset(props.config, props.kind, current.id))
  }

  return (
    <section class="settings-section settings-proactive-compaction-section" data-disabled={props.disabled ? "true" : undefined}>
      <h3 class="settings-section-title">{language.t(keys().sectionTitle)}</h3>
      <SettingsList>
        <SettingsRow
          title={language.t(keys().presetTitle)}
          description={language.t(keys().presetDescription)}
        >
          <Select
            data-action={keys().presetAction}
            options={options()}
            current={options().find((opt) => opt.value === slot().preset)}
            value={(opt) => opt.value}
            label={(opt) => opt.label}
            groupBy={(opt) => opt.group}
            disabled={props.disabled}
            placement="bottom-end"
            gutter={6}
            onSelect={(opt) => {
              if (!opt || opt.value === "custom") return
              props.onApply(selectPromptPreset(props.config, props.kind, opt.value))
            }}
          />
        </SettingsRow>

        <PromptEditor
          presetKey={slot().preset}
          value={slot().prompt}
          disabled={props.disabled}
          saving={props.saving}
          ariaLabel={language.t(keys().sectionTitle)}
          sourceNote={sourceNote()}
          placeholders={slot().placeholders}
          activeCustomPreset={slot().activeCustomPreset}
          canCreateCustom={slot().canCreateCustom}
          isDefaultPreset={slot().isDefaultPreset}
          isLegacyCustom={slot().isLegacyCustom}
          suggestedName={nextCustomName()}
          labels={props.labels}
          onUpdateCustom={updatePrompt}
          onCreateCustom={createPreset}
          onRenameCustom={renamePreset}
          onDeleteCustom={deletePreset}
          onResetDefault={() => props.onApply(resetPromptPreset(props.config, props.kind))}
        />
      </SettingsList>
    </section>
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

  const applyConfig = (next: ProactiveCompactionConfig) => {
    dispatch({ type: "save.requested", next })
  }

  const patchConfig = (patch: Partial<ProactiveCompactionConfig>) => {
    applyConfig(applyConfigPatch(config(), patch))
  }

  const thresholdModeOptions = createMemo((): { value: ThresholdMode; label: string }[] => [
    { value: "percent", label: language.t("settings.proactiveCompaction.mode.percent") },
    { value: "tokens", label: language.t("settings.proactiveCompaction.mode.tokens") },
  ])

  const editorLabels = createMemo(
    (): PromptEditorLabels => ({
      save: language.t("settings.proactiveCompaction.action.save"),
      saveAsPreset: language.t("settings.proactiveCompaction.action.saveAsPreset"),
      saveAsNew: language.t("settings.proactiveCompaction.action.saveAsNew"),
      rename: language.t("settings.proactiveCompaction.action.rename"),
      delete: language.t("settings.proactiveCompaction.action.delete"),
      discard: language.t("settings.proactiveCompaction.action.discard"),
      resetDefault: language.t("settings.proactiveCompaction.action.resetDefault"),
      namePlaceholder: language.t("settings.proactiveCompaction.customName.placeholder"),
      confirm: language.t("settings.proactiveCompaction.action.confirm"),
      cancel: language.t("settings.proactiveCompaction.action.cancel"),
    }),
  )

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

            <section class="settings-section">
              <h3 class="settings-section-title">{language.t("settings.proactiveCompaction.section.shadowClone")}</h3>
              <SettingsList>
                <SettingsRow
                  title={language.t("settings.proactiveCompaction.shadowCloneThresholdMode.title")}
                  description={language.t("settings.proactiveCompaction.shadowCloneThresholdMode.description")}
                >
                  <Select
                    data-action="settings-proactive-compaction-shadow-clone-threshold-mode"
                    options={thresholdModeOptions()}
                    current={thresholdModeOptions().find((opt) => opt.value === config().shadowCloneThresholdMode)}
                    value={(opt) => opt.value}
                    label={(opt) => opt.label}
                    disabled={!active()}
                    placement="bottom-end"
                    gutter={6}
                    onSelect={(opt) => opt && patchConfig({ shadowCloneThresholdMode: opt.value })}
                  />
                </SettingsRow>

                <Show
                  when={config().shadowCloneThresholdMode === "percent"}
                  fallback={
                    <SettingsRow
                      title={language.t("settings.proactiveCompaction.shadowCloneThresholdTokens.title")}
                      description={language.t("settings.proactiveCompaction.shadowCloneThresholdTokens.description", {
                        min: LIMITS.shadowCloneThresholdTokens.min.toLocaleString(),
                        max: LIMITS.shadowCloneThresholdTokens.max.toLocaleString(),
                      })}
                    >
                      <NumericField
                        action="settings-proactive-compaction-shadow-clone-threshold-tokens"
                        value={config().shadowCloneThresholdTokens}
                        min={LIMITS.shadowCloneThresholdTokens.min}
                        max={LIMITS.shadowCloneThresholdTokens.max}
                        unit="tokens"
                        disabled={!active()}
                        ariaLabel={language.t("settings.proactiveCompaction.shadowCloneThresholdTokens.title")}
                        onCommit={(shadowCloneThresholdTokens) => patchConfig({ shadowCloneThresholdTokens })}
                      />
                    </SettingsRow>
                  }
                >
                  <SettingsRow
                    title={language.t("settings.proactiveCompaction.shadowCloneThresholdPercent.title")}
                    description={language.t("settings.proactiveCompaction.shadowCloneThresholdPercent.description", {
                      min: String(LIMITS.shadowCloneThresholdPercent.min),
                      max: String(LIMITS.shadowCloneThresholdPercent.max),
                    })}
                  >
                    <NumericField
                      action="settings-proactive-compaction-shadow-clone-threshold-percent"
                      value={config().shadowCloneThresholdPercent}
                      min={LIMITS.shadowCloneThresholdPercent.min}
                      max={LIMITS.shadowCloneThresholdPercent.max}
                      unit="%"
                      disabled={!active()}
                      ariaLabel={language.t("settings.proactiveCompaction.shadowCloneThresholdPercent.title")}
                      onCommit={(shadowCloneThresholdPercent) => patchConfig({ shadowCloneThresholdPercent })}
                    />
                  </SettingsRow>
                </Show>
              </SettingsList>
            </section>

            <PromptSection
              kind="reminder"
              config={config()}
              disabled={!active()}
              saving={saving()}
              labels={editorLabels()}
              onApply={applyConfig}
            />

            <PromptSection
              kind="summary"
              config={config()}
              disabled={!active()}
              saving={saving()}
              labels={editorLabels()}
              onApply={applyConfig}
            />
          </Match>
        </SolidSwitch>
      </div>
    </>
  )
}
