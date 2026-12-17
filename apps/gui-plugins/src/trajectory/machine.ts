import type { Row } from "./rows"

// --- 选中 ---

/** 一次选中：表里的一行，或一个请求（`id` 是那个步骤行的 id：每一步就是一次请求）。 */
export type Selection = { readonly kind: "row"; readonly id: string } | { readonly kind: "request"; readonly id: string }

/** 选中在 store 里的样子：记下是哪个会话的，换了会话就不算数。 */
export type StoredSelection = { readonly key: string; readonly selection: Selection }

/**
 * 点了一行或一个请求之后的选中：和当前选中的是同一种、同一行就取消选中（再点一下回到什么都没选），
 * 否则换成新的。同一行从记录换成请求（或反过来）不算再点。
 */
export function toggleSelection(
  current: StoredSelection | undefined,
  key: string,
  selection: Selection,
): StoredSelection | undefined {
  if (current?.key === key && current.selection.kind === selection.kind && current.selection.id === selection.id) return undefined
  return { key, selection }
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

/** 完整过程里每一步默认先列出的行动数；其余行动收成「还有 N 次行动」摘要行。 */
export const PREVIEW_CALLS = 3

/**
 * 表的折叠状态：轮次、行动（工具调用）和子调用各有一个整体开关，个别轮次、步骤或调用可以和整体相反。
 * `calls` 的两种模式对应轨迹页的两个视图：
 * - `open`：完整过程。每一步先列 `PREVIEW_CALLS` 条行动，`callExpanded` 里的步骤列出全部；
 *   `callExceptions` 里的步骤列成摘要（双击一步收起它）。
 * - `folded`：只看思考。每一步的行动收成一条摘要，`callExceptions` 里的步骤单独展开。
 * 默认轮次正文打开、完整过程、子调用展开。
 */
export type Fold = {
  readonly turns: FoldSide
  readonly calls: FoldSide
  /** 子会话的工具调用（缩进挂在 subagent 调用下面）列不列出来。 */
  readonly subcalls: FoldSide
  /** 正文和整体相反的轮次。 */
  readonly turnExceptions: readonly string[]
  /** 行动和整体相反的步骤：完整过程里是收成摘要的步骤，只看思考里是展开全部行动的步骤。 */
  readonly callExceptions: readonly string[]
  /** 完整过程里点开「还有 N 次行动」的步骤：列出这一步的全部行动。 */
  readonly callExpanded: readonly string[]
  /** 子调用和整体相反的调用（那次调用行的 id）。 */
  readonly subcallExceptions: readonly string[]
}

/**
 * 默认折叠状态：轮次正文打开、完整过程（每步先露前几条行动）、子调用展开。每次要放进 store 时新建一份：
 * `setStore` 把新对象并进旧对象，共享同一个常量会让一个页签的折叠状态漏到别的页签和会话。
 */
export function createFold(): Fold {
  return {
    turns: "open",
    calls: "open",
    subcalls: "open",
    turnExceptions: [],
    callExceptions: [],
    callExpanded: [],
    subcallExceptions: [],
  }
}

/** 复制一份折叠状态，四个例外清单也换成新数组：store 会改写对象本身，不能共享。 */
export function copyFold(fold: Fold): Fold {
  return {
    ...fold,
    turnExceptions: [...fold.turnExceptions],
    callExceptions: [...fold.callExceptions],
    callExpanded: [...fold.callExpanded],
    subcallExceptions: [...fold.subcallExceptions],
  }
}

/** 切到完整过程或只看思考；切换视图时清掉单步的临时展开/收起，回到这一视图的默认样子。 */
export function setCallsMode(fold: Fold, calls: FoldSide): Fold {
  if (fold.calls === calls && fold.callExceptions.length === 0 && fold.callExpanded.length === 0) return fold
  return { ...fold, calls, callExceptions: [], callExpanded: [] }
}

export type FoldTarget =
  /** 把列出的每一轮单独折起来，或全部打开；不动整体的「轮次」开关。 */
  | { readonly kind: "all"; readonly turns: readonly string[] }
  | { readonly kind: "turns" }
  | { readonly kind: "calls" }
  | { readonly kind: "subcalls" }
  | { readonly kind: "turn"; readonly id: string }
  | { readonly kind: "step"; readonly id: string }
  /** 完整过程里点开一步的「还有 N 次行动」：列出这一步剩下的全部行动。 */
  | { readonly kind: "more"; readonly id: string }
  /** 翻一次调用的子调用（`id` 是那次调用行的 id）。 */
  | { readonly kind: "call"; readonly id: string }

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
      return setCallsMode(fold, fold.calls === "open" ? "folded" : "open")
    case "subcalls":
      return { ...fold, subcalls: fold.subcalls === "open" ? "folded" : "open", subcallExceptions: [] }
    case "turn":
      return { ...fold, turnExceptions: flip(fold.turnExceptions, target.id) }
    case "step":
      return { ...fold, callExceptions: flip(fold.callExceptions, target.id) }
    case "more":
      return { ...fold, callExpanded: flip(fold.callExpanded, target.id) }
    case "call":
      return { ...fold, subcallExceptions: flip(fold.subcallExceptions, target.id) }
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
 * 表里实际显示的行：
 * - 收起的轮次只剩轮次行加一条摘要行（`summary/turn/<轮次行>`）。
 * - 完整过程（`calls: "open"`）：每一步先列 `PREVIEW_CALLS` 条行动，多出来的收成一条
 *   `summary/more/<步骤行>` 摘要行；`callExpanded` 里的步骤列出全部行动，`callExceptions` 里的步骤收起全部行动
 *   （一条 `summary/calls/<步骤行>`）。摘要行插在它接续的那一行（步骤行或最后一条露出的行动）后面。
 * - 只看思考（`calls: "folded"`）：每一步的行动都收成 `summary/calls/<步骤行>`，`callExceptions` 里的步骤单独展开。
 * - 子调用行（子会话的工具调用，`buildSubcalls` 给的，紧跟在它挂的那条调用行后面）跟着调用行走，
 *   调用行藏掉时一起藏掉；子调用收起时调用行后面换一条摘要行，id 是 `summary/subcalls/<调用行 id>`。
 */
export function visibleRows(rows: readonly Row[], fold: Fold): Row[] {
  const calls = new Map<string, Extract<Row, { kind: "subtool" }>[]>()
  for (const row of rows) {
    if (row.kind !== "subtool") continue
    const list = calls.get(row.call)
    if (list) list.push(row)
    else calls.set(row.call, [row])
  }
  /** 这次调用的子调用现在列不列出来：跟着整体开关，被单独翻过的调用相反。 */
  const subcallsShown = (call: string) => (fold.subcalls === "open") !== fold.subcallExceptions.includes(call)
  const result: Row[] = []
  let hidden = false
  let step = ""
  /** 当前步骤最多列出几条行动；`Infinity` 是全部。 */
  let budget = Number.POSITIVE_INFINITY
  let seenTools = 0
  // 行动摘要先记下要插到结果里的位置，等这一步的行数完（下一个步骤、别的行或表尾）再插进去。
  let pending:
    | { at: number; target: string; of: "calls" | "more"; names: string[]; count: number }
    | undefined
  let turnSummary: { at: number; target: string; steps: number } | undefined

  const flushActions = () => {
    if (pending === undefined) return
    const current = pending
    pending = undefined
    if (current.names.length === 0) return
    result.splice(current.at, 0, {
      kind: "summary",
      id: current.of === "calls" ? `summary/calls/${current.target}` : `summary/more/${current.target}`,
      of: current.of,
      target: current.target,
      steps: current.of === "more" ? current.count : 0,
      toolNames: current.names,
    })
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
    if (row.kind === "subtool") continue
    if (row.kind === "turn") {
      flushActions()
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
    if (row.kind === "step") {
      flushActions()
      step = row.id
      result.push(row)
      const folded = (fold.calls === "open") === fold.callExceptions.includes(row.id)
      if (folded) budget = 0
      else if (fold.calls === "open" && !fold.callExpanded.includes(row.id)) budget = PREVIEW_CALLS
      else budget = Number.POSITIVE_INFINITY
      seenTools = 0
      if (budget === 0) pending = { at: result.length, target: row.id, of: "calls", names: [], count: 0 }
      continue
    }
    if (row.kind === "tool") {
      seenTools++
      if (seenTools > budget) {
        if (pending === undefined) pending = { at: result.length, target: step, of: "more", names: [], count: 0 }
        pending.names.push(row.name)
        pending.count++
        continue
      }
      result.push(row)
      const nested = calls.get(row.id) ?? []
      if (nested.length === 0) continue
      if (subcallsShown(row.id)) result.push(...nested)
      else {
        result.push({
          kind: "summary",
          id: `summary/subcalls/${row.id}`,
          of: "subcalls",
          target: row.id,
          steps: 0,
          toolNames: nested.map((subtool) => subtool.name),
        })
      }
      continue
    }
    flushActions()
    step = ""
    budget = Number.POSITIVE_INFINITY
    seenTools = 0
    result.push(row)
  }
  flushActions()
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

/**
 * 属于第 `turn` 轮的行：轮次行本身和它后面的行，直到下一轮的轮次行为止。
 * 时间概览条选中某一轮时只画这些行。轮次之间的行不属于任何一轮；表里没有这一轮时是空数组。
 */
export function turnRows(rows: readonly Row[], turn: number): Row[] {
  const result: Row[] = []
  let inside = false
  for (const row of rows) {
    if (row.kind === "turn") inside = row.index === turn
    if (inside) result.push(row)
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
