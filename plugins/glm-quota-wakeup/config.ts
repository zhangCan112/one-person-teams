import type { PluginOptions } from "@opencode/plugin"

/** 本插件的选项，来自 `opencode.json(c)` 里插件条目的 `options`。 */
export interface Config {
  /** 重置之后再等多久唤醒。 */
  readonly wakeBufferMs: number
  /** 开启后，额度类错误不再走 OpenCode 自带的重试，直接以失败收尾。 */
  readonly fastFail: boolean
  /** 唤醒消息模板，可用 `{window}`（5 小时 / 每周）和 `{time}`（重置时间）。 */
  readonly wakePrompt: string
}

export const DEFAULT_WAKE_PROMPT = [
  "【额度唤醒】智谱 GLM Coding Plan 的{window}额度已于 {time} 重置，这是按重置时间安排的自动唤醒。",
  "请继续本会话中尚未完成的工作，直接从中断处继续，不要重新询问已经确定的需求。",
  "若已没有待办事项，简短说明即可，不要重复执行。",
].join("\n")

const MAX_BUFFER_MS = 60 * 60_000

function toNumber(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : NaN
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, n))
}

function toText(value: unknown, fallback: string): string {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : fallback
}

/** 合并默认值并校正类型；非法值退回默认值，而不是让插件失效。 */
export function normalizeConfig(raw: PluginOptions | undefined): Config {
  const src = raw ?? {}
  return {
    wakeBufferMs: toNumber(src.wakeBufferSeconds, 120, 0, MAX_BUFFER_MS / 1000) * 1000,
    fastFail: src.fastFail === true,
    wakePrompt: toText(src.wakePrompt, DEFAULT_WAKE_PROMPT),
  }
}
