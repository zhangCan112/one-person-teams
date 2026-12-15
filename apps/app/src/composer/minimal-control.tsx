import { For, Show, createEffect, createMemo, createUniqueId, onCleanup, onMount } from "solid-js"
import { createStore } from "solid-js/store"
import { Portal } from "solid-js/web"
import { Button } from "@opt-harness/ui/button"
import { Checkbox } from "@opt-harness/ui/checkbox"
import { useDialog } from "@opt-harness/ui/context/dialog"
import { Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitleGroup } from "@opt-harness/ui/dialog"
import { Icon } from "@opt-harness/ui/icon"
import { IconButton } from "@opt-harness/ui/icon-button"
import { Loader } from "@opt-harness/ui/loader"
import { ResizeHandle } from "@opt-harness/ui/resize-handle"
import { TextInput } from "@opt-harness/ui/text-input"
import { isMinimalConfigActive, type MinimalConfig } from "@opt-harness/plugin-harness-modes/minimal-config"
import { useLanguage } from "@/runtime/i18n/language"
import {
  filterMinimalCatalog,
  minimalCatalog,
  minimalRiskyAdditions,
  minimalServerChecked,
  minimalSkillChecked,
  minimalToolChecked,
  resetMinimalConfig,
  selectMinimalAll,
  setMinimalAllSkills,
  setMinimalMcpServer,
  setMinimalSkill,
  setMinimalTool,
  type MinimalMcpServerItem,
  type MinimalToolCatalogItem,
} from "./minimal-setup"
import type { ComposerMinimalControl, ComposerMinimalSkill } from "./types"
import "./minimal-control.css"

const SIDEBAR_MIN_WIDTH = 320
const SIDEBAR_MAX_WIDTH = 760
// 比最初的 420px 加宽 30%。
const SIDEBAR_DEFAULT_WIDTH = 546

