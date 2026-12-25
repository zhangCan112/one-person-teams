import { lazy, onCleanup, Suspense } from "solid-js"
import { Style, usePanel, type Plugin } from "@opencode/plugin/gui"
import { BuiltinPanel, onIdle, type BuiltinPanelTab } from "@opencode/plugin/gui/builtin"
import type definition from "./index"
import type { ScrollPositions } from "./tab"
import ledgerStyles from "./ledger.css?inline"
import reviewStyles from "./review.css?inline"

const ICON = "sessions-stack"

const setup: Plugin.Setup<typeof definition> = (ctx) => {
  const TrajectoryTab = lazy(() => import("./tab"))
  // Compile the tab while the app idles, so the first open renders at once.
  onCleanup(onIdle(() => void TrajectoryTab.preload()))

  ctx.add(Style, ledgerStyles)
  ctx.add(Style, reviewStyles)

  // 页签切走时整块会卸掉。记下每个会话离开时的位置和折叠状态，切回来接着看，而不是跳回最新。
  const scrollPositions: ScrollPositions = new Map()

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
      // A page beside the conversation: the session's top-level strip lists it always, and while it is selected it
      // covers the whole session area. It is never stored as an open side tab.
      region: "main",
      mobile: { title: ctx.t("panel.mobile.title"), order: 50, kind: "menu", icon: ICON },
      list: () => [tab],
      render: (props) => {
        usePanel()
        return (
          <div class="relative flex min-h-0 flex-1 flex-col overflow-hidden">
            <Suspense fallback={<div class="flex-1" />}>
              <TrajectoryTab session={props.session} scrollPositions={scrollPositions} inspector={ctx.stores.inspector} />
            </Suspense>
          </div>
        )
      },
    }),
  )
}

export default setup
