// 测试共用的样例数据与内存存储。
import type { ReviewIO } from "./store"
import type { DecisionRecord, ReviewReport, StoredReview } from "./types"

export const sampleDecisionRecord: DecisionRecord = {
  reviewedBy: "reviewer-model",
  audit: { checkedRows: 2, summary: "Rows match the transcript; no gaps found." },
  attention: [
    { rowId: "d01", note: "Verification only points to a commit, not to test output." },
    { rowId: null, note: "An open blocker is easy to miss in the final summary." },
  ],
  rows: [
    {
      id: "d01",
      ts: "2026-05-24T09:02:00Z",
      phase: "start",
      decision: "counted the work before starting",
      why: "wanted to know the size before a long run",
      evidence: "commit 3a9f1c2",
      result: "found 5 things to sort out",
      outcome: "verified",
    },
    {
      id: "d02",
      ts: "2026-05-24T09:40:00Z",
      phase: "implementation",
      decision: "kept the widget styles unchanged",
      why: "keep the change small and the result identical",
      evidence: "src/widget.css:12",
      result: "open",
      outcome: "open",
    },
  ],
}

export const sampleReport: ReviewReport = {
  summary: "One durable lesson about verifying on the real artifact.",
  accepted: [
    {
      id: "d01",
      problem: "The agent claimed tests passed without running them.",
      proposal: "Require a check on the real artifact before reporting success.",
      target: ".agents/skills/example/SKILL.md",
    },
  ],
  backlog: [
    {
      id: "d02",
      title: "Add a check for missing verification",
      note: "A script can detect success claims made without running commands.",
    },
  ],
  rejected: [
    {
      id: "d02",
      finding: "A commit SHA was mentioned.",
      reason: "Drifts over time; not durable.",
    },
  ],
}

export const sampleStoredReview: StoredReview = {
  sessionID: "ses_1",
  analyzedAt: 1_700_000_000_000,
  durationSeconds: 12.3,
  branchSessionID: "fork-1",
  reviewedBy: sampleDecisionRecord.reviewedBy,
  audit: sampleDecisionRecord.audit,
  attention: sampleDecisionRecord.attention,
  rows: sampleDecisionRecord.rows,
  report: sampleReport,
}

export function memoryIO(pageSize = 20) {
  const values = new Map<string, unknown>()
  const io: ReviewIO = {
    get: async (key) => values.get(key),
    set: async (key, value) => {
      values.set(key, value)
    },
    remove: async (key) => {
      values.delete(key)
    },
    scan: async (query) => {
      const keys = [...values.keys()]
        .filter((key) => key.startsWith(query.prefix) && (query.after === undefined || key > query.after))
        .sort()
      const page = keys.slice(0, pageSize)
      return {
        entries: page.map((key) => ({ key, value: values.get(key) })),
        next: keys.length > pageSize ? page[page.length - 1] : undefined,
      }
    },
  }
  return { io, values }
}
