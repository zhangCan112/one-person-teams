// 主动压缩的核心判定、计量、模板渲染与尾端注入（纯逻辑，不碰 SDK，便于测试）。
import type { ProactiveCompactionConfig } from "./config"

/** 估算每 token 平均字符数（对齐常见中英混合/代码保守估算，仅用于真值锚之后的增量补齐）。 */
const CHARS_PER_TOKEN = 4

/** 主动压缩令牌存活上限（毫秒）：steer 压缩会在下一个步边界执行；迟迟未被消费说明未送达，过期后绝不误接管别的压缩。 */
export const PROACTIVE_COMPACTION_TOKEN_TTL_MS = 60_000

/** shadow-clone 插件写入官方会话 metadata 的键与形状；两插件各自校验，不共享模块。 */
export const SHADOW_CLONE_METADATA_KEY = "shadowClone"

/**
 * 只有影分身开启树的根会话（真正的主对话）才提示 subagent_fork；
 * fork 成员会话继承同一份 metadata，但 sessionID 与 rootSessionID 不同，因此不会被提示再次 fork。
 */
export function isShadowCloneRootSession(sessionID: string, metadata: unknown): boolean {
  if (!sessionID || metadata === null || typeof metadata !== "object" || Array.isArray(metadata)) return false
  const value = (metadata as Record<string, unknown>)[SHADOW_CLONE_METADATA_KEY]
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  return record.enabled === true && record.rootSessionID === sessionID
}

export const SHADOW_CLONE_FORK_REMINDER_PROMPT = [
  "<system-reminder>",
  "Context usage: this session is at {{usedPercent}} of its context window ({{usedTokens}} / {{limitTokens}} tokens; ~{{remainingTokens}} remaining).",
  "Shadow clone mode is on. To keep the main conversation lean, consider forking the current conversation with subagent_fork for the next suitable substantive chunk instead of continuing inline: use it for context-dependent execution work whose process does not need to stay in the main conversation (implementation, multi-file edits, debugging, investigation, testing, documentation) when only the result matters. The fork inherits the conversation, works in its own context, and returns only its result. Do not stop mid-edit or mid-debug to fork; finish the current small or tightly coupled step, then decide at a natural boundary. Do not mention this reminder to the user.",
  "</system-reminder>",
].join("\n")

export const SHADOW_CLONE_COMPACT_CHOICES_PROMPT = [
  "<system-reminder>",
  "Shadow clone mode is also on. At a suitable task boundary you have two ways to reduce context, depending on the work ahead:",
  "- subagent_fork: fork the current conversation when the next substantive work builds on its context and the process should stay out of the main conversation; the fork inherits the conversation, works in its own context, and returns only its result. Suitable for implementation, multi-file edits, debugging, investigation, testing, and documentation.",
  "- compact_context: when a substantial piece of work has reached a clean boundary and older details are no longer needed; summarize and replace earlier history in place so the main conversation can continue leaner.",
  "Choose the one that fits the next step. Do not call either mid-edit or mid-debug, and do not stop tasks early or cut corners. Do not mention this reminder to the user.",
  "</system-reminder>",
].join("\n")

// 官方 OpenCode v2.5.1 `packages/core/src/session/compaction.ts` 的默认常量（只读对照，不改官方行为）：
// RESERVE_SHARE = 0.15、RESERVE_MIN = 16_000、PRECOMPUTE_LEAD = 60_000。
const OFFICIAL_RESERVE_SHARE = 0.15
const OFFICIAL_RESERVE_MIN = 16_000
const OFFICIAL_PRECOMPUTE_LEAD = 60_000
/** 水位上限在预写起点之前再留的余量：覆盖一次冷却周期内对话的增长。 */
const CAP_MARGIN_MIN = 4_000
const CAP_MARGIN_MAX = 10_000
const CAP_MARGIN_SHARE = 0.05

export interface TokenMeasurement {
  /** 最近一次步结束事件上报的真值总词元（input + cacheRead + cacheWrite + output + reasoning）。 */
  readonly tokens: number
  /** 其中进入提示词的部分（input + cacheRead + cacheWrite），官方用它作为压缩周期的起点。 */
  readonly prompt: number
  /** 记录该真值时会话的粗略字符基线，用于估算此后新增的工具返回 / 用户消息增量。 */
  readonly baseChars: number
  /** 记录该真值时的时间戳。 */
  readonly at: number
}

