import { Button } from "@opt-harness/ui/button"
import { Icon } from "@opt-harness/ui/icon"
import { Spinner } from "@opt-harness/ui/spinner"
import type { JSX } from "solid-js"

// Secondary actions first, the main action furthest right.
export function StepActions(props: { children: JSX.Element }) {
  return <div class="flex flex-wrap items-center justify-end gap-2 self-stretch">{props.children}</div>
}

// A note from the server for the current step, such as an OAuth provider's terms or a required sign-in.
export function StepNotice(props: { children: JSX.Element; action?: JSX.Element }) {
  return (
    <div
      role="note"
      data-component="provider-connect-notice"
      class="flex w-full items-start gap-2 rounded-md border border-v2-border-border-muted px-3 py-2 text-[13px] font-[440] leading-5 tracking-[-0.04px] text-v2-text-text-muted"
    >
      <Icon name="info" size="small" class="mt-0.5 shrink-0 text-v2-icon-icon-muted" />
      <div class="flex min-w-0 flex-1 flex-col items-start gap-2">
        <span class="whitespace-pre-line">{props.children}</span>
        {props.action}
      </div>
    </div>
  )
}

// The main action while the sign-in finishes elsewhere: the browser, a command, or the Claude Code check.
export function WaitingButton(props: { children: JSX.Element }) {
  return (
    <Button variant="loading" class="!ps-1.5" aria-live="polite">
      <Spinner width={16} class="text-v2-icon-icon-muted" />
      {props.children}
    </Button>
  )
}
