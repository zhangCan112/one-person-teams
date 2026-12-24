import { createSignal, onCleanup, Show, untrack } from "solid-js"
import { createKeyed, usePlugin, type SessionRef } from "@opencode/plugin/gui"
import { ShadowCloneRpc } from "@opt-harness/plugin-shadow-clone/rpc"
import { Tooltip } from "@opt-harness/ui/tooltip"
import { decodeChanged, decodeModeAnswer } from "./codec"
import { draftChoiceKey, draftChoiceOf } from "./draft"
import type definition from "./index"
import {
  createShadowCloneState,
  selectEditable,
  selectSnapshot,
  selectToggleBlocked,
  SHADOW_CLONE_ACTION_TIMEOUT_MS,
  SHADOW_CLONE_SNAPSHOT_TIMEOUT_MS,
  transitionShadowClone,
  type ShadowCloneModeEffect,
  type ShadowCloneModeEvent,
  type ShadowCloneModeState,
  type ShadowCloneToggleFailure,
} from "./machine"
import type { PolicyDialogInput } from "./policy-dialog"

export type ShadowCloneControlProps = {
  /** The routed session for an existing session's composer; undefined on a new-session draft. */
  readonly session: SessionRef | undefined
  /** The server the composer sends to, as its `ServerRef.id`. */
  readonly server: string
  /** The workspace directory the session runs in, or the draft's directory. */
  readonly directory: string
  /** The draft's id while no session exists; undefined in an existing session. */
  readonly draftID: string | undefined
  /** Opens the prompt-change dialog. */
  readonly onOpenPolicy: (input: PolicyDialogInput) => void
}

export function ShadowCloneControl(props: ShadowCloneControlProps) {
  const ctx = usePlugin<typeof definition>()

  return (
    <Show when={ctx.stores.experimental.value.enabled}>
      <Show
        when={props.session}
        keyed
        fallback={
          <DraftShadowCloneControl
            server={props.server}
            directory={props.directory}
            draftID={props.draftID}
            onOpenPolicy={props.onOpenPolicy}
          />
        }
      >
        {(session) => (
          <SessionShadowCloneControl
            session={session}
            server={props.server}
            directory={props.directory}
            onOpenPolicy={props.onOpenPolicy}
          />
        )}
      </Show>
    </Show>
  )
}

function DraftShadowCloneControl(props: {
  readonly server: string
  readonly directory: string
  readonly draftID: string | undefined
  readonly onOpenPolicy: (input: PolicyDialogInput) => void
}) {
  const ctx = usePlugin<typeof definition>()
  const key = () => (props.draftID ? draftChoiceKey(props.server, props.draftID) : undefined)
  const enabled = () => {
    const draftID = props.draftID
    return draftID ? draftChoiceOf(ctx.stores.draft.value, props.server, draftID) : false
  }

  // Marks this mounted draft as the next new-session choice for its server. A draft restored after navigating away
  // re-registers its saved choice; opening another draft replaces it.
  createKeyed(
    () => {
      const draftKey = key()
      return draftKey ? { draftKey, server: props.server, enabled: enabled() } : undefined
    },
    (current) => {
      ctx.stores.draft.update((draft) => {
        draft.next[current.server] = current.draftKey
        draft.drafts[current.draftKey] = current.enabled
      })
    },
    { equals: (a, b) => a.draftKey === b.draftKey && a.server === b.server },
  )

  const toggle = () => {
    const draftKey = key()
    if (!draftKey) return
    const next = !enabled()
    ctx.stores.draft.update((draft) => {
      draft.drafts[draftKey] = next
      draft.next[props.server] = draftKey
    })
    ctx.toast.show({
      variant: "success",
      title: ctx.t(next ? "toast.enabled.title" : "toast.disabled.title"),
      description: ctx.t(next ? "toast.enabled.description" : "toast.disabled.description"),
    })
  }

  const openPolicy = () =>
    props.onOpenPolicy({
      serverID: props.server,
      directory: props.directory,
      enabled: enabled(),
      locked: false,
    })

  return (
    <ShadowCloneChip
      enabled={enabled()}
      editable={props.draftID !== undefined}
      busy={false}
      blockReason={undefined}
      onToggle={toggle}
      onPolicy={openPolicy}
    />
  )
}

