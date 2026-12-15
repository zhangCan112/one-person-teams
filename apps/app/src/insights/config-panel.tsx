import { For, Show, createMemo, onCleanup, onMount, type JSX } from "solid-js"
import { Portal } from "solid-js/web"
import {
  CARD_REGISTRY,
  SESSION_DISPLAY_KEYS,
  defaultSessionDisplay,
  incompatibilityOf,
  type BoardCard,
  type CardStyle,
  type SessionListParams,
} from "./cards"
import type { InsightsController } from "./controller"
import { IconClose } from "./icons"

function StyleGlyph(props: { style: CardStyle }) {
  const shape = () => {
    switch (props.style) {
      case "stat":
        return (
          <>
            <rect x="3" y="3.5" width="10" height="9" rx="2" />
            <path d="M5.5 7h5M5.5 10h3" />
          </>
        )
      case "inline":
        return (
          <>
            <path d="M3.5 6.5h4M9 6.5h3.5M3.5 10.5h3M8 10.5h4.5" />
          </>
        )
      case "bars":
        return (
          <>
            <path d="M4 12.5V9M8 12.5V5.5M12 12.5V7.5" />
          </>
        )
      case "rows":
        return (
          <>
            <path d="M3.5 5h6M11.5 5h1M3.5 8.25h9M3.5 11.5h4.5M10.5 11.5h2" />
          </>
        )
      case "table":
        return (
          <>
            <rect x="3" y="3.5" width="10" height="9" rx="1.5" />
            <path d="M3 6.75h10M7.5 6.75v5.75" />
          </>
        )
      case "donut":
        return (
          <>
            <circle cx="8" cy="8" r="4.5" stroke-dasharray="20 6" />
            <circle cx="8" cy="8" r="1.5" />
          </>
        )
      case "heatmap":
        return (
          <>
            <rect x="3" y="3.5" width="2.5" height="2.5" rx=".6" fill="currentColor" stroke="none" />
            <rect x="6.75" y="3.5" width="2.5" height="2.5" rx=".6" />
            <rect x="10.5" y="3.5" width="2.5" height="2.5" rx=".6" fill="currentColor" stroke="none" />
            <rect x="3" y="6.75" width="2.5" height="2.5" rx=".6" />
            <rect x="6.75" y="6.75" width="2.5" height="2.5" rx=".6" fill="currentColor" stroke="none" />
            <rect x="10.5" y="6.75" width="2.5" height="2.5" rx=".6" />
            <rect x="3" y="10" width="2.5" height="2.5" rx=".6" fill="currentColor" stroke="none" />
            <rect x="6.75" y="10" width="2.5" height="2.5" rx=".6" />
            <rect x="10.5" y="10" width="2.5" height="2.5" rx=".6" fill="currentColor" stroke="none" />
          </>
        )
      case "list":
        return (
          <>
            <path d="M3.5 4.5h9M3.5 8h9M3.5 11.5h9" />
          </>
        )
      case "chips":
        return (
          <>
            <rect x="3" y="4" width="5" height="3.2" rx="1.6" />
            <rect x="8.8" y="8.8" width="4.2" height="3.2" rx="1.6" />
            <rect x="4" y="9" width="3.2" height="3" rx="1.5" />
          </>
        )
      case "cards":
        return (
          <>
            <rect x="3" y="4" width="4" height="3.5" rx="1" />
            <rect x="9" y="4" width="4" height="3.5" rx="1" />
            <rect x="3" y="8.75" width="4" height="3.5" rx="1" />
            <rect x="9" y="8.75" width="4" height="3.5" rx="1" />
          </>
        )
      case "auto":
      default:
        return (
          <>
            <path d="M3.5 5.5h5M10.5 5.5h2M3.5 10.5h2M7.5 10.5h5" />
            <circle cx="9.75" cy="5.5" r="1.25" />
            <circle cx="6.25" cy="10.5" r="1.25" />
          </>
        )
    }
  }

  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      stroke-width="1.3"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      {shape()}
    </svg>
  )
}

interface Option {
  value: string
  label: string
  disabled?: boolean
  title?: string
}

function Field(props: { label: string; children: JSX.Element; hint?: string }) {
  return (
    <div class="ins-config-field">
      <span class="ins-config-field-label">{props.label}</span>
      {props.children}
      <Show when={props.hint}>
        <p class="ins-config-hint">{props.hint}</p>
      </Show>
    </div>
  )
}

