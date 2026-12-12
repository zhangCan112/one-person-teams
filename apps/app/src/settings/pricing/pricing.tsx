import { Button } from "@opt-harness/ui/button"
import { useFilteredList } from "@opt-harness/ui/hooks"
import { Icon } from "@opt-harness/ui/icon"
import { extractOfficialPrice, modelPriceKey, type ModelPrice, type ModelPriceRef } from "@opencode/plugin/gui"
import { type Component, createMemo, createSignal, For, type JSX, Show } from "solid-js"
import { Schema } from "effect"
import { useLanguage } from "@/runtime/i18n/language"
import { Persistence } from "@/runtime/persistence/schema"
import { Persist, persisted } from "@/runtime/persistence/storage"
import { useServerSDK } from "@/runtime/server/client"
import { popularProviders } from "@/providers/catalog/providers"
import { useModels } from "@/providers/models/models"
import { ProviderModelIcon } from "@/providers/models/provider-group"
import { useSettings } from "@/settings/model"
import { SettingsSearchEmpty } from "@/settings/search-empty"
import { SettingsSearchField } from "@/settings/search-field"
import {
  classifyModelPricingRow,
  cleanStoredPrice,
  formatUnitPrice,
  parseModelPriceKey,
  parsePriceInput,
  type PriceField,
  type StoredModelPrice,
} from "./model"
import "@/settings/settings.css"
import "./pricing.css"

type ModelItem = ReturnType<ReturnType<typeof useModels>["list"]>[number]
type PricingFilter = "all" | "custom"

const PricingProvidersSchema = Schema.Struct({
  collapsed: Persistence.record(Persistence.fallback(Schema.Boolean, () => false)),
})

const PRICE_FIELDS: readonly PriceField[] = ["input", "output", "cacheRead", "cacheWrite"]

