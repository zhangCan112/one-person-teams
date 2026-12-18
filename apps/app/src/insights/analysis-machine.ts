/**
 * AI 解读的生命周期状态机：idle → analyzing → ready / error；取消或收起回到 idle。
 * 纯 transition，无 I/O、定时器或信号；过期 attempt 的结果被忽略。
 */
import type { AnalysisModelChoice, AnalysisResult } from "./analysis"

export type AnalysisState =
  | { status: "idle" }
  | { status: "analyzing"; attempt: number; snapshotKey: string; model: AnalysisModelChoice; rangeLabel: string }
  | {
      status: "ready"
      attempt: number
      snapshotKey: string
      model: AnalysisModelChoice
      rangeLabel: string
      result: AnalysisResult
      analyzedAt: number
    }
  | {
      status: "error"
      attempt: number
      snapshotKey: string
      model: AnalysisModelChoice
      rangeLabel: string
      reason: string
    }

export type AnalysisEvent =
  | { type: "start"; attempt: number; snapshotKey: string; model: AnalysisModelChoice; rangeLabel: string }
  | { type: "succeed"; attempt: number; result: AnalysisResult; analyzedAt: number }
  | { type: "fail"; attempt: number; reason: string }
  | { type: "cancel" }
  | { type: "reset" }

export function createAnalysisState(): AnalysisState {
  return { status: "idle" }
}

export function transitionAnalysis(state: AnalysisState, event: AnalysisEvent): AnalysisState {
  switch (event.type) {
    case "start":
      return {
        status: "analyzing",
        attempt: event.attempt,
        snapshotKey: event.snapshotKey,
        model: event.model,
        rangeLabel: event.rangeLabel,
      }

    case "succeed": {
      if (state.status !== "analyzing" || state.attempt !== event.attempt) return state

      return {
        status: "ready",
        attempt: state.attempt,
        snapshotKey: state.snapshotKey,
        model: state.model,
        rangeLabel: state.rangeLabel,
        result: event.result,
        analyzedAt: event.analyzedAt,
      }
    }

    case "fail": {
      if (state.status !== "analyzing" || state.attempt !== event.attempt) return state

      return {
        status: "error",
        attempt: state.attempt,
        snapshotKey: state.snapshotKey,
        model: state.model,
        rangeLabel: state.rangeLabel,
        reason: event.reason,
      }
    }

    case "cancel":
      return state.status === "analyzing" ? { status: "idle" } : state

    case "reset":
      return state.status === "idle" ? state : { status: "idle" }
  }
}

/** 结果还在，但当前看板快照已经变了（范围、数据或服务器变化）：展示为“已过期，需重新分析”。 */
export function isAnalysisStale(state: AnalysisState, currentSnapshotKey: string): boolean {
  return state.status === "ready" && state.snapshotKey !== currentSnapshotKey
}
