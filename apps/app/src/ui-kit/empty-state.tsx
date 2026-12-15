import type { JSX } from "solid-js"

export interface EmptyStateProps {
  children?: JSX.Element
  /** 无子元素时的文本快捷方式。 */
  text?: string
  class?: string
}

export function EmptyState(props: EmptyStateProps) {
  const cls = () => ["uikit-empty", props.class].filter(Boolean).join(" ")

  return (
    <div class={cls()} role="status">
      <svg
        class="uikit-empty-icon"
        width="20"
        height="20"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.6"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <path d="M4.5 13.5 6.75 5h10.5l2.25 8.5" />
        <path d="M4.5 13.5v4A1.5 1.5 0 0 0 6 19h12a1.5 1.5 0 0 0 1.5-1.5v-4h-4.75l-1.25 2h-3l-1.25-2H4.5Z" />
      </svg>
      <span class="uikit-empty-text">{props.children ?? props.text}</span>
    </div>
  )
}
