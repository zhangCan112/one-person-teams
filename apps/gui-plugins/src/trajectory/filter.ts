import type { SessionMessageAssistant, SessionMessageInfo } from "@opencode/client/promise"
import { rowKind, type CompactionTrigger, type ContextSource, type Row, type RowKind } from "./rows"

/**
 * 轨迹表的筛选。一个查询是一串条件：限定在某个分面上的值（`kind:compaction`、`tool:grep`），
 * 或者一段文字（`result:error` 限定在工具结果里找，不带字段名的在任何文字里找）。
 * 同一个分面的多个值取或，不同分面之间、各段文字之间取与。
 * 文字搜的是会话消息而不是行：行上只有 120 字的预览，搜不到后面的内容。
 */

// --- 字段 ---

/** 分面：按值筛。值不分大小写、整项相等；不带值（`skill:`）表示这个分面有任何一个值。 */
export type FacetField = "kind" | "part" | "tool" | "skill" | "source" | "event" | "trigger" | "status"
/** 文字范围：用户正文、助手正文和思考、工具名和参数、工具结果和错误、上下文行和事件行的文字。 */
export type TextField = "user" | "assistant" | "args" | "result" | "context"
export type Field = FacetField | TextField

/** 账本里的内容类型：步骤里的思考、回复，以及行动（工具调用）。 */
export type ContentPart = "thinking" | "reply" | "action"

const FACET_FIELDS: readonly FacetField[] = ["kind", "part", "tool", "skill", "source", "event", "trigger", "status"]
const TEXT_FIELDS: readonly TextField[] = ["user", "assistant", "args", "result", "context"]

/** 全部字段，也是候选列表里的先后。 */
export const FIELDS: readonly Field[] = [...FACET_FIELDS, ...TEXT_FIELDS]

function isFacet(field: string): field is FacetField {
  return (FACET_FIELDS as readonly string[]).includes(field)
}

/** 一个条件：分面的值（小写，空串是任意值），或者一段文字（小写的子串；`field` 是 `text` 时在任何范围里找）。 */
export type Term = { readonly field: FacetField | TextField | "text"; readonly value: string }

// --- 查询字符串 ---

/** 输入框里的一个词：空白分开，引号里的算一个。带已知字段名的写成 `field:value`。 */
export type Token = {
  readonly start: number
  readonly end: number
  /** 输入框里的原文（带引号）。 */
  readonly raw: string
  /** 去掉引号的文字。 */
  readonly text: string
  /** 已知的字段名；没有，或者字段名不认识，就是自由文字。 */
  readonly field?: Field
  /** 字段后面的值，没去掉首尾空白。 */
  readonly value: string
}

const TOKEN_FIELD = /^([A-Za-z-]+):([\s\S]*)$/

export function tokenize(value: string): Token[] {
  const tokens: Token[] = []
  let index = 0
  while (index < value.length) {
    if (/\s/.test(value[index]!)) {
      index++
      continue
    }
    const start = index
    let text = ""
    while (index < value.length && !/\s/.test(value[index]!)) {
      if (value[index] === '"') {
        const close = value.indexOf('"', index + 1)
        text += value.slice(index + 1, close === -1 ? value.length : close)
        index = close === -1 ? value.length : close + 1
      } else {
        text += value[index]
        index++
      }
    }
    const match = TOKEN_FIELD.exec(text)
    const name = match?.[1]?.toLowerCase()
    const field = name !== undefined && (FIELDS as readonly string[]).includes(name) ? (name as Field) : undefined
    tokens.push({ start, end: index, raw: value.slice(start, index), text, field, value: match?.[2] ?? "" })
  }
  return tokens
}

const normalize = (value: string) => value.trim().toLowerCase()

/** 查询字符串 → 条件。只有字段名、没有值的文字范围不成条件。 */
export function parseFilter(value: string): readonly Term[] {
  return tokenize(value).flatMap((token): readonly Term[] => {
    if (token.field !== undefined && isFacet(token.field)) return [{ field: token.field, value: normalize(token.value) }]
    const text = normalize(token.field === undefined ? token.text : token.value)
    return text ? [{ field: token.field ?? "text", value: text }] : []
  })
}