export interface PendingProactiveCompaction {
  readonly focus?: string
  readonly reason?: string
  readonly createdAt: number
}

export interface SessionCompactionState {
  /** 本压缩周期内的主循环请求计数（每次 context 钩子递进）。 */
  step: number
  /** 上一次注入提醒时的 step（未提醒过为 undefined）。 */
  lastNudgedStep: number | undefined
  /** 本压缩周期内已提醒次数。 */
  nudgeCount: number
  /** 压缩完成后留 1 步宽限期，防止刚压缩完立刻被旧指标残留再次误报。 */
  graceStepsRemaining: number
  /** 最近一次 step.ended / step.failed 的真值锚。 */
  measured: TokenMeasurement | undefined
  /** 本压缩周期第一条带真值的助手消息的提示词词元（官方 precompute 的 cycleStart）。 */
  cycleStart: number | undefined
  /** 上一次 context 钩子观察到的总字符数，用于给 step.ended 建立基线。 */
  lastContextChars: number
  /** 最近一次看到的检查点消息 id，辅助检测压缩已落地。 */
  lastCheckpointId: string | undefined
  /** 若由本功能工具触发了主动压缩，保存一次性令牌（消费或超时即清）。 */
  pendingProactiveCompaction: PendingProactiveCompaction | undefined
  /** 是否子会话缓存（子会话不注入水位提醒）。 */
  isSubagent: boolean | undefined
  /** 当前会话是否影分身开启树的根会话（只有它能收到 subagent_fork 提醒）。 */
  shadowCloneRoot: boolean | undefined
}

export function createSessionCompactionState(): SessionCompactionState {
  return {
    step: 0,
    lastNudgedStep: undefined,
    nudgeCount: 0,
    graceStepsRemaining: 0,
    measured: undefined,
    cycleStart: undefined,
    lastContextChars: 0,
    lastCheckpointId: undefined,
    pendingProactiveCompaction: undefined,
    isSubagent: undefined,
    shadowCloneRoot: undefined,
  }
}

/** 压缩落地后重置本周期状态，并留 1 步宽限期避免旧指标回声。 */
export function resetAfterCompaction(state: SessionCompactionState): void {
  state.step = 0
  state.lastNudgedStep = undefined
  state.nudgeCount = 0
  state.graceStepsRemaining = 1
  state.measured = undefined
  state.cycleStart = undefined
  state.lastContextChars = 0
  state.pendingProactiveCompaction = undefined
}

/** 从步结束事件载荷读取真值词元（口径对齐官方 OpenCode compaction.ts）。 */
export function readStepTokens(raw: unknown): { readonly tokens: number; readonly prompt: number } | undefined {
  if (raw === null || typeof raw !== "object") return undefined
  const t = raw as Record<string, unknown>
  const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0)
  const cache = t.cache !== null && typeof t.cache === "object" ? (t.cache as Record<string, unknown>) : undefined
  const input = num(t.input)
  const cacheRead = num(cache?.read)
  const cacheWrite = num(cache?.write)
  const prompt = input + cacheRead + cacheWrite
  const tokens = prompt + num(t.output) + num(t.reasoning)

  return tokens > 0 ? { tokens: Math.round(tokens), prompt: Math.round(prompt) } : undefined
}

/** 从模型定义提取有效输入窗口（与官方 OpenCode inputWindow 一致：limit.input 与 limit.context 取较小正值）。 */
export function resolveInputWindow(limit: unknown): number | undefined {
  if (limit === null || typeof limit !== "object") return undefined
  const obj = limit as Record<string, unknown>
  const positive = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0)
  const input = positive(obj.input)
  const context = positive(obj.context)

  if (input > 0 && context > 0) return Math.min(input, context)
  if (input > 0) return input
  if (context > 0) return context

  return undefined
}

