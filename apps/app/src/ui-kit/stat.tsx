import { Show, type JSX } from "solid-js"

export interface StatProps {
  label: string
  value: string
  sub?: string
  /** stacked = value-led card；inline = compact single-line card。 */
  layout?: "stacked" | "inline"
  /** 覆盖无障碍名称；默认由可见标签、数值与副行拼出。 */
  ariaLabel?: string
  /** 右上角的中性/语义图标。纯装饰，文案仍由 label 承担。 */
  icon?: JSX.Element
  /** 语义色调只用于状态提示，不给普通数值上色。 */
  tone?: "neutral" | "danger" | "warning"
  class?: string
}

export function Stat(props: StatProps) {
  const label = () => props.ariaLabel ?? [props.label, props.value, props.sub].filter(Boolean).join(", ")
  const cls = () => ["uikit-stat", props.layout === "inline" ? "uikit-stat-inline" : "", props.class].filter(Boolean).join(" ")

  return (
    <div class={cls()} role="group" aria-label={label()} data-tone={props.tone ?? "neutral"}>
      <div class="uikit-stat-head">
        <span class="uikit-stat-label">{props.label}</span>
        <Show when={props.icon}>
          <span class="uikit-stat-icon" aria-hidden="true">
            {props.icon}
          </span>
        </Show>
      </div>
      <span class="uikit-stat-value">{props.value}</span>
      <Show when={props.sub}>
        <span class="uikit-stat-sub" title={props.sub}>
          {props.sub}
        </span>
      </Show>
    </div>
  )
}