function SessionShadowCloneControl(props: {
  readonly session: SessionRef
  readonly server: string
  readonly directory: string
  readonly onOpenPolicy: (input: PolicyDialogInput) => void
}) {
  const ctx = usePlugin<typeof definition>()
  const [state, setState] = createSignal<ShadowCloneModeState>(createShadowCloneState())
  // Stops a subscription, fetch, retry timer or toggle by its id.
  const running = new Map<number, () => void>()

  const stop = (id: number) => {
    running.get(id)?.()
    running.delete(id)
  }

  const dispatch = (event: ShadowCloneModeEvent) => {
    const next = transitionShadowClone(untrack(state), event)
    if (next.state !== untrack(state)) setState(next.state)
    next.effects.forEach((effect) => void Promise.try(() => run(effect)).catch(console.error))
  }

  // Runs one RPC under `attempt` and settles it once: its result, its error, or its timeout.
  const guard = <A,>(
    attempt: number,
    timeout: number,
    request: (signal: AbortSignal) => Promise<A>,
    done: (value: A) => ShadowCloneModeEvent,
    failed: (reason: "timeout" | "transport", message?: string) => ShadowCloneModeEvent,
  ) => {
    const controller = new AbortController()
    const timer = setTimeout(() => {
      controller.abort()
      running.delete(attempt)
      dispatch(failed("timeout"))
    }, timeout)

    running.set(attempt, () => {
      controller.abort()
      clearTimeout(timer)
    })

    const settle = (event: ShadowCloneModeEvent) => {
      if (controller.signal.aborted) return
      clearTimeout(timer)
      running.delete(attempt)
      dispatch(event)
    }

    void Promise.try(() => request(controller.signal)).then(
      (value) => settle(done(value)),
      (cause: unknown) =>
        settle(failed("transport", cause instanceof Error ? cause.message : String(cause))),
    )
  }

  const failureText = (failure: ShadowCloneToggleFailure): string => {
    if (failure.kind === "timeout") return ctx.t("errors.timeout")
    if (failure.kind === "transport") return failure.detail?.trim() || ctx.t("errors.generic")
    if (failure.code === "SHADOW_CLONE_MODE_LOCKED") return ctx.t("errors.locked")
    if (failure.code === "SHADOW_CLONE_LEAD_REQUIRED") return ctx.t("errors.lead")
    if (failure.code === "SHADOW_CLONE_SESSION_NOT_FOUND") return ctx.t("errors.missingSession")
    return failure.detail?.trim() || ctx.t("errors.generic")
  }

  const run = (effect: ShadowCloneModeEffect) => {
    if (effect.type === "unsubscribe") return stop(effect.subscription)
    if (effect.type === "cancel") return stop(effect.attempt)

    if (effect.type === "toast-enabled") {
      const enabled = effect.enabled
      ctx.toast.show({
        variant: "success",
        title: ctx.t(enabled ? "toast.enabled.title" : "toast.disabled.title"),
        description: ctx.t(enabled ? "toast.enabled.description" : "toast.disabled.description"),
      })
      return
    }

    if (effect.type === "toast-error") {
      ctx.toast.show({
        variant: "error",
        title: ctx.t("toast.error.title"),
        description: failureText(effect.failure),
      })
      return
    }

    if (effect.type === "schedule-retry") {
      const timer = setTimeout(() => {
        running.delete(effect.attempt)
        dispatch({ type: "retry.due", attempt: effect.attempt })
      }, effect.delay)

      running.set(effect.attempt, () => clearTimeout(timer))
      return
    }

    const client = ctx.servers.get(effect.type === "subscribe" ? effect.serverID : effect.target.serverID)?.client

    if (effect.type === "subscribe") {
      if (!client) return
      const subscription = effect.subscription
      running.set(
        subscription,
        client.rpc(ShadowCloneRpc).events.on("changed", (event) => {
          const changed = decodeChanged(event.data)
          if (!changed) return
          dispatch({
            type: "changed",
            subscription,
            sessionID: changed.sessionID,
            snapshot: changed.snapshot,
          })
        }),
      )
      return
    }

    if (effect.type === "fetch") {
      const attempt = effect.attempt
      const target = effect.target

      guard(
        attempt,
        SHADOW_CLONE_SNAPSHOT_TIMEOUT_MS,
        (signal) => {
          if (!client) throw new Error("server unavailable")
          return client
            .rpc(ShadowCloneRpc)
            .snapshot({ sessionID: target.sessionID }, { location: { directory: target.directory }, signal })
        },
        (raw): ShadowCloneModeEvent => {
          const answer = decodeModeAnswer(raw)
          return answer?.ok
            ? { type: "snapshot.loaded", attempt, snapshot: answer.snapshot }
            : { type: "snapshot.failed", attempt }
        },
        () => ({ type: "snapshot.failed", attempt }),
      )
      return
    }

    if (effect.type === "toggle") {
      const attempt = effect.attempt
      const target = effect.target
      const enabled = effect.enabled

      guard(
        attempt,
        SHADOW_CLONE_ACTION_TIMEOUT_MS,
        (signal) => {
          if (!client) throw new Error("server unavailable")
          return client
            .rpc(ShadowCloneRpc)
            .setStartMode(
              { sessionID: target.sessionID, enabled },
              { location: { directory: target.directory }, signal },
            )
        },
        (raw): ShadowCloneModeEvent => {
          const answer = decodeModeAnswer(raw)
          if (!answer) return { type: "toggle.failed", attempt, failure: { kind: "transport" } }
          if (answer.ok) return { type: "toggle.succeeded", attempt, snapshot: answer.snapshot }
          return {
            type: "toggle.failed",
            attempt,
            failure: {
              kind: "rejected",
              code: answer.code,
              ...(answer.detail ? { detail: answer.detail } : {}),
            },
          }
        },
        (reason, message): ShadowCloneModeEvent => ({
          type: "toggle.failed",
          attempt,
          failure:
            reason === "timeout"
              ? { kind: "timeout" }
              : { kind: "transport", ...(message ? { detail: message } : {}) },
        }),
      )
    }
  }

  // Subscribes to the session. A move, a disconnect or a server restart reattaches with a fresh subscription and
  // snapshot; a child session shows its root's effective mode read-only.
  createKeyed(
    () => {
      const session = props.session
      if (!session || !session.id || session.pending || !session.server.connected) return undefined
      return {
        key: session.key,
        serverID: props.server,
        sessionID: session.id,
        directory: props.directory,
      }
    },
    (target) => dispatch({ type: "target.attached", ...target }),
    {
      otherwise: () => dispatch({ type: "target.detached" }),
      equals: (a, b) =>
        a.key === b.key && a.serverID === b.serverID && a.sessionID === b.sessionID && a.directory === b.directory,
    },
  )

  onCleanup(() => {
    dispatch({ type: "disposed" })
    for (const stopRunning of running.values()) stopRunning()
    running.clear()
  })

  const snapshot = () => selectSnapshot(state())
  const enabled = () => snapshot()?.mode.enabled === true
  const blocked = () => selectToggleBlocked(state())
  const toggle = () => {
    if (!selectEditable(state())) return
    dispatch({ type: "toggle.requested", enabled: !enabled() })
  }
  const blockReason = () => {
    const reason = blocked()
    if (reason === "root") return ctx.t("toggle.tooltipRoot")
    if (reason === "locked") return ctx.t("toggle.tooltipLocked")
    if (reason === "busy") return ctx.t("toggle.tooltipBusy")
    return undefined
  }
  const openPolicy = () => {
    const current = snapshot()
    if (!current) return
    props.onOpenPolicy({
      serverID: props.server,
      directory: props.directory,
      enabled: current.mode.enabled,
      locked: current.mode.locked,
    })
  }

  return (
    <Show when={snapshot()}>
      <ShadowCloneChip
        enabled={enabled()}
        editable={selectEditable(state())}
        busy={blocked() === "busy"}
        blockReason={blockReason()}
        onToggle={toggle}
        onPolicy={openPolicy}
      />
    </Show>
  )
}

