// 模型工具 read_decision_review（命名空间 review）：讨论会话通过它按原始会话 id 读取最终合并报告。
// 返回决策记录与复盘报告，不暴露旁路分支会话 id。
import type { StoredReview } from "./types"

export const READ_TOOL_NAME = "read_decision_review"
export const READ_TOOL_NAMESPACE = "review"

export const READ_TOOL_SHORT_DESCRIPTION = "Read the saved decision review report for a session."

export const READ_TOOL_DESCRIPTION =
  "Read the final merged decision-review report saved for a source session: its decision record (reviewedBy, audit, attention, rows) and reflect review report (summary, accepted proposals, backlog, rejected findings). " +
  "Pass the source session id. The report is stored by the decision-review plugin; the analysis branch session is not exposed."

export const READ_TOOL_INPUT = {
  type: "object",
  properties: {
    sessionID: {
      type: "string",
      description: "The source session id whose saved decision review report should be read.",
    },
  },
  required: ["sessionID"],
  additionalProperties: false,
} as const

export type ReadDecisionReviewToolRuntime = {
  readonly read: (sessionID: string) => Promise<StoredReview | undefined>
}

export function readDecisionReviewPayload(result: StoredReview) {
  return {
    sourceSessionID: result.sessionID,
    analyzedAt: result.analyzedAt,
    decisionRecord: {
      reviewedBy: result.reviewedBy,
      audit: result.audit,
      attention: result.attention,
      rows: result.rows,
    },
    reviewReport: result.report,
  }
}

export function createReadDecisionReviewTool(runtime: ReadDecisionReviewToolRuntime) {
  return {
    name: READ_TOOL_NAME,
    options: { namespace: READ_TOOL_NAMESPACE, permission: READ_TOOL_NAME },
    description: READ_TOOL_DESCRIPTION,
    input: READ_TOOL_INPUT,
    execute: async (input: unknown) => {
      const record = typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {}
      const sessionID = typeof record.sessionID === "string" ? record.sessionID.trim() : ""
      if (sessionID === "") {
        return {
          content: "No decision review was read: sessionID is required.",
          metadata: { ok: false, code: "invalid" },
        }
      }

      try {
        const result = await runtime.read(sessionID)
        if (!result) {
          return {
            content: `No decision review is saved for session ${sessionID}. Run the decision review on that session first, then call read_decision_review again.`,
            metadata: { ok: false, code: "not-found" },
          }
        }
        return {
          content: JSON.stringify(readDecisionReviewPayload(result)),
          metadata: { ok: true, sourceSessionID: result.sessionID },
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        return {
          content: `Could not read the decision review for session ${sessionID}: ${message.trim() || "unknown error"}`,
          metadata: { ok: false, code: "internal" },
        }
      }
    },
  }
}
