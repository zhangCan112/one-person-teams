import { For, Show, type JSX } from "solid-js"
import { EmptyState } from "./empty-state"
import { RANKING_TONES, clampRatio } from "./shared"

export type RankingFlagTone = "neutral" | "danger" | "warning"

export interface RankingRowProps {
  label: string
  value: string
  /** 横条占比，0..1（超出范围自动夹取）。 */
  ratio: number
  flag?: string
  flagTone?: RankingFlagTone
  /** 彩点与横条颜色；不传则不画彩点。 */
  color?: string
  title?: string
  active?: boolean
  /** 给出行就渲染成可键盘操作的按钮。 */
  onSelect?: () => void
  class?: string
}

export function RankingRow(props: RankingRowProps) {
  const rowClass = () =>
    ["uikit-row", props.onSelect ? "uikit-row-click" : "", props.active ? "uikit-row-active" : "", props.class]
      .filter(Boolean)
      .join(" ")

  const body = () => (
    <>
      <span class="uikit-row-label">
        <Show when={props.color}>
          <span class="uikit-row-dot" style={{ background: props.color }} aria-hidden="true" />
        </Show>
        <span class="uikit-row-text">{props.label}</span>
      </span>
      <Show when={props.flag}>
        <span class="uikit-row-flag" data-tone={props.flagTone ?? "neutral"}>
          {props.flag}
        </span>
      </Show>
      <span class="uikit-row-value">{props.value}</span>
      <span class="uikit-row-bar" aria-hidden="true">
        <span
          class="uikit-row-fill"
          style={{
            width: `${clampRatio(props.ratio) * 100}%`,
            ...(props.color ? { background: props.color } : {}),
          }}
        />
      </span>
    </>
  )

  if (props.onSelect) {
    return (
      <button
        type="button"
        class={rowClass()}
        onClick={() => props.onSelect?.()}
        title={props.title ?? props.label}
        aria-pressed={props.active === undefined ? undefined : props.active}
      >
        {body()}
      </button>
    )
  }

  return (
    <div class={rowClass()} title={props.title ?? props.label}>
      {body()}
    </div>
  )
}

export interface RankingListProps<T> {
  items: readonly T[]
  label: (item: T) => string
  value: (item: T) => string
  ratio: (item: T) => number
  flag?: (item: T) => string | undefined
  flagTone?: (item: T) => RankingFlagTone | undefined
  /** 逐项指定颜色（优先于内置色轮）。 */
  tone?: (item: T, index: number) => string | undefined
  /** 按行序循环内置语义色轮。 */
  tones?: boolean
  toneOffset?: number
  onSelect?: (item: T) => void
  active?: (item: T) => boolean
  empty: JSX.Element
  ariaLabel?: string
  class?: string
}

export function RankingList<T>(props: RankingListProps<T>) {
  const toneOf = (item: T, index: number): string | undefined => {
    if (props.tone) return props.tone(item, index)
    if (!props.tones) return undefined

    return RANKING_TONES[(index + (props.toneOffset ?? 0)) % RANKING_TONES.length]
  }
  const cls = () => ["uikit-rows", props.class].filter(Boolean).join(" ")

  return (
    <Show when={props.items.length > 0} fallback={<EmptyState>{props.empty}</EmptyState>}>
      <div class={cls()} role={props.ariaLabel ? "group" : undefined} aria-label={props.ariaLabel}>
        <For each={props.items}>
          {(item, index) => (
            <RankingRow
              label={props.label(item)}
              value={props.value(item)}
              ratio={props.ratio(item)}
              flag={props.flag?.(item)}
              flagTone={props.flagTone?.(item)}
              color={toneOf(item, index())}
              active={props.active?.(item)}
              onSelect={props.onSelect ? () => props.onSelect?.(item) : undefined}
            />
          )}
        </For>
      </div>
    </Show>
  )
}

export { RANKING_TONES }
