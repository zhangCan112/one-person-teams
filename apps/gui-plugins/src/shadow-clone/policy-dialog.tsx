import { createSignal, For, Show } from "solid-js"
import { createLatest, usePlugin, type DialogHandle } from "@opencode/plugin/gui"
import { ShadowCloneRpc } from "@opt-harness/plugin-shadow-clone/rpc"
import { decodePolicyDelta } from "./codec"
import type definition from "./index"

export type PolicyDialogInput = {
  /** The server whose shadow-clone plugin answers the RPC. */
  readonly serverID: string
  /** The session's location, so the RPC reaches the plugin instance serving it. */
  readonly directory: string
  /** The mode at the moment the dialog opened. */
  readonly enabled: boolean
  /** Whether the mode was already locked when the dialog opened. */
  readonly locked: boolean
}

export type PolicyDialogProps = PolicyDialogInput & {
  /** Closes this dialog. */
  readonly dialog: DialogHandle
}

export default function PolicyDeltaDialog(props: PolicyDialogProps) {
  const ctx = usePlugin<typeof definition>()
  const [retry, setRetry] = createSignal(0)

  // Reads the fixed prompt delta from the server plugin. The modal never suspends: it shows a loader, then an error
  // with a retry button if the plugin is unavailable.
  const delta = createLatest(
    () => retry(),
    async (_attempt, signal) => {
      const client = ctx.servers.get(props.serverID)?.client
      if (!client) throw new Error("server unavailable")
      const raw = await client
        .rpc(ShadowCloneRpc)
        .getPolicyDelta({}, { location: { directory: props.directory }, signal })
      const decoded = decodePolicyDelta(raw)
      if (!decoded) throw new Error("unexpected response")
      return decoded
    },
  )

  return (
    <ctx.ui.Dialog
      title={ctx.t("policy.title")}
      description={ctx.t("policy.description")}
      size="large"
      footer={
        <ctx.ui.Button variant="contrast" autofocus onClick={props.dialog.close}>
          {ctx.t("policy.done")}
        </ctx.ui.Button>
      }
    >
      <Show
        when={delta.latest}
        fallback={
          <Show
            when={delta.error !== undefined}
            fallback={
              <div class="tm-dialog-state">
                <ctx.ui.Loader />
                <span>{ctx.t("policy.loading")}</span>
              </div>
            }
          >
            <div class="tm-dialog-state" data-error="true">
              <span>{ctx.t("policy.failed")}</span>
              <ctx.ui.Button variant="neutral" size="small" onClick={() => setRetry((value) => value + 1)}>
                {ctx.t("policy.retry")}
              </ctx.ui.Button>
            </div>
          </Show>
        }
      >
        {(loaded) => (
          <div class="tm-policy">
            <div class="tm-policy-current" data-on={props.enabled ? "true" : "false"}>
              <span class="tm-policy-current-label">
                {ctx.t(props.enabled ? "policy.currentOn" : "policy.currentOff")}
              </span>
              <Show when={props.locked}>
                <span class="tm-policy-locked">{ctx.t("policy.locked")}</span>
              </Show>
            </div>

            <section class="tm-delta">
              <header class="tm-delta-head">
                <span class="tm-pill tm-pill-add">{ctx.t("block.system")}</span>
                <code class="tm-code-token">{ctx.t("block.policyName")}</code>
              </header>
              <p class="tm-delta-body">{ctx.t("policy.system")}</p>
              <pre class="tm-policy-code" data-scrollable>
                {loaded().policy}
              </pre>
            </section>

            <section class="tm-delta">
              <header class="tm-delta-head">
                <span class="tm-pill tm-pill-add">{ctx.t("block.tools")}</span>
                <Show when={loaded().tools.length > 0}>
                  <span class="tm-delta-title">{ctx.plural("tools.count", loaded().tools.length)}</span>
                </Show>
              </header>
              <Show when={loaded().tools.length > 0}>
                <div class="tm-tags">
                  <For each={loaded().tools}>
                    {(tool) => (
                      <code class="tm-tag" title={tool.description}>
                        {tool.name}
                      </code>
                    )}
                  </For>
                </div>
              </Show>
              <p class="tm-delta-body">{ctx.t("policy.control")}</p>
              <div class="tm-tags">
                <For each={loaded().controlTools}>
                  {(name) => (
                    <code class="tm-tag" data-neutral="true">
                      {name}
                    </code>
                  )}
                </For>
              </div>
            </section>

            <section class="tm-delta">
              <header class="tm-delta-head">
                <span class="tm-pill tm-pill-change">{ctx.t("block.subagent")}</span>
                <span class="tm-delta-title">{ctx.t("policy.subagentTitle")}</span>
              </header>
              <p class="tm-delta-body">{ctx.t("policy.subagent")}</p>
            </section>

            <section class="tm-delta">
              <header class="tm-delta-head">
                <span class="tm-pill tm-pill-cache">{ctx.t("block.cache")}</span>
                <span class="tm-delta-title">{ctx.t("policy.cacheTitle")}</span>
              </header>
              <p class="tm-delta-body">{ctx.t("policy.cache")}</p>
            </section>

            <p class="tm-delta-footnote">{ctx.t("policy.worktree")}</p>
          </div>
        )}
      </Show>
    </ctx.ui.Dialog>
  )
}
