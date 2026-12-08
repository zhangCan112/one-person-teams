import type { SessionMessageAssistant, SessionMessageInfo } from "@opencode/client/promise"

/**
 * 轨迹表的搜索。匹配规则照抄时间线的搜索机（`apps/app/src/session/timeline/search-machine.ts`）：
 * 输入去掉首尾空白、不分大小写，整串做子串匹配，不分词。
 * 这里直接读会话消息而不是行：行上只有 120 字的预览，搜不到后面的内容。
 */

/** 一段能搜的文字，带它所在的行。 */
export type SearchPart = { readonly rowID: string; readonly lower: string }

export function normalizeQuery(value: string): string {
  return value.trim().toLowerCase()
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

/** 一条消息上能搜的全部文字，按它所在的行分开。 */
export function searchableParts(messages: readonly SessionMessageInfo[]): SearchPart[] {
  const parts: SearchPart[] = []
  const push = (rowID: string, ...texts: unknown[]) => {
    const lower = texts.map((text) => flatten(text).toLowerCase()).filter(Boolean).join(" ")
    if (lower) parts.push({ rowID, lower })
  }

  for (const message of messages) {
    switch (message.type) {
      case "user":
        // 自动唤醒的用户消息是上下文行（唤醒名也搜得到），其余是轮次行。
        if (message.metadata?.automation) push(`context/${message.id}`, message.text, flatten(message.metadata.automation))
        else push(`turn/${message.id}`, message.text, message.skills?.map((skill) => skill.name))
        break
      case "assistant":
        for (const part of message.content as readonly AssistantPart[]) {
          if (part.type === "text" || part.type === "reasoning") push(`step/${message.id}`, part.text)
          // 还在流式输出的工具只有半截参数，不搜。
          if (part.type === "tool" && part.state.status !== "streaming") {
            const state = part.state
            push(
              `tool/${message.id}/${part.id}`,
              part.name,
              state.input,
              "content" in state ? state.content : undefined,
              "error" in state ? state.error : undefined,
              "data" in state ? state.data : undefined,
            )
          }
        }
        break
      case "synthetic":
      case "system":
        push(`context/${message.id}`, message.text, message.description, recordPaths(message.metadata))
        break
      case "compaction":
        push(`event/${message.id}`, "summary" in message ? message.summary : undefined, "error" in message ? message.error : undefined)
        break
      case "shell":
        push(`event/${message.id}`, message.command)
        break
      case "idle":
        push(`event/${message.id}`, message.outcome, message.error)
        break
      case "model-switched":
        push(`event/${message.id}`, message.model.id)
        break
      case "agent-switched":
        push(`event/${message.id}`, message.agent)
        break
      case "location-switched":
        push(`event/${message.id}`, "")
        break
    }
  }
  return parts
}

/** 上下文行里记的来源路径（下级 AGENTS.md），也搜得到。 */
function recordPaths(metadata: unknown): string[] {
  const paths = (metadata as { instruction?: { paths?: unknown } } | undefined)?.instruction?.paths
  return Array.isArray(paths) ? paths.map((path) => (typeof path === "string" ? path : "")) : []
}

/** `query` 已经规范化。命中的行按出现顺序，同一行只记一次。 */
export function findMatches(parts: readonly SearchPart[], query: string): string[] {
  if (!query) return []
  const rows: string[] = []
  for (const part of parts) {
    if (part.lower.includes(query) && !rows.includes(part.rowID)) rows.push(part.rowID)
  }
  return rows
}

export type SearchState =
  | { readonly status: "closed" }
  | {
      readonly status: "open"
      /** 输入框里的原文。 */
      readonly value: string
      /** 规范化后的查询。 */
      readonly query: string
      /** 命中的行，按顺序。 */
      readonly rowIDs: readonly string[]
      /** 当前位置在 `rowIDs` 里的下标；没有命中时为 0。 */
      readonly active: number
    }

export type SearchEvent =
  | { readonly type: "open" }
  | { readonly type: "close" }
  | { readonly type: "disposed" }
  | { readonly type: "query.changed"; readonly value: string; readonly rowIDs: readonly string[] }
  | { readonly type: "results.changed"; readonly rowIDs: readonly string[] }
  | { readonly type: "move"; readonly delta: number }

export type SearchEffect = { readonly type: "focus-input" } | { readonly type: "blur-input" } | { readonly type: "reveal"; readonly rowID: string }

export type SearchTransition = { readonly state: SearchState; readonly effects: readonly SearchEffect[] }

type Open = Extract<SearchState, { status: "open" }>

const CLOSED: SearchState = { status: "closed" }
const NONE: readonly SearchEffect[] = []
const FOCUS: readonly SearchEffect[] = [{ type: "focus-input" }]
const BLUR: readonly SearchEffect[] = [{ type: "blur-input" }]
const mod = (value: number, size: number) => ((value % size) + size) % size

export function createSearchState(): SearchState {
  return CLOSED
}

export function transitionSearch(state: SearchState, event: SearchEvent): SearchTransition {
  if (event.type === "disposed") return { state: CLOSED, effects: NONE }

  if (state.status === "closed") {
    if (event.type !== "open") return { state, effects: NONE }
    return { state: { status: "open", value: "", query: "", rowIDs: [], active: 0 }, effects: FOCUS }
  }

  if (event.type === "open") return { state, effects: FOCUS }
  if (event.type === "close") return { state: CLOSED, effects: BLUR }

  if (event.type === "query.changed") {
    if (event.value === state.value) return { state, effects: NONE }
    const query = normalizeQuery(event.value)
    // 只差空白或大小写：结果不变，当前位置也不动。
    if (query === state.query) return { state: { ...state, value: event.value }, effects: NONE }
    const next: Open = { status: "open", value: event.value, query, rowIDs: event.rowIDs, active: 0 }
    if (event.rowIDs.length === 0) return { state: next, effects: NONE }
    return { state: next, effects: [{ type: "reveal", rowID: event.rowIDs[0]! }] }
  }

  if (event.type === "results.changed") {
    if (same(state.rowIDs, event.rowIDs)) return { state, effects: NONE }
    const current = state.rowIDs[state.active]
    const kept = current === undefined ? -1 : event.rowIDs.indexOf(current)
    const active = Math.max(kept, 0)
    const next: Open = { ...state, rowIDs: event.rowIDs, active }
    // 原来那一行还在：不动。不在了才跳到第一个。
    if (kept >= 0 || event.rowIDs.length === 0) return { state: next, effects: NONE }
    return { state: next, effects: [{ type: "reveal", rowID: event.rowIDs[0]! }] }
  }

  if (event.delta === 0 || state.rowIDs.length === 0) return { state, effects: NONE }
  const active = mod(state.active + event.delta, state.rowIDs.length)
  return { state: { ...state, active }, effects: [{ type: "reveal", rowID: state.rowIDs[active]! }] }
}

/** 输入框旁边显示的计数，例如 "2/17"；没有命中时为空。 */
export function searchCount(state: SearchState): string {
  if (state.status === "closed" || state.rowIDs.length === 0) return ""
  return `${state.active + 1}/${state.rowIDs.length}`
}

function same(left: readonly string[], right: readonly string[]) {
  return left.length === right.length && left.every((id, index) => id === right[index])
}
