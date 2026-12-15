import { Show } from "solid-js"

export interface StatProps {
  label: string
  value: string
  sub?: string
  /** stacked = 居中大数；inline = 横向紧凑单行。 */
  layout?: "stacked" | "inline"
  /** 覆盖无障碍名称；默认由可见标签、数值与副行拼出。 */
  ariaLabel?: string
  class?: string
}

export function Stat(props: StatProps) {
  const label = () => props.ariaLabel ?? [props.label, props.value, props.sub].filter(Boolean).join(", ")
  const cls = () => ["uikit-stat", props.layout === "inline" ? "uikit-stat-inline" : "", props.class].filter(Boolean).join(" ")

  return (
    <div class={cls()} role="group" aria-label={label()}>
      <span class="uikit-stat-label">{props.label}</span>
      <span class="uikit-stat-value">{props.value}</span>
      <Show when={props.sub}>
        <span class="uikit-stat-sub">{props.sub}</span>
      </Show>
    </div>
  )
}
