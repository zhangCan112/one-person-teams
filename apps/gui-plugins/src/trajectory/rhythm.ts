import type { Row } from "./rows"

/** 工具调用区在一步里最少占的宽度比例（按这一步的格宽算，不是全局宽度）。 */
export const MIN_ACTION_SHARE = 0.15
/** 纯回复步骤里「回复」区最少占的比例。 */
export const MIN_REPLY_SHARE = 0.2

/** 节奏带缩略图里的一步：格宽由它生成的 token（推理 + 输出）决定。 */
export type TurnStep = {
  /** 步骤行的 id（`step/<消息 id>`），点击格子时用它定位到下层。 */
  readonly id: string
  /** 这一步在这一轮里的序号，从 1 起。 */
  readonly step: number
  /** 推理（思考）token。 */
  readonly reasoningTokens: number
  /** 可见输出 token（正文 + 工具名和参数）。 */
  readonly outputTokens: number
  /** `reasoningTokens + outputTokens`，决定格宽。 */
  readonly generatedTokens: number
  /** 这一步调用的工具名（含子调用），按出现顺序。 */
  readonly tools: readonly string[]
  /** 这一步第一条行动行的 id（工具行或子调用行），点击橙色区时跳过去。 */
  readonly actionID: string | undefined
  /** 这一步有没有回复正文（纯回复步骤画青绿色「回复」区）。 */
  readonly hasReply: boolean
  /** 这一步的思考耗时（毫秒），没有计时就是 undefined。 */
  readonly reasoningDuration: number | undefined
  readonly error: boolean
}

/** 一轮的步骤缩略图：按时间排好的步骤、生成 token 合计、行动次数和工具构成。 */
export type TurnRhythm = {
  readonly turnID: string
  readonly turn: number
  readonly steps: readonly TurnStep[]
  readonly generatedTokens: number
  readonly actionCount: number
  /** 工具名和次数，多的在前，同数按名字排。 */
  readonly toolCounts: readonly { readonly name: string; readonly count: number }[]
}

type DraftStep = {
  id: string
  step: number
  reasoningTokens: number
  outputTokens: number
  tools: string[]
  actionID: string | undefined
  hasReply: boolean
  reasoningDuration: number | undefined
  error: boolean
}

/**
 * 表的行按轮汇总成步骤缩略图：每轮列出它的步骤，每步带思考 token、可见输出 token、
 * 工具名和思考耗时。轮次之前的行不属于任何一轮，不画。只列工具的父调用和子调用都算行动，
 * 第一条行动行作为点击橙色区的落点。
 */
export function buildRhythm(rows: readonly Row[]): readonly TurnRhythm[] {
  const drafts: { turnID: string; turn: number; steps: DraftStep[] }[] = []
  let currentTurn: (typeof drafts)[number] | undefined
  let currentStep: DraftStep | undefined
  for (const row of rows) {
    if (row.kind === "turn") {
      currentTurn = { turnID: row.id, turn: row.index, steps: [] }
      drafts.push(currentTurn)
      currentStep = undefined
      continue
    }
    if (!currentTurn) continue
    if (row.kind === "step") {
      currentStep = {
        id: row.id,
        step: row.step,
        reasoningTokens: row.reasoningTokens ?? 0,
        outputTokens: row.outputTokens ?? 0,
        tools: [],
        actionID: undefined,
        hasReply: Boolean(row.reply || row.text),
        reasoningDuration: row.reasoningDuration,
        error: row.error !== undefined,
      }
      currentTurn.steps.push(currentStep)
      continue
    }
    if (row.kind === "tool" || row.kind === "subtool") {
      if (!currentStep) continue
      currentStep.tools.push(row.name)
      if (currentStep.actionID === undefined) currentStep.actionID = row.id
    }
  }
  return drafts.map((turn) => {
    const steps: TurnStep[] = turn.steps.map((step) => ({
      ...step,
      tools: [...step.tools],
      generatedTokens: step.reasoningTokens + step.outputTokens,
    }))
    const generatedTokens = steps.reduce((sum, step) => sum + step.generatedTokens, 0)
    const counts = new Map<string, number>()
    let actionCount = 0
    for (const step of steps) {
      actionCount += step.tools.length
      for (const name of step.tools) counts.set(name, (counts.get(name) ?? 0) + 1)
    }
    const toolCounts = [...counts]
      .map(([name, count]) => ({ name, count }))
      .sort((left, right) => right.count - left.count || left.name.localeCompare(right.name))
    return { turnID: turn.turnID, turn: turn.turn, steps, generatedTokens, actionCount, toolCounts }
  })
}

/** 一步里三种颜色各自占这一步格宽的比例：思考、工具调用、回复；三者相加为 1。 */
export type StepShares = { readonly think: number; readonly act: number; readonly reply: number }

/**
 * 一步内部分配：外层的格宽由生成 token 决定，这里只决定格内怎么切。
 * - 带工具调用的步骤：橙色工具区取实际输出占比，但至少 `MIN_ACTION_SHARE`（15%），
 *   否则工具调用 token 很少时在页面上看不见、也点不到；剩余归思考。
 * - 没有工具调用的纯回复步骤：青绿回复区取实际输出占比，至少 `MIN_REPLY_SHARE`（20%）；
 *   没有回复正文的步骤整格都是思考。
 */
export function stepShares(step: {
  readonly reasoningTokens: number
  readonly outputTokens: number
  readonly tools: readonly string[]
  readonly hasReply: boolean
}): StepShares {
  const generated = step.reasoningTokens + step.outputTokens
  const outputShare = generated > 0 ? step.outputTokens / generated : 0
  if (step.tools.length > 0) {
    const act = Math.max(outputShare, MIN_ACTION_SHARE)
    return { think: Math.max(0, 1 - act), act, reply: 0 }
  }
  if (step.hasReply || step.outputTokens > 0) {
    const reply = Math.max(outputShare, MIN_REPLY_SHARE)
    return { think: Math.max(0, 1 - reply), act: 0, reply }
  }
  return { think: 1, act: 0, reply: 0 }
}
