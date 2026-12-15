import { Show, type JSX } from "solid-js"

export interface ErrorStateProps {
  message: JSX.Element
  actionLabel?: string
  onAction?: () => void
  class?: string
}

export function ErrorState(props: ErrorStateProps) {
  const cls = () => ["uikit-error", props.class].filter(Boolean).join(" ")

  return (
    <div class={cls()} role="alert">
      <span class="uikit-error-message">{props.message}</span>
      <Show when={props.actionLabel && props.onAction}>
        <button type="button" class="uikit-error-action" onClick={() => props.onAction?.()}>
          {props.actionLabel}
        </button>
      </Show>
    </div>
  )
}
