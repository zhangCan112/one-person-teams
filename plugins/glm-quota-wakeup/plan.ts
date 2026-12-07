import type { Analysis } from "./failure"

/**
 * 决定一次额度失败之后怎么唤醒：沿用已有任务，还是按某个重置时间新建一条。纯函数，不碰 Automations。
 */

/** 两个重置时间相差不到这个值，视为同一个额度窗口。 */
export const WINDOW_TOLERANCE_MS = 5 * 60_000
/** 唤醒后这段时间内再次失败且拿不到重置时间，多半是服务端重置稍有延迟，做短重试而不是再等一个窗口。 */
export const SHORT_RETRY_WINDOW_MS = 30 * 60_000
export const SHORT_RETRY_MS = 15 * 60_000
export const MAX_SHORT_RETRIES = 3
/** 既没有重置时间、也不满足短重试条件时，按一个 5 小时窗口兜底。 */
export const FALLBACK_WAIT_MS = 5 * 60 * 60_000
/** 无论重置时间多近，至少留这么久，避免任务一建出来就过期。 */
export const MIN_WAKE_DELAY_MS = 60_000

/** 该会话已有的唤醒任务。 */
export interface Previous {
  readonly resetAt: number
  readonly wakeAt: number
  readonly weekly: boolean
  /** 最近一次安排是第几次短重试，0 表示不是短重试。 */
  readonly shortRetries: number
  /** 尚未触发。 */
  readonly active: boolean
  /** 被用户暂停。 */
  readonly paused: boolean
}

/** 重置时间的来源：错误文本、短重试、兜底。 */
export type Origin = "error-message" | "short-retry" | "fallback"

export type Plan =
  | { readonly action: "keep"; readonly reason: string }
  | {
      readonly action: "place"
      readonly resetAt: number
      readonly wakeAt: number
      readonly weekly: boolean
      readonly shortRetries: number
      readonly origin: Origin
    }

export interface PlanInput {
  readonly analysis: Analysis
  readonly previous?: Previous
  readonly now: number
  readonly bufferMs: number
}

export function planWake(input: PlanInput): Plan {
  const { analysis, previous, now, bufferMs } = input
  if (previous?.paused) return { action: "keep", reason: "唤醒任务已被用户暂停" }
  if (analysis.resetAt === undefined && previous?.active) {
    return { action: "keep", reason: "拿不到重置时间，且已有尚未触发的唤醒任务" }
  }
  if (analysis.resetAt !== undefined && previous?.active) {
    const sameWindow = Math.abs(previous.resetAt - analysis.resetAt) < WINDOW_TOLERANCE_MS
    // 每周额度的任务不被 5 小时窗口的任务改期：周上限没解除前，5 小时重置了也用不了
    if (sameWindow || (previous.weekly && !analysis.weekly)) {
      return { action: "keep", reason: "已有任务覆盖了同一个额度窗口" }
    }
  }

  if (analysis.resetAt !== undefined) {
    return place(analysis.resetAt, 0, "error-message")
  }
  const sinceWake = previous === undefined ? Infinity : now - previous.wakeAt
  if (previous !== undefined && sinceWake >= 0 && sinceWake < SHORT_RETRY_WINDOW_MS && previous.shortRetries < MAX_SHORT_RETRIES) {
    // 刚唤醒不久又失败且拿不到重置时间：多半是服务端重置稍有延迟，短重试而不是再等一个窗口
    return place(now + SHORT_RETRY_MS, previous.shortRetries + 1, "short-retry")
  }
  return place(now + FALLBACK_WAIT_MS, 0, "fallback")

  function place(resetAt: number, shortRetries: number, origin: Origin): Plan {
    return {
      action: "place",
      resetAt,
      wakeAt: Math.max(resetAt + bufferMs, now + MIN_WAKE_DELAY_MS),
      weekly: analysis.weekly,
      shortRetries,
      origin,
    }
  }
}

/** 唤醒消息：填掉模板里的 `{window}` 和 `{time}`。`time` 按托管服务的本地时区写。 */
export function renderPrompt(template: string, plan: { readonly resetAt: number; readonly weekly: boolean }): string {
  return template.replaceAll("{window}", plan.weekly ? "每周" : "5 小时").replaceAll("{time}", formatInstant(plan.resetAt))
}

function pad(text: string): string {
  return text.padStart(2, "0")
}

/** `2026-12-03 03:22 (UTC+08:00)`。 */
export function formatInstant(epoch: number): string {
  const date = new Date(epoch)
  const offset = -date.getTimezoneOffset()
  const sign = offset >= 0 ? "+" : "-"
  const abs = Math.abs(offset)
  return (
    `${date.getFullYear()}-${pad(String(date.getMonth() + 1))}-${pad(String(date.getDate()))}` +
    ` ${pad(String(date.getHours()))}:${pad(String(date.getMinutes()))} (UTC${sign}${pad(String(Math.floor(abs / 60)))}:${pad(String(abs % 60))})`
  )
}
