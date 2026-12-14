// 主动压缩的配置定义、合法取值边界与规范化（服务端自定义插件与自有 Web UI 共用）。
import {
  DEFAULT_REMINDER_PRESET,
  DEFAULT_SUMMARY_PRESET,
  findReminderPreset,
  findSummaryPreset,
  type ReminderPresetId,
  type SummaryPresetId,
} from "./presets"

export const CUSTOM_PRESET_PREFIX = "custom:"
export type CustomPresetId = `${typeof CUSTOM_PRESET_PREFIX}${string}`

export interface CustomPromptPreset {
  /** 自定义预设唯一 ID（固定以 `custom:` 开头，不与内置预设 ID 冲突）。 */
  readonly id: CustomPresetId
  /** 下拉列表中展示的自定义预设名称。 */
  readonly name: string
  /** 自定义提示词正文。 */
  readonly prompt: string
}

export type PromptKind = "reminder" | "summary"
export type ThresholdMode = "percent" | "tokens"
export type ReminderPresetSelection = ReminderPresetId | CustomPresetId | "custom"
export type SummaryPresetSelection = SummaryPresetId | CustomPresetId | "custom"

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
  /** 水位提醒词预设 ID（内置、`custom:<id>`，或兼容旧数据的未命名 `"custom"`）。 */
  readonly reminderPreset: ReminderPresetSelection
  /** 水位提醒词正文（支持 {{usedTokens}} 等占位符）。 */
  readonly reminderPrompt: string
  /** 用户保存的自定义水位提醒词预设列表。 */
  readonly customReminderPresets: readonly CustomPromptPreset[]
  /** 压缩总结提示词预设 ID（内置、`custom:<id>`，或兼容旧数据的未命名 `"custom"`）。 */
  readonly summaryPreset: SummaryPresetSelection
  /** 压缩总结提示词正文。 */
  readonly summaryPrompt: string
  /** 用户保存的自定义压缩总结提示词预设列表。 */
  readonly customSummaryPresets: readonly CustomPromptPreset[]
}

export const LIMITS = {
  thresholdPercent: { min: 20, max: 85, default: 65 },
  thresholdTokens: { min: 10_000, max: 1_000_000, default: 100_000 },
  cooldownSteps: { min: 1, max: 50, default: 5 },
  keepRecentMessages: { min: 0, max: 30, default: 4 },
  maxPromptChars: 8_000,
  maxCustomPresets: 30,
  maxCustomPresetNameChars: 60,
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
  customReminderPresets: [],
  summaryPreset: DEFAULT_SUMMARY_PRESET,
  summaryPrompt: findSummaryPreset(DEFAULT_SUMMARY_PRESET)!.prompt,
  customSummaryPresets: [],
}

export function isCustomPresetId(value: unknown): value is CustomPresetId {
  return (
    typeof value === "string" &&
    value.startsWith(CUSTOM_PRESET_PREFIX) &&
    value.length > CUSTOM_PRESET_PREFIX.length &&
    value.length <= 80
  )
}

