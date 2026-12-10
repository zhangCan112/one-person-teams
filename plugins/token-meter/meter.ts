// token-meter 纯逻辑层 —— 请求上下文的分部计量与真值缩放（无平台依赖，bun test 直测）
// 数据面两路信号（多实例纪律与钩子载荷形状见 docs/adr/0003-custom-plugins-under-plugins.md 修订）：
//   ① session.hook("context")——每次 agent 主循环请求发出前，给结构化上下文。钩子载荷里的
//      messages 是「模型消息」形状（AI SDK：role + content 部件数组），不是会话记录
//      （transcript）的 type/text 形状——2026-12-10 用诊断插件记形状实证；此前按 transcript
//      形状（m.type / m.text / parts[].state.output）分桶全部落空，构成只剩系统提示词和
//      工具定义两类。实测形状（官方 2.4.6）：
//        messages: role "user"（真实输入；metadata.instruction 标记的是指令文件注入）
//                  | "assistant"（content 部件：reasoning 回放、text 回显、tool-call、tool-result）
//                  | "tool"（content 部件：tool-result，带工具名；name === "skill" 的是技能注入）
//        system: 系统提示词分段（其中一段的 metadata.experimental.instructions 数组带
//                core/* 六个来源的 { key, text } 清单：codemode/mcp-guidance/skill-guidance/
//                instructions/date/environment——整体仍按系统提示词记，不再按来源拆）
//        tools: 工具定义（description + input schema）
//   ② session.step.ended / session.step.failed 事件——一步=一次请求，载荷直接带
//      tokens: { input, output, reasoning, cache { read, write } } 真值。
// 计量模型：prompt 总量（input+cacheRead+cacheWrite，真值）按各类别字符占比摊分——字符占比
//   跨语言/JSON 有畸变，属估算，总量是真值，两端相乘的归因可信（见 GLOSSARY「计量模型」）。
//   「模型思考」在 prompt 里有两股账：回放摊分（reasoning 部件确实随 prompt 计费，估算）
//   与生成真值（usage 的 reasoning）——存储分两键（reasoningReplay / reasoningGen），展示
//   时合并成一项；「模型回复」= 生成真值。媒体等没有字符可量的部件进不了任何桶（已知盲区，
//   份额在剩余字符上归一）。未知 role/部件宁缺毋错：跳过不记，绝不抛错。
// 纪律：宿主载荷一律 unknown + obj/str/num 收窄（宿主面形状可能漂移）；
//   纯函数零副作用，接线层组合。

export type Purpose =
  | "system" // 系统提示词
  | "tools" // 工具定义
  | "user" // 用户消息
  | "injected" // 注入内容（指令文件等宿主注入，以 user 消息进入请求）
  | "skill" // 技能注入（skill 工具的结果回灌）
  | "tool" // 工具调用（tool-call 输入与工具结果回灌）
  | "history" // 会话历史（assistant 文本回显）

export const PURPOSES: readonly Purpose[] = ["system", "tools", "user", "injected", "skill", "tool", "history"]

export type PurposeChars = Partial<Record<Purpose, number>> & {
  /** 思考回放（assistant 的 reasoning 部件随 prompt 计费，是 prompt 的一类）。 */
  reasoningReplay?: number
}

/** 一次请求的计量：各类别的字符量（比例的原料）。 */
export interface Measure {
  chars: PurposeChars
}

// type alias（非 interface）：prompt 进 storage 的 Json 边界，靠别名得隐式索引签名
// （skill-trail 的 SkillRecord 同款纪律）。
export type PurposeTokens = Record<Purpose, number>

/** 一次请求的归因记录：prompt 按占比摊分（估算，思考回放是一类），思考/回复的生成真值单独带出。 */
export type MeterRecord = {
  messageID: string
  ts: number
  model?: string
  prompt: PurposeTokens
  reasoningReplay: number
  promptTotal: number
  reasoning: number
  output: number
}

/** 从 context 钩子载荷量出各类别字符数。未知形状一律空计量，绝不抛错。 */
export function measureContext(input: unknown): Measure {
  const ctx = obj(input)
  const chars: PurposeChars = {}

  // 系统提示词：分段文本；messages 里 role "system" 的文本也记进来（同是系统侧文本）
  let system = 0
  for (const part of Array.isArray(ctx.system) ? ctx.system : []) system += textLen(obj(part).text)

  // 工具定义：描述 + 入参 schema
  let tools = 0
  for (const def of Object.values(obj(ctx.tools))) {
    const d = obj(def)
    tools += textLen(d.description) + textLen(JSON.stringify(d.input ?? ""))
  }
  chars.tools = tools

  // 消息按「模型消息」形状分桶（role + content 部件，实测形状见头注）。
  let user = 0
  let injected = 0
  let skill = 0
  let tool = 0
  let history = 0
  let reasoningReplay = 0

  for (const raw of Array.isArray(ctx.messages) ? ctx.messages : []) {
    const m = obj(raw)
    const role = str(m.role)
    const parts = Array.isArray(m.content) ? m.content : []

    if (role === "user" || role === "system") {
      // 指令文件注入带 metadata.instruction 标记（实测）；其余 user 文本按用户消息记
      const isInstructed = role === "user" && obj(m.metadata).instruction !== undefined
      for (const part of parts) {
        const p = obj(part)
        if (str(p.type) !== "text") continue // 媒体等部件没有字符可量
        const len = textLen(p.text)
        if (role === "system") system += len
        else if (isInstructed) injected += len
        else user += len
      }
      continue
    }

    if (role === "tool") {
      for (const part of parts) {
        const p = obj(part)
        if (str(p.type) !== "tool-result") continue
        if (str(p.name) === "skill") skill += resultChars(p.result)
        else tool += resultChars(p.result)
      }
      continue
    }

    if (role !== "assistant") continue // 未知 role 宁缺毋错

    for (const part of parts) {
      const p = obj(part)
      const type = str(p.type)
      if (type === "text") {
        history += textLen(p.text)
        continue
      }
      if (type === "reasoning") {
        reasoningReplay += textLen(p.text)
        continue
      }
      if (type === "tool-call") {
        tool += textLen(p.name) + jsonLen(p.input)
        continue
      }
      if (type === "tool-result") {
        if (str(p.name) === "skill") skill += resultChars(p.result)
        else tool += resultChars(p.result)
        continue
      }
      if (type === "compaction") {
        injected += textLen(p.text) // 压缩摘要回灌（有文本时）
        continue
      }
      // media/effort/未知部件：没有字符可量，跳过
    }
  }

  chars.system = system
  chars.user = user
  chars.injected = injected
  chars.skill = skill
  chars.tool = tool
  chars.history = history
  chars.reasoningReplay = reasoningReplay

  return { chars }
}

