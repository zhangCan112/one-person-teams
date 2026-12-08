import type { RequestRecord, Row } from "./rows"

// --- 请求记录 ---

/**
 * 自定义插件 `session-tracker` 的请求记录，按会话记。`missing` 是插件没装或没启用：行照样有
 * （它们来自会话消息），只是"这次请求发了什么"那一块没有。
 */
export type RecordsState =
  | { readonly status: "idle"; readonly attempt: number }
  | {
      /** 重读同一个会话时带着上次的记录，表不闪。 */
      readonly status: "loading"
      readonly attempt: number
      readonly sessionID: string
      readonly records: readonly RequestRecord[]
    }
  | {
      readonly status: "ready"
      readonly attempt: number
      readonly sessionID: string
      readonly records: readonly RequestRecord[]
    }
  | { readonly status: "missing"; readonly attempt: number; readonly sessionID: string }
  | { readonly status: "failed"; readonly attempt: number; readonly sessionID: string }
  | { readonly status: "disposed" }

export type RecordsEvent =
  /** 换了会话，或者同一个会话有了新的步骤。 */
  | { readonly type: "target.changed"; readonly sessionID: string | undefined }
  | {
      readonly type: "load.succeeded"
      readonly attempt: number
      readonly sessionID: string
      readonly records: readonly RequestRecord[]
    }
  | { readonly type: "load.failed"; readonly attempt: number; readonly sessionID: string; readonly missing: boolean }
  | { readonly type: "disposed" }

export type RecordsEffect = { readonly type: "load"; readonly attempt: number; readonly sessionID: string }

export type RecordsTransition = { readonly state: RecordsState; readonly effects: readonly RecordsEffect[] }

export function createRecordsState(): RecordsState {
  return { status: "idle", attempt: 0 }
}

const NONE: readonly RecordsEffect[] = []

export function transitionRecords(state: RecordsState, event: RecordsEvent): RecordsTransition {
  if (state.status === "disposed") return { state, effects: NONE }
  if (event.type === "disposed") return { state: { status: "disposed" }, effects: NONE }

  if (event.type === "target.changed") {
    if (event.sessionID === undefined) return { state: { status: "idle", attempt: state.attempt + 1 }, effects: NONE }

    // 已经有这个会话的记录时也重新读：新的步骤意味着新的记录。
    const attempt = state.attempt + 1
    return {
      state: {
        status: "loading",
        attempt,
        sessionID: event.sessionID,
        records: state.status === "ready" && state.sessionID === event.sessionID ? state.records : [],
      },
      effects: [{ type: "load", attempt, sessionID: event.sessionID }],
    }
  }

  // 只有读取中的状态收结果。
  if (state.status !== "loading") return { state, effects: NONE }
  // 另一次读取的结果，或者上一个会话迟到的结果。
  if (event.attempt !== state.attempt) return { state, effects: NONE }

  if (event.type === "load.succeeded") {
    return {
      state: { status: "ready", attempt: state.attempt, sessionID: state.sessionID, records: event.records },
      effects: NONE,
    }
  }

  return {
    state: { status: event.missing ? "missing" : "failed", attempt: state.attempt, sessionID: state.sessionID },
    effects: NONE,
  }
}

/** 当前显示的记录；没就绪（包括正在重读）时为空，界面照常显示来自消息的行。 */
export function selectRecords(state: RecordsState): readonly RequestRecord[] {
  return state.status === "ready" || state.status === "loading" ? state.records : []
}

// --- 跟随底部 ---

/**
 * 流式进行中表要不要跟着滚到底部。读者在底部附近就是 `following`；向上滚离开就 `paused`，
 * 回到底部附近再跟上。行数变化时只有 `following` 才滚。
 */
export type FollowState = { readonly status: "following" } | { readonly status: "paused" }

export type FollowEvent =
  /** 滚动后的位置：离底部还有多少像素。 */
  | { readonly type: "scrolled"; readonly distance: number }
  | { readonly type: "rows.changed" }

export type FollowEffect = "scroll-to-end"

export type FollowTransition = { readonly state: FollowState; readonly effects: readonly FollowEffect[] }

// --- 折叠 ---

/** 一类行的整体状态。 */
export type FoldSide = "open" | "folded"

/**
 * 表的折叠状态：轮次和工具调用各有一个整体开关，个别轮次或步骤可以和整体相反。
 * 默认轮次正文打开、工具调用收起，一步只占两行（分隔行和助手消息行），好看清全貌。
 */
export type Fold = {
  readonly turns: FoldSide
  readonly calls: FoldSide
  /** 正文和整体相反的轮次。 */
  readonly turnExceptions: readonly string[]
  /** 工具调用和整体相反的步骤。 */
  readonly callExceptions: readonly string[]
}

export const DEFAULT_FOLD: Fold = { turns: "open", calls: "folded", turnExceptions: [], callExceptions: [] }

export type FoldTarget =
  | { readonly kind: "turns" }
  | { readonly kind: "calls" }
  | { readonly kind: "turn"; readonly id: string }
  | { readonly kind: "step"; readonly id: string }

const flip = (list: readonly string[], id: string) => (list.includes(id) ? list.filter((item) => item !== id) : [...list, id])

/** 翻一个整体开关或一个轮次、步骤。翻整体开关时清掉这一面的个别例外，免得越点越乱。 */
export function toggleFold(fold: Fold, target: FoldTarget): Fold {
  switch (target.kind) {
    case "turns":
      return { ...fold, turns: fold.turns === "open" ? "folded" : "open", turnExceptions: [] }
    case "calls":
      return { ...fold, calls: fold.calls === "open" ? "folded" : "open", callExceptions: [] }
    case "turn":
      return { ...fold, turnExceptions: flip(fold.turnExceptions, target.id) }
    case "step":
      return { ...fold, callExceptions: flip(fold.callExceptions, target.id) }
  }
}

/** 表里实际显示的行：收起的轮次只剩轮次行，收起调用的步骤后面不列工具调用行。 */
export function visibleRows(rows: readonly Row[], fold: Fold): Row[] {
  const result: Row[] = []
  let hidden = false
  let step = ""
  for (const row of rows) {
    if (row.kind === "turn") {
      hidden = (fold.turns === "open") === fold.turnExceptions.includes(row.id)
      result.push(row)
      continue
    }
    if (hidden) continue
    if (row.kind === "tool" && (fold.calls === "open") === fold.callExceptions.includes(step)) continue
    if (row.kind === "step") step = row.id
    result.push(row)
  }
  return result
}

/** 离底部多少像素以内算"在底部"。 */
export const FOLLOW_THRESHOLD = 48

const FOLLOWING: FollowState = { status: "following" }
const PAUSED: FollowState = { status: "paused" }
const NO_EFFECTS: readonly FollowEffect[] = []
const SCROLL: readonly FollowEffect[] = ["scroll-to-end"]

export function transitionFollow(state: FollowState, event: FollowEvent): FollowTransition {
  if (event.type === "scrolled") {
    return { state: event.distance <= FOLLOW_THRESHOLD ? FOLLOWING : PAUSED, effects: NO_EFFECTS }
  }

  return { state, effects: state.status === "following" ? SCROLL : NO_EFFECTS }
}