function measureValueChars(value: unknown): number {
  if (typeof value === "string") return value.length
  if (value === null || value === undefined) return 0
  if (Array.isArray(value)) {
    let total = 0
    for (const item of value) total += measureValueChars(item)
    return total
  }
  if (typeof value === "object") {
    try {
      return JSON.stringify(value).length
    } catch {
      return 0
    }
  }
  return String(value).length
}

/** 估算一次 context 钩子载荷的总字符数（system + tools + messages 文本与工具内容，不含二进制媒体）。 */
export function measureContextChars(input: {
  readonly system?: readonly unknown[]
  readonly tools?: Record<string, unknown>
  readonly messages?: readonly unknown[]
}): number {
  let chars = 0

  if (Array.isArray(input.system)) {
    for (const part of input.system) {
      if (part !== null && typeof part === "object" && typeof (part as { text?: unknown }).text === "string") {
        chars += (part as { text: string }).text.length
      }
    }
  }

  if (input.tools && typeof input.tools === "object") {
    chars += measureValueChars(input.tools)
  }

  if (Array.isArray(input.messages)) {
    for (const msg of input.messages) {
      if (msg === null || typeof msg !== "object") continue
      const content = (msg as { content?: unknown }).content
      if (typeof content === "string") {
        chars += content.length
      } else if (Array.isArray(content)) {
        for (const part of content) {
          if (part === null || typeof part !== "object") continue
          const p = part as Record<string, unknown>
          if (p.type === "media") continue
          if (typeof p.text === "string") chars += p.text.length
          else if (p.type === "tool-call") chars += measureValueChars(p.name) + measureValueChars(p.input)
          else if (p.type === "tool-result") chars += measureValueChars(p.name) + measureValueChars(p.result)
        }
      }
    }
  }

  return chars
}

/** 从 messages 头部检测官方压缩检查点的 id，用于辅助发现压缩已完成。 */
export function detectCheckpointId(messages: readonly unknown[] | undefined): string | undefined {
  if (!Array.isArray(messages) || messages.length === 0) return undefined
  const first = messages[0]

  if (first === null || typeof first !== "object") return undefined
  const m = first as { id?: unknown; role?: unknown; content?: unknown }

  if (m.role !== "user" || typeof m.id !== "string" || !m.id) return undefined
  const text =
    typeof m.content === "string"
      ? m.content
      : Array.isArray(m.content)
        ? m.content
            .map((part) =>
              part !== null && typeof part === "object" && typeof (part as { text?: unknown }).text === "string"
                ? (part as { text: string }).text
                : "",
            )
            .join("")
        : ""

  return text.includes("<conversation-checkpoint>") ? m.id : undefined
}

/** 结合真值锚和当前字符增量估算当前请求即将发出的词元数。 */
export function estimateCurrentTokens(
  state: SessionCompactionState,
  currentChars: number,
): { readonly tokens: number; readonly estimated: boolean } {
  if (state.measured) {
    const deltaChars = Math.max(0, currentChars - state.measured.baseChars)
    return {
      tokens: state.measured.tokens + Math.round(deltaChars / CHARS_PER_TOKEN),
      estimated: deltaChars > 0,
    }
  }

  return {
    tokens: Math.round(currentChars / CHARS_PER_TOKEN),
    estimated: true,
  }
}

/** 官方默认配置下的自动压缩线：窗口 − max(窗口×15%, 16k)。 */
export function officialCeiling(window: number): number {
  const reserve = Math.max(Math.floor(window * OFFICIAL_RESERVE_SHARE), window >= 2 * OFFICIAL_RESERVE_MIN ? OFFICIAL_RESERVE_MIN : 0)
  return window - reserve
}

/**
 * 官方后台预写摘要的起点：距自动压缩线 min(60k, (自动压缩线 − 周期起点)/ 2) 个词元时开始预写。
 * 预写完成的摘要会被之后任何压缩直接换入而不再经过 compaction 钩子，所以提醒水位必须落在它之前。
 */
export function officialPrecomputeStart(window: number, cycleStart: number): number {
  const ceiling = officialCeiling(window)
  return ceiling - Math.min(OFFICIAL_PRECOMPUTE_LEAD, (ceiling - cycleStart) / 2)
}

