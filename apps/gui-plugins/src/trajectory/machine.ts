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
 * 默认轮次正文打开、工具调用收起，一步只占两行（助手消息行和摘要行），好看清全貌。
 */
export type Fold = {
  readonly turns: FoldSide
  readonly calls: FoldSide
  /** 正文和整体相反的轮次。 */
  readonly turnExceptions: readonly string[]
  /** 工具调用和整体相反的步骤。 */
  readonly callExceptions: readonly string[]
}

/**
 * 默认折叠状态：轮次正文打开、工具调用收起，一步只占两行。每次要放进 store 时新建一份：
 * `setStore` 把新对象并进旧对象，共享同一个常量会让一个页签的折叠状态漏到别的页签和会话。
 */
export function createFold(): Fold {
  return { turns: "open", calls: "folded", turnExceptions: [], callExceptions: [] }
}

/** 复制一份折叠状态，两个例外清单也换成新数组：store 会改写对象本身，不能共享。 */
export function copyFold(fold: Fold): Fold {
  return { ...fold, turnExceptions: [...fold.turnExceptions], callExceptions: [...fold.callExceptions] }
}

export type FoldTarget =
  /** 把列出的每一轮单独折起来，或全部打开；不动整体的「轮次」开关。 */
  | { readonly kind: "all"; readonly turns: readonly string[] }
  | { readonly kind: "turns" }
  | { readonly kind: "calls" }
  | { readonly kind: "turn"; readonly id: string }
  | { readonly kind: "step"; readonly id: string }

/** 这一轮现在是不是折着：整体收着时，例外清单里的那一轮反而是开的。 */
function turnFolded(fold: Fold, id: string): boolean {
  return (fold.turns === "open") === fold.turnExceptions.includes(id)
}

/** 列出的每一轮都折着：界面据此把批量按钮写成"全部展开"。没有轮次时不算。 */
export function allTurnsFolded(fold: Fold, turns: readonly string[]): boolean {
  return turns.length > 0 && turns.every((id) => turnFolded(fold, id))
}

const flip = (list: readonly string[], id: string) => (list.includes(id) ? list.filter((item) => item !== id) : [...list, id])

/**
 * 翻一个整体开关、一个轮次或步骤，或把列出的每一轮一起折/开。
 * 翻整体开关时清掉这一面的个别例外，免得越点越乱。
 */
export function toggleFold(fold: Fold, target: FoldTarget): Fold {
  switch (target.kind) {
    // 批量操作落在每一轮上：整体开关保持在"开"，把这些轮次记成例外。
    // 这样轮次之外的行（压缩、上下文、还没加载出 turn 的最前面几步）不会被一起藏掉。
    case "all": {
      if (allTurnsFolded(fold, target.turns)) return { ...fold, turns: "open", turnExceptions: [] }
      return { ...fold, turns: "open", turnExceptions: [...target.turns] }
    }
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

/**
 * 已加载的窗口是不是从一轮中间开始：第一条轮次行之前还有属于某一轮的正文（步骤、工具、上下文）。
 * 是的话要再读更早的页，直到这一轮的 `turn` 行出现，免得这些行散落在第一轮上面、没法折叠。
 * 系统提示词、事件和摘要行不算：它们是轮次之间本来就有的内容。
 */
export function leadingTurnNeedsParent(rows: readonly Row[]): boolean {
  for (const row of rows) {
    if (row.kind === "turn") return false
    if (row.kind === "system" || row.kind === "event" || row.kind === "summary") continue
    return true
  }
  return false
}

/**
 * 表里实际显示的行：收起的轮次只剩轮次行加一条摘要行，收起调用的步骤后面不列工具调用行、
 * 也换成一条摘要行。摘要行紧跟在它的锚点行（轮次行、步骤行）后面，id 是 `summary/<of>/<target>`。
 */
export function visibleRows(rows: readonly Row[], fold: Fold): Row[] {
  const result: Row[] = []
  let hidden = false
  let step = ""
  // 摘要行先记下锚点行在结果里的位置，等它折掉的行数完（下一个锚点或表尾）再插到锚点后面。
  let turnSummary: { at: number; target: string; steps: number } | undefined
  let callsSummary: { at: number; target: string; names: string[] } | undefined

  const flushCalls = () => {
    if (callsSummary === undefined) return
    if (callsSummary.names.length > 0) {
      result.splice(callsSummary.at + 1, 0, {
        kind: "summary",
        id: `summary/calls/${callsSummary.target}`,
        of: "calls",
        target: callsSummary.target,
        steps: 0,
        toolNames: callsSummary.names,
      })
    }
    callsSummary = undefined
  }

  const flushTurn = () => {
    if (turnSummary === undefined) return
    result.splice(turnSummary.at + 1, 0, {
      kind: "summary",
      id: `summary/turn/${turnSummary.target}`,
      of: "turn",
      target: turnSummary.target,
      steps: turnSummary.steps,
      toolNames: [],
    })
    turnSummary = undefined
  }

  for (const row of rows) {
    if (row.kind === "turn") {
      flushCalls()
      flushTurn()
      hidden = (fold.turns === "open") === fold.turnExceptions.includes(row.id)
      result.push(row)
      if (hidden) turnSummary = { at: result.length - 1, target: row.id, steps: 0 }
      continue
    }
    if (hidden) {
      // 折着的轮次里只数步骤行，别的行（工具、上下文、事件）不算。
      if (row.kind === "step" && turnSummary !== undefined) turnSummary.steps++
      continue
    }
    if (row.kind === "tool" && (fold.calls === "open") === fold.callExceptions.includes(step)) {
      if (callsSummary !== undefined) callsSummary.names.push(row.name)
      continue
    }
    if (row.kind === "step") {
      flushCalls()
      step = row.id
      result.push(row)
      callsSummary = { at: result.length - 1, target: row.id, names: [] }
      continue
    }
    flushCalls()
    result.push(row)
  }
  flushCalls()
  flushTurn()
  return result
}

/** 一行在轮次分区里的位置：属于第几轮，是不是这一轮的第一行，以及所属轮次那一行的 id。 */
export type RowSection = {
  readonly turn: number | null
  readonly start: boolean
  /** 所属轮次那一行的 id；「轮次之间」没有轮次行，是 null。 */
  readonly id: string | null
}

/**
 * 每一行属于第几轮（`null` 是「轮次之间」）、它是不是这一轮的第一行，以及所属轮次那一行的 id。按行 id 查。
 * 遇到 `turn` 行就开始新一轮，轮次号用这一行的 `index`，它自己是这一轮的第一行；
 * 之后的行都属于这一轮，直到下一个 `turn` 行。第一条 `turn` 行之前的行是「轮次之间」，
 * 其中第一行（如果有）算这个区域的第一行。
 */
export function turnSections(rows: readonly Row[]): ReadonlyMap<string, RowSection> {
  const sections = new Map<string, RowSection>()
  let turn: number | null = null
  let turnID: string | null = null
  let start = true
  for (const row of rows) {
    if (row.kind === "turn") {
      turn = row.index
      turnID = row.id
      start = true
    }
    sections.set(row.id, { turn, start, id: turnID })
    start = false
  }
  return sections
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