function ShadowCloneChip(props: {
  readonly enabled: boolean
  readonly editable: boolean
  readonly busy: boolean
  readonly blockReason: string | undefined
  readonly onToggle: () => void
  readonly onPolicy: () => void
}) {
  const ctx = usePlugin<typeof definition>()
  const tooltip = () => props.blockReason ?? ctx.t("toggle.tooltip")

  return (
    <div class="tm-composer-controls">
      <Tooltip value={tooltip()} placement="top">
        <button
          type="button"
          class="tm-toggle"
          data-on={props.enabled ? "true" : "false"}
          data-busy={props.busy ? "true" : undefined}
          aria-pressed={props.enabled}
          aria-disabled={props.editable ? undefined : "true"}
          aria-busy={props.busy || undefined}
          aria-label={ctx.t("action.toggle")}
          onClick={props.onToggle}
        >
          <span class="tm-toggle-label">{ctx.t("action.toggle")}</span>
          <span class="tm-toggle-track" aria-hidden="true">
            <span class="tm-toggle-thumb" />
          </span>
        </button>
      </Tooltip>
      <Show when={props.enabled}>
        <Tooltip value={ctx.t("action.policy")} placement="top">
          <ctx.ui.IconButton
            icon="code"
            label={ctx.t("action.policy")}
            variant="ghost-muted"
            size="large"
            onClick={props.onPolicy}
          />
        </Tooltip>
      </Show>
    </div>
  )
}