export const SettingsPricing: Component<{
  active?: boolean
  headerAction?: JSX.Element
}> = (props) => {
  const language = useLanguage()
  const models = useModels()
  const settings = useSettings()
  const serverSdk = useServerSDK()

  const [mode, setMode] = createSignal<PricingFilter>("all")
  const [store, setStore] = persisted(
    Persist.serverGlobal(serverSdk.scope, "settings-v2.pricing.providers"),
    PricingProvidersSchema,
    { collapsed: {} },
  )

  const filteredSource = createMemo(() => {
    const items = models.list()

    if (mode() === "all") return items
    const raw = settings.modelPricing.raw()

    return items.filter((item) => {
      const official = extractOfficialPrice(item.cost)
      const saved = raw[modelPriceKey({ providerID: item.provider.id, modelID: item.id })]

      return classifyModelPricingRow(official, saved) !== "official"
    })
  })

  const list = useFilteredList<ModelItem>({
    items: (_filter) => filteredSource(),
    key: (item) => `${item.provider.id}:${item.id}`,
    filterKeys: ["provider.name", "provider.id", "name", "id"],
    sortBy: (a, b) => a.name.localeCompare(b.name),
    groupBy: (item) => item.provider.id,
    sortGroupsBy: (a, b) => {
      const aIndex = popularProviders.indexOf(a.category)
      const bIndex = popularProviders.indexOf(b.category)
      const aPopular = aIndex >= 0
      const bPopular = bIndex >= 0

      if (aPopular && !bPopular) return -1

      if (!aPopular && bPopular) return 1

      if (aPopular && bPopular) return aIndex - bIndex

      return a.items[0].provider.name.localeCompare(b.items[0].provider.name)
    },
  })

  const searching = () => list.filter().length > 0
  const expanded = (key: string) => searching() || !store.collapsed[key]

  const connectedKeys = createMemo(
    () => new Set(models.list().map((item) => modelPriceKey({ providerID: item.provider.id, modelID: item.id }))),
  )

  /** Saved reference prices for models not present in the currently connected server's catalog. */
  const orphanedEntries = createMemo(() => {
    const connected = connectedKeys()
    const query = list.filter().trim().toLowerCase()

    return Object.entries(settings.modelPricing.raw())
      .flatMap(([key, entry]) => {
        if (connected.has(key)) return []
        const cleaned = cleanStoredPrice(entry)

        if (!cleaned) return []
        const ref = parseModelPriceKey(key)

        if (!ref) return []

        if (query && !key.toLowerCase().includes(query)) return []

        return [{ key, ref, saved: cleaned }]
      })
      .sort((a, b) => a.key.localeCompare(b.key))
  })

  const updateField = (ref: ModelPriceRef, field: PriceField, value: number | undefined) => {
    const current = settings.modelPricing.getRaw(ref)
    const next: StoredModelPrice = { ...current }

    if (value === undefined) delete next[field]
    else next[field] = value
    settings.modelPricing.set(ref, next)
  }

  return (
    <>
      <div class="settings-tab-header settings-tab-header--stacked">
        <div class="settings-tab-header-row">
          <div class="flex min-w-0 flex-col gap-1">
            <h2 class="settings-tab-title">{language.t("settings.pricing.title")}</h2>
            <span class="text-11-regular text-v2-text-text-muted">{language.t("settings.pricing.description")}</span>
          </div>
          <div class="settings-tab-header-actions">{props.headerAction}</div>
        </div>
        <SettingsSearchField
          value={list.filter()}
          active={props.active ?? true}
          onInput={(value) => list.onInput(value)}
          placeholder={language.t("dialog.model.search.placeholder")}
        />
      </div>

      <div class="settings-tab-body settings-pricing">
        <div class="settings-pricing-toolbar">
          <div class="settings-pricing-filter" role="group">
            <button
              type="button"
              class="settings-pricing-filter-btn"
              data-active={mode() === "all" ? "true" : undefined}
              onClick={() => setMode("all")}
            >
              {language.t("settings.pricing.filter.all")}
            </button>
            <button
              type="button"
              class="settings-pricing-filter-btn"
              data-active={mode() === "custom" ? "true" : undefined}
              onClick={() => setMode("custom")}
            >
              {language.t("settings.pricing.filter.custom")}
            </button>
          </div>
          <span class="settings-pricing-unit">{language.t("settings.pricing.unit")}</span>
        </div>

        <Show
          when={!list.grouped.loading}
          fallback={
            <div class="settings-models-status">
              {language.t("common.loading")}
              {language.t("common.loading.ellipsis")}
            </div>
          }
        >
          <Show
            when={list.flat().length > 0 || orphanedEntries().length > 0}
            fallback={
              <Show
                when={list.filter()}
                fallback={
                  <div class="settings-models-status">
                    {language.t(mode() === "custom" ? "settings.pricing.empty.custom" : "dialog.model.empty")}
                  </div>
                }
              >
                <div class="settings-tab-search-empty">
                  <SettingsSearchEmpty query={list.filter()} />
                </div>
              </Show>
            }
          >
            <For each={list.grouped.latest}>
              {(group) => {
                const provider = () => group.items[0].provider

                return (
                  <section
                    class="settings-section"
                    data-component="settings-pricing-provider"
                    data-expanded={expanded(group.category) ? "" : undefined}
                  >
                    <h3 class="settings-models-group-header justify-between">
                      <button
                        type="button"
                        class="settings-models-group-trigger"
                        aria-expanded={expanded(group.category)}
                        disabled={searching()}
                        onClick={() => setStore("collapsed", group.category, expanded(group.category))}
                      >
                        <span class="settings-models-group-chevron">
                          <Icon name="chevron-down" classList={{ collapsed: !expanded(group.category) }} />
                        </span>
                        <span class="settings-models-group-label">
                          <ProviderModelIcon provider={provider()} class="shrink-0" />
                          <bdi class="settings-models-group-title">{provider().name}</bdi>
                        </span>
                      </button>
                    </h3>
                    <Show when={expanded(group.category)}>
                      <div class="settings-pricing-list">
                        <For each={group.items}>
                          {(item) => {
                            const ref: ModelPriceRef = { providerID: item.provider.id, modelID: item.id }
                            const official = () => extractOfficialPrice(item.cost)
                            const saved = () => settings.modelPricing.getRaw(ref)

                            return (
                              <ModelPricingRow
                                name={item.name}
                                modelID={item.id}
                                official={official()}
                                saved={saved()}
                                onChange={(field, value) => updateField(ref, field, value)}
                                onClear={() => settings.modelPricing.clear(ref)}
                              />
                            )
                          }}
                        </For>
                      </div>
                    </Show>
                  </section>
                )
              }}
            </For>

            <Show when={orphanedEntries().length > 0}>
              <section class="settings-section" data-component="settings-pricing-other">
                <div class="settings-pricing-other-head">
                  <h3 class="settings-section-title">{language.t("settings.pricing.other.title")}</h3>
                  <span class="settings-pricing-other-desc">{language.t("settings.pricing.other.description")}</span>
                </div>
                <div class="settings-pricing-list">
                  <For each={orphanedEntries()}>
                    {(entry) => (
                      <ModelPricingRow
                        name={entry.key}
                        modelID={entry.key}
                        official={undefined}
                        saved={entry.saved}
                        onChange={(field, value) => updateField(entry.ref, field, value)}
                        onClear={() => settings.modelPricing.clear(entry.ref)}
                      />
                    )}
                  </For>
                </div>
              </section>
            </Show>
          </Show>
        </Show>
      </div>
    </>
  )
}

