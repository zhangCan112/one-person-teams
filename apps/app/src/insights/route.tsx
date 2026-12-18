import { Key } from "@solid-primitives/keyed"
import { CollapsedSidebarToggleSpace } from "@/shell/sidebar-toggle"
import { EmptyState, ErrorState } from "@/ui-kit"
import { createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js"
import { CardConfigPanel } from "./config-panel"
import { createCardRenderer } from "./card-view"
import { CheckupView } from "./checkup-view"
import { createInsightsController } from "./controller"
import { BOARD_LAYOUT_STYLES, findCard, orderedCards, type BoardLayoutStyle } from "./board"
import {
  BOARD_COLUMNS,
  CARD_IDS,
  CARD_REGISTRY,
  MAX_CARD_ROWS,
  isCardId,
  type CardId,
} from "./cards"
import { layoutBoard } from "./layout"
import { createInsightsSkeleton, InsightsSkeleton } from "./skeleton"
import {
  IconArrowDown,
  IconArrowUp,
  IconCheck,
  IconClose,
  IconGrip,
  IconInsights,
  IconPencil,
  IconReset,
  IconSliders,
} from "./icons"
import "./insights.css"

const WIDTH_OPTIONS = Array.from({ length: BOARD_COLUMNS }, (_, index) => index + 1)
const HEIGHT_OPTIONS = Array.from({ length: MAX_CARD_ROWS }, (_, index) => index + 1)

export function InsightsScreen() {
  const controller = createInsightsController()
  const language = controller.language
  // 骨架驻留：核心数据的 pending 进状态机（skeleton.tsx），数据早到也等最短驻留结束再渐出。
  const skeleton = createInsightsSkeleton(() => controller.stats.loading())
  const [viewportWidth, setViewportWidth] = createSignal(typeof window === "undefined" ? 1440 : window.innerWidth)
  const [view, setView] = createSignal<"checkup" | "usage">("checkup")
  const [editing, setEditing] = createSignal(false)
  const [configCardId, setConfigCardId] = createSignal<CardId>()
  const [dragging, setDragging] = createSignal<CardId>()
  const [dropTarget, setDropTarget] = createSignal<{ id: CardId; placement: "before" | "after" }>()

  const updateViewport = () => setViewportWidth(window.innerWidth)

  onMount(() => {
    updateViewport()
    window.addEventListener("resize", updateViewport)
  })
  onCleanup(() => {
    if (typeof window !== "undefined") window.removeEventListener("resize", updateViewport)
  })

  const board = () => controller.board.config()
  const ordered = createMemo(() => orderedCards(board()))
  const layout = createMemo(() => layoutBoard(board(), viewportWidth()))
  const availableCards = () => CARD_IDS.filter((id) => !findCard(board(), id))

  let configReturnFocus: HTMLElement | undefined

  const openConfig = (event: MouseEvent, id: CardId) => {
    configReturnFocus = event.currentTarget instanceof HTMLElement ? event.currentTarget : undefined
    setConfigCardId(id)
  }

  const closeConfig = () => {
    const target = configReturnFocus

    configReturnFocus = undefined
    setConfigCardId(undefined)
    queueMicrotask(() => {
      if (target?.isConnected) target.focus()
      else document.querySelector<HTMLElement>(".ins-edit-toggle")?.focus()
    })
  }

  const removeCard = (id: CardId) => {
    const list = ordered()
    const index = list.findIndex((item) => item.id === id)
    const neighbor = list[index + 1]?.id ?? list[index - 1]?.id
    const hadConfig = configCardId() === id

    if (hadConfig) {
      setConfigCardId(undefined)
      configReturnFocus = undefined
    }

    controller.board.removeCard(id)
    queueMicrotask(() => {
      const target = neighbor
        ? document.querySelector<HTMLElement>(`[data-card="${neighbor}"] .ins-card-config`)
        : document.querySelector<HTMLElement>(".ins-edit-toggle")

      target?.focus()
    })
  }

  const toggleEditing = () => {
    setEditing((value) => {
      const next = !value

      if (!next) closeConfig()

      return next
    })
  }

  const switchView = (next: "checkup" | "usage") => {
    if (view() === next) return
    if (next === "checkup" && editing()) {
      setEditing(false)
      closeConfig()
    }
    setView(next)
  }

  const clearDrag = () => {
    setDragging(undefined)
    setDropTarget(undefined)
  }

  const handleDragStart = (event: DragEvent, id: CardId) => {
    if (!editing()) return
    setDragging(id)
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = "move"
      try {
        event.dataTransfer.setData("text/plain", id)
      } catch {
        // Safari and some embedded browsers refuse custom data; the dragging signal still carries the id.
      }
    }
  }

  const placementForEvent = (event: DragEvent, id: CardId): "before" | "after" => {
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()

    return event.clientX < rect.left + rect.width / 2 ? "before" : "after"
  }

  const handleDragOver = (event: DragEvent, id: CardId) => {
    const active = dragging()

    if (!editing() || !active || active === id) return
    event.preventDefault()
    if (event.dataTransfer) event.dataTransfer.dropEffect = "move"
    const placement = placementForEvent(event, id)
    const current = dropTarget()

    if (!current || current.id !== id || current.placement !== placement) setDropTarget({ id, placement })
  }

  const handleDrop = (event: DragEvent, id: CardId) => {
    const raw = dragging() ?? event.dataTransfer?.getData("text/plain")
    const active = isCardId(raw) ? raw : undefined

    if (!editing() || !active || active === id) {
      clearDrag()

      return
    }

    event.preventDefault()
    const target = dropTarget()
    const placement = target?.id === id ? target.placement : placementForEvent(event, id)

    controller.board.moveCard(active, id, placement)
    clearDrag()
  }

  const focusCardControl = (id: CardId, action: string) => {
    queueMicrotask(() => {
      const target = document.querySelector<HTMLElement>(`[data-card="${id}"] [data-edit-action="${action}"]`)
      const disabled =
        (target instanceof HTMLButtonElement || target instanceof HTMLSelectElement) && target.disabled

      if (target && !disabled) target.focus()
      else document.querySelector<HTMLElement>(`[data-card="${id}"] .ins-card-config`)?.focus()
    })
  }

  const moveCardByOffset = (id: CardId, offset: number) => {
    const list = ordered()
    const index = list.findIndex((card) => card.id === id)
    const neighbor = list[index + offset]

    if (index < 0 || !neighbor) return

    controller.board.moveCard(id, neighbor.id, offset < 0 ? "before" : "after")
    focusCardControl(id, offset < 0 ? "earlier" : "later")
  }

  const resizeCard = (id: CardId, patch: { w?: number; h?: number }) => {
    controller.board.resizeCard(id, patch)
    focusCardControl(id, patch.w !== undefined ? "width" : "height")
  }

  const cardTitle = (id: CardId) => language.t(CARD_REGISTRY[id].titleKey)
  const renderCard = createCardRenderer(controller)

  return (
    <div
      data-slot="insights-panel"
      data-editing={editing() ? "" : undefined}
      class="insights-screen mx-[var(--shell-inline-inset,8px)] mb-[var(--shell-bottom-inset,8px)] mt-[var(--shell-top-inset,8px)] flex min-h-0 flex-1 flex-col self-stretch overflow-hidden rounded-[18px] bg-v2-background-bg-base shadow-[var(--v2-elevation-raised)]"
    >
      <header class="insights-header" aria-busy={controller.stats.refreshing() ? "true" : undefined}>
        <Show when={controller.stats.refreshing()}>
          <span class="ins-refreshing-line" aria-hidden="true" />
        </Show>
        <div class="ins-header-title">
          <CollapsedSidebarToggleSpace />
          <span class="ins-header-mark" aria-hidden="true">
            <IconInsights size={17} />
          </span>
          <div class="ins-header-copy">
            <h1 class="ins-title">{language.t("insights.title")}</h1>
            <p class="ins-subtitle">{language.t("insights.subtitle")}</p>
          </div>
        </div>
        <div class="ins-header-controls">
          <Show when={controller.servers.options().length > 1}>
            <select
              class="ins-server"
              value={controller.servers.key()}
              onChange={(e) => controller.servers.set(e.currentTarget.value)}
              aria-label={language.t("insights.server")}
            >
              <For each={controller.servers.options()}>{(s) => <option value={s.key}>{s.label}</option>}</For>
            </select>
          </Show>
          <div class="ins-ranges" role="group" aria-label={language.t("insights.title")}>
            <For each={controller.prefs.ranges}>
              {(r) => (
                <button
                  type="button"
                  class={`ins-range ${controller.prefs.range() === r ? "ins-range-active" : ""}`}
                  aria-pressed={controller.prefs.range() === r}
                  onClick={() => controller.prefs.setRange(r)}
                >
                  {language.t(`insights.range.${r}`)}
                </button>
              )}
            </For>
          </div>
          <div class="ins-ranges" role="group" aria-label={language.t("insights.view.aria")}>
            <For each={["checkup", "usage"] as const}>
              {(mode) => (
                <button
                  type="button"
                  class={`ins-range ${view() === mode ? "ins-range-active" : ""}`}
                  aria-pressed={view() === mode}
                  onClick={() => switchView(mode)}
                >
                  {language.t(`insights.view.${mode}`)}
                </button>
              )}
            </For>
          </div>
          <Show when={view() === "usage"}>
            <button
              type="button"
              class={`ins-edit-toggle ${editing() ? "ins-edit-toggle-active" : ""}`}
              aria-pressed={editing()}
              onClick={toggleEditing}
            >
              <span class="ins-edit-toggle-icon" aria-hidden="true">
                {editing() ? <IconCheck size={14} /> : <IconPencil size={14} />}
              </span>
              <span>{language.t(editing() ? "insights.edit.done" : "insights.edit.open")}</span>
            </button>
          </Show>
        </div>
      </header>

      <Show when={editing() && view() === "usage"}>
        <div class="ins-edit-bar" role="toolbar" aria-label={language.t("insights.edit.toolbar")}>
          <div class="ins-edit-bar-head">
            <span class="ins-edit-dot" aria-hidden="true" />
            <span class="ins-edit-label">{language.t("insights.edit.layout")}</span>
          </div>
          <div class="ins-ranges" role="group" aria-label={language.t("insights.edit.layout")}>
            <For each={BOARD_LAYOUT_STYLES}>
              {(style: BoardLayoutStyle) => (
                <button
                  type="button"
                  class={`ins-range ${board().layoutStyle === style ? "ins-range-active" : ""}`}
                  aria-pressed={board().layoutStyle === style}
                  onClick={() => controller.board.setLayoutStyle(style)}
                >
                  {language.t(`insights.edit.layout.${style}`)}
                </button>
              )}
            </For>
          </div>
          <div class="ins-spacer" />
          <div class="ins-edit-actions">
            <select
              class="ins-edit-select ins-edit-add"
              aria-label={language.t("insights.edit.add")}
              title={language.t("insights.edit.add")}
              value=""
              disabled={availableCards().length === 0}
              onChange={(event) => {
                const id = event.currentTarget.value

                if (isCardId(id)) controller.board.addCard(id)
                event.currentTarget.value = ""
              }}
            >
              <option value="">{`＋ ${language.t("insights.edit.add")}`}</option>
              <For each={availableCards()}>{(id) => <option value={id}>{cardTitle(id)}</option>}</For>
            </select>
            <button type="button" class="ins-edit-action" onClick={() => controller.board.reset()}>
              <span class="ins-edit-action-icon" aria-hidden="true">
                <IconReset size={14} />
              </span>
              <span>{language.t("insights.edit.reset")}</span>
            </button>
          </div>
        </div>
      </Show>

      {/* 首取 pending 换骨架屏（与真实版式同布局类，不跳版）：骨架出现后至少驻留
          SKELETON_MIN_HOLD_MS，数据早到等驻留结束，再由 machine.ts 的渐出相位换真内容；
          重读与换范围走 placeholderData 保留上一份，不进骨架。失败时照旧显错误条 + 空内容。 */}
      <Show
        when={!skeleton.skeleton()}
        fallback={<InsightsSkeleton leaving={skeleton.leaving()} width={viewportWidth()} view={view()} />}
      >
        <Show when={controller.stats.failed()}>
          <ErrorState
            message={language.t("insights.state.error")}
            actionLabel={language.t("insights.state.retry")}
            onAction={() => controller.stats.retry()}
          />
        </Show>

        <div class="ins-body" data-scrollable>
          <Show when={view() === "checkup"} fallback={
          <Show
            when={layout().placements.length > 0}
            fallback={
              <div class="ins-board-empty">
                <EmptyState text={language.t("insights.edit.empty")} />
              </div>
            }
          >
            <div
              class="ins-board"
              data-layout={board().layoutStyle}
              data-editing={editing() ? "" : undefined}
              style={{
                "--ins-columns": layout().columns,
                "--ins-gap": `${layout().gap}px`,
                "--ins-row-min": `${layout().rowMin}px`,
              }}
            >
              <Key each={layout().placements} by={(placement) => placement.id}>
                {(placement) => {
                  const id = placement().id
                  const card = () => findCard(board(), id)
                  const index = () => ordered().findIndex((item) => item.id === id)
                  const drop = () => (dropTarget()?.id === id ? dropTarget()?.placement : undefined)
                  const itemClass = () =>
                    [
                      "ins-board-item",
                      editing() ? "ins-board-item-editing" : "",
                      dragging() === id ? "ins-board-item-dragging" : "",
                    ]
                      .filter(Boolean)
                      .join(" ")

                  return (
                    <Show when={card()}>
                      {(item) => (
                        <div
                          class={itemClass()}
                          data-card={id}
                          data-drop={drop()}
                          style={{
                            "grid-column": `${placement().x + 1} / span ${placement().w}`,
                            "grid-row": `${placement().y + 1} / span ${placement().h}`,
                          }}
                          onDragOver={(event) => handleDragOver(event, id)}
                          onDrop={(event) => handleDrop(event, id)}
                          onDragEnd={clearDrag}
                        >
                          <Show when={editing()}>
                            <div class="ins-card-edit">
                              <button
                                type="button"
                                class="ins-drag-handle"
                                data-edit-action="drag"
                                draggable={true}
                                aria-label={language.t("insights.edit.drag")}
                                title={language.t("insights.edit.drag")}
                                onDragStart={(event) => handleDragStart(event, id)}
                              >
                                <IconGrip size={14} />
                              </button>
                              <button
                                type="button"
                                class="ins-edit-icon"
                                data-edit-action="earlier"
                                disabled={index() <= 0}
                                aria-label={language.t("insights.edit.moveEarlier")}
                                title={language.t("insights.edit.moveEarlier")}
                                onClick={() => moveCardByOffset(id, -1)}
                              >
                                <IconArrowUp size={14} />
                              </button>
                              <button
                                type="button"
                                class="ins-edit-icon"
                                data-edit-action="later"
                                disabled={index() < 0 || index() >= ordered().length - 1}
                                aria-label={language.t("insights.edit.moveLater")}
                                title={language.t("insights.edit.moveLater")}
                                onClick={() => moveCardByOffset(id, 1)}
                              >
                                <IconArrowDown size={14} />
                              </button>
                              <select
                                class="ins-edit-select ins-edit-size"
                                data-edit-action="width"
                                aria-label={`${cardTitle(id)} · ${language.t("insights.edit.width")}`}
                                title={language.t("insights.edit.width")}
                                value={item().size.w}
                                onChange={(event) => resizeCard(id, { w: Number(event.currentTarget.value) })}
                              >
                                <For each={WIDTH_OPTIONS}>{(w) => <option value={w}>{`${w}/12`}</option>}</For>
                              </select>
                              <select
                                class="ins-edit-select ins-edit-size"
                                data-edit-action="height"
                                aria-label={`${cardTitle(id)} · ${language.t("insights.edit.height")}`}
                                title={language.t("insights.edit.height")}
                                value={item().size.h}
                                onChange={(event) => resizeCard(id, { h: Number(event.currentTarget.value) })}
                              >
                                <For each={HEIGHT_OPTIONS}>{(h) => <option value={h}>{`×${h}`}</option>}</For>
                              </select>
                              <div class="ins-spacer" />
                              <button
                                type="button"
                                class="ins-edit-icon ins-card-config"
                                data-edit-action="config"
                                aria-label={`${language.t("insights.config.open")}: ${cardTitle(id)}`}
                                title={language.t("insights.config.open")}
                                onClick={(event) => openConfig(event, id)}
                              >
                                <IconSliders size={14} />
                              </button>
                              <button
                                type="button"
                                class="ins-edit-icon ins-edit-remove"
                                data-edit-action="remove"
                                aria-label={language.t("insights.edit.remove")}
                                title={language.t("insights.edit.remove")}
                                onClick={() => removeCard(id)}
                              >
                                <IconClose size={14} />
                              </button>
                            </div>
                          </Show>
                          {renderCard(item())}
                        </div>
                      )}
                    </Show>
                  )
                }}
              </Key>
            </div>
          </Show>
          }>
            <CheckupView controller={controller} />
          </Show>
        </div>
      </Show>

      <Show when={configCardId() ? findCard(board(), configCardId()!) : undefined}>
        {(card) => (
          <CardConfigPanel card={card()} controller={controller} onClose={closeConfig} />
        )}
      </Show>
    </div>
  )
}