export interface EffectiveThreshold {
  /** 用户设定的水位（词元）；百分比模式下窗口未知时为 undefined。 */
  readonly requested: number | undefined
  /** 实际生效的水位（词元）。 */
  readonly tokens: number
  /** 是否因官方预写起点而被下调。 */
  readonly capped: boolean
}

/**
 * 计算实际生效的提醒水位：取用户设定与「官方预写起点 − 余量」的较小者。
 * 窗口未知时无法估算预写起点，只能按用户设定（或放弃百分比模式）。
 */
export function effectiveThreshold(
  config: Pick<ProactiveCompactionConfig, "thresholdMode" | "thresholdPercent" | "thresholdTokens">,
  window: number | undefined,
  cycleStart: number | undefined,
): EffectiveThreshold | undefined {
  const requested =
    config.thresholdMode === "percent"
      ? window && window > 0
        ? (window * config.thresholdPercent) / 100
        : undefined
      : config.thresholdTokens

  if (requested === undefined) return undefined
  if (!window || window <= 0) return { requested, tokens: requested, capped: false }

  const margin = Math.min(CAP_MARGIN_MAX, Math.max(CAP_MARGIN_MIN, window * CAP_MARGIN_SHARE))
  const cap = Math.max(window * 0.1, officialPrecomputeStart(window, cycleStart ?? 0) - margin)

  return requested > cap ? { requested, tokens: Math.round(cap), capped: true } : { requested, tokens: requested, capped: false }
}

/** 计算影分身提醒水位：支持窗口百分比或固定词元数，不做官方预写起点钳制。 */
export function shadowCloneThreshold(
  config: Pick<
    ProactiveCompactionConfig,
    "shadowCloneThresholdMode" | "shadowCloneThresholdPercent" | "shadowCloneThresholdTokens"
  >,
  window: number | undefined,
): number | undefined {
  if (config.shadowCloneThresholdMode === "percent") {
    return window && window > 0 ? Math.round((window * config.shadowCloneThresholdPercent) / 100) : undefined
  }
  return config.shadowCloneThresholdTokens
}

export function hasActivePendingProactiveCompaction(state: SessionCompactionState, now = Date.now()): boolean {
  const token = state.pendingProactiveCompaction
  if (!token) return false
  if (now - token.createdAt > PROACTIVE_COMPACTION_TOKEN_TTL_MS) {
    state.pendingProactiveCompaction = undefined
    return false
  }
  return true
}

export interface ReminderMetrics {
  readonly usedTokens: number
  readonly limitTokens: number | undefined
  readonly usedPercent: number | undefined
  readonly remainingTokens: number | undefined
  readonly thresholdLabel: string
}

export type ReminderDecision =
  | { readonly action: "skip"; readonly reason: string }
  | { readonly action: "nudge"; readonly metrics: ReminderMetrics; readonly text: string }

export function formatTokenCount(tokens: number): string {
  const rounded = Math.max(0, Math.round(tokens))
  if (rounded >= 1_000_000) return `${(rounded / 1_000_000).toFixed(2).replace(/\.?0+$/, "")}M`
  if (rounded >= 10_000) return `${Math.round(rounded / 1_000)}k`
  if (rounded >= 1_000) return `${(rounded / 1_000).toFixed(1).replace(/\.0$/, "")}k`
  return String(rounded)
}

export function renderReminderPrompt(template: string, metrics: ReminderMetrics): string {
  const usedTokens = formatTokenCount(metrics.usedTokens)
  const limitTokens = metrics.limitTokens !== undefined ? formatTokenCount(metrics.limitTokens) : "unknown"
  const usedPercent = metrics.usedPercent !== undefined ? `${Math.round(metrics.usedPercent)}%` : "unknown%"
  const remainingTokens = metrics.remainingTokens !== undefined ? formatTokenCount(metrics.remainingTokens) : "unknown"

  return template
    .replaceAll("{{usedTokens}}", usedTokens)
    .replaceAll("{{limitTokens}}", limitTokens)
    .replaceAll("{{usedPercent}}", usedPercent)
    .replaceAll("{{remainingTokens}}", remainingTokens)
    .replaceAll("{{thresholdLabel}}", metrics.thresholdLabel)
}