export function MinimalConfigControl(props: { control: ComposerMinimalControl }) {
  const language = useLanguage()
  const dialog = useDialog()
  const sidebarID = createUniqueId()
  const [store, setStore] = createStore({
    open: false,
    query: "",
    width: SIDEBAR_DEFAULT_WIDTH,
  })
  const config = () => props.control.config()
  const editable = () => props.control.editable()
  const tools = props.control.tools
  const catalog = createMemo(() => minimalCatalog(tools.list(), props.control.skills()))
  const visible = createMemo(() => filterMinimalCatalog(catalog(), store.query))
  const searching = () => store.query.trim() !== ""
  const custom = () => isMinimalConfigActive(config())
  const hasSelectable = () =>
    catalog().official.length > 0 ||
    catalog().plugin.length > 0 ||
    catalog().mcp.length > 0 ||
    catalog().skills.length > 0

  const label = () =>
    custom() ? language.t("composer.minimal.triggerCustom") : language.t("composer.minimal.trigger")

  const close = () => setStore({ open: false, query: "" })

  const apply = (next: MinimalConfig) => {
    if (!editable()) return
    props.control.onChange(next)
  }

  const requestChange = (
    next: MinimalConfig,
    mode: { readonly kind: "single"; readonly name: string } | { readonly kind: "all" },
  ) => {
    if (!editable()) return
    const risky = minimalRiskyAdditions(config(), next, catalog())
    if (risky.length === 0) {
      apply(next)
      return
    }

    const description =
      mode.kind === "all"
        ? language.t("composer.minimal.riskAll")
        : language.t("composer.minimal.riskSingle", { name: mode.name })

    void dialog.show(() => (
      <MinimalRiskDialog description={description} onConfirm={() => apply(next)} />
    ))
  }

  const changeTool = (item: MinimalToolCatalogItem, checked: boolean) => {
    requestChange(setMinimalTool(config(), item.action, checked), { kind: "single", name: item.name })
  }

  const changeServer = (server: MinimalMcpServerItem, checked: boolean) => {
    requestChange(setMinimalMcpServer(config(), server, checked), {
      kind: "single",
      name: server.title || server.server,
    })
  }

  const allowAll = () => {
    requestChange(selectMinimalAll(config(), catalog()), { kind: "all" })
  }

  const showSkillSource = (skill: ComposerMinimalSkill) => {
    void dialog.show(() => <SkillSourceDialog skill={skill} />)
  }

  createEffect(() => {
    if (!store.open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || dialog.active) return
      close()
      event.preventDefault()
      event.stopPropagation()
    }

    window.addEventListener("keydown", onKeyDown, true)
    onCleanup(() => window.removeEventListener("keydown", onKeyDown, true))
  })

  return (
    <>
      <Button
        type="button"
        variant="ghost-muted"
        size="normal"
        data-action="composer-minimal-config"
        aria-label={language.t("composer.minimal.triggerTitle")}
        aria-expanded={store.open}
        aria-controls={store.open ? sidebarID : undefined}
        class="max-w-[220px] justify-start ![font-weight:440]"
        onClick={() => {
          if (store.open) close()
          else setStore("open", true)
        }}
      >
        <Icon name="sliders" size="small" class="shrink-0 text-v2-icon-icon-muted" />
        <span dir="auto" class="min-w-0 truncate">
          {label()}
        </span>
        <span class="-ms-0.5 -me-1 flex shrink-0">
          <Icon name="chevron-down" />
        </span>
      </Button>

      <Show when={store.open}>
        <Portal>
          <aside
            id={sidebarID}
            data-component="composer-minimal-sidebar"
            data-floating-overlay
            aria-label={language.t("composer.minimal.title")}
            class="fixed inset-y-0 end-0 z-40 flex max-w-[calc(100vw-24px)] flex-col border-s border-v2-border-border-base bg-v2-background-bg-base shadow-[var(--v2-elevation-overlay)]"
            style={{ width: `${store.width}px` }}
          >
            <ResizeHandle
              direction="horizontal"
              edge="start"
              size={store.width}
              min={SIDEBAR_MIN_WIDTH}
              max={SIDEBAR_MAX_WIDTH}
              onResize={(width) => setStore("width", width)}
            />

            <header class="flex shrink-0 items-start justify-between gap-3 border-b border-v2-border-border-base px-4 py-3">
              <div class="flex min-w-0 flex-col gap-1">
                <h2 class="m-0 text-[13px] leading-[var(--line-height-compact)] font-[530] tracking-[-0.04px] text-v2-text-text-base">
                  {language.t("composer.minimal.title")}
                </h2>
                <p class="m-0 text-[12px] leading-4 text-v2-text-text-muted">
                  {language.t("composer.minimal.description")}
                </p>
              </div>
              <IconButton
                size="small"
                variant="ghost-muted"
                data-action="composer-minimal-close"
                icon={<Icon name="close" />}
                aria-label={language.t("common.close")}
                onClick={close}
              />
            </header>

            <Show when={!editable()}>
              <div class="mx-4 mt-3 shrink-0 rounded-[8px] bg-v2-background-bg-layer-01 px-3 py-2 text-[12px] leading-4 text-v2-text-text-muted">
                {language.t("composer.minimal.locked")}
              </div>
            </Show>

            <div class="shrink-0 px-4 pt-3 pb-3">
              <TextInput
                appearance="base"
                surface="layer-1"
                value={store.query}
                onInput={(event) => setStore("query", event.currentTarget.value)}
                placeholder={language.t("composer.minimal.searchPlaceholder")}
                aria-label={language.t("composer.minimal.searchLabel")}
                leadingIcon={<Icon name="magnifying-glass" size="small" />}
                showClearButton={store.query.length > 0}
                clearLabel={language.t("common.clear")}
                onClearClick={() => setStore("query", "")}
              />
            </div>

            <div
              data-scrollable
              class="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 pb-4"
            >
              <Show when={tools.loading() && tools.list().length === 0}>
                <div class="flex items-center gap-2 text-[12px] leading-4 text-v2-text-text-muted">
                  <Loader />
                  <span>{language.t("composer.minimal.toolsLoading")}</span>
                </div>
              </Show>

              <Show when={tools.failed()}>
                <div class="flex items-center gap-2 text-[12px] leading-4 text-v2-text-text-muted">
                  <span>{language.t("composer.minimal.toolsFailed")}</span>
                  <button
                    type="button"
                    class="cursor-pointer bg-transparent p-0 text-[12px] text-v2-text-text-base underline"
                    onClick={() => tools.reload()}
                  >
                    {language.t("common.retry")}
                  </button>
                </div>
              </Show>

              <Show when={visible().official.length > 0}>
                <MinimalToolSection
                  title={language.t("composer.minimal.officialTools")}
                  items={visible().official}
                  control={props.control}
                  editable={editable}
                  onChange={changeTool}
                />
              </Show>

              <Show when={visible().plugin.length > 0}>
                <MinimalToolSection
                  title={language.t("composer.minimal.pluginTools")}
                  items={visible().plugin}
                  control={props.control}
                  editable={editable}
                  onChange={changeTool}
                />
              </Show>

              <Show when={visible().mcp.length > 0}>
                <section class="flex flex-col gap-2">
                  <div class="text-[11px] leading-4 font-medium text-v2-text-text-faint">
                    {language.t("composer.minimal.mcpServers")}
                  </div>
                  <div class="flex flex-col gap-1.5">
                    <For each={visible().mcp}>
                      {(server) => (
                        <Checkbox
                          appearance="compact"
                          class="w-full"
                          checked={minimalServerChecked(config(), server)}
                          disabled={!editable()}
                          description={language.plural("composer.minimal.toolCount", server.toolNames.length, {
                            count: server.toolNames.length,
                          })}
                          onChange={(checked: boolean) => changeServer(server, checked)}
                        >
                          <span class="flex min-w-0 items-center gap-1.5">
                            <span class="min-w-0 truncate" dir="auto">
                              {server.title}
                            </span>
                            <Show when={server.title !== server.server}>
                              <span class="shrink-0 font-mono text-[11px] text-v2-text-text-muted">
                                {server.server}
                              </span>
                            </Show>
                            <Show when={server.risky}>
                              <RiskBadge />
                            </Show>
                          </span>
                        </Checkbox>
                      )}
                    </For>
                  </div>
                </section>
              </Show>

              <Show when={!searching() || visible().skills.length > 0}>
                <section class="flex flex-col gap-2">
                  <div class="text-[11px] leading-4 font-medium text-v2-text-text-faint">
                    {language.t("composer.minimal.skills")}
                  </div>
                  <Show
                    when={catalog().skills.length > 0}
                    fallback={
                      <Show when={!searching()}>
                        <div class="text-[12px] leading-4 text-v2-text-text-muted">
                          {language.t("composer.minimal.noSkills")}
                        </div>
                      </Show>
                    }
                  >
                    <div class="flex flex-col gap-1.5">
                      <Show when={!searching()}>
                        <Checkbox
                          appearance="compact"
                          class="w-full"
                          checked={config().skills === "all"}
                          disabled={!editable()}
                          onChange={(checked: boolean) =>
                            apply(setMinimalAllSkills(config(), checked))
                          }
                        >
                          {language.t("composer.minimal.allSkills")}
                        </Checkbox>
                      </Show>
                      <For each={visible().skills}>
                        {(skill) => (
                          <SkillRow
                            skill={skill}
                            checked={minimalSkillChecked(config(), skill)}
                            disabled={!editable()}
                            onChange={(checked) =>
                              apply(setMinimalSkill(config(), skill, catalog().skills, checked))
                            }
                            onOpenSource={() => showSkillSource(skill)}
                          />
                        )}
                      </For>
                    </div>
                  </Show>
                </section>
              </Show>

              <Show when={searching() && visible().official.length === 0 && visible().plugin.length === 0 && visible().mcp.length === 0 && visible().skills.length === 0}>
                <div class="py-6 text-center text-[12px] leading-4 text-v2-text-text-muted">
                  {language.t("composer.minimal.noResults")}
                </div>
              </Show>

              <Show
                when={
                  !searching() &&
                  !(tools.loading() && tools.list().length === 0) &&
                  !tools.failed() &&
                  visible().official.length === 0 &&
                  visible().plugin.length === 0 &&
                  visible().mcp.length === 0
                }
              >
                <div class="text-[12px] leading-4 text-v2-text-text-muted">
                  {language.t("composer.minimal.noExtraTools")}
                </div>
              </Show>
            </div>

            <footer class="flex shrink-0 items-center justify-between gap-3 border-t border-v2-border-border-base px-4 py-3">
              <div class="flex min-w-0 flex-col">
                <span class="text-[11px] leading-4 text-v2-text-text-faint">
                  {language.t("composer.minimal.baseline")}
                </span>
                <span class="font-mono text-[12px] leading-4 text-v2-text-text-muted">{"shell · read"}</span>
              </div>
              <div class="flex shrink-0 items-center gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="small"
                  data-action="minimal-reset"
                  disabled={!editable() || !custom()}
                  onClick={() => apply(resetMinimalConfig())}
                >
                  {language.t("composer.minimal.reset")}
                </Button>
                <Button
                  type="button"
                  variant="neutral"
                  size="small"
                  data-action="minimal-allow-all"
                  disabled={!editable() || !hasSelectable()}
                  onClick={allowAll}
                >
                  {language.t("composer.minimal.allowAll")}
                </Button>
              </div>
            </footer>
          </aside>
        </Portal>
      </Show>
    </>
  )
}

