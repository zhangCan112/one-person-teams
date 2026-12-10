// skill-trail 纯逻辑层 —— TUI 侧栏「技能足迹」视图从会话记录里读出激活时间线（无平台依赖，node --test 直测）。
// 这一层只服务 TUI 部件（tui.tsx）：数据源是会话记录（transcript），不读插件 storage。
// 服务端那一半（洞察页的技能排行）走另一条路：按事件采集、按身份去重、写入时累加（track.ts / store.ts），
//   不存逐次明细、不扫会话记录。/skill-trail 报告已退役（2026-12-10），随它而去的那部分纯函数一并删除。
// transcript 的三种激活形态（2026-11-03 对官方库 session_message 的实证）：
//   - 模型自动调用 = assistant 消息的 {type:"tool", name:"skill"} 部件
//     （state.input.id / state.metadata.name / state.status，agent 在消息级）；
//   - 显式加载（旧形态）= type:"skill" 专型消息（含注入正文）；
//   - 显式加载（2.2.5 形态）= 用户 @mention 内联进用户消息 skills[]
//     （带 mention 偏移对象；host 对该流程不发射 session.skill.activated，
//     也不追加专型消息——未消费的 mention 自身即一次 user 激活，兜底成账）。
// 触发判别：同 id 激活前、且同回合内（mention 与激活之间无新用户消息）存在未消费
// mention（一次性消费）→ "user"；跨回合的 mention 不回溯消费（transcript 视图单调）。

export type Trigger = "user" | "model" | "unknown"

// type alias（非 interface）：SDK storage.set 的 Json 形要求索引签名，类型别名可得的
// 隐式索引签名正好过界（interface 不行）——这是存储边界，改动前先看 set 调用点
export type SkillRecord = {
  ts: number // epoch ms
  skillID: string
  name?: string
  agent?: string // 触发者 Agent.ID（仅工具调用路径可得）
  trigger: Trigger
  status?: "completed" | "error"
  callID?: string // 工具调用幂等键
  prompt?: string // 触发情境摘录（激活前最近一条用户消息，≤120 字符）
}

// ---------- transcript 回填（TUI 视图主数据源） ----------

/** 收集用户消息里被 @mention 的 skill（parts[].skills[].id，防御式多层形态容忍）。
 *  每条 mention 带回合上界 ceiling = 下一条用户消息时刻（末条 = ∞）：mention 只能被
 *  本回合内的激活消费——跨回合不回溯消费，保证 transcript 视图单调（见 trail.test.ts「mention 回合边界」节）。 */
function mentionMap(messages: readonly unknown[]): Map<string, Array<{ ts: number; name?: string; ceiling: number }>> {
  const userTs: number[] = []
  for (const m of messages ?? []) {
    const mv = obj(m)
    if (mv.type !== "user") continue
    const t = num(obj(mv.time).created)
    if (t > 0) userTs.push(t)
  }
  userTs.sort((a, b) => a - b)
  const ceilingOf = (at: number): number => {
    const i = userTs.findIndex((u) => u > at)
    return i < 0 ? Number.POSITIVE_INFINITY : userTs[i]!
  }
  const out = new Map<string, Array<{ ts: number; name?: string; ceiling: number }>>()
  for (const m of messages ?? []) {
    const mv = obj(m)
    if (mv.type !== "user") continue
    const ts = num(obj(mv.time).created)
    const rawParts = mv.parts
    const rawContent = mv.content
    const partList = Array.isArray(rawParts) ? rawParts : Array.isArray(rawContent) ? rawContent : []
    const candidates = [...partList.map((p) => obj(p).skills), mv.skills]
    for (const arr of candidates) {
      if (!Array.isArray(arr)) continue
      for (const s of arr) {
        const id = str(obj(s).id)
        if (!id) continue
        const list = out.get(id) ?? []
        if (ts > 0) list.push({ ts, name: str(obj(s).name) || undefined, ceiling: ceilingOf(ts) })
        out.set(id, list)
      }
    }
  }
  for (const [, list] of out) list.sort((a, b) => a.ts - b.ts)
  return out
}

/** 取走 skillID 最早一条不晚于 at 且仍在本回合内（at < ceiling）的 mention
 *  （一次性消费：一次 mention 对应一次激活；跨回合的不消费） */
function consumeMention(
  mentions: Map<string, Array<{ ts: number; name?: string; ceiling: number }>>,
  skillID: string,
  at: number,
): { ts: number; name?: string } | undefined {
  const list = mentions.get(skillID)
  if (!list || list.length === 0) return undefined
  const i = list.findIndex((e) => e.ts <= at && at < e.ceiling)
  if (i < 0) return undefined
  return list.splice(i, 1)[0]
}

/**
 * transcript → 该会话的 skill 激活时间线（按 ts 升序）。
 * 同 id 窗口内去重（专型消息优先，保留其 name）。
 */
