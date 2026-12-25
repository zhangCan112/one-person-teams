import { describe, expect, test } from "bun:test"
import { sampleStoredReview } from "./test-support"
import {
  createReadDecisionReviewTool,
  READ_TOOL_INPUT,
  READ_TOOL_NAME,
  READ_TOOL_NAMESPACE,
  readDecisionReviewPayload,
} from "./tool"
import type { StoredReview } from "./types"

describe("read_decision_review tool", () => {
  test("registers under the review namespace with its own permission", () => {
    const tool = createReadDecisionReviewTool({ read: async () => undefined })
    expect(tool.name).toBe("read_decision_review")
    expect(tool.options).toEqual({ namespace: "review", permission: "read_decision_review" })
    expect(READ_TOOL_NAMESPACE).toBe("review")
    expect(READ_TOOL_NAME).toBe("read_decision_review")
    expect(READ_TOOL_INPUT.required).toEqual(["sessionID"])
  })

  test("returns the merged record and report without the branch session id", async () => {
    const seen: string[] = []
    const tool = createReadDecisionReviewTool({
      read: async (sessionID) => {
        seen.push(sessionID)
        return sessionID === "ses_1" ? sampleStoredReview : undefined
      },
    })
    const result = await tool.execute({ sessionID: " ses_1 " })
    expect(seen).toEqual(["ses_1"])
    expect(result.metadata).toEqual({ ok: true, sourceSessionID: "ses_1" })

    const payload = JSON.parse(result.content as string)
    expect(payload).toEqual({
      sourceSessionID: "ses_1",
      analyzedAt: sampleStoredReview.analyzedAt,
      decisionRecord: {
        reviewedBy: sampleStoredReview.reviewedBy,
        audit: sampleStoredReview.audit,
        attention: sampleStoredReview.attention,
        rows: sampleStoredReview.rows,
      },
      reviewReport: sampleStoredReview.report,
    })
    expect(Object.keys(payload)).not.toContain("branchSessionID")
    expect(result.content).not.toContain("fork-1")
    expect(readDecisionReviewPayload(sampleStoredReview)).toEqual(payload)
  })

  test("returns clear error content when the review is missing, input is invalid or storage fails", async () => {
    const missing = createReadDecisionReviewTool({ read: async () => undefined })
    const absent = await missing.execute({ sessionID: "ses_missing" })
    expect(absent.content).toContain("No decision review is saved for session ses_missing")
    expect(absent.metadata).toEqual({ ok: false, code: "not-found" })

    const invalid = await missing.execute({})
    expect(invalid.content).toContain("sessionID is required")
    expect(invalid.metadata).toEqual({ ok: false, code: "invalid" })

    const broken = createReadDecisionReviewTool({
      read: async () => {
        throw new Error("disk offline")
      },
    })
    const failed = await broken.execute({ sessionID: "ses_1" })
    expect(failed.content).toContain("Could not read the decision review for session ses_1: disk offline")
    expect(failed.metadata).toEqual({ ok: false, code: "internal" })

    const stored: StoredReview = sampleStoredReview
    expect(stored.branchSessionID).toBe("fork-1")
  })
})