function SkillRow(props: {
  skill: ComposerMinimalSkill
  checked: boolean
  disabled: boolean
  onChange: (checked: boolean) => void
  onOpenSource: () => void
}) {
  const language = useLanguage()

  return (
    <div class="flex min-w-0 items-center gap-2">
      <Checkbox
        appearance="compact"
        class="shrink-0"
        checked={props.checked}
        disabled={props.disabled}
        onChange={props.onChange}
      >
        <span class="whitespace-nowrap" dir="auto">
          {props.skill.name || props.skill.id}
        </span>
      </Checkbox>
      <SkillDescription text={props.skill.description ?? ""} />
      <button
        type="button"
        data-action="minimal-skill-source"
        class="flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-[4px] bg-transparent p-0 text-v2-icon-icon-muted hover:bg-v2-overlay-simple-overlay-hover hover:text-v2-text-text-base focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-v2-border-border-focus"
        aria-label={language.t("composer.minimal.skillSource")}
        title={language.t("composer.minimal.skillSource")}
        onClick={props.onOpenSource}
      >
        <Icon name="link" size="small" />
      </button>
    </div>
  )
}

function SkillDescription(props: { text: string }) {
  const [state, setState] = createStore({ overflow: false })
  let viewport: HTMLDivElement | undefined
  let textElement: HTMLSpanElement | undefined

  const measure = () => {
    if (!viewport || !textElement) return
    setState("overflow", textElement.getBoundingClientRect().width > viewport.clientWidth)
  }

  onMount(() => {
    measure()
    if (typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(measure)
    if (viewport) observer.observe(viewport)
    if (textElement) observer.observe(textElement)
    onCleanup(() => observer.disconnect())
  })

  return (
    <div
      ref={viewport}
      data-slot="minimal-skill-marquee"
      data-overflow={state.overflow ? "true" : undefined}
      class="min-w-0 flex-1 overflow-hidden text-[11px] leading-[var(--line-height-compact)] text-v2-text-text-muted"
      title={props.text || undefined}
      style={{ "--minimal-marquee-duration": `${marqueeDuration(props.text)}s` }}
    >
      <div data-slot="minimal-skill-marquee-track" class="inline-flex w-max">
        <span
          ref={textElement}
          data-slot="minimal-skill-marquee-text"
          class="whitespace-nowrap"
          dir="auto"
        >
          {props.text}
        </span>
        <Show when={state.overflow}>
          <span
            data-slot="minimal-skill-marquee-text"
            class="whitespace-nowrap"
            dir="auto"
            aria-hidden="true"
          >
            {props.text}
          </span>
        </Show>
      </div>
    </div>
  )
}

function marqueeDuration(text: string): number {
  return Math.min(56, Math.max(22, 14 + text.length * 0.3))
}

function SkillSourceDialog(props: { skill: ComposerMinimalSkill }) {
  const dialog = useDialog()
  const language = useLanguage()

  return (
    <Dialog size="large" fit>
      <DialogHeader>
        <DialogTitleGroup title={props.skill.name || props.skill.id} description={props.skill.path} />
      </DialogHeader>
      <DialogBody class="min-h-0 flex-1 overflow-hidden px-4 pb-4">
        <div
          data-scrollable
          class="max-h-[min(60vh,420px)] w-full overflow-y-auto rounded-[8px] bg-v2-background-bg-layer-01 p-3"
        >
          <pre
            class="m-0 whitespace-pre-wrap break-words font-mono text-[12px] leading-5 text-v2-text-text-base"
            dir="auto"
          >
            {props.skill.content ?? ""}
          </pre>
        </div>
      </DialogBody>
      <DialogFooter>
        <Button variant="neutral" onClick={() => dialog.close()}>
          {language.t("common.close")}
        </Button>
      </DialogFooter>
    </Dialog>
  )
}

function MinimalToolSection(props: {
  title: string
  items: readonly MinimalToolCatalogItem[]
  control: ComposerMinimalControl
  editable: () => boolean
  onChange: (item: MinimalToolCatalogItem, checked: boolean) => void
}) {
  return (
    <section class="flex flex-col gap-2">
      <div class="text-[11px] leading-4 font-medium text-v2-text-text-faint">{props.title}</div>
      <div class="flex flex-col gap-1.5">
        <For each={props.items}>
          {(item) => (
            <Checkbox
              appearance="compact"
              class="w-full"
              checked={minimalToolChecked(props.control.config(), item)}
              disabled={!props.editable()}
              onChange={(checked: boolean) => props.onChange(item, checked)}
            >
              <span class="flex min-w-0 items-center gap-1.5">
                <span class="min-w-0 truncate" dir="auto">
                  {item.name}
                </span>
                <Show when={item.risky}>
                  <RiskBadge />
                </Show>
              </span>
            </Checkbox>
          )}
        </For>
      </div>
    </section>
  )
}

function RiskBadge() {
  const language = useLanguage()

  return (
    <span class="inline-flex shrink-0 items-center gap-0.5 text-[11px] leading-[var(--line-height-compact)] text-v2-state-fg-warning">
      <Icon name="warning" size="small" />
      <span>{language.t("composer.minimal.risk")}</span>
    </span>
  )
}

function MinimalRiskDialog(props: { description: string; onConfirm: () => void }) {
  const dialog = useDialog()
  const language = useLanguage()

  return (
    <Dialog fit>
      <DialogHeader hideClose>
        <DialogTitleGroup
          title={language.t("composer.minimal.riskTitle")}
          description={props.description}
        />
      </DialogHeader>
      <DialogFooter>
        <Button variant="ghost" autofocus onClick={() => dialog.close()}>
          {language.t("common.cancel")}
        </Button>
        <Button
          variant="contrast"
          onClick={() => {
            props.onConfirm()
            dialog.close()
          }}
        >
          {language.t("composer.minimal.riskConfirm")}
        </Button>
      </DialogFooter>
    </Dialog>
  )
}
