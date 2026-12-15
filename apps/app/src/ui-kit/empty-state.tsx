import type { JSX } from "solid-js"

export interface EmptyStateProps {
  children?: JSX.Element
  /** 无子元素时的文本快捷方式。 */
  text?: string
  class?: string
}

export function EmptyState(props: EmptyStateProps) {
  const cls = () => ["uikit-empty", props.class].filter(Boolean).join(" ")

  return <div class={cls()}>{props.children ?? props.text}</div>
}
