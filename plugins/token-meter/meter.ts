// token-meter 纯逻辑层 —— 请求上下文的分部计量与真值缩放（无平台依赖，bun test 直测）
// 数据面两路信号（设计与实证依据见 docs/trajectory-view-analysis.md 第八节）：
//   ① session.hook("context")——每次 agent 主循环请求发出前，给结构化上下文：
//      sessionID/model/system 分段/messages（Session 消息，类型可分 user|synthetic|skill|
//      assistant）/tools（工具定义）。compaction/title/generate 走各自的独立钩子，不会混入。
//   ② session.step.ended / session.step.failed 事件——一步=一次请求，载荷直接带
//      tokens: { input, output, reasoning, cache { read, write } } 真值。
// 计量模型：prompt 总量（input+cacheRead+cacheWrite，真值）按各类别字符占比摊分；
//   思考/回复直接取 reasoning/output 真值。字符占比跨语言/JSON 有畸变，属估算，
//   总量是真值——两端相乘的归因可信（见 GLOSSARY）。
// 纪律：宿主载荷一律 unknown + obj/str/num 收窄（宿主面形状可能漂移）；
//   纯函数零副作用，接线层组合。

export type Purpose =
  | "system" // 系统提示词
  | "tools" // 工具定义
  | "user" // 用户消息
  | "injected" // 注入内容（synthetic 消息）
  | "skill" // 技能注入（skill 专型消息）
  | "tool" // 工具调用（工具结果回灌）
  | "history" // 会话历史（assistant 历史回显）

export const PURPOSES: readonly Purpose[] = ["system", "tools", "user", "injected", "skill", "tool", "history"]

export type PurposeChars = Partial<Record<Purpose, number>>

/** 一次请求的计量：各类别的字符量（比例的原料）。 */
export interface Measure {
  chars: PurposeChars
}

// type alias（非 interface）：prompt 进 storage 的 Json 边界，靠别名得隐式索引签名
// （skill-trail 的 SkillRecord 同款纪律）。
export type PurposeTokens = Record<Purpose, number>

/** 一次请求的归因记录：prompt 按占比摊分（估算），思考/回复是真值。 */
export type MeterRecord = {
  messageID: string
  ts: number
  model?: string
  prompt: PurposeTokens
  promptTotal: number
  reasoning: number
  output: number
}

/** 从 context 钩子载荷量出各类别字符数。未知形状一律空计量，绝不抛错。 */
export function measureContext(input: unknown): Measure {
  const ctx = obj(input)
  const chars: PurposeChars = {}

  // 系统提示词：分段文本
  let system = 0
  for (const part of Array.isArray(ctx.system) ? ctx.system : []) system += textLen(obj(part).text)
  chars.system = system

  // 工具定义：描述 + 入参 schema
  let tools = 0
  for (const def of Object.values(obj(ctx.tools))) {
    const d = obj(def)
    tools += textLen(d.description) + textLen(JSON.stringify(d.input ?? ""))
  }
  chars.tools = tools

  // 消息按类型分桶；assistant 的 tool 部件回灌是「工具调用」，text/reasoning 是「会话历史」
  let user = 0
  let injected = 0
  let skill = 0
  let tool = 0
  let history = 0

  for (const raw of Array.isArray(ctx.messages) ? ctx.messages : []) {
    const m = obj(raw)
    const type = str(m.type)

    if (type === "user") {
      user += textLen(m.text)
      continue
    }
    if (type === "synthetic") {
      injected += textLen(obj(m.payload).text)
      continue
    }
    if (type === "skill") {
      skill += textLen(m.text)
      continue
    }
    if (type !== "assistant") continue

    for (const part of Array.isArray(m.parts) ? m.parts : []) {
      const p = obj(part)
      if (str(p.type) !== "tool") {
        history += textLen(p.text)
        continue
      }
      // 工具结果：completed 状态的 output 里各部件文本
      const state = obj(p.state)
      const output = obj(state.output)
      if (str(state.status) === "completed") {
        for (const item of Array.isArray(output.items) ? output.items : []) tool += textLen(obj(item).text)
        tool += textLen(output.text)
      }
    }
  }

  chars.user = user
  chars.injected = injected
  chars.skill = skill
  chars.tool = tool
  chars.history = history

  return { chars }
}

/**
 * 真值缩放：prompt 总量（input + cacheRead + cacheWrite，真值）按字符占比摊到各类别；
 * 思考/回复取 usage 真值。字符总量为 0（空上下文等）时 prompt 各类别记 0，不丢步骤。
 * usage 形状按不可信载荷收窄，缺真值返回 undefined（本步骤不入账）。
 */