/** 光标所在的词；光标停在词尾也算在这个词里。停在两个词之间的空白上就没有词。 */
export function tokenAt(value: string, caret: number): Token | undefined {
  return tokenize(value).find((token) => token.start <= caret && caret <= token.end)
}

/** 去掉这些字段的全部条件，其余的词原样留着（词之间规整成一个空格）。 */
export function removeTokens(value: string, fields: readonly Field[]): string {
  return tokenize(value)
    .filter((token) => token.field === undefined || !fields.includes(token.field))
    .map((token) => token.raw)
    .join(" ")
}

/** 在末尾加一个条件。 */
export function appendToken(value: string, token: string): string {
  return value.trimEnd() === "" ? token : `${value.trimEnd()} ${token}`
}

// --- 分面 ---

/** 一次技能调用是谁发起的：用户在输入里 @ 点名的，还是模型调用 skill 工具的。 */
export type SkillRoute = "user" | "model"

export type SkillUse = { readonly name: string; readonly route: SkillRoute }

export type Status = "completed" | "error" | "running"

/** 一行在各分面上的值。 */
export type Facets = {
  readonly kind?: RowKind
  /** 内容类型：步骤行可以有思考和回复（可同时有），工具行和子调用行是行动。 */
  readonly parts?: readonly ContentPart[]
  /** 工具行和子调用行的工具名。 */
  readonly tool?: string
  /** 记着技能调用的行：带 @ 的轮次行、skill 工具调用行、「技能」事件行。 */
  readonly skills?: readonly SkillUse[]
  readonly source?: ContextSource
  /** 事件行的消息类型（压缩行是 `compaction`）。 */
  readonly event?: string
  readonly trigger?: CompactionTrigger
  /** 工具行、子调用行和步骤行的状态。 */
  readonly status?: Status
}

const NO_SKILLS: readonly SkillUse[] = []

/** 一行的分面；`skills` 是 `skillUses` 给这一行记的技能调用。 */
export function rowFacets(row: Row, skills: readonly SkillUse[] = NO_SKILLS): Facets {
  const uses = skills.length > 0 ? { skills } : {}
  switch (row.kind) {
    case "turn":
      return { kind: "user", ...uses }
    case "step": {
      const parts: ContentPart[] = []
      if (row.reasoning || row.thinking) parts.push("thinking")
      if (row.reply || row.text) parts.push("reply")
      return {
        kind: rowKind(row),
        ...(parts.length > 0 ? { parts } : {}),
        ...(row.error !== undefined
          ? { status: "error" as const }
          : row.duration !== undefined
            ? { status: "completed" as const }
            : {}),
        ...uses,
      }
    }
    case "tool":
    case "subtool":
      return {
        kind: row.kind,
        parts: ["action"],
        tool: row.name,
        status: row.status === "streaming" ? "running" : row.status,
        ...uses,
      }
    case "context":
      return { kind: "context", source: row.source, ...uses }
    case "system":
      return { kind: "system", ...uses }
    case "event":
      return {
        kind: row.label === "compaction" ? "compaction" : "event",
        event: row.label,
        ...(row.compaction !== undefined ? { trigger: row.compaction } : {}),
        ...uses,
      }
    case "summary":
      return uses
  }
}

/** 一行在某个分面上的值（原样大小写）。 */
function facetValues(facets: Facets, field: FacetField): readonly string[] {
  switch (field) {
    case "kind":
      return facets.kind ? [facets.kind] : []
    case "part":
      return facets.parts ?? []
    case "tool":
      return facets.tool ? [facets.tool] : []
    case "skill":
      return (facets.skills ?? []).map((use) => use.name)
    case "source":
      return facets.source ? [facets.source] : []
    case "event":
      return facets.event ? [facets.event] : []
    case "trigger":
      return facets.trigger ? [facets.trigger] : []
    case "status":
      return facets.status ? [facets.status] : []
  }
}

// --- 文字 ---

/** 一段能搜的文字，带它所在的行和范围。 */
export type SearchPart = { readonly rowID: string; readonly scope: TextField; readonly lower: string }