export function collectFromTranscript(messages: readonly unknown[]): SkillRecord[] {
  const mentions = mentionMap(messages)
  const records: SkillRecord[] = []
  const toolSeen: Array<{ skillID: string; ts: number }> = []
  for (const m of messages ?? []) {
    const mv = obj(m)
    if (mv.type !== "skill") continue
    const skillID = str(mv.skill)
    if (!skillID) continue
    const ts = num(obj(mv.time).created)
    const rec: SkillRecord = { ts, skillID, name: str(mv.name) || undefined, trigger: "model" }
    if (consumeMention(mentions, skillID, ts)) rec.trigger = "user"
    records.push(rec)
    toolSeen.push({ skillID, ts })
  }
  // 模型工具调用路径：assistant 消息的 skill 工具部件
  for (const m of messages ?? []) {
    const mv = obj(m)
    const rawParts = mv.parts
    const rawContent = mv.content
    const partList = Array.isArray(rawParts) ? rawParts : Array.isArray(rawContent) ? rawContent : []
    for (const p of partList) {
      const pv = obj(p)
      if (pv.type !== "tool" || str(pv.name ?? pv.tool) !== "skill") continue
      const state = obj(pv.state)
      const skillID = str(obj(state.input).id)
      if (!skillID) continue
      const ts = num(obj(pv.time).created) || num(obj(mv.time).created)
      // 与专型消息同 id 窗口内去重（专型消息已记录该次激活）
      if (toolSeen.some((s) => s.skillID === skillID && Math.abs(s.ts - ts) <= 15_000)) continue
      // 用户点名后模型随即调用 = user 触发（mention 一次性消费，不双计）
      const mention = consumeMention(mentions, skillID, ts)
      const status = state.status
      records.push({
        ts,
        skillID,
        name: str(obj(state.metadata).name) || mention?.name || undefined,
        agent: str(mv.agent) || undefined,
        trigger: mention ? "user" : "model",
        status: status === "error" ? "error" : status === "completed" ? "completed" : undefined,
      })
    }
  }
  // 2.2.5 兜底:未被任何激活消费的 mention 自身成账（同 id 同刻只记一条,防重复 mention 条目）
  for (const [skillID, list] of mentions) {
    for (const entry of list) {
      if (records.some((r) => r.skillID === skillID && r.ts === entry.ts && r.trigger === "user")) continue
      records.push({ ts: entry.ts, skillID, name: entry.name || undefined, trigger: "user" })
    }
  }
  // 触发情境回填：同一份 transcript 摘录每条记录激活前最近的用户消息
  for (const rec of records) {
    const snippet = extractTriggerContext(messages, rec.ts)
    if (snippet) rec.prompt = snippet
  }
  return records.sort((a, b) => a.ts - b.ts)
}

// ---------- 触发情境摘录 ----------

export const PROMPT_SNIPPET_MAX = 120

/** ts 之前最近一条用户消息的文本摘录（压平空白，≤120 字符）。
 *  双形态（实证 2026-11 v2.2.5）：TUI transcript 在 parts[].text。顶层优先，parts 兜底。 */
export function extractTriggerContext(messages: readonly unknown[], ts: number): string | undefined {
  let best: { ts: number; text: string } | undefined
  const partText = (p: unknown): string => {
    const t = obj(p).text
    return typeof t === "string" ? t : ""
  }
  for (const m of messages ?? []) {
    const mv = obj(m)
    if (mv.type !== "user") continue
    const created = num(obj(mv.time).created)
    if (!created || created > ts) continue
    const rawParts = mv.parts
    const rawContent = mv.content
    const partList = Array.isArray(rawParts) ? rawParts : Array.isArray(rawContent) ? rawContent : []
    const top = mv.text
    const raw = typeof top === "string" && top.trim() ? top : partList.map(partText).join(" ")
    const text = raw.replace(/\s+/g, " ").trim()
    if (!text) continue
    if (!best || created >= best.ts) best = { ts: created, text } // 同刻多条取最后一条
  }
  if (!best) return undefined
  return best.text.length > PROMPT_SNIPPET_MAX ? best.text.slice(0, PROMPT_SNIPPET_MAX) + "…" : best.text
}

// ---------- 展示格式（TUI 侧栏行，窄栏友好） ----------

const MEMBER_TITLE_MAX = 24 // 成员标签里 title 截断上限（窄栏友好）
const TUI_CONTEXT_MAX = 16 // 触发情境截断上限（每 skill 一行,大概知道哪句触发即可）

function clip(v: string, max: number): string {
  return v.length > max ? `${v.slice(0, max)}…` : v
}

/**
 * 子会话展示标签：agent (title) —— 同名 Agent（如并行两个 build）靠 title 后缀消歧。
 * SessionInfo 的 agent 归属形态未定，多层防御（agentID / agent.id / agent）；
 * title 与 agent 同名或缺失时不加后缀；无 agent 退 title → 短 id。
 */
export function memberLabel(info: unknown, sid: string): string {
  const iv = obj(info)
  const agentViaObject = obj(iv.agent).id
  const agent = typeof iv.agentID === "string" ? iv.agentID
    : typeof agentViaObject === "string" ? agentViaObject
    : typeof iv.agent === "string" ? iv.agent
    : ""
  const title = typeof iv.title === "string" ? iv.title.trim().slice(0, MEMBER_TITLE_MAX) : ""
  if (agent && title && title !== agent) return `${agent} (${title})`
  return agent || title || (sid.length > 8 ? `…${sid.slice(-6)}` : sid)
}

export function formatTrailLine(rec: SkillRecord): string {
  const d = new Date(rec.ts)
  const hh = String(d.getHours()).padStart(2, "0")
  const mm = String(d.getMinutes()).padStart(2, "0")
  const badge = rec.trigger === "user" ? "you" : rec.trigger === "model" ? "auto" : ""
  const err = rec.status === "error" ? " ✗" : ""
  const ctx = rec.prompt ? ` ←${clip(rec.prompt, TUI_CONTEXT_MAX)}` : ""
  return `${hh}:${mm} ${rec.name || rec.skillID}${badge ? ` (${badge})` : ""}${err}${ctx}`
}

// ---------- 工具 ----------

/** 动态载荷防御视图（Google TypeScript 任意型禁令的落地件）：非对象一律视作空记录，
 *  字段取回 unknown 后仍需 typeof/str/num 收窄——不可信数据（transcript、事件、
 *  storage 读数）在逻辑层全部以此收口，不做属性直达。 */
export function obj(v: unknown): Record<string, unknown> {
  return typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {}
}

export function str(v: unknown): string {
  return typeof v === "string" ? v : ""
}

function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0
}
