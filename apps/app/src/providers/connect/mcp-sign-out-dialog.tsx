import type { Accessor } from "solid-js"
import { Show } from "solid-js"
import { Button } from "@opt-harness/ui/button"
import { useDialog } from "@opt-harness/ui/context/dialog"
import { Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitleGroup } from "@opt-harness/ui/dialog"
import { useLanguage } from "@/runtime/i18n/language"
import { mcpSignOutView, type McpSignOutFailure, type McpState } from "./mcp-machine"

/** Asks before removing an MCP server's stored credentials. */
export function DialogMcpSignOut(props: {
  state: Accessor<McpState>
  onConfirm: (attempt: number) => void
}) {
  const language = useLanguage()
  const dialog = useDialog()
  const view = () => mcpSignOutView(props.state())

  const failure = (name: string, reason: McpSignOutFailure) => {
    if (reason.type === "timed-out") return language.t("mcp.timedOut", { name })
    if (reason.type === "no-credentials") return language.t("dialog.mcp.signOut.noCredentials", { name })
    if (reason.type === "not-found") return language.t("dialog.mcp.signOut.notFound", { name })

    return reason.message
  }

  return (
    <Show when={view()}>
      {(current) => (
        <Dialog fit>
          <DialogHeader hideClose>
            <DialogTitleGroup
              title={language.t("dialog.mcp.signOut.title", { name: current().name })}
              description={language.t("dialog.mcp.signOut.description", { name: current().name })}
            />
          </DialogHeader>
          <DialogBody>
            <Show when={current().failure}>
              {(reason) => (
                <div role="alert" class="text-13-regular leading-5 text-v2-state-fg-danger">
                  {failure(current().name, reason())}
                </div>
              )}
            </Show>
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="ghost" autofocus onClick={() => dialog.close()}>
              {language.t("common.cancel")}
            </Button>
            <Button
              type="button"
              variant="danger"
              disabled={current().busy}
              aria-busy={current().busy}
              onClick={() => props.onConfirm(current().attempt)}
            >
              {language.t("dialog.mcp.signOut")}
            </Button>
          </DialogFooter>
        </Dialog>
      )}
    </Show>
  )
}
