// 主动压缩的配置契约（服务端自定义插件与自有 Web UI 共用）：
// 字段清单、边界、默认值、JSON Schema、配置比较、局部 patch / 存储快照解析以及提醒/总结两类提示词预设的操作都在这里。
import {
  DEFAULT_REMINDER_PRESET,
  DEFAULT_SUMMARY_PRESET,
  findReminderPreset,
  findSummaryPreset,
  REMINDER_PLACEHOLDERS,
  REMINDER_PRESETS,
  SUMMARY_PRESETS,
  type PromptPreset,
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
export type PromptSelection<K extends PromptKind> = K extends "reminder" ? ReminderPresetSelection : SummaryPresetSelection

export interface ProactiveCompactionConfig {
  /** 总开关，默认关闭；关闭时不注入任何提醒、不向模型暴露主动压缩工具、行为与官方 OpenCode 现状一致。 */
  readonly enabled: boolean
  /** 水位线模式：按模型窗口百分比，或按固定词元数。 */
  readonly thresholdMode: ThresholdMode
  /** 百分比水位（20–85，默认 65；留出官方默认 85% 自动压缩之前的缓冲空间）。 */
  readonly thresholdPercent: number
  /** 绝对词元水位（10_000–1_000_000，默认 100_000）。 */
  readonly thresholdTokens: number
  /** 影分身提醒水位线模式：仅在影分身模式开启的根会话生效；按窗口百分比或固定词元数。 */
  readonly shadowCloneThresholdMode: ThresholdMode
  /** 影分身提醒百分比水位（5–85，默认 20）。 */
  readonly shadowCloneThresholdPercent: number
  /** 影分身提醒绝对词元水位（10_000–1_000_000，默认 200_000）。 */
  readonly shadowCloneThresholdTokens: number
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
  shadowCloneThresholdPercent: { min: 5, max: 85, default: 20 },
  shadowCloneThresholdTokens: { min: 10_000, max: 1_000_000, default: 200_000 },
  cooldownSteps: { min: 1, max: 50, default: 5 },
  keepRecentMessages: { min: 0, max: 30, default: 4 },
  maxPromptChars: 8_000,
  maxCustomPresets: 30,
  maxCustomPresetNameChars: 60,
} as const

type PromptKindInfo = {
  readonly builtInPresets: readonly PromptPreset[]
  readonly defaultPreset: string
  readonly findBuiltIn: (id: string) => PromptPreset | undefined
  readonly placeholders: readonly string[]
}

const PROMPT_KIND_ORDER = ["reminder", "summary"] as const satisfies readonly PromptKind[]

const PROMPT_KINDS: Record<PromptKind, PromptKindInfo> = {
  reminder: {
    builtInPresets: REMINDER_PRESETS,
    defaultPreset: DEFAULT_REMINDER_PRESET,
    findBuiltIn: findReminderPreset,
    placeholders: REMINDER_PLACEHOLDERS,
  },
  summary: {
    builtInPresets: SUMMARY_PRESETS,
    defaultPreset: DEFAULT_SUMMARY_PRESET,
    findBuiltIn: findSummaryPreset,
    placeholders: [],
  },
}

const defaultPromptFor = (kind: PromptKind): string => {
  const info = PROMPT_KINDS[kind]
  return info.findBuiltIn(info.defaultPreset)!.prompt
}

type ConfigKey = keyof ProactiveCompactionConfig

const CUSTOM_PRESET_JSON_SCHEMA = {
  type: "object",
  properties: {
    id: { type: "string" },
    name: { type: "string" },
    prompt: { type: "string" },
  },
  required: ["id", "name", "prompt"],
  additionalProperties: false,
} as const

type FieldBase = {
  readonly promptKind?: PromptKind
}

type ConfigFieldDefinition =
  | (FieldBase & { readonly kind: "boolean"; readonly default: boolean })
  | (FieldBase & { readonly kind: "enum"; readonly values: readonly string[]; readonly default: string })
  | (FieldBase & { readonly kind: "int"; readonly min: number; readonly max: number; readonly default: number })
  | (FieldBase & { readonly kind: "presetSelection"; readonly default: string })
  | (FieldBase & { readonly kind: "prompt"; readonly default: string })
  | (FieldBase & { readonly kind: "customPresets"; readonly default: readonly CustomPromptPreset[] })

/**
 * 配置字段的唯一清单：字段增删必须同时改这里与 ProactiveCompactionConfig，类型检查会要求两边一致；
 * 默认值、JSON Schema 和比较都从这份描述派生。
 */
const CONFIG_FIELDS = {
  enabled: {
    kind: "boolean",
    default: false,
  },
  thresholdMode: {
    kind: "enum",
    values: ["percent", "tokens"],
    default: "percent",
  },
  thresholdPercent: {
    kind: "int",
    min: LIMITS.thresholdPercent.min,
    max: LIMITS.thresholdPercent.max,
    default: LIMITS.thresholdPercent.default,
  },
  thresholdTokens: {
    kind: "int",
    min: LIMITS.thresholdTokens.min,
    max: LIMITS.thresholdTokens.max,
    default: LIMITS.thresholdTokens.default,
  },
  shadowCloneThresholdMode: {
    kind: "enum",
    values: ["percent", "tokens"],
    default: "percent",
  },
  shadowCloneThresholdPercent: {
    kind: "int",
    min: LIMITS.shadowCloneThresholdPercent.min,
    max: LIMITS.shadowCloneThresholdPercent.max,
    default: LIMITS.shadowCloneThresholdPercent.default,
  },
  shadowCloneThresholdTokens: {
    kind: "int",
    min: LIMITS.shadowCloneThresholdTokens.min,
    max: LIMITS.shadowCloneThresholdTokens.max,
    default: LIMITS.shadowCloneThresholdTokens.default,
  },
  cooldownSteps: {
    kind: "int",
    min: LIMITS.cooldownSteps.min,
    max: LIMITS.cooldownSteps.max,
    default: LIMITS.cooldownSteps.default,
  },
  keepRecentMessages: {
    kind: "int",
    min: LIMITS.keepRecentMessages.min,
    max: LIMITS.keepRecentMessages.max,
    default: LIMITS.keepRecentMessages.default,
  },
  reminderPreset: {
    kind: "presetSelection",
    promptKind: "reminder",
    default: PROMPT_KINDS.reminder.defaultPreset,
  },
  reminderPrompt: {
    kind: "prompt",
    promptKind: "reminder",
    default: defaultPromptFor("reminder"),
  },
  customReminderPresets: {
    kind: "customPresets",
    promptKind: "reminder",
    default: [] as readonly CustomPromptPreset[],
  },
  summaryPreset: {
    kind: "presetSelection",
    promptKind: "summary",
    default: PROMPT_KINDS.summary.defaultPreset,
  },
  summaryPrompt: {
    kind: "prompt",
    promptKind: "summary",
    default: defaultPromptFor("summary"),
  },
  customSummaryPresets: {
    kind: "customPresets",
    promptKind: "summary",
    default: [] as readonly CustomPromptPreset[],
  },
} as const satisfies Record<ConfigKey, ConfigFieldDefinition>

export const CONFIG_FIELD_KEYS = Object.keys(CONFIG_FIELDS) as ConfigKey[]

export const DEFAULT_CONFIG: ProactiveCompactionConfig = Object.fromEntries(
  CONFIG_FIELD_KEYS.map((key) => [key, CONFIG_FIELDS[key].default]),
) as unknown as ProactiveCompactionConfig

function configFieldSchema(field: ConfigFieldDefinition): Readonly<Record<string, unknown>> {
  if (field.kind === "boolean") return { type: "boolean" }
  if (field.kind === "enum") return { type: "string", enum: field.values }
  if (field.kind === "int") return { type: "number" }
  if (field.kind === "presetSelection" || field.kind === "prompt") return { type: "string" }
  if (field.kind === "customPresets") return { type: "array", items: CUSTOM_PRESET_JSON_SCHEMA }

  const exhaustive: never = field
  throw new Error(`unhandled config field kind: ${String(exhaustive)}`)
}

export const CONFIG_JSON_SCHEMA = {
  type: "object",
  properties: Object.fromEntries(
    CONFIG_FIELD_KEYS.map((key) => [key, configFieldSchema(CONFIG_FIELDS[key] as ConfigFieldDefinition)]),
  ),
  required: [...CONFIG_FIELD_KEYS],
  additionalProperties: false,
} as const

type PromptSlotKeys = {
  preset: ConfigKey
  prompt: ConfigKey
  customPresets: ConfigKey
}

const PROMPT_SLOT_KEYS = (() => {
  const slots: Partial<Record<PromptKind, Partial<PromptSlotKeys>>> = {}

  for (const key of CONFIG_FIELD_KEYS) {
    const field: ConfigFieldDefinition = CONFIG_FIELDS[key]
    if (!field.promptKind) continue
    const slot = slots[field.promptKind] ?? {}
    slots[field.promptKind] = slot
    if (field.kind === "presetSelection") slot.preset = key
    else if (field.kind === "prompt") slot.prompt = key
    else if (field.kind === "customPresets") slot.customPresets = key
  }

  const result = {} as Record<PromptKind, PromptSlotKeys>
  for (const kind of PROMPT_KIND_ORDER) {
    const slot = slots[kind]
    if (!slot?.preset || !slot.prompt || !slot.customPresets) throw new Error(`missing prompt fields for ${kind}`)
    result[kind] = { preset: slot.preset, prompt: slot.prompt, customPresets: slot.customPresets }
  }
  return result
})()

export type PromptSlotView = {
  readonly preset: string
  readonly prompt: string
  readonly customPresets: readonly CustomPromptPreset[]
  readonly activeCustomPreset: CustomPromptPreset | undefined
  readonly canCreateCustom: boolean
  readonly isDefaultPreset: boolean
  readonly isLegacyCustom: boolean
  readonly defaultPreset: string
  readonly placeholders: readonly string[]
}

export function promptSlot(config: ProactiveCompactionConfig, kind: PromptKind): PromptSlotView {
  const keys = PROMPT_SLOT_KEYS[kind]
  const preset = config[keys.preset] as string
  const prompt = config[keys.prompt] as string
  const customPresets = config[keys.customPresets] as readonly CustomPromptPreset[]
  const info = PROMPT_KINDS[kind]

  return {
    preset,
    prompt,
    customPresets,
    activeCustomPreset: customPresets.find((item) => item.id === preset),
    canCreateCustom: customPresets.length < LIMITS.maxCustomPresets,
    isDefaultPreset: preset === info.defaultPreset,
    isLegacyCustom: preset === "custom",
    defaultPreset: info.defaultPreset,
    placeholders: info.placeholders,
  }
}

export type PromptPresetOption<V extends string = string> = {
  readonly value: V
  readonly label: string
  readonly group: string
}

export type PromptPresetOptionLabels = {
  readonly customGroup: string
  readonly builtInGroup: string
  readonly custom: string
  readonly builtIn: (kind: PromptKind, id: string) => string
}

/** 某一种提示词（提醒/总结）下拉框的选项：自定义、内置与兼容旧数据的未命名 custom。 */
export function promptPresetOptions<K extends PromptKind>(
  config: ProactiveCompactionConfig,
  kind: K,
  labels: PromptPresetOptionLabels,
): PromptPresetOption<PromptSelection<K>>[] {
  const view = promptSlot(config, kind)
  const customGroup = view.customPresets.length > 0 ? labels.customGroup : ""
  const builtInGroup = view.customPresets.length > 0 ? labels.builtInGroup : ""
  const options: PromptPresetOption<PromptSelection<K>>[] = [
    ...view.customPresets.map((item) => ({
      value: item.id as PromptSelection<K>,
      label: item.name,
      group: customGroup,
    })),
    ...PROMPT_KINDS[kind].builtInPresets.map((item) => ({
      value: item.id as PromptSelection<K>,
      label: labels.builtIn(kind, item.id),
      group: builtInGroup,
    })),
  ]

  if (view.preset === "custom") {
    options.unshift({
      value: "custom" as PromptSelection<K>,
      label: labels.custom,
      group: customGroup,
    })
  }
  return options
}

export type PromptPresetSourceLabels = {
  readonly custom: (name: string) => string
  readonly builtIn: (source: string) => string
  readonly fallback: string
}

/** 当前选中预设的来源说明（自定义、内置或兼容旧数据的自定义提示词）。 */
export function promptPresetSourceNote(
  config: ProactiveCompactionConfig,
  kind: PromptKind,
  labels: PromptPresetSourceLabels,
): string {
  const view = promptSlot(config, kind)
  if (view.activeCustomPreset) return labels.custom(view.activeCustomPreset.name)
  const preset = PROMPT_KINDS[kind].findBuiltIn(view.preset)
  return preset ? labels.builtIn(preset.source) : labels.fallback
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

function resolvePromptFields(options: {
  readonly rawPreset: unknown
  readonly hasPreset: boolean
  readonly rawPrompt: unknown
  readonly hasPrompt: boolean
  readonly basePreset: string
  readonly basePrompt: string
  readonly customPresets: readonly CustomPromptPreset[]
  readonly findBuiltIn: (id: string) => { readonly prompt: string } | undefined
  readonly defaultPreset: string
}): { readonly preset: string; readonly prompt: string } {
  const findPresetPrompt = (id: string): string | undefined => {
    if (id === "custom") return undefined
    const builtIn = options.findBuiltIn(id)
    if (builtIn) return builtIn.prompt
    return options.customPresets.find((item) => item.id === id)?.prompt
  }

  const normalizeSelection = (value: unknown): { readonly id: string; readonly fellBack: boolean } => {
    if (value === "custom") return { id: "custom", fellBack: false }
    if (typeof value === "string" && findPresetPrompt(value) !== undefined) {
      return { id: value, fellBack: false }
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

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value)

function resolveConfig(raw: unknown, base: ProactiveCompactionConfig): ProactiveCompactionConfig {
  const src = isRecord(raw) ? raw : {}
  const resolved = { ...base } as Record<ConfigKey, unknown>

  for (const key of CONFIG_FIELD_KEYS) {
    const field = CONFIG_FIELDS[key]
    if (field.kind === "presetSelection" || field.kind === "prompt") continue
    const rawValue = src[key]

    if (field.kind === "boolean") {
      resolved[key] = typeof rawValue === "boolean" ? rawValue : base[key]
    } else if (field.kind === "enum") {
      resolved[key] =
        typeof rawValue === "string" && (field.values as readonly string[]).includes(rawValue) ? rawValue : base[key]
    } else if (field.kind === "int") {
      resolved[key] = clampInt(rawValue, base[key] as number, field.min, field.max)
    } else if (field.kind === "customPresets") {
      resolved[key] = normalizeCustomPresets(rawValue, base[key] as readonly CustomPromptPreset[])
    } else {
      const exhaustive: never = field
      throw new Error(`unhandled config field kind: ${String(exhaustive)}`)
    }
  }

  for (const kind of PROMPT_KIND_ORDER) {
    const slot = PROMPT_SLOT_KEYS[kind]
    const prompt = resolvePromptFields({
      rawPreset: src[slot.preset],
      hasPreset: slot.preset in src && src[slot.preset] !== undefined,
      rawPrompt: src[slot.prompt],
      hasPrompt: slot.prompt in src && typeof src[slot.prompt] === "string",
      basePreset: base[slot.preset] as string,
      basePrompt: base[slot.prompt] as string,
      customPresets: resolved[slot.customPresets] as readonly CustomPromptPreset[],
      findBuiltIn: PROMPT_KINDS[kind].findBuiltIn,
      defaultPreset: PROMPT_KINDS[kind].defaultPreset,
    })
    resolved[slot.preset] = prompt.preset
    resolved[slot.prompt] = prompt.prompt
  }

  return resolved as unknown as ProactiveCompactionConfig
}

/** 解析存储里的配置快照：缺失或损坏的字段按默认值与边界校正。 */
export function parseStoredConfig(raw: unknown): ProactiveCompactionConfig {
  return resolveConfig(raw, DEFAULT_CONFIG)
}

/** 把局部 patch 应用到基线配置：未出现的字段保持基线值。 */
export function applyConfigPatch(base: ProactiveCompactionConfig, patch: unknown): ProactiveCompactionConfig {
  return resolveConfig(patch, base)
}

function valuesEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    return a.every((item, index) => valuesEqual(item, b[index]))
  }
  if (isRecord(a) && isRecord(b)) {
    const keys = Object.keys(a)
    if (keys.length !== Object.keys(b).length) return false
    return keys.every((key) => Object.prototype.hasOwnProperty.call(b, key) && valuesEqual(a[key], b[key]))
  }
  return false
}

/** 比较完整配置；比较的字段来自 CONFIG_FIELD_KEYS，新增字段不会静默漏掉。 */
export function sameConfig(a: ProactiveCompactionConfig, b: ProactiveCompactionConfig): boolean {
  return CONFIG_FIELD_KEYS.every((key) => valuesEqual(a[key], b[key]))
}

/** 新增一份命名自定义预设并立即选中它。名称或正文为空、或达到数量上限时原样返回。 */
export function addCustomPreset(
  config: ProactiveCompactionConfig,
  kind: PromptKind,
  input: { readonly name: string; readonly prompt: string },
): ProactiveCompactionConfig {
  const keys = PROMPT_SLOT_KEYS[kind]
  const existing = config[keys.customPresets] as readonly CustomPromptPreset[]
  if (existing.length >= LIMITS.maxCustomPresets) return config
  const name = normalizeCustomPresetName(input.name)
  const prompt = input.prompt.trim().slice(0, LIMITS.maxPromptChars)
  if (!name || !prompt) return config

  const id = createCustomPresetId(existing)
  const nextList: readonly CustomPromptPreset[] = [...existing, { id, name, prompt }]
  return applyConfigPatch(config, {
    [keys.customPresets]: nextList,
    [keys.preset]: id,
    [keys.prompt]: prompt,
  })
}

/** 更新指定自定义预设的名称和/或正文；若该预设正被选中且正文变化，同步更新当前生效正文。 */
export function updateCustomPreset(
  config: ProactiveCompactionConfig,
  kind: PromptKind,
  id: CustomPresetId,
  patch: { readonly name?: string; readonly prompt?: string },
): ProactiveCompactionConfig {
  const keys = PROMPT_SLOT_KEYS[kind]
  const existing = config[keys.customPresets] as readonly CustomPromptPreset[]
  const index = existing.findIndex((item) => item.id === id)
  if (index === -1) return config

  const current = existing[index]!
  const nextName = patch.name !== undefined ? normalizeCustomPresetName(patch.name) : current.name
  const nextPrompt =
    patch.prompt !== undefined ? patch.prompt.trim().slice(0, LIMITS.maxPromptChars) : current.prompt
  if (!nextName || !nextPrompt) return config
  if (nextName === current.name && nextPrompt === current.prompt) return config

  const nextList = existing.map((item, i) => (i === index ? { ...item, name: nextName, prompt: nextPrompt } : item))
  const update: Record<string, unknown> = { [keys.customPresets]: nextList }
  if (config[keys.preset] === id) update[keys.prompt] = nextPrompt
  return applyConfigPatch(config, update)
}

/** 删除指定自定义预设；若它正被选中，自动回落到默认内置预设。 */
export function deleteCustomPreset(
  config: ProactiveCompactionConfig,
  kind: PromptKind,
  id: CustomPresetId,
): ProactiveCompactionConfig {
  const keys = PROMPT_SLOT_KEYS[kind]
  const existing = config[keys.customPresets] as readonly CustomPromptPreset[]
  if (!existing.some((item) => item.id === id)) return config

  return applyConfigPatch(config, { [keys.customPresets]: existing.filter((item) => item.id !== id) })
}

/** 选择某一种提示词的预设（内置或自定义）；未同时给正文时由补丁解析带出预设正文。 */
export function selectPromptPreset(
  config: ProactiveCompactionConfig,
  kind: PromptKind,
  preset: string,
): ProactiveCompactionConfig {
  return applyConfigPatch(config, { [PROMPT_SLOT_KEYS[kind].preset]: preset })
}

/** 恢复某一种提示词的默认内置预设。 */
export function resetPromptPreset(config: ProactiveCompactionConfig, kind: PromptKind): ProactiveCompactionConfig {
  return selectPromptPreset(config, kind, PROMPT_KINDS[kind].defaultPreset)
}

/** 从不可信 RPC 载荷收窄完整配置；字段缺失或类型不对时返回 undefined。 */
export function sanitizeConfigResponse(raw: unknown): ProactiveCompactionConfig | undefined {
  if (!isRecord(raw)) return undefined
  if (typeof raw.enabled !== "boolean") return undefined

  return parseStoredConfig(raw)
}
