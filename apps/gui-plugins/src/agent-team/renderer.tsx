import { lazy, onCleanup, Suspense } from "solid-js"
import { Style, usePanel, type Plugin } from "@opencode/plugin/gui"
import { BuiltinPanel, onIdle, type BuiltinPanelTab } from "@opencode/plugin/gui/builtin"
import type definition from "./index"
import styles from "./styles.css?inline"

const ICON = "branch-out"

const setup: Plugin.Setup<typeof definition> = (ctx) => {
  const AgentTeamTab = lazy(() => import("./tab"))
  // Compile the tab while the app idles, so the first open renders at once.
  onCleanup(onIdle(() => void AgentTeamTab.preload()))

  ctx.add(Style, styles)

  // One tab object for every session, so neither strip updates nor a session switch remounts its trigger.
  const tab: BuiltinPanelTab = {
    id: "main",
    get title() {
      return ctx.t("tab.title")
    },
    draggable: false,
    closable: false,
  }

  ctx.add(
    BuiltinPanel,
    (): BuiltinPanel => ({
      id: "main",
      // A page beside the conversation and trajectory in the session's top-level strip.
      region: "main",
      mobile: { title: ctx.t("panel.mobile.title"), order: 60, kind: "menu", icon: ICON },
      list: () => [tab],
      render: (props) => {
        usePanel()
        return (
          <div class="relative flex min-h-0 flex-1 flex-col overflow-hidden">
            <Suspense fallback={<div class="flex-1" />}>
              <AgentTeamTab session={props.session} />
            </Suspense>
          </div>
        )
      },
    }),
  )
}

export default setup