/** 消息在表里所在行的 id。工具片段各占一行；子会话的行 id 带子会话的 id。 */
export type RowIDs = {
  readonly tool: (messageID: string, toolID: string) => string
  readonly turn?: (messageID: string) => string
  readonly step?: (messageID: string) => string
  /** 上下文行：合成的、系统的、自动唤醒的消息。 */
  readonly context?: (messageID: string) => string
  /** 其余消息：压缩、Shell、空闲、切换模型或智能体、技能。 */
  readonly event?: (messageID: string) => string
}

/** 父会话的消息在表里所在行的 id，和 `rows.ts` 的拼法一致。 */
export const PARENT_ROWS: RowIDs = {
  tool: (messageID, toolID) => `tool/${messageID}/${toolID}`,
  turn: (messageID) => `turn/${messageID}`,
  step: (messageID) => `step/${messageID}`,
  context: (messageID) => `context/${messageID}`,
  event: (messageID) => `event/${messageID}`,
}

/** 子会话 `sessionID` 的工具调用在表里的行 id（子调用行带子会话的 id）；子会话只列工具调用。 */
export function childRows(sessionID: string): RowIDs {
  return { tool: (messageID, toolID) => `subtool/${sessionID}/${messageID}/${toolID}` }
}

type AssistantPart = SessionMessageAssistant["content"][number]

/** 把一段内容变成能搜的文字：字符串原样，数组和对象只取其中的值（工具参数、结果、错误）。 */
function flatten(value: unknown): string {
  if (typeof value === "string") return value
  if (typeof value === "number" || typeof value === "boolean") return String(value)
  if (Array.isArray(value)) return value.map(flatten).join(" ")
  if (typeof value === "object" && value !== null) return Object.values(value).map(flatten).join(" ")
  return ""
}

function recordOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined
}

function textOf(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined
}

/** 上下文行里记的来源路径（下级 AGENTS.md），也搜得到。 */
function recordPaths(metadata: unknown): unknown {
  return recordOf(recordOf(metadata)?.instruction)?.paths
}

/**
 * 一条消息上能搜的全部文字，按它所在的行和范围分开。
 * 自动唤醒的用户消息是上下文行；还在流式输出的工具只有半截参数，不搜。
 * 子会话只给 `tool`：它的轮次和步骤不在表里，那些文字不收。
 */
export function searchableParts(messages: readonly SessionMessageInfo[], idOf: RowIDs): SearchPart[] {
  const parts: SearchPart[] = []
  const push = (rowID: string | undefined, scope: TextField, ...texts: unknown[]) => {
    if (rowID === undefined) return
    const lower = texts.map((text) => flatten(text).toLowerCase()).filter(Boolean).join(" ")
    if (lower) parts.push({ rowID, scope, lower })
  }

  for (const message of messages) {
    switch (message.type) {
      case "user":
        // 自动唤醒的用户消息是上下文行，其余是轮次行。
        if (message.metadata?.automation) {
          push(idOf.context?.(message.id), "context", message.text, flatten(message.metadata.automation))
        } else {
          push(idOf.turn?.(message.id), "user", message.text, message.skills?.map((skill) => skill.name))
        }
        break
      case "assistant":
        for (const part of message.content as readonly AssistantPart[]) {
          if (part.type === "text" || part.type === "reasoning") push(idOf.step?.(message.id), "assistant", part.text)
          if (part.type === "tool" && part.state.status !== "streaming") {
            const state = part.state
            push(idOf.tool(message.id, part.id), "args", part.name, state.input)
            push(
              idOf.tool(message.id, part.id),
              "result",
              "content" in state ? state.content : undefined,
              "error" in state ? state.error : undefined,
              "data" in state ? state.data : undefined,
            )
          }
        }
        break
      case "synthetic":
      case "system":
        push(idOf.context?.(message.id), "context", message.text, message.description, recordPaths(message.metadata))
        break
      case "compaction":
        push(
          idOf.event?.(message.id),
          "context",
          "summary" in message ? message.summary : undefined,
          "error" in message ? message.error : undefined,
        )
        break
      case "shell":
        push(idOf.event?.(message.id), "context", message.command)
        break
      case "idle":
        push(idOf.event?.(message.id), "context", message.outcome, message.error)
        break
      case "model-switched":
        push(idOf.event?.(message.id), "context", message.model.id)
        break
      case "agent-switched":
        push(idOf.event?.(message.id), "context", message.agent)
        break
      case "skill":
      case "location-switched":
        break
    }
  }
  return parts
}

