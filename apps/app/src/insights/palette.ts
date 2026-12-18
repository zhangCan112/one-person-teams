import type { TokenSlice } from "./data"

// 计费桶五色：只给无插件数据时的回落「词元构成」卡（donutSlices），深浅色自适应。
// 缓存读取=蓝（token 主色，与每日柱的词元柱同源，大头永远是它）；
// 输入=琥珀（全额新鲜输入）、输出=绿（生成）、推理=紫（writer 的思考色）、
// 缓存写入=粉（一次性、罕见）。
export const TOKEN_COLORS: Record<TokenSlice["key"], string> = {
  input: "var(--v2-state-fg-warning)",
  output: "var(--v2-state-fg-success)",
  reasoning: "var(--v2-agent-writer-solid)",
  cacheRead: "var(--v2-text-text-accent)",
  cacheWrite: "var(--v2-agent-plan-solid)",
}

// 词元去向的用途固定色：每类一色，跨卡一致（去向卡、会话卡迷你环同一份）。
// 静态 600 档在深浅两色都可读；category 色是数据色，不随主题翻转（avatar 同例）。
export const METER_COLORS: Record<string, string> = {
  tools: "var(--v2-blue-600)",
  system: "var(--v2-green-600)",
  tool: "var(--v2-yellow-600)",
  history: "var(--v2-purple-600)",
  output: "var(--v2-orange-600)",
  reasoning: "var(--v2-cyan-600)",
  user: "var(--v2-pink-600)",
  injected: "var(--v2-grey-600)",
  skill: "var(--v2-blue-400)",
}

export const FALLBACK_COLOR = "var(--v2-border-border-strong)"

// token-meter 插件上报的用途 key 是不可信的字符串：认识的九种给 insights.meter.* 的本地化文案，
// 其余（插件新加的桶）显示原始 key，与会话迷你环的切片标签同规则。
export const METER_PURPOSES = ["tools", "system", "tool", "history", "output", "reasoning", "user", "injected", "skill"] as const

export type MeterPurpose = (typeof METER_PURPOSES)[number]

export function isMeterPurpose(key: string): key is MeterPurpose {
  return (METER_PURPOSES as readonly string[]).includes(key)
}

export function meterLabel(key: string, t: (key: `insights.meter.${MeterPurpose}`) => string): string {
  return isMeterPurpose(key) ? t(`insights.meter.${key}`) : key
}
