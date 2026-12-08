import { createEffect, createMemo, For, on, type Accessor, type JSX } from "solid-js"
import { createEventListener } from "@solid-primitives/event-listener"
import { Tabs } from "@opt-harness/ui/tabs"
import type { MountedSession, PanelSidebar, SessionScreen } from "@opencode/plugin/gui"
import { BuiltinPanel } from "@opencode/plugin/gui/builtin"
import { same } from "@/runtime/persistence/equality"
import { useLanguage } from "@/runtime/i18n/language"
import { usePluginHost } from "./host"
import { panelKey } from "./panel-keys"
import { PanelTrigger } from "./panel-trigger"
import { panelInput, RegionContent, type RegionEntry } from "./panels"

/** The strip's first tab, which shows the conversation. Panel keys are `${plugin}:${id}`, so this never collides. */
export const MAIN_CONVERSATION = "conversation"

/**
 * The session's top-level pages: the conversation, then a tab of every panel with `region: "main"`. The selection is
 * the shell tab's stored page key, so each shell tab remembers its page across sessions and reloads.
 */
export function createMainTabs(input: {
  view: Accessor<MountedSession>
  screen: SessionScreen
  /** The selected page's tab key, or undefined while the conversation shows. Reactive. */
  selected: Accessor<string | undefined>
  select(key: string | undefined): void
}) {
  const host = usePluginHost()
  const providers = createMemo(() => host.items(BuiltinPanel).filter((item) => item.value.region === "main"))

  // One entry per listed tab, held stable while its tab object and provider are, so a refresh or a session switch
  // never remounts a trigger or a page.
  const entries = createMemo<RegionEntry[]>(
    (previous) => {
      const prior = new Map(previous.map((entry) => [entry.key, entry]))

      return providers().flatMap((item) =>
        item.value.list(panelInput(input.view, input.screen, { open: [] })).map((tab): RegionEntry => {
          const key = panelKey(item.plugin, tab.id)
          const existing = prior.get(key)

          if (existing && existing.tab === tab && existing.provider === item.value) return existing

          return { key, plugin: item.plugin, tab, provider: item.value }
        }),
      )
    },
    [],
    { equals: same },
  )

  const byKey = createMemo(() => new Map(entries().map((entry) => [entry.key, entry])))

  // A stored key no provider lists reads as the conversation, so a disabled page falls back instead of blanking.
  const selected = createMemo(() => {
    const key = input.selected()

    return key !== undefined && byKey().has(key) ? key : undefined
  })

  // The effect's own value marks its first run: the selection the pages mount with, stored or not, as the side
  // region's focus does.
  createEffect(
    on(selected, (key, _, restored: boolean = true) => {
      const entry = key ? byKey().get(key) : undefined

      if (entry) entry.provider.focus?.(panelInput(input.view, input.screen, { tab: entry.tab, restored }))

      return false
    }),
  )

  return {
    /** The panels the top-level strip lists. */
    providers,
    entries,
    selected,
    /** The selected entry, or undefined while the conversation shows. */
    entry: createMemo(() => {
      const key = selected()

      return key ? byKey().get(key) : undefined
    }),
    select: (key: string | undefined) => input.select(key),
  }
}

export type MainTabs = ReturnType<typeof createMainTabs>

/** The strip of the session's top-level pages: the conversation, then each main panel's tab. */
export function MainTabsStrip(props: {
  tabs: MainTabs
  view: MountedSession
  screen: SessionScreen
}): JSX.Element {
  const language = useLanguage()

  // Kobalte selects the first tab while triggers register, including while the click is still dispatching. Only
  // input on a trigger selects one, as the side region's strip does.
  let selectionEvent: Event | undefined

  return (
    <Tabs
      class="!h-auto shrink-0"
      value={props.tabs.selected() ?? MAIN_CONVERSATION}
      onChange={(value) => {
        if (
          !selectionEvent ||
          selectionEvent.eventPhase === Event.NONE ||
          !(selectionEvent.target instanceof Element) ||
          !selectionEvent.target.closest('[role="tab"]')
        )
          return

        if (value === MAIN_CONVERSATION) return props.tabs.select(undefined)

        props.tabs.select(value)

        const entry = props.tabs.entries().find((item) => item.key === value)

        if (entry) entry.provider.enter?.(panelInput(() => props.view, props.screen, { tab: entry.tab }))
      }}
    >
      <Tabs.List
        data-slot="session-main-tabs-list"
        aria-label={language.t("session.main.pages")}
        ref={(el: HTMLDivElement) => {
          createEventListener(el, ["pointerdown", "click", "keydown"], (event) => (selectionEvent = event), {
            capture: true,
          })
        }}
      >
        <Tabs.Trigger value={MAIN_CONVERSATION}>{language.t("session.tab.conversation")}</Tabs.Trigger>
        <For each={props.tabs.entries()}>
          {(entry) => (
            <PanelTrigger
              value={entry.key}
              plugin={entry.plugin}
              tab={entry.tab}
              session={props.view}
              active={props.tabs.selected() === entry.key}
              preview={false}
              onClose={() => {}}
              onPromote={() => {}}
            />
          )}
        </For>
      </Tabs.List>
    </Tabs>
  )
}

/**
 * The selected main page across the session area. The last selected page stays mounted while the conversation or
 * another page shows, so its state, like the trajectory's scroll, survives the switch.
 */
export function MainTabsContent(props: {
  tabs: MainTabs
  view: MountedSession
  screen: SessionScreen
  sidebar: PanelSidebar
  /** The page area is on screen: the session routes and a main page is selected. */
  visible: Accessor<boolean>
}): JSX.Element {
  // RegionContent groups and keeps the last entry mounted from this one pane of pages.
  const pane = {
    entries: () => props.tabs.entries(),
    selected: () => props.tabs.entry(),
    openFor: () => [] as string[],
  }

  return (
    <section
      data-slot="session-main-panel-content"
      class="relative h-full min-h-0 flex flex-col overflow-hidden rounded-[10px] bg-v2-background-bg-base shadow-[var(--v2-elevation-raised)]"
    >
      <MainTabsStrip tabs={props.tabs} view={props.view} screen={props.screen} />
      <div class="relative isolate flex min-h-0 flex-1 flex-col overflow-hidden">
        <RegionContent
          pane={pane}
          view={props.view}
          screen={props.screen}
          frame={{
            shown: props.visible,
            present: props.visible,
            placement: () => "main",
            reserve: () => false,
            animate: () => true,
            sidebar: props.sidebar,
          }}
        />
      </div>
    </section>
  )
}