export function scaleMeasure(measure: Measure, usage: unknown, meta: { messageID: string; ts: number; model?: string }): MeterRecord | undefined {
  const u = obj(usage)
  const cache = obj(u.cache)
  const promptTotal = (num(u.input) ?? 0) + (num(cache.read) ?? 0) + (num(cache.write) ?? 0)
  const reasoning = num(u.reasoning) ?? 0
  const output = num(u.output) ?? 0

  if (promptTotal <= 0 && reasoning <= 0 && output <= 0) return undefined
  if (!meta.messageID) return undefined

  const chars = measure.chars
  const charsTotal = PURPOSES.reduce((acc, p) => acc + (chars[p] ?? 0), 0)
  const prompt: PurposeTokens = { system: 0, tools: 0, user: 0, injected: 0, skill: 0, tool: 0, history: 0 }

  for (const p of PURPOSES) {
    const share = charsTotal > 0 ? (chars[p] ?? 0) / charsTotal : 0
    prompt[p] = Math.round(promptTotal * share)
  }

  return { messageID: meta.messageID, ts: meta.ts, model: meta.model, prompt, promptTotal, reasoning, output }
}

// ---------- 聚合（RPC summary） ----------

export interface PurposeTotal {
  key: string // Purpose 或 "reasoning"/"output"（真值桶）
  tokens: number
}

/** 单个会话的用途构成（明细层聚合；purposes 按 tokens 降序，零值不列）。 */
export interface SessionMeter {
  sessionID: string
  purposes: PurposeTotal[]
}

export interface MeterSummary {
  generatedAt: number
  steps: number
  prompt: PurposeTokens
  promptTotal: number
  reasoning: number
  output: number
  firstAt?: number
  purposes: PurposeTotal[] // tokens 降序
  sessions: SessionMeter[] // 有明细的会话（洞察页会话环按 sessionID 取用）
}

/** 累计层 → 聚合（purposes 按 tokens 降序；思考/回复作为两个真值桶一并入列）。 */
export function summarizeTotals(totals: TotalsMap, steps: number, firstAt: number | undefined, now: number, sessions: SessionMeter[] = []): MeterSummary {
  const prompt: PurposeTokens = {
    system: totals.system ?? 0,
    tools: totals.tools ?? 0,
    user: totals.user ?? 0,
    injected: totals.injected ?? 0,
    skill: totals.skill ?? 0,
    tool: totals.tool ?? 0,
    history: totals.history ?? 0,
  }
  const promptTotal = PURPOSES.reduce((acc, p) => acc + prompt[p], 0)
  const purposes: PurposeTotal[] = PURPOSES.map((key) => ({ key, tokens: prompt[key] }))

  purposes.push({ key: "reasoning", tokens: totals.reasoning ?? 0 })
  purposes.push({ key: "output", tokens: totals.output ?? 0 })
  purposes.sort((a, b) => b.tokens - a.tokens)

  return {
    generatedAt: now,
    steps,
    prompt,
    promptTotal,
    reasoning: totals.reasoning ?? 0,
    output: totals.output ?? 0,
    firstAt: firstAt && firstAt > 0 ? firstAt : undefined,
    purposes,
    sessions,
  }
}

// ---------- 累计层（与 skill-trail 同款语义：增量落账，防双计） ----------

export type TotalsMap = Record<string, number>

/** 单条记录对累计层的增量（逐 purpose + reasoning/output + steps）。 */
export function diffTotals(record: MeterRecord): TotalsMap {
  const delta: TotalsMap = {}

  for (const p of PURPOSES) {
    const v = record.prompt[p] ?? 0
    if (v !== 0) delta[p] = v
  }

  if (record.reasoning !== 0) delta.reasoning = record.reasoning
  if (record.output !== 0) delta.output = record.output
  delta.steps = 1

  return delta
}

/** 叠加两份累计（纯函数）。 */
export function applyTotals(base: TotalsMap, delta: TotalsMap): TotalsMap {
  const out: TotalsMap = { ...base }

  for (const [key, v] of Object.entries(delta ?? {})) out[key] = (out[key] ?? 0) + (v ?? 0)

  return out
}

// ---------- 工具 ----------

/** 计量字符总量（比例的分母）。 */
export function sumChars(chars: PurposeChars): number {
  let total = 0

  for (const p of PURPOSES) total += chars[p] ?? 0

  return total
}

/** 动态载荷防御视图：非对象一律空记录，字段取回后再收窄。 */
export function obj(v: unknown): Record<string, unknown> {
  return typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {}
}

export function str(v: unknown): string {
  return typeof v === "string" ? v : ""
}

export function num(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined
}

function textLen(v: unknown): number {
  return typeof v === "string" ? v.length : 0
}
