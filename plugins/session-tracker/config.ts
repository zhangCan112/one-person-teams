import type { PluginOptions } from "@opencode/plugin"

/** 本插件的选项，来自 `opencode.json(c)` 里插件条目的 `options`。 */
export interface Config {
  /** 每个会话最多保留多少条请求记录，超出的从最旧的删起。 */
  readonly keepPerSession: number
}

const MAX_KEEP = 10_000

function toNumber(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : NaN
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(n)))
}

/** 合并默认值并校正类型；非法值退回默认值，而不是让插件失效。 */
export function normalizeConfig(raw: PluginOptions | undefined): Config {
  const src = raw ?? {}
  return {
    keepPerSession: toNumber(src.keepPerSession, 1000, 1, MAX_KEEP),
  }
}