export function createCustomPresetId(existing: readonly CustomPromptPreset[]): CustomPresetId {
  const taken = new Set<string>(existing.map((item) => item.id))
  const stamp = Date.now().toString(36)
  for (let i = 0; i < 100; i++) {
    const rand = Math.random().toString(36).slice(2, 8) || String(i)
    const candidate = `${CUSTOM_PRESET_PREFIX}${stamp}-${rand}` as CustomPresetId
    if (!taken.has(candidate)) return candidate
  }
  let suffix = existing.length + 1
  while (taken.has(`${CUSTOM_PRESET_PREFIX}${stamp}-${suffix}`)) suffix++
  return `${CUSTOM_PRESET_PREFIX}${stamp}-${suffix}` as CustomPresetId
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

function normalizeCustomPresetName(value: unknown): string {
  if (typeof value !== "string") return ""
  return value.trim().slice(0, LIMITS.maxCustomPresetNameChars)
}

function normalizeCustomPresets(
  raw: unknown,
  fallback: readonly CustomPromptPreset[],
): readonly CustomPromptPreset[] {
  if (raw === undefined) return fallback
  if (!Array.isArray(raw)) return fallback

  const seen = new Set<string>()
  const list: CustomPromptPreset[] = []

  for (const item of raw) {
    if (list.length >= LIMITS.maxCustomPresets) break
    if (item === null || typeof item !== "object" || Array.isArray(item)) continue
    const rec = item as Record<string, unknown>
    const rawId = typeof rec.id === "string" ? rec.id.trim() : ""
    if (!isCustomPresetId(rawId) || seen.has(rawId)) continue
    const name = normalizeCustomPresetName(rec.name)
    const prompt = typeof rec.prompt === "string" ? rec.prompt.trim().slice(0, LIMITS.maxPromptChars) : ""
    if (!name || !prompt) continue
    seen.add(rawId)
    list.push({ id: rawId, name, prompt })
  }

  return list
}

function resolvePromptFields<Id extends string>(options: {
  readonly rawPreset: unknown
  readonly hasPreset: boolean
  readonly rawPrompt: unknown
  readonly hasPrompt: boolean
  readonly basePreset: Id | CustomPresetId | "custom"
  readonly basePrompt: string
  readonly customPresets: readonly CustomPromptPreset[]
  readonly findBuiltIn: (id: string) => { readonly prompt: string } | undefined
  readonly defaultPreset: Id
}): { readonly preset: Id | CustomPresetId | "custom"; readonly prompt: string } {
  const findPresetPrompt = (id: string): string | undefined => {
    if (id === "custom") return undefined
    const builtIn = options.findBuiltIn(id)
    if (builtIn) return builtIn.prompt
    return options.customPresets.find((item) => item.id === id)?.prompt
  }

  const normalizeSelection = (value: unknown): { readonly id: Id | CustomPresetId | "custom"; readonly fellBack: boolean } => {
    if (value === "custom") return { id: "custom", fellBack: false }
    if (typeof value === "string" && findPresetPrompt(value) !== undefined) {
      return { id: value as Id | CustomPresetId, fellBack: false }
    }
    return { id: options.defaultPreset, fellBack: true }
  }

  const candidate = options.hasPreset ? options.rawPreset : options.basePreset
  const resolved = normalizeSelection(candidate)
  let preset = resolved.id
  const presetPrompt = findPresetPrompt(preset)

  let prompt: string
  if (options.hasPrompt) {
    prompt = normalizePrompt(options.rawPrompt, presetPrompt ?? options.basePrompt)
  } else if ((options.hasPreset || resolved.fellBack) && presetPrompt !== undefined) {
    prompt = presetPrompt
  } else {
    prompt = options.basePrompt
  }

  if (presetPrompt !== undefined && prompt.trim() !== presetPrompt.trim()) {
    preset = "custom"
  }

  return { preset, prompt }
}

/**
 * 将未知输入与基线配置合并并校正边界：非法值安全退回基线或钳入合法区间。
 * 若显式切换预设且未同时修改正文，则自动带出该预设（内置或自定义）的正文；
 * 若正文与所选预设不一致，自动归类为 "custom"；若所选自定义预设已被删除，自动回落到默认内置预设。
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

  const customReminderPresets = normalizeCustomPresets(src.customReminderPresets, base.customReminderPresets)
  const customSummaryPresets = normalizeCustomPresets(src.customSummaryPresets, base.customSummaryPresets)

  const reminder = resolvePromptFields({
    rawPreset: src.reminderPreset,
    hasPreset: "reminderPreset" in src && src.reminderPreset !== undefined,
    rawPrompt: src.reminderPrompt,
    hasPrompt: "reminderPrompt" in src && typeof src.reminderPrompt === "string",
    basePreset: base.reminderPreset,
    basePrompt: base.reminderPrompt,
    customPresets: customReminderPresets,
    findBuiltIn: findReminderPreset,
    defaultPreset: DEFAULT_REMINDER_PRESET,
  })

  const summary = resolvePromptFields({
    rawPreset: src.summaryPreset,
    hasPreset: "summaryPreset" in src && src.summaryPreset !== undefined,
    rawPrompt: src.summaryPrompt,
    hasPrompt: "summaryPrompt" in src && typeof src.summaryPrompt === "string",
    basePreset: base.summaryPreset,
    basePrompt: base.summaryPrompt,
    customPresets: customSummaryPresets,
    findBuiltIn: findSummaryPreset,
    defaultPreset: DEFAULT_SUMMARY_PRESET,
  })

  return {
    enabled,
    thresholdMode,
    thresholdPercent,
    thresholdTokens,
    cooldownSteps,
    keepRecentMessages,
    reminderPreset: reminder.preset,
    reminderPrompt: reminder.prompt,
    customReminderPresets,
    summaryPreset: summary.preset,
    summaryPrompt: summary.prompt,
    customSummaryPresets,
  }
}

/** 新增一份命名自定义预设并立即选中它。名称或正文为空、或达到数量上限时原样返回。 */
export function addCustomPreset(
  config: ProactiveCompactionConfig,
  kind: PromptKind,
  input: { readonly name: string; readonly prompt: string },
): ProactiveCompactionConfig {
  const existing = kind === "reminder" ? config.customReminderPresets : config.customSummaryPresets
  if (existing.length >= LIMITS.maxCustomPresets) return config
  const name = normalizeCustomPresetName(input.name)
  const prompt = input.prompt.trim().slice(0, LIMITS.maxPromptChars)
  if (!name || !prompt) return config

  const id = createCustomPresetId(existing)
  const nextList: readonly CustomPromptPreset[] = [...existing, { id, name, prompt }]

  if (kind === "reminder") {
    return normalizeConfig({ customReminderPresets: nextList, reminderPreset: id, reminderPrompt: prompt }, config)
  }
  return normalizeConfig({ customSummaryPresets: nextList, summaryPreset: id, summaryPrompt: prompt }, config)
}

/** 更新指定自定义预设的名称和/或正文；若该预设正被选中且正文变化，同步更新当前生效正文。 */
export function updateCustomPreset(
  config: ProactiveCompactionConfig,
  kind: PromptKind,
  id: CustomPresetId,
  patch: { readonly name?: string; readonly prompt?: string },
): ProactiveCompactionConfig {
  const existing = kind === "reminder" ? config.customReminderPresets : config.customSummaryPresets
  const index = existing.findIndex((item) => item.id === id)
  if (index === -1) return config

  const current = existing[index]!
  const nextName = patch.name !== undefined ? normalizeCustomPresetName(patch.name) : current.name
  const nextPrompt =
    patch.prompt !== undefined ? patch.prompt.trim().slice(0, LIMITS.maxPromptChars) : current.prompt
  if (!nextName || !nextPrompt) return config
  if (nextName === current.name && nextPrompt === current.prompt) return config

  const nextList = existing.map((item, i) => (i === index ? { ...item, name: nextName, prompt: nextPrompt } : item))

  if (kind === "reminder") {
    const active = config.reminderPreset === id
    return normalizeConfig(
      active ? { customReminderPresets: nextList, reminderPrompt: nextPrompt } : { customReminderPresets: nextList },
      config,
    )
  }
  const active = config.summaryPreset === id
  return normalizeConfig(
    active ? { customSummaryPresets: nextList, summaryPrompt: nextPrompt } : { customSummaryPresets: nextList },
    config,
  )
}

/** 删除指定自定义预设；若它正被选中，自动回落到默认内置预设。 */
export function deleteCustomPreset(
  config: ProactiveCompactionConfig,
  kind: PromptKind,
  id: CustomPresetId,
): ProactiveCompactionConfig {
  const existing = kind === "reminder" ? config.customReminderPresets : config.customSummaryPresets
  if (!existing.some((item) => item.id === id)) return config

  const nextList = existing.filter((item) => item.id !== id)
  if (kind === "reminder") {
    return normalizeConfig({ customReminderPresets: nextList }, config)
  }
  return normalizeConfig({ customSummaryPresets: nextList }, config)
}

/** 从不可信 RPC 载荷收窄完整配置；字段缺失或类型不对时返回 undefined。 */
export function sanitizeConfigResponse(raw: unknown): ProactiveCompactionConfig | undefined {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return undefined
  const src = raw as Record<string, unknown>

  if (typeof src.enabled !== "boolean") return undefined

  return normalizeConfig(src, DEFAULT_CONFIG)
}
