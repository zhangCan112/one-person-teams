import { createSignal, lazy, onCleanup, Suspense } from "solid-js"
import { SettingsPage, Style, type Plugin } from "@opencode/plugin/gui"
import { BuiltinPanel, BuiltinPromptGate, BuiltinSlot, onIdle, type BuiltinPanelTab } from "@opencode/plugin/gui/builtin"
import { ShadowCloneRpc } from "@opt-harness/plugin-shadow-clone/rpc"
import { decodeChanged, decodeModeAnswer, type ShadowCloneSnapshot } from "./codec"
import { ShadowCloneControl } from "./control"
import { nextDraftOf } from "./draft"
import type definition from "./index"
import type { PolicyDialogInput } from "./policy-dialog"
import styles from "./styles.css?inline"
import workbenchStyles from "./workbench.css?inline"

type VisibilityEntry = {
  readonly state: "unknown" | "on" | "off"
  readonly sessionID: string
  readonly rootSessionID?: string
  readonly snapshot?: ShadowCloneSnapshot
}

const setup: Plugin.Setup<typeof definition> = (ctx) => {
  const PolicyDeltaDialog = lazy(() => import("./policy-dialog"))
  const ShadowCloneWorkbench = lazy(() => import("./workbench"))
  const ShadowCloneExperimentalRow = lazy(() => import("./settings"))
  onCleanup(onIdle(() => void PolicyDeltaDialog.preload()))
  onCleanup(onIdle(() => void ShadowCloneWorkbench.preload()))
  onCleanup(onIdle(() => void ShadowCloneExperimentalRow.preload()))

  ctx.add(Style, styles)
  ctx.add(Style, workbenchStyles)

  const openPolicy = (input: PolicyDialogInput) => {
    ctx.dialogs.open((dialog) => (
      <Suspense fallback={<div class="tm-dialog-fallback" />}>
        <PolicyDeltaDialog {...input} dialog={dialog} />
      </Suspense>
    ))
  }

  ctx.add(BuiltinSlot, {
    at: "composer.controls",
    render: (input) => (
      <ShadowCloneControl
        session={input.session}
        server={input.server}
        directory={input.directory}
        draftID={input.draftID}
        onOpenPolicy={openPolicy}
      />
    ),
  })

  ctx.add(SettingsPage, {
    id: "shadow-clone-experimental",
    page: "experimental",
    section: "experimental",
    get title() {
      return ctx.t("settings.experimental.title")
    },
    get entries() {
      return [
        {
          id: "settings-shadow-clone",
          title: ctx.t("settings.experimental.title"),
          description: ctx.t("settings.experimental.description"),
          keywords: "shadow clone subagent fork experimental",
        },
      ]
    },
    render: () => (
      <Suspense>
        <ShadowCloneExperimentalRow />
      </Suspense>
    ),
  })

  // The Agent team page only exists while the routed session belongs to a Shadow clone mode session. Visibility is
  // fetched per session and kept fresh by RPC `changed` events, so toggling Shadow clone mode before the session starts
  // adds or removes the page without a reload.
  const [visibilityVersion, setVisibilityVersion] = createSignal(0)
  const visibility = new Map<string, VisibilityEntry>()
  const refreshing = new Map<string, AbortController>()
  const subscriptions = new Map<string, { readonly client: object; readonly off: () => void }>()
  const retryTimers = new Map<string, ReturnType<typeof setTimeout>>()
  let disposed = false

  const bumpVisibility = () => setVisibilityVersion((value) => value + 1)

  const sessionKey = (session: {
    readonly server: { readonly id: string }
    readonly id: string
    readonly directory: string
  }) => `${session.server.id}\n${session.id}\n${session.directory}`

  const ensureSubscription = (serverID: string) => {
    const client = ctx.servers.get(serverID)?.client
    if (!client) return
    const existing = subscriptions.get(serverID)
    if (existing?.client === client) return
    existing?.off()
    const off = client.rpc(ShadowCloneRpc).events.on("changed", (event) => {
      const changed = decodeChanged(event.data)
      if (!changed?.snapshot) return
      const snapshot = changed.snapshot
      let touched = false
      for (const [key, entry] of visibility) {
        const matches =
          snapshot.sessionID === entry.sessionID ||
          snapshot.rootSessionID === entry.sessionID ||
          (entry.rootSessionID !== undefined &&
            (snapshot.rootSessionID === entry.rootSessionID || changed.sessionID === entry.rootSessionID))
        if (!matches) continue
        visibility.set(key, {
          state: snapshot.mode.enabled ? "on" : "off",
          sessionID: entry.sessionID,
          rootSessionID: snapshot.rootSessionID,
          snapshot,
        })
        touched = true
      }
      if (touched) bumpVisibility()
    })
    subscriptions.set(serverID, { client, off })
  }

  const scheduleVisibilityRetry = (session: Parameters<typeof sessionKey>[0], key: string, attempt: number) => {
    if (attempt >= 3 || retryTimers.has(key) || disposed) return
    const timer = setTimeout(
      () => {
        retryTimers.delete(key)
        if (!disposed) refreshVisibility(session, attempt + 1)
      },
      1200 * (attempt + 1),
    )
    retryTimers.set(key, timer)
  }

  const refreshVisibility = (
    session: Parameters<typeof sessionKey>[0] & { readonly server: { readonly connected?: boolean } },
    attempt = 0,
  ) => {
    if (disposed) return
    const key = sessionKey(session)
    if (refreshing.has(key)) return
    const client = ctx.servers.get(session.server.id)?.client
    if (!client || session.server.connected === false) {
      scheduleVisibilityRetry(session, key, attempt)
      return
    }
    ensureSubscription(session.server.id)
    const controller = new AbortController()
    refreshing.set(key, controller)
    void (async () => {
      try {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)])
        const raw = await client
          .rpc(ShadowCloneRpc)
          .snapshot({ sessionID: session.id }, { location: { directory: session.directory }, signal })
        if (controller.signal.aborted || disposed) return
        const answer = decodeModeAnswer(raw)
        if (!answer?.ok) {
          visibility.set(key, { state: "off", sessionID: session.id })
          bumpVisibility()
          return
        }
        visibility.set(key, {
          state: answer.snapshot.mode.enabled ? "on" : "off",
          sessionID: session.id,
          rootSessionID: answer.snapshot.rootSessionID,
          snapshot: answer.snapshot,
        })
        bumpVisibility()
      } catch {
        if (!controller.signal.aborted && !disposed) scheduleVisibilityRetry(session, key, attempt)
      } finally {
        if (refreshing.get(key) === controller) refreshing.delete(key)
      }
    })()
  }

  const workbenchTab: BuiltinPanelTab = {
    id: "main",
    get title() {
      return ctx.t("workbench.tabTitle")
    },
    draggable: false,
    closable: false,
  }

  ctx.add(BuiltinPanel, (): BuiltinPanel => ({
    id: "main",
    region: "main",
    mobile: { title: ctx.t("workbench.mobileTitle"), order: 60, kind: "menu", icon: "branch-out" },
    list: (input) => {
      if (!ctx.stores.experimental.value.enabled) return []
      visibilityVersion()
      const session = input.session
      const key = sessionKey(session)
      const entry = visibility.get(key)
      if (!entry) {
        visibility.set(key, { state: "unknown", sessionID: session.id })
        queueMicrotask(() => {
          if (!disposed) refreshVisibility(session)
        })
        return []
      }
      if (entry.state !== "on") {
        if (entry.state === "unknown") {
          queueMicrotask(() => {
            if (!disposed) refreshVisibility(session)
          })
        }
        return []
      }
      return [workbenchTab]
    },
    render: (props) => (
      <div class="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        <Suspense fallback={<div class="flex-1" />}>
          <ShadowCloneWorkbench session={props.session} />
        </Suspense>
      </div>
    ),
  }))

  // Applies a new-session draft's Shadow clone mode choice after the server has created the session and before its first
  // prompt leaves. The draft has no session id, so its choice is recorded in the plugin store and selected by the
  // server's next draft marker.
  ctx.add(BuiltinPromptGate, {
    async ready({ session, signal }) {
      const pending = nextDraftOf(ctx.stores.draft.value, session.server.id)
      if (!pending) return

      const clearNext = () => {
        ctx.stores.draft.update((draft) => {
          if (draft.next[session.server.id] === pending.draftKey) delete draft.next[session.server.id]
        })
      }

      if (!ctx.stores.experimental.value.enabled) {
        clearNext()
        return
      }

      const client = ctx.servers.get(session.server.id)?.client
      if (!client) return

      try {
        let directory = session.location?.directory
        if (!directory) {
          const info = await client.session.get({ sessionID: session.id }, { signal }).catch(() => undefined)
          directory = info?.location?.directory
        }
        if (!directory || signal.aborted) return

        // Only a fresh session without a saved choice is prepared; a session that already chose or locked keeps its
        // own state, and a stale draft marker is dropped instead of overriding it.
        const snapshotRaw = await client
          .rpc(ShadowCloneRpc)
          .snapshot({ sessionID: session.id }, { location: { directory }, signal })
        const snapshot = decodeModeAnswer(snapshotRaw)
        if (!snapshot?.ok || snapshot.snapshot.mode.locked || snapshot.snapshot.mode.chosenAt !== undefined) {
          clearNext()
          return
        }

        const raw = await client
          .rpc(ShadowCloneRpc)
          .setStartMode(
            { sessionID: session.id, enabled: pending.enabled },
            { location: { directory }, signal },
          )
        const answer = decodeModeAnswer(raw)
        if (answer?.ok || (answer && !answer.ok && answer.code === "SHADOW_CLONE_MODE_LOCKED")) clearNext()
      } catch {
        // The host never lets a gate block the prompt: an unavailable plugin leaves the session closed.
      }
    },
  })

  onCleanup(() => {
    disposed = true
    for (const controller of refreshing.values()) controller.abort()
    refreshing.clear()
    for (const timer of retryTimers.values()) clearTimeout(timer)
    retryTimers.clear()
    for (const subscription of subscriptions.values()) subscription.off()
    subscriptions.clear()
  })
}

export default setup