function SelectField(props: {
  label: string
  value: string
  options: readonly Option[]
  onChange: (value: string) => void
  hint?: string
}) {
  return (
    <Field label={props.label} hint={props.hint}>
      <select
        class="ins-config-select"
        value={props.value}
        onChange={(event) => props.onChange(event.currentTarget.value)}
      >
        <For each={props.options}>
          {(option) => (
            <option value={option.value} disabled={option.disabled} title={option.title}>
              {option.label}
            </option>
          )}
        </For>
      </select>
    </Field>
  )
}

function NumberField(props: {
  label: string
  value: number
  min?: number
  max?: number
  disabled?: boolean
  hint?: string
  onChange: (value: number) => void
}) {
  return (
    <Field label={props.label} hint={props.hint}>
      <input
        type="number"
        class="ins-config-input"
        min={props.min ?? 1}
        max={props.max ?? 100}
        step={1}
        disabled={props.disabled}
        value={props.value}
        onChange={(event) => {
          const next = Number(event.currentTarget.value)

          if (!Number.isInteger(next) || next < (props.min ?? 1) || next > (props.max ?? 100)) {
            event.currentTarget.value = String(props.value)

            return
          }

          props.onChange(next)
        }}
      />
    </Field>
  )
}

export interface CardConfigPanelProps {
  card: BoardCard
  controller: InsightsController
  onClose: () => void
}