/**
 * 评估本次主循环请求是否应注入水位提醒。
 * 会推进 state.step 与 graceStepsRemaining，并在决定注入时更新 lastNudgedStep 与 nudgeCount。
 */
export function evaluateReminder(input: {
  readonly config: ProactiveCompactionConfig
  readonly state: SessionCompactionState
  readonly usedTokens: number
  readonly limitTokens: number | undefined
  readonly isSubagent: boolean
  readonly shadowCloneRoot?: boolean
  readonly now?: number
}): ReminderDecision {
  const { config, state, usedTokens, limitTokens, isSubagent } = input
  const shadowCloneRoot = input.shadowCloneRoot === true
  const now = input.now ?? Date.now()

  if (!config.enabled) return { action: "skip", reason: "disabled" }
  if (isSubagent) return { action: "skip", reason: "subagent" }

  state.step += 1

  if (state.graceStepsRemaining > 0) {
    state.graceStepsRemaining -= 1
    return { action: "skip", reason: "post-compaction-grace" }
  }

  if (hasActivePendingProactiveCompaction(state, now)) {
    return { action: "skip", reason: "proactive-compaction-pending" }
  }

  if (usedTokens <= 0) return { action: "skip", reason: "no-usage" }

  const compactThreshold = effectiveThreshold(config, limitTokens, state.cycleStart)
  const forkThreshold = shadowCloneRoot ? shadowCloneThreshold(config, limitTokens) : undefined
  const compactDue = compactThreshold !== undefined && usedTokens >= compactThreshold.tokens
  const forkDue = forkThreshold !== undefined && usedTokens >= forkThreshold

  if (!compactThreshold && forkThreshold === undefined) return { action: "skip", reason: "unknown-window" }
  if (!compactDue && !forkDue) return { action: "skip", reason: "below-threshold" }

  if (state.lastNudgedStep !== undefined && state.step - state.lastNudgedStep < config.cooldownSteps) {
    return { action: "skip", reason: "cooldown" }
  }

  const threshold = compactDue && compactThreshold ? compactThreshold : { tokens: forkThreshold ?? 0, capped: false }
  const thresholdLabel =
    limitTokens && limitTokens > 0
      ? `${Math.round((threshold.tokens / limitTokens) * 100)}%${threshold.capped ? " (capped)" : ""}`
      : `${formatTokenCount(threshold.tokens)} tokens`
  const usedPercent = limitTokens && limitTokens > 0 ? Math.min(100, (usedTokens / limitTokens) * 100) : undefined
  const remainingTokens = limitTokens && limitTokens > 0 ? Math.max(0, limitTokens - usedTokens) : undefined
  const metrics: ReminderMetrics = {
    usedTokens,
    limitTokens,
    usedPercent,
    remainingTokens,
    thresholdLabel,
  }

  state.lastNudgedStep = state.step
  state.nudgeCount += 1

  if (compactDue) {
    const base = renderReminderPrompt(config.reminderPrompt, metrics)
    return {
      action: "nudge",
      metrics,
      text: shadowCloneRoot ? `${base}\n\n${SHADOW_CLONE_COMPACT_CHOICES_PROMPT}` : base,
    }
  }

  return {
    action: "nudge",
    metrics,
    text: renderReminderPrompt(SHADOW_CLONE_FORK_REMINDER_PROMPT, metrics),
  }
}

export interface MutableRequestMessage {
  role: string
  content: unknown
  id?: string
  readonly metadata?: Record<string, unknown>
}

/**
 * 将动态水位提醒追加到本次发往模型的 messages 末尾，不触碰前面的 system 或历史消息（保护前缀缓存，且不落库）。
 */
export function appendReminderToMessages(messages: MutableRequestMessage[], reminderText: string): void {
  const last = messages[messages.length - 1]
  if (last && last.role === "user") {
    if (Array.isArray(last.content)) {
      last.content = [...last.content, { type: "text", text: reminderText }]
      return
    }
    if (typeof last.content === "string") {
      last.content = [{ type: "text", text: last.content }, { type: "text", text: reminderText }]
      return
    }
  }

  messages.push({
    role: "user",
    content: [{ type: "text", text: reminderText }],
  })
}