// --- 技能调用 ---

/**
 * 会话消息里的技能调用，记在它所在的行上，口径和 `plugins/skill-trail/trail.ts` 一致：
 * 用户 @ 了某技能、模型在同一轮里随即调用它，算一次，记在那条调用行上，算用户点名；
 * 没被调用认领的 @ 自己算一次，记在轮次行上。子会话没有轮次行，只记模型的调用。
 */
export function skillUses(messages: readonly SessionMessageInfo[], idOf: RowIDs): ReadonlyMap<string, readonly SkillUse[]> {
  const uses = new Map<string, SkillUse[]>()
  /** 当前的轮次行；第一条用户消息之前没有。 */
  let turn: string | undefined
  /** 本轮里用户 @ 过、还没被模型的调用认领的技能：技能 id → 技能名。 */
  let mentions = new Map<string, string>()

  const add = (rowID: string | undefined, use: SkillUse) => {
    if (rowID === undefined) return
    const list = uses.get(rowID)
    if (list) list.push(use)
    else uses.set(rowID, [use])
  }
  /** 一轮结束：没被认领的 @ 各自算一次用户点名。 */
  const settle = () => {
    for (const name of mentions.values()) add(turn, { name, route: "user" })
    mentions = new Map()
  }
  /** 一次模型调用：认领本轮里同一个技能的 @ 就算用户点名。 */
  const call = (rowID: string | undefined, id: string, name: string | undefined) => {
    const claimed = mentions.get(id)
    if (claimed !== undefined) mentions.delete(id)
    add(rowID, { name: name ?? claimed ?? id, route: claimed !== undefined ? "user" : "model" })
  }

  for (const message of messages) {
    if (message.type === "user") {
      if (message.metadata?.automation || idOf.turn === undefined) continue
      settle()
      turn = idOf.turn(message.id)
      for (const skill of message.skills ?? []) {
        const id = textOf(skill.id)
        if (id !== undefined) mentions.set(id, textOf(skill.name) ?? id)
      }
    } else if (message.type === "assistant") {
      for (const part of message.content as readonly AssistantPart[]) {
        if (part.type !== "tool" || part.name !== "skill" || part.state.status === "streaming") continue
        const state = part.state
        const id = textOf(recordOf(state.input)?.id)
        if (id !== undefined) {
          call(idOf.tool(message.id, part.id), id, "metadata" in state ? textOf(recordOf(state.metadata)?.name) : undefined)
        }
      }
    } else if (message.type === "skill") {
      const id = textOf(message.skill)
      if (id !== undefined) call(idOf.event?.(message.id), id, textOf(message.name))
    }
  }
  settle()
  return uses
}

// --- 索引与匹配 ---

/** 全部的行在各分面上的值和文字。行换了（新消息、折叠之外的变动）就重建一次。 */
export type FilterIndex = {
  /** 行 id，按表里的先后。 */
  readonly ids: readonly string[]
  readonly facets: ReadonlyMap<string, Facets>
  /** 每一行在各分面上的值，都已转成小写；没有值的分面不列。 */
  readonly values: ReadonlyMap<string, ReadonlyMap<FacetField, readonly string[]>>
  readonly texts: ReadonlyMap<string, readonly SearchPart[]>
}