export function CardConfigPanel(props: CardConfigPanelProps) {
  const card = () => props.card
  const language = props.controller.language
  const patch = (value: Record<string, unknown>) => props.controller.board.setCardParams(card().id, value)

  const disabledStyles = createMemo(() =>
    CARD_REGISTRY[card().id].styles
      .map((style) => ({ style, issue: incompatibilityOf(card().id, style, card().params) }))
      .filter((item): item is { style: CardStyle; issue: NonNullable<typeof item.issue> } => item.issue !== undefined),
  )

  let panel!: HTMLElement
  let closeButton!: HTMLButtonElement

  onMount(() => {
    const focusable = () =>
      Array.from(
        panel.querySelectorAll<HTMLElement>(
          'button:not(:disabled), select:not(:disabled), input:not(:disabled), [href], [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((element) => element.getAttribute("aria-hidden") !== "true")

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault()
        props.onClose()

        return
      }

      if (event.key !== "Tab") return

      const items = focusable()

      if (items.length === 0) return
      const first = items[0]!
      const last = items[items.length - 1]!
      const active = document.activeElement

      if (event.shiftKey) {
        if (active === first || !panel.contains(active)) {
          event.preventDefault()
          last.focus()
        }
      } else if (active === last) {
        event.preventDefault()
        first.focus()
      }
    }

    closeButton?.focus()
    window.addEventListener("keydown", onKeyDown)
    onCleanup(() => window.removeEventListener("keydown", onKeyDown))
  })

  const styleOptions = () => CARD_REGISTRY[card().id].styles

  const renderFields = () => {
    const current = card()

    switch (current.id) {
      case "kpi-sessions":
      case "kpi-tokens":
      case "kpi-cost":
      case "kpi-interrupted":
      case "kpi-tools":
      case "kpi-active":
        return <p class="ins-config-note">{language.t("insights.config.style")}</p>
      case "daily-usage": {
        const params = current.params
        const rows = current.style === "rows"
        const rowsIssue = language.t("insights.config.incompatible.dailyRows")

        return (
          <>
            <SelectField
              label={language.t("insights.config.metric")}
              value={params.metric}
              options={[
                { value: "both", label: language.t("insights.config.metric.both"), disabled: rows, title: rows ? rowsIssue : undefined },
                { value: "tokens", label: language.t("insights.config.metric.tokens") },
                { value: "cost", label: language.t("insights.config.metric.cost") },
              ]}
              onChange={(value) => patch({ metric: value })}
              hint={rows ? rowsIssue : undefined}
            />
            <SelectField
              label={language.t("insights.config.granularity")}
              value={params.granularity ?? "day"}
              options={[
                { value: "day", label: language.t("insights.config.granularity.day") },
                { value: "week", label: language.t("insights.config.granularity.week") },
              ]}
              onChange={(value) => patch({ granularity: value })}
            />
          </>
        )
      }
      case "activity-heatmap":
        return (
          <SelectField
            label={language.t("insights.config.weeks")}
            value={String(current.params.weeks ?? 16)}
            options={[8, 12, 16, 26].map((weeks) => ({ value: String(weeks), label: String(weeks) }))}
            onChange={(value) => patch({ weeks: Number(value) })}
          />
        )
      case "token-composition": {
        const donut = current.style === "donut"
        const note = language.t("insights.config.tokenDonutTopN")

        return (
          <>
            <SelectField
              label={language.t("insights.config.source")}
              value={current.params.source}
              options={[
                { value: "auto", label: language.t("insights.config.source.auto") },
                { value: "meter", label: language.t("insights.config.source.meter") },
                { value: "billing", label: language.t("insights.config.source.billing") },
              ]}
              onChange={(value) => patch({ source: value })}
            />
            <NumberField
              label={language.t("insights.config.topN")}
              value={current.params.topN}
              disabled={donut}
              hint={donut ? note : undefined}
              onChange={(value) => patch({ topN: value })}
            />
          </>
        )
      }
      case "tool-ranking":
      case "project-ranking":
      case "model-ranking":
      case "skill-ranking":
      case "slow-tools": {
        const metricOptions =
          current.id === "tool-ranking"
            ? (["calls", "failed", "failureRate"] as const)
            : current.id === "project-ranking"
              ? (["tokens", "sessions", "cost"] as const)
              : current.id === "model-ranking"
                ? (["steps", "cost"] as const)
                : current.id === "skill-ranking"
                  ? (["loads", "errors", "failureRate"] as const)
                  : (["durationP50", "calls"] as const)
        const modelGroupBy =
          current.id === "model-ranking" ? (current.params.groupBy ?? "model") : undefined

        return (
          <>
            <SelectField
              label={language.t("insights.config.metric")}
              value={current.params.metric}
              options={metricOptions.map((metric) => ({
                value: metric,
                label: language.t(`insights.config.metric.${metric}`),
              }))}
              onChange={(value) => patch({ metric: value })}
            />
            <Show when={modelGroupBy !== undefined}>
              <SelectField
                label={language.t("insights.config.groupBy")}
                value={modelGroupBy ?? "model"}
                options={[
                  { value: "model", label: language.t("insights.config.groupBy.model") },
                  { value: "provider", label: language.t("insights.config.groupBy.provider") },
                ]}
                onChange={(value) => patch({ groupBy: value })}
              />
            </Show>
            <SelectField
              label={language.t("insights.config.sort")}
              value={current.params.sort ?? "desc"}
              options={[
                { value: "desc", label: language.t("insights.config.sort.desc") },
                { value: "asc", label: language.t("insights.config.sort.asc") },
              ]}
              onChange={(value) => patch({ sort: value })}
            />
            <NumberField
              label={language.t("insights.config.topN")}
              value={current.params.topN}
              onChange={(value) => patch({ topN: value })}
            />
          </>
        )
      }
      case "issue-sessions": {
        const params = current.params
        const issue = language.t("insights.config.incompatible.issueOutcomes")

        return (
          <>
            <Field label={language.t("insights.config.outcomes")} hint={params.outcomes.length === 1 ? issue : undefined}>
              <div class="ins-config-checks">
                <For each={["failed", "interrupted"] as const}>
                  {(outcome) => {
                    const checked = () => params.outcomes.includes(outcome)
                    const locked = () => checked() && params.outcomes.length === 1

                    return (
                      <label class="ins-config-check" title={locked() ? issue : undefined}>
                        <input
                          type="checkbox"
                          checked={checked()}
                          disabled={locked()}
                          onChange={(event) => {
                            const next = event.currentTarget.checked
                              ? [...params.outcomes, outcome]
                              : params.outcomes.filter((item) => item !== outcome)

                            if (next.length > 0) patch({ outcomes: next })
                          }}
                        />
                        <span>{language.t(`insights.config.outcome.${outcome}`)}</span>
                      </label>
                    )
                  }}
                </For>
              </div>
            </Field>
            <SelectField
              label={language.t("insights.config.order")}
              value={params.order}
              options={[
                { value: "recent", label: language.t("insights.config.order.recent") },
                { value: "oldest", label: language.t("insights.config.order.oldest") },
              ]}
              onChange={(value) => patch({ order: value })}
            />
            <NumberField
              label={language.t("insights.config.topN")}
              value={params.topN}
              onChange={(value) => patch({ topN: value })}
            />
          </>
        )
      }
      case "unused-skills": {
        const value = current.params.topN === null ? "all" : String(current.params.topN)

        return (
          <SelectField
            label={language.t("insights.config.topN")}
            value={value}
            options={[
              { value: "all", label: language.t("insights.config.topN.all") },
              ...[5, 10, 20, 50].map((n) => ({ value: String(n), label: String(n) })),
            ]}
            onChange={(next) => patch({ topN: next === "all" ? null : Number(next) })}
          />
        )
      }
      case "session-list": {
        const params: SessionListParams = current.params
        const display = params.display ?? defaultSessionDisplay()
        const visibleCount = SESSION_DISPLAY_KEYS.filter((key) => display[key]).length
        const displayIssue = language.t("insights.config.incompatible.sessionDisplay")

        return (
          <>
            <SelectField
              label={language.t("insights.config.groupBy")}
              value={params.groupBy ?? "none"}
              options={[
                { value: "none", label: language.t("insights.config.groupBy.none") },
                { value: "project", label: language.t("insights.config.groupBy.project") },
                { value: "model", label: language.t("insights.config.groupBy.model") },
                { value: "outcome", label: language.t("insights.config.groupBy.outcome") },
              ]}
              onChange={(value) => patch({ groupBy: value })}
            />
            <SelectField
              label={language.t("insights.config.sort")}
              value={params.sort}
              options={[
                { value: "recent", label: language.t("insights.sort.recent") },
                { value: "tokens", label: language.t("insights.sort.tokens") },
                { value: "cost", label: language.t("insights.sort.cost") },
              ]}
              onChange={(value) => patch({ sort: value })}
            />
            <SelectField
              label={language.t("insights.config.topN")}
              value={params.topN === null ? "all" : String(params.topN)}
              options={[
                { value: "all", label: language.t("insights.config.topN.all") },
                ...[20, 50, 100].map((n) => ({ value: String(n), label: String(n) })),
              ]}
              onChange={(value) => patch({ topN: value === "all" ? null : Number(value) })}
            />
            <Field
              label={language.t("insights.config.display")}
              hint={visibleCount === 1 ? displayIssue : undefined}
            >
              <div class="ins-config-checks ins-config-checks-grid">
                <For each={SESSION_DISPLAY_KEYS}>
                  {(key) => {
                    const checked = () => display[key]
                    const locked = () => checked() && visibleCount === 1

                    return (
                      <label class="ins-config-check" title={locked() ? displayIssue : undefined}>
                        <input
                          type="checkbox"
                          checked={checked()}
                          disabled={locked()}
                          onChange={(event) =>
                            patch({ display: { ...display, [key]: event.currentTarget.checked } })
                          }
                        />
                        <span>{language.t(`insights.config.display.${key}`)}</span>
                      </label>
                    )
                  }}
                </For>
              </div>
            </Field>
          </>
        )
      }
    }
  }

  return (
    <Portal>
      <div class="ins-config-backdrop" onClick={() => props.onClose()}>
        <aside
          ref={panel}
          class="ins-config-panel"
          data-floating-overlay=""
          role="dialog"
          aria-modal="true"
          aria-label={language.t("insights.config.title")}
          onClick={(event) => event.stopPropagation()}
        >
          <header class="ins-config-head">
            <div class="ins-config-heading">
              <span class="ins-config-eyebrow">{language.t("insights.config.title")}</span>
              <h2 class="ins-config-title">{language.t(CARD_REGISTRY[card().id].titleKey)}</h2>
            </div>
            <button
              ref={closeButton}
              type="button"
              class="ins-edit-icon ins-config-close"
              aria-label={language.t("insights.config.close")}
              title={language.t("insights.config.close")}
              onClick={() => props.onClose()}
            >
              <IconClose size={16} />
            </button>
          </header>
          <div class="ins-config-body" data-scrollable>
            <section class="ins-config-section">
              <h3 class="ins-config-section-title">{language.t("insights.config.style")}</h3>
              <div class="ins-config-styles" role="group" aria-label={language.t("insights.config.style")}>
                <For each={styleOptions()}>
                  {(style) => {
                    const issue = () => incompatibilityOf(card().id, style, card().params)

                    return (
                      <button
                        type="button"
                        class={`ins-config-option ${card().style === style ? "ins-config-option-active" : ""}`}
                        disabled={!!issue()}
                        title={issue() ? language.t(issue()!) : undefined}
                        aria-pressed={card().style === style}
                        onClick={() => props.controller.board.setCardStyle(card().id, style)}
                      >
                        <span class="ins-config-option-glyph" aria-hidden="true">
                          <StyleGlyph style={style} />
                        </span>
                        <span class="ins-config-option-label">{language.t(`insights.style.${style}`)}</span>
                      </button>
                    )
                  }}
                </For>
              </div>
              <For each={disabledStyles()}>
                {(item) => <p class="ins-config-hint">{language.t(item.issue)}</p>}
              </For>
            </section>
            <section class="ins-config-section">
              <h3 class="ins-config-section-title">{language.t("insights.config.stats")}</h3>
              {renderFields()}
            </section>
          </div>
        </aside>
      </div>
    </Portal>
  )
}
