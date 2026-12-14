// 主动压缩的配置定义、合法取值边界与规范化（服务端自定义插件与自有 Web UI 共用）。
import {
  DEFAULT_REMINDER_PRESET,
  DEFAULT_SUMMARY_PRESET,
  findReminderPreset,
  findSummaryPreset,
  type ReminderPresetId,
  type SummaryPresetId,
} from "./presets"

export type ThresholdMode = "percent" | "tokens"
export type ReminderPresetSelection = ReminderPresetId | "custom"
export type SummaryPresetSelection = SummaryPresetId | "custom"

export interface ProactiveCompactionConfig {
  /** 总开关，默认关闭；关闭时不注入任何提醒、不向模型暴露主动压缩工具、行为与官方 OpenCode 现状一致。 */
  readonly enabled: boolean
  /** 水位线模式：按模型窗口百分比，或按固定词元数。 */
  readonly thresholdMode: ThresholdMode
  /** 百分比水位（20–85，默认 65；留出官方默认 85% 自动压缩之前的缓冲空间）。 */
  readonly thresholdPercent: number
  /** 绝对词元水位（10_000–1_000_000，默认 100_000）。 */
  readonly thresholdTokens: number
  /** 提醒冷却步数：首次越线立刻提醒，此后至少间隔 N 步且仍在水位上再提醒（1–50，默认 5）。 */
  readonly cooldownSteps: number
  /** 主动压缩后原样保留最近末尾的消息条数（0–30，默认 4；0 表示不额外保留尾部原文）。 */
  readonly keepRecentMessages: number
  /** 水位提醒词预设 ID，或 "custom"。 */
  readonly reminderPreset: ReminderPresetSelection
  /** 水位提醒词正文（支持 {{usedTokens}} 等占位符）。 */
  readonly reminderPrompt: string
  /** 压缩总结提示词预设 ID，或 "custom"。 */
  readonly summaryPreset: SummaryPresetSelection
  /** 压缩总结提示词正文。 */
  readonly summaryPrompt: string
}

export const LIMITS = {
  thresholdPercent: { min: 20, max: 85, default: 65 },
  thresholdTokens: { min: 10_000, max: 1_000_000, default: 100_000 },
  cooldownSteps: { min: 1, max: 50, default: 5 },
  keepRecentMessages: { min: 0, max: 30, default: 4 },
  maxPromptChars: 8_000,
} as const

export const DEFAULT_CONFIG: ProactiveCompactionConfig = {
  enabled: false,
  thresholdMode: "percent",
  thresholdPercent: LIMITS.thresholdPercent.default,
  thresholdTokens: LIMITS.thresholdTokens.default,
  cooldownSteps: LIMITS.cooldownSteps.default,
  keepRecentMessages: LIMITS.keepRecentMessages.default,
  reminderPreset: DEFAULT_REMINDER_PRESET,
  reminderPrompt: findReminderPreset(DEFAULT_REMINDER_PRESET)!.prompt,
  summaryPreset: DEFAULT_SUMMARY_PRESET,
  summaryPrompt: findSummaryPreset(DEFAULT_SUMMARY_PRESET)!.prompt,
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : NaN

  if (!Number.isFinite(n)) return fallback

  return Math.min(max, Math.max(min, Math.round(n)))
}

function normalizePrompt(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback
  const trimmed = value.trim()

  if (!trimmed) return fallback

  return trimmed.slice(0, LIMITS.maxPromptChars)
}

function normalizeNudgePreset(value: unknown): ReminderPresetSelection {
  if (value === "custom") return "custom"
  if (typeof value === "string" && findReminderPreset(value)) return value as ReminderPresetId

  return DEFAULT_REMINDER_PRESET
}

function normalizeSummaryPreset(value: unknown): SummaryPresetSelection {
  if (value === "custom") return "custom"
  if (typeof value === "string" && findSummaryPreset(value)) return value as SummaryPresetId

  return DEFAULT_SUMMARY_PRESET
}