export function indexRows(
  rows: readonly Row[],
  skills: ReadonlyMap<string, readonly SkillUse[]>,
  parts: readonly SearchPart[],
): FilterIndex {
  const ids: string[] = []
  const facets = new Map<string, Facets>()
  const values = new Map<string, ReadonlyMap<FacetField, readonly string[]>>()
  const texts = new Map<string, SearchPart[]>()
  for (const row of rows) {
    ids.push(row.id)
    const facet = rowFacets(row, skills.get(row.id))
    facets.set(row.id, facet)
    const lower = new Map<FacetField, readonly string[]>()
    for (const field of FACET_FIELDS) {
      const list = facetValues(facet, field)
      if (list.length > 0) lower.set(field, list.map((value) => value.toLowerCase()))
    }
    values.set(row.id, lower)
  }
  for (const part of parts) {
    const list = texts.get(part.rowID)
    if (list) list.push(part)
    else texts.set(part.rowID, [part])
  }
  return { ids, facets, values, texts }
}

/** 条件按字段归并：同一个分面的值在一组里（取或），每段文字各成一组（取与）。 */
type Groups = {
  readonly facets: readonly (readonly [FacetField, readonly string[]])[]
  readonly texts: readonly (readonly [TextField | "text", string])[]
}

function group(terms: readonly Term[]): Groups {
  const facets = new Map<FacetField, string[]>()
  const texts: [TextField | "text", string][] = []
  for (const term of terms) {
    if (isFacet(term.field)) {
      const list = facets.get(term.field)
      if (list) list.push(term.value)
      else facets.set(term.field, [term.value])
    } else {
      texts.push([term.field, term.value])
    }
  }
  return { facets: [...facets], texts }
}

function matches(index: FilterIndex, id: string, groups: Groups): boolean {
  const values = index.values.get(id)
  if (values === undefined) return false
  for (const [field, wanted] of groups.facets) {
    const have = values.get(field)
    if (!wanted.some((value) => (value === "" ? have !== undefined : have?.includes(value) === true))) return false
  }
  const parts = index.texts.get(id)
  return groups.texts.every(([scope, value]) => parts?.some((part) => (scope === "text" || part.scope === scope) && part.lower.includes(value)))
}

/** 命中的行，按表里的先后；没有条件就是全部的行。 */
export function filterRows(index: FilterIndex, terms: readonly Term[]): string[] {
  if (terms.length === 0) return [...index.ids]
  const groups = group(terms)
  return index.ids.filter((id) => matches(index, id, groups))
}

export type FacetCount = { readonly value: string; readonly count: number }

/**
 * 某个分面每个值的行数，多的在前。计数时不算这个分面自己的条件：
 * 已经选了 `kind:compaction`，其余种类的芯片还是显示它们各自的行数。
 */
export function facetCounts(index: FilterIndex, terms: readonly Term[], field: FacetField): FacetCount[] {
  const groups = group(terms.filter((term) => term.field !== field))
  const counts = new Map<string, FacetCount>()
  for (const id of index.ids) {
    if (!matches(index, id, groups)) continue
    const facet = index.facets.get(id)
    if (!facet) continue
    const seen = new Set<string>()
    for (const value of facetValues(facet, field)) {
      const key = value.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      const count = counts.get(key)
      counts.set(key, { value, count: (count?.count ?? 0) + 1 })
    }
  }
  return [...counts.values()].sort((left, right) => right.count - left.count || left.value.localeCompare(right.value))
}

/** 快捷芯片上的数：种类、内容类型和技能之外的条件照算，它们自己的条件不算。 */
export type QuickCounts = {
  readonly all: number
  readonly kinds: Readonly<Record<RowKind, number>>
  readonly parts: Readonly<Record<ContentPart, number>>
  readonly skills: number
  /** 技能调用里用户 @ 点名的行数、模型调用的行数。 */
  readonly mentioned: number
  readonly called: number
}

export function quickCounts(index: FilterIndex, terms: readonly Term[]): QuickCounts {
  const groups = group(terms.filter((term) => term.field !== "kind" && term.field !== "part" && term.field !== "skill"))
  const kinds: Record<RowKind, number> = { user: 0, assistant: 0, tool: 0, subtool: 0, context: 0, system: 0, compaction: 0, event: 0 }
  const parts: Record<ContentPart, number> = { thinking: 0, reply: 0, action: 0 }
  let all = 0
  let skills = 0
  let mentioned = 0
  let called = 0
  for (const id of index.ids) {
    if (!matches(index, id, groups)) continue
    all++
    const facet = index.facets.get(id)
    if (!facet) continue
    if (facet.kind) kinds[facet.kind]++
    for (const part of new Set(facet.parts ?? [])) parts[part]++
    const uses = facet.skills ?? NO_SKILLS
    if (uses.length === 0) continue
    skills++
    if (uses.some((use) => use.route === "user")) mentioned++
    if (uses.some((use) => use.route === "model")) called++
  }
  return { all, kinds, parts, skills, mentioned, called }
}

