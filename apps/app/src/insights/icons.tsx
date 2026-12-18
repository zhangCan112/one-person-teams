import type { JSX } from "solid-js"

export interface InsightsIconProps {
  size?: number
  class?: string
}

function StrokeIcon(props: InsightsIconProps & { children: JSX.Element }) {
  return (
    <svg
      class={props.class}
      width={props.size ?? 16}
      height={props.size ?? 16}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.75"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      {props.children}
    </svg>
  )
}

export function IconSessions(props: InsightsIconProps) {
  return (
    <StrokeIcon size={props.size} class={props.class}>
      <path d="M7.5 8.5h9" />
      <path d="M7.5 12h5.5" />
      <path d="M5 4.5h14a1.5 1.5 0 0 1 1.5 1.5v9a1.5 1.5 0 0 1-1.5 1.5h-6l-4.5 3.5v-3.5H5A1.5 1.5 0 0 1 3.5 15V6A1.5 1.5 0 0 1 5 4.5Z" />
    </StrokeIcon>
  )
}

export function IconTokens(props: InsightsIconProps) {
  return (
    <StrokeIcon size={props.size} class={props.class}>
      <path d="m12 3.5 8.5 4.25L12 12 3.5 7.75 12 3.5Z" />
      <path d="m3.5 12 8.5 4.25L20.5 12" />
      <path d="m3.5 16.25 8.5 4.25 8.5-4.25" />
    </StrokeIcon>
  )
}

export function IconCost(props: InsightsIconProps) {
  return (
    <StrokeIcon size={props.size} class={props.class}>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.25v9.5" />
      <path d="M14.75 9.5c0-1-1.2-1.6-2.75-1.6s-2.75.65-2.75 1.8c0 2.55 5.5 1.25 5.5 3.8 0 1.15-1.2 1.9-2.75 1.9s-2.75-.6-2.75-1.6" />
    </StrokeIcon>
  )
}

export function IconInterrupted(props: InsightsIconProps) {
  return (
    <StrokeIcon size={props.size} class={props.class}>
      <path d="M12 3.75 21 19.5H3L12 3.75Z" />
      <path d="M12 9.5v4.25" />
      <path d="M12 16.5h.01" />
    </StrokeIcon>
  )
}

export function IconTools(props: InsightsIconProps) {
  return (
    <StrokeIcon size={props.size} class={props.class}>
      <path d="m5 7 4 5-4 5" />
      <path d="M11.5 17.5H19" />
    </StrokeIcon>
  )
}

export function IconActive(props: InsightsIconProps) {
  return (
    <StrokeIcon size={props.size} class={props.class}>
      <path d="M3.5 12h4l2.5-6.5 4 13 2.5-6.5h4" />
    </StrokeIcon>
  )
}

export function IconInsights(props: InsightsIconProps) {
  return (
    <StrokeIcon size={props.size} class={props.class}>
      <path d="M4 18.5V13" />
      <path d="M9.25 18.5V8.5" />
      <path d="M14.5 18.5V11" />
      <path d="M19.75 18.5V4.5" />
    </StrokeIcon>
  )
}

export function IconPencil(props: InsightsIconProps) {
  return (
    <StrokeIcon size={props.size} class={props.class}>
      <path d="m4.5 19.5 4.2-1 9.6-9.6a2 2 0 0 0 0-2.8l-.4-.4a2 2 0 0 0-2.8 0l-9.6 9.6-1 4.2Z" />
      <path d="m13.75 6.75 3.5 3.5" />
    </StrokeIcon>
  )
}

export function IconCheck(props: InsightsIconProps) {
  return (
    <StrokeIcon size={props.size} class={props.class}>
      <path d="m5 12.5 4.25 4.25L19 7" />
    </StrokeIcon>
  )
}

export function IconPlus(props: InsightsIconProps) {
  return (
    <StrokeIcon size={props.size} class={props.class}>
      <path d="M12 5v14M5 12h14" />
    </StrokeIcon>
  )
}

export function IconReset(props: InsightsIconProps) {
  return (
    <StrokeIcon size={props.size} class={props.class}>
      <path d="M4.5 5.5v5h5" />
      <path d="M5.25 10.5A7.5 7.5 0 1 1 7 17.25" />
    </StrokeIcon>
  )
}

