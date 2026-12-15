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
      <svg
        class="uikit-error-icon"
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.75"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <circle cx="12" cy="12" r="8.5" />
        <path d="M12 7.75v5" />
        <path d="M12 16.25h.01" />
      </svg>
      <span class="uikit-error-message">{props.message}</span>
      <Show when={props.actionLabel && props.onAction}>
        <button type="button" class="uikit-error-action" onClick={() => props.onAction?.()}>
          {props.actionLabel}
        </button>
      </Show>
    </div>
  )
}