/**
 * 将未知输入与基线配置合并并校正边界：非法值安全退回基线或钳入合法区间。
 * 若显式切换预设且未同时修改正文，则自动带出该预设的正文；若正文与所选预设不一致，自动归类为 "custom"。
 */
export function normalizeConfig(raw: unknown, base: ProactiveCompactionConfig = DEFAULT_CONFIG): ProactiveCompactionConfig {
  const src = raw !== null && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}

  const enabled = typeof src.enabled === "boolean" ? src.enabled : base.enabled
  const thresholdMode: ThresholdMode =
    src.thresholdMode === "percent" || src.thresholdMode === "tokens" ? src.thresholdMode : base.thresholdMode
  const thresholdPercent = clampInt(
    src.thresholdPercent,
    base.thresholdPercent,
    LIMITS.thresholdPercent.min,
    LIMITS.thresholdPercent.max,
  )
  const thresholdTokens = clampInt(
    src.thresholdTokens,
    base.thresholdTokens,
    LIMITS.thresholdTokens.min,
    LIMITS.thresholdTokens.max,
  )
  const cooldownSteps = clampInt(
    src.cooldownSteps,
    base.cooldownSteps,
    LIMITS.cooldownSteps.min,
    LIMITS.cooldownSteps.max,
  )
  const keepRecentMessages = clampInt(
    src.keepRecentMessages,
    base.keepRecentMessages,
    LIMITS.keepRecentMessages.min,
    LIMITS.keepRecentMessages.max,
  )

  const hasNudgePreset = "reminderPreset" in src && src.reminderPreset !== undefined
  const hasNudgePrompt = "reminderPrompt" in src && typeof src.reminderPrompt === "string"
  let reminderPreset = hasNudgePreset ? normalizeNudgePreset(src.reminderPreset) : base.reminderPreset
  const reminderPresetObj = reminderPreset === "custom" ? undefined : findReminderPreset(reminderPreset)
  let reminderPrompt: string
  if (hasNudgePrompt) {
    reminderPrompt = normalizePrompt(src.reminderPrompt, reminderPresetObj?.prompt ?? base.reminderPrompt)
  } else if (hasNudgePreset && reminderPresetObj) {
    reminderPrompt = reminderPresetObj.prompt
  } else {
    reminderPrompt = base.reminderPrompt
  }
  if (reminderPresetObj && reminderPrompt.trim() !== reminderPresetObj.prompt.trim()) {
    reminderPreset = "custom"
  }

  const hasSummaryPreset = "summaryPreset" in src && src.summaryPreset !== undefined
  const hasSummaryPrompt = "summaryPrompt" in src && typeof src.summaryPrompt === "string"
  let summaryPreset = hasSummaryPreset ? normalizeSummaryPreset(src.summaryPreset) : base.summaryPreset
  const summaryPresetObj = summaryPreset === "custom" ? undefined : findSummaryPreset(summaryPreset)
  let summaryPrompt: string
  if (hasSummaryPrompt) {
    summaryPrompt = normalizePrompt(src.summaryPrompt, summaryPresetObj?.prompt ?? base.summaryPrompt)
  } else if (hasSummaryPreset && summaryPresetObj) {
    summaryPrompt = summaryPresetObj.prompt
  } else {
    summaryPrompt = base.summaryPrompt
  }
  if (summaryPresetObj && summaryPrompt.trim() !== summaryPresetObj.prompt.trim()) {
    summaryPreset = "custom"
  }

  return {
    enabled,
    thresholdMode,
    thresholdPercent,
    thresholdTokens,
    cooldownSteps,
    keepRecentMessages,
    reminderPreset,
    reminderPrompt,
    summaryPreset,
    summaryPrompt,
  }
}

/** 从不可信 RPC 载荷收窄完整配置；字段缺失或类型不对时返回 undefined。 */
export function sanitizeConfigResponse(raw: unknown): ProactiveCompactionConfig | undefined {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return undefined
  const src = raw as Record<string, unknown>

  if (typeof src.enabled !== "boolean") return undefined

  return normalizeConfig(src, DEFAULT_CONFIG)
}