export function IconGrip(props: InsightsIconProps) {
  return (
    <StrokeIcon size={props.size} class={props.class}>
      <circle cx="9" cy="6.5" r=".9" fill="currentColor" stroke="none" />
      <circle cx="15" cy="6.5" r=".9" fill="currentColor" stroke="none" />
      <circle cx="9" cy="12" r=".9" fill="currentColor" stroke="none" />
      <circle cx="15" cy="12" r=".9" fill="currentColor" stroke="none" />
      <circle cx="9" cy="17.5" r=".9" fill="currentColor" stroke="none" />
      <circle cx="15" cy="17.5" r=".9" fill="currentColor" stroke="none" />
    </StrokeIcon>
  )
}

export function IconArrowUp(props: InsightsIconProps) {
  return (
    <StrokeIcon size={props.size} class={props.class}>
      <path d="M12 19V5" />
      <path d="m6.5 10.5 5.5-5.5 5.5 5.5" />
    </StrokeIcon>
  )
}

export function IconArrowDown(props: InsightsIconProps) {
  return (
    <StrokeIcon size={props.size} class={props.class}>
      <path d="M12 5v14" />
      <path d="m6.5 13.5 5.5 5.5 5.5-5.5" />
    </StrokeIcon>
  )
}

export function IconArrowUpRight(props: InsightsIconProps) {
  return (
    <StrokeIcon size={props.size} class={props.class}>
      <path d="M7 17 17 7" />
      <path d="M8.5 7H17v8.5" />
    </StrokeIcon>
  )
}

export function IconSliders(props: InsightsIconProps) {
  return (
    <StrokeIcon size={props.size} class={props.class}>
      <path d="M5 7.5h8" />
      <path d="M17 7.5h2" />
      <circle cx="15" cy="7.5" r="2" />
      <path d="M5 16.5h2" />
      <path d="M11 16.5h8" />
      <circle cx="9" cy="16.5" r="2" />
    </StrokeIcon>
  )
}

export function IconClose(props: InsightsIconProps) {
  return (
    <StrokeIcon size={props.size} class={props.class}>
      <path d="m6.5 6.5 11 11" />
      <path d="m17.5 6.5-11 11" />
    </StrokeIcon>
  )
}

export function IconSearch(props: InsightsIconProps) {
  return (
    <StrokeIcon size={props.size} class={props.class}>
      <circle cx="10.75" cy="10.75" r="6.25" />
      <path d="m15.5 15.5 4 4" />
    </StrokeIcon>
  )
}

export function IconChevronDown(props: InsightsIconProps) {
  return (
    <StrokeIcon size={props.size} class={props.class}>
      <path d="m6.5 9.5 5.5 5.5 5.5-5.5" />
    </StrokeIcon>
  )
}

export function IconAlert(props: InsightsIconProps) {
  return (
    <StrokeIcon size={props.size} class={props.class}>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.75v5" />
      <path d="M12 16.25h.01" />
    </StrokeIcon>
  )
}

export function IconSpark(props: InsightsIconProps) {
  return (
    <StrokeIcon size={props.size} class={props.class}>
      <path d="M11 3.5 12.7 8.3 17.5 10 12.7 11.7 11 16.5 9.3 11.7 4.5 10 9.3 8.3 11 3.5Z" />
      <path d="m18.5 14.5.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7.7-1.8Z" />
    </StrokeIcon>
  )
}

export function IconInfo(props: InsightsIconProps) {
  return (
    <StrokeIcon size={props.size} class={props.class}>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 11v5" />
      <path d="M12 7.75h.01" />
    </StrokeIcon>
  )
}

export function IconInbox(props: InsightsIconProps) {
  return (
    <StrokeIcon size={props.size} class={props.class}>
      <path d="M4.5 13.5 6.75 5h10.5l2.25 8.5" />
      <path d="M4.5 13.5v4A1.5 1.5 0 0 0 6 19h12a1.5 1.5 0 0 0 1.5-1.5v-4h-4.75l-1.25 2h-3l-1.25-2H4.5Z" />
    </StrokeIcon>
  )
}
