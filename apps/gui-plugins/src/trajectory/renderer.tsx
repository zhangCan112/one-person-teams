import { lazy, onCleanup, Suspense } from "solid-js"
import { MenuItem, usePanel, type Plugin } from "@opencode/plugin/gui"
import { BuiltinPanel, onIdle, type BuiltinPanelTab } from "@opencode/plugin/gui/builtin"
import type definition from "./index"

const KEY = "trajectory:main"
const ICON = "sessions-stack"

const setup: Plugin.Setup<typeof definition> = (ctx) => {
  const TrajectoryTab = lazy(() => import("./tab"))
  // Compile the tab while the app idles, so the first open renders at once.
  onCleanup(onIdle(() => void TrajectoryTab.preload()))

  const open = () => {
    const session = ctx.sessions.current()
    if (session) ctx.layout.open(KEY, session, { background: true })
  }

  // One tab object for every session, so neither strip updates nor a session switch remounts its trigger.
  const tab: BuiltinPanelTab = {
    id: "main",
    get title() {
      return ctx.t("tab.title")
    },
    draggable: false,
    closable: "compact",
  }

  ctx.add(MenuItem, (): MenuItem => {
    const session = ctx.sessions.current()
    return {
      menu: "session.panel",
      id: "open",
      title: ctx.t("tab.title"),
      opened: session ? ctx.layout.state(KEY, session) !== "closed" : false,
      icon: ICON,
      order: 20,
      run: open,
    }
  })

  ctx.add(
    BuiltinPanel,
    (): BuiltinPanel => ({
      id: "main",
      region: "side",
      // The table and the inspector sit side by side.
      width: 760,
      mobile: { title: ctx.t("panel.mobile.title"), order: 50, kind: "menu", icon: ICON },
      list: (input) => (input.open.includes("main") ? [tab] : []),
      closed: () => ({ icon: ICON }),
      render: (props) => {
        usePanel()
        return (
          <div class="relative flex min-h-0 flex-1 flex-col overflow-hidden">
            <Suspense fallback={<div class="flex-1" />}>
              <TrajectoryTab session={props.session} />
            </Suspense>
          </div>
        )
      },
    }),
  )
}

export default setup