// --- 候选 ---

/** 候选列表里的一项：一个字段，或者某个分面的一个值。 */
export type Suggestion = { readonly field: Field; readonly value?: string; readonly count: number }

/**
 * 光标处可以补什么。光标在空隙里、或者正在写一个字段名：按前缀列字段。
 * 写的是已知分面的值：按前缀列这个分面的值，带行数。其余时候没有候选（那是自由文字）。
 * 计数不算光标所在分面自己的条件。
 */
export function suggest(index: FilterIndex, value: string, caret: number, terms: readonly Term[]): readonly Suggestion[] {
  const token = tokenAt(value, caret)
  const field = token?.field
  if (field !== undefined && isFacet(field)) {
    const prefix = normalize(token?.value ?? "")
    return facetCounts(index, terms, field)
      .filter((entry) => entry.value.toLowerCase().startsWith(prefix))
      .map((entry) => ({ field, value: entry.value, count: entry.count }))
  }
  const typed = (token?.text ?? "").toLowerCase()
  if (typed.includes(":")) return []
  return FIELDS.filter((name) => name.startsWith(typed)).map((field) => ({
    field,
    count: isFacet(field)
      ? facetCounts(index, terms, field).reduce((sum, entry) => sum + entry.count, 0)
      : scopeCount(index, terms, field),
  }))
}

/** 有这个范围文字的行数（符合全部条件的行里）。 */
function scopeCount(index: FilterIndex, terms: readonly Term[], scope: TextField): number {
  const groups = group(terms)
  return index.ids.filter((id) => matches(index, id, groups) && index.texts.get(id)?.some((part) => part.scope === scope)).length
}

/** 接受一项候选：换掉光标所在的词。值后面带一个空格，字段名后面留着接着写值。 */
export function applySuggestion(
  value: string,
  caret: number,
  item: Suggestion,
): { readonly value: string; readonly caret: number } {
  const token = tokenAt(value, caret)
  const start = token?.start ?? caret
  const end = token?.end ?? caret
  const text = item.value === undefined ? `${item.field}:` : `${item.field}:${/\s/.test(item.value) ? `"${item.value}"` : item.value} `
  return { value: value.slice(0, start) + text + value.slice(end), caret: start + text.length }
}

// --- 状态机 ---

/** 关，或者开着（输入框里的原文和它拆出来的条件）。 */
export type FilterState =
  | { readonly status: "off" }
  | { readonly status: "on"; readonly value: string; readonly terms: readonly Term[] }

export type FilterEvent =
  /** 输入框变了。`terms` 是 `parseFilter(value)` 的结果；没有条件就是关。 */
  | { readonly type: "query.changed"; readonly value: string; readonly terms: readonly Term[] }
  | { readonly type: "disposed" }

/** 揭示第一条命中：换了一个查询，列表从第一条命中看起。 */
export type FilterEffect = "reveal-first"

export type FilterTransition = { readonly state: FilterState; readonly effects: readonly FilterEffect[] }

const OFF: FilterState = { status: "off" }
const NONE: readonly FilterEffect[] = []
const REVEAL: readonly FilterEffect[] = ["reveal-first"]

export function createFilterState(): FilterState {
  return OFF
}

export function transitionFilter(state: FilterState, event: FilterEvent): FilterTransition {
  if (event.type === "disposed") return { state: OFF, effects: NONE }
  if (event.terms.length === 0) return { state: OFF, effects: NONE }
  if (state.status === "on" && state.value === event.value) return { state, effects: NONE }
  return { state: { status: "on", value: event.value, terms: event.terms }, effects: REVEAL }
}