function ModelPricingRow(props: {
  name: string
  modelID: string
  official: ModelPrice | undefined
  saved: StoredModelPrice | undefined
  onChange: (field: PriceField, value: number | undefined) => void
  onClear: () => void
}) {
  const language = useLanguage()
  const status = createMemo(() => classifyModelPricingRow(props.official, props.saved))
  const readOnly = () => props.official !== undefined
  const hasSaved = () => cleanStoredPrice(props.saved) !== undefined

  const fieldLabel = (field: PriceField) => {
    switch (field) {
      case "input":
        return language.t("settings.pricing.column.input")
      case "output":
        return language.t("settings.pricing.column.output")
      case "cacheRead":
        return language.t("settings.pricing.column.cacheRead")
      case "cacheWrite":
        return language.t("settings.pricing.column.cacheWrite")
    }
  }

  const fieldValue = (field: PriceField): number | undefined => {
    if (props.official) return props.official[field]

    return props.saved?.[field]
  }

  const savedSummary = () => {
    const saved = cleanStoredPrice(props.saved)

    if (!saved) return ""

    return PRICE_FIELDS.map((field) => `$${formatUnitPrice(saved[field] ?? 0)}`).join(" / ")
  }

  return (
    <div class="settings-pricing-row" data-pricing-status={status()}>
      <div class="settings-pricing-row-head">
        <div class="settings-pricing-row-identity">
          <span class="settings-pricing-model-name">{props.name}</span>
          <Show when={props.modelID !== props.name}>
            <span class="settings-pricing-model-id">{props.modelID}</span>
          </Show>
        </div>
        <div class="settings-pricing-row-actions">
          <Show when={status() === "official"}>
            <span class="settings-pricing-badge" data-status="official">
              {language.t("settings.pricing.badge.official")}
            </span>
          </Show>
          <Show when={status() === "reference"}>
            <span class="settings-pricing-badge" data-status="reference">
              {language.t("settings.pricing.badge.reference")}
            </span>
          </Show>
          <Show when={status() === "superseded"}>
            <span class="settings-pricing-badge" data-status="superseded">
              {language.t("settings.pricing.badge.superseded")}
            </span>
          </Show>
          <Show when={hasSaved() && !readOnly()}>
            <Button size="small" variant="ghost-muted" onClick={props.onClear}>
              {language.t("settings.pricing.clear")}
            </Button>
          </Show>
        </div>
      </div>

      <div class="settings-pricing-fields">
        <For each={PRICE_FIELDS}>
          {(field) => (
            <PriceInput
              label={fieldLabel(field)}
              hint={field === "output" ? language.t("settings.pricing.column.outputHint") : undefined}
              value={fieldValue(field)}
              readOnly={readOnly()}
              onCommit={(value) => props.onChange(field, value)}
            />
          )}
        </For>
      </div>

      <Show when={status() === "superseded"}>
        <div class="settings-pricing-superseded">
          <span>{language.t("settings.pricing.superseded.note", { rates: savedSummary() })}</span>
          <Button size="small" variant="ghost-muted" onClick={props.onClear}>
            {language.t("settings.pricing.clear")}
          </Button>
        </div>
      </Show>
    </div>
  )
}

function PriceInput(props: {
  label: string
  hint?: string
  value: number | undefined
  readOnly: boolean
  onCommit: (value: number | undefined) => void
}) {
  const language = useLanguage()
  const [draft, setDraft] = createSignal<string | null>(null)
  const [invalid, setInvalid] = createSignal(false)

  const displayed = () => draft() ?? formatUnitPrice(props.value)

  return (
    <label class="settings-pricing-field" title={props.hint ?? props.label}>
      <span class="settings-pricing-field-label">{props.label}</span>
      <span
        class="settings-pricing-input-wrap"
        data-readonly={props.readOnly ? "true" : undefined}
        data-invalid={invalid() ? "true" : undefined}
      >
        <span class="settings-pricing-currency" aria-hidden="true">
          {"$"}
        </span>
        <input
          type="text"
          inputMode="decimal"
          class="settings-pricing-input"
          aria-label={props.hint ?? props.label}
          placeholder={language.t("settings.pricing.placeholder")}
          value={displayed()}
          readOnly={props.readOnly}
          onFocus={() => {
            if (props.readOnly) return
            setDraft(formatUnitPrice(props.value))
            setInvalid(false)
          }}
          onInput={(event) => {
            if (props.readOnly) return
            const raw = event.currentTarget.value
            setDraft(raw)
            const parsed = parsePriceInput(raw)

            if (!parsed.valid) {
              setInvalid(true)

              return
            }

            setInvalid(false)
            props.onCommit(parsed.value)
          }}
          onBlur={() => {
            const current = draft()

            if (current !== null) {
              const parsed = parsePriceInput(current)

              if (parsed.valid) props.onCommit(parsed.value)
            }

            setDraft(null)
            setInvalid(false)
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.currentTarget.blur()
            } else if (event.key === "Escape") {
              setDraft(null)
              setInvalid(false)
              event.currentTarget.blur()
            }
          }}
        />
      </span>
    </label>
  )
}