/**
 * 真值缩放：prompt 总量（input + cacheRead + cacheWrite，真值）按字符占比摊到各类别
 * （思考回放也是 prompt 的一类，单独放在 record.reasoningReplay）；思考的生成真值
 * （usage.reasoning）放在 record.reasoning，模型回复取 usage.output 真值。展示时把
 * 思考的两股账合并（summarizeTotals），存储分键保证 promptTotal 始终是计费的 prompt 真值。
 * 字符总量为 0（空上下文等）时 prompt 各类别记 0，不丢步骤。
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
  const charsTotal = PURPOSES.reduce((acc, p) => acc + (chars[p] ?? 0), 0) + (chars.reasoningReplay ?? 0)
  const prompt = {} as PurposeTokens

  for (const p of PURPOSES) {
    const share = charsTotal > 0 ? (chars[p] ?? 0) / charsTotal : 0
    prompt[p] = Math.round(promptTotal * share)
  }

  const reasoningReplay = charsTotal > 0 ? Math.round(promptTotal * ((chars.reasoningReplay ?? 0) / charsTotal)) : 0

  return { messageID: meta.messageID, ts: meta.ts, model: meta.model, prompt, reasoningReplay, promptTotal, reasoning, output }
}

// ---------- 聚合（RPC summary） ----------

export interface PurposeTotal {
  key: string // Purpose 或 "output"（真值桶）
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

/** 累计层 → 聚合（purposes 按 tokens 降序；思考合并回放摊分与生成真值，模型回复作为真值桶入列）。 */
export function summarizeTotals(totals: TotalsMap, steps: number, firstAt: number | undefined, now: number, sessions: SessionMeter[] = []): MeterSummary {
  const reasoningReplay = totals.reasoningReplay ?? 0
  const reasoningGen = totals.reasoning ?? 0
  const prompt: PurposeTokens = {
    system: totals.system ?? 0,
    tools: totals.tools ?? 0,
    user: totals.user ?? 0,
    injected: totals.injected ?? 0,
    skill: totals.skill ?? 0,
    tool: totals.tool ?? 0,
    history: totals.history ?? 0,
  }
  const promptTotal = PURPOSES.reduce((acc, p) => acc + prompt[p], 0) + reasoningReplay
  const purposes: PurposeTotal[] = PURPOSES.map((key) => ({ key, tokens: prompt[key] }))

  // 「思考」合并两股账展示：回放摊分（估算，随 prompt 计费）+ 生成真值
  purposes.push({ key: "reasoning", tokens: reasoningReplay + reasoningGen })
  purposes.push({ key: "output", tokens: totals.output ?? 0 })
  purposes.sort((a, b) => b.tokens - a.tokens)

  return {
    generatedAt: now,
    steps,
    prompt,
    promptTotal,
    reasoning: reasoningReplay + reasoningGen,
    output: totals.output ?? 0,
    firstAt: firstAt && firstAt > 0 ? firstAt : undefined,
    purposes,
    sessions,
  }
}

// ---------- 累计层（与 skill-trail 同款语义：增量落账，防双计） ----------

export type TotalsMap = Record<string, number>

/** 单条记录对累计层的增量：七类 prompt + 思考两键（reasoningReplay=回放摊分 / reasoning=
 *  生成真值）+ 模型回复 + steps。分键让 promptTotal 始终是计费的 prompt 真值，展示时合并。 */
export function diffTotals(record: MeterRecord): TotalsMap {
  const delta: TotalsMap = {}

  for (const p of PURPOSES) {
    const v = record.prompt[p] ?? 0
    if (v !== 0) delta[p] = v
  }

  if (record.reasoningReplay !== 0) delta.reasoningReplay = record.reasoningReplay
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

/** 计量字符总量（比例的分母，思考回放也是一类）。 */
export function sumChars(chars: PurposeChars): number {
  let total = chars.reasoningReplay ?? 0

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

/** 任意值的 JSON 字符长度（估算口径）；字符串原样计长，序列化失败记 0。 */
function jsonLen(v: unknown): number {
  if (typeof v === "string") return v.length
  try {
    return JSON.stringify(v)?.length ?? 0
  } catch {
    return 0
  }
}

/** 工具结果的字符量：text 直接取字符串长，其余（json/error/content）按 JSON 长度。 */
function resultChars(result: unknown): number {
  const r = obj(result)
  if (str(r.type) === "text") return textLen(r.value)
  return jsonLen(r.value)
}
