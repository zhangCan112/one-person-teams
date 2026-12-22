// Shadow clone fork 意外中断后的确定性恢复判断（纯函数）。
// 根会话只从公开会话上下文识别「被服务重启打断的 subagent_fork 调用」；
// fork 会话只从上下文尾部区分仍在运行、已收尾或被中断停在错误尾部。

import type { ForkExecutionOutcome, ForkMemberRecord } from "./types"

type RecordLike = Record<string, unknown>

function isRecord(value: unknown): value is RecordLike {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export function isRestartNotice(message: unknown): boolean {
  if (!isRecord(message) || message.type !== "synthetic") return false
  if (isRecord(message.metadata) && message.metadata.notice === "restart") return true
  return message.description === "Continuing after restart"
}

export type InterruptedForkPart = {
  readonly name?: string
}

export type InterruptedForkCall = {
  readonly messageID: string
  readonly interruptedParts: readonly InterruptedForkPart[]
  readonly completedNames: readonly string[]
}

/**
 * 在根会话上下文里找到最近一次 subagent_fork 调用；只有这次调用被中断（error）
 * 且其后出现过服务重启通知（synthetic notice: restart）时才认为它是可恢复的调用。
 */
export function findRestartInterruptedForkCall(
  messages: readonly unknown[],
  currentMessageID?: string,
): InterruptedForkCall | undefined {
  const list = Array.isArray(messages) ? messages : []
  let end = list.length
  if (currentMessageID) {
    for (let index = list.length - 1; index >= 0; index--) {
      if (isRecord(list[index]) && list[index].id === currentMessageID) {
        end = index
        break
      }
    }
  }

  for (let index = end - 1; index >= 0; index--) {
    const message = list[index]
    if (!isRecord(message) || message.type !== "assistant" || !Array.isArray(message.content)) continue
    const parts = message.content.filter(
      (part): part is RecordLike => isRecord(part) && part.type === "tool" && part.name === "subagent_fork",
    )
    if (parts.length === 0) continue
    const messageID = typeof message.id === "string" ? message.id : ""
    if (!messageID) return undefined

    const interruptedParts: InterruptedForkPart[] = []
    const interruptedNames = new Set<string>()
    const completedNames: string[] = []
    for (const part of parts) {
      const state = isRecord(part.state) ? part.state : undefined
      const input = state && isRecord(state.input) ? state.input : undefined
      const name = typeof input?.name === "string" && input.name.trim() ? input.name.trim() : undefined
      if (state?.status === "error") {
        interruptedParts.push(name ? { name } : {})
        if (name) interruptedNames.add(name)
      } else if (state?.status === "completed" && name) {
        completedNames.push(name)
      }
    }
    if (interruptedParts.length === 0) return undefined

    let restarted = false
    for (let after = index + 1; after < end; after++) {
      if (isRestartNotice(list[after])) {
        restarted = true
        break
      }
    }
    if (!restarted) return undefined

    return {
      messageID,
      interruptedParts,
      completedNames: completedNames.filter((name) => !interruptedNames.has(name)),
    }
  }
  return undefined
}

export type ForkTail =
  | { readonly kind: "running" }
  | { readonly kind: "idle"; readonly outcome: ForkExecutionOutcome }
  | { readonly kind: "error-tail" }

/** 判断 fork 会话上下文末尾：正在跑、已有终态 idle，或停在未收尾的错误消息上。 */
export function classifyForkTail(messages: readonly unknown[]): ForkTail {
  const list = Array.isArray(messages) ? messages : []
  const last = list[list.length - 1]
  if (!isRecord(last)) return { kind: "running" }
  if (last.type === "idle") {
    if (last.outcome === "succeeded") return { kind: "idle", outcome: "completed" }
    if (last.outcome === "failed") return { kind: "idle", outcome: "failed" }
    if (last.outcome === "interrupted") return { kind: "idle", outcome: "interrupted" }
    return { kind: "running" }
  }
  if (last.type === "assistant") {
    const failed = last.finish === "error" || last.error !== undefined
    if (failed && last.retry === undefined) return { kind: "error-tail" }
  }
  return { kind: "running" }
}

/**
 * 把待恢复的 fork 调用按匹配优先顺序排好：原调用名精确/忽略大小写/前缀，
 * 再按创建顺序兜底；已认领的候选跳过。
 */
export function orderForkRecoveryCandidates(input: {
  readonly candidates: readonly (ForkMemberRecord & { readonly callMessageID?: string })[]
  readonly interruptedCall: InterruptedForkCall
  readonly requestedName?: string
  readonly claimed: ReadonlySet<string>
}): readonly ForkMemberRecord[] {
  const completedNames = new Set(input.interruptedCall.completedNames)
  const interruptedNames = new Set(
    input.interruptedCall.interruptedParts.flatMap((part) => (part.name ? [part.name] : [])),
  )
  const pool = input.candidates.filter((candidate) => {
    if (input.claimed.has(candidate.childSessionID)) return false
    if (completedNames.has(candidate.name) && !interruptedNames.has(candidate.name)) return false
    const callMessageID = candidate.callMessageID ?? candidate.boundaryMessageID
    return (
      callMessageID === input.interruptedCall.messageID ||
      candidate.boundaryMessageID === input.interruptedCall.messageID
    )
  })
  const ordered = [...pool].sort(
    (left, right) =>
      left.createdAt - right.createdAt ||
      left.childSessionID.localeCompare(right.childSessionID) ||
      left.name.localeCompare(right.name),
  )
  const requested = input.requestedName?.trim() ?? ""
  if (!requested) return ordered

  const exact = ordered.filter((candidate) => candidate.name === requested)
  if (exact.length > 0) return exact
  const folded = requested.toLowerCase()
  const insensitive = ordered.filter((candidate) => candidate.name.toLowerCase() === folded)
  if (insensitive.length > 0) return insensitive
  const prefixed = ordered.filter(
    (candidate) =>
      candidate.name.length > 0 &&
      (requested.startsWith(candidate.name) || candidate.name.startsWith(requested)),
  )
  if (prefixed.length === 0) return ordered
  return [...prefixed].sort(
    (left, right) =>
      right.name.length - left.name.length ||
      left.createdAt - right.createdAt ||
      left.childSessionID.localeCompare(right.childSessionID),
  )
}
