// decision-review 插件 · RPC 契约（JSON Schema，两端共用）。
// 界面通过 get / start / cancel / discuss 读取快照、发起或取消分析、在新主会话里讨论；
// 服务端每次落盘或状态变化后发 changed 事件，事件里带最新的 snapshot。
import { Rpc } from "@opencode/plugin/rpc"

const text = { type: "string" } as const
const nullableText = { anyOf: [text, { type: "null" }] } as const

const sessionInput = {
  type: "object",
  properties: { sessionID: text },
  required: ["sessionID"],
  additionalProperties: false,
} as const

const localizedSessionInput = {
  type: "object",
  properties: { sessionID: text, locale: text },
  required: ["sessionID"],
  additionalProperties: false,
} as const

const outcome = { type: "string", enum: ["verified", "open", "info"] } as const

const decisionRow = {
  type: "object",
  properties: {
    id: text,
    ts: text,
    phase: text,
    decision: text,
    why: text,
    evidence: text,
    result: text,
    outcome,
  },
  required: ["id", "ts", "phase", "decision", "why", "evidence", "result", "outcome"],
} as const

const attentionItem = {
  type: "object",
  properties: { rowId: nullableText, note: text },
  required: ["rowId", "note"],
} as const

const acceptedItem = {
  type: "object",
  properties: { id: text, problem: text, proposal: text, target: text },
  required: ["id", "problem", "proposal", "target"],
} as const

const backlogItem = {
  type: "object",
  properties: { id: text, title: text, note: text },
  required: ["id", "title", "note"],
} as const

const rejectedItem = {
  type: "object",
  properties: { id: text, finding: text, reason: text },
  required: ["id", "finding", "reason"],
} as const

const report = {
  type: "object",
  properties: {
    summary: text,
    accepted: { type: "array", items: acceptedItem },
    backlog: { type: "array", items: backlogItem },
    rejected: { type: "array", items: rejectedItem },
  },
  required: ["summary", "accepted", "backlog", "rejected"],
} as const

const storedReview = {
  type: "object",
  properties: {
    sessionID: text,
    analyzedAt: { type: "number" },
    durationSeconds: { type: "number" },
    branchSessionID: text,
    reviewedBy: text,
    audit: {
      type: "object",
      properties: { checkedRows: { type: "number" }, summary: text },
      required: ["checkedRows", "summary"],
    },
    attention: { type: "array", items: attentionItem },
    rows: { type: "array", items: decisionRow },
    report,
  },
  required: [
    "sessionID",
    "analyzedAt",
    "durationSeconds",
    "branchSessionID",
    "reviewedBy",
    "audit",
    "attention",
    "rows",
    "report",
  ],
} as const

const activeRun = {
  type: "object",
  properties: {
    attempt: { type: "number" },
    step: { type: "number", enum: [0, 1] },
    startedAt: { type: "number" },
    branchSessionID: text,
  },
  required: ["attempt", "step", "startedAt", "branchSessionID"],
} as const

const failure = {
  type: "object",
  properties: {
    code: { type: "string", enum: ["fork", "step-failed", "timeout", "no-text", "parse", "stale", "unknown"] },
    step: { type: "number", enum: [0, 1] },
    branchSessionID: text,
    message: text,
    detail: text,
  },
  required: ["code", "message"],
} as const

const snapshot = {
  type: "object",
  properties: {
    sessionID: text,
    directory: text,
    updatedAt: { type: "number" },
    result: storedReview,
    run: activeRun,
    error: failure,
  },
  required: ["sessionID", "updatedAt"],
} as const

const answer = {
  type: "object",
  properties: { ok: { type: "boolean" }, code: text, detail: text, snapshot },
  required: ["ok"],
} as const

const discussAnswer = {
  type: "object",
  properties: { ok: { type: "boolean" }, code: text, detail: text, sessionID: text },
  required: ["ok"],
} as const

export const DecisionReviewRpc = Rpc.define({
  id: "decision-review",
  methods: {
    /** 这个会话当前保存的决策复盘快照（结果、进行中的运行、最近一次失败）。 */
    get: { input: sessionInput, output: answer },
    /** 在旁路分支会话里重新开始两步分析；进行中时拒绝。locale 选择生成的决策记录与复盘报告语言。 */
    start: { input: localizedSessionInput, output: answer },
    /** 取消进行中的分析，保留上次保存的结果。 */
    cancel: { input: sessionInput, output: answer },
    /** 基于最终报告打开一个全新的主会话讨论改进；返回新会话 id。locale 选择讨论回复语言与新会话标题。 */
    discuss: { input: localizedSessionInput, output: discussAnswer },
  },
  events: {
    changed: {
      schema: {
        type: "object",
        properties: { sessionID: text, snapshot },
        required: ["sessionID", "snapshot"],
      },
    },
  },
})
