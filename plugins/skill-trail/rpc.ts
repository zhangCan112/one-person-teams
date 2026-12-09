// skill-trail 的 RPC 契约 —— 唯一一份定义,两端共用:
//   server 端(index.ts setup)拿它注册处理器(ctx.rpc.register);
//   GUI 端(apps/app/src/insights/data.ts)拿它构造子客户端(client.rpc(SkillTrail).summary)。
// 形状用 JSON Schema(官方 RPC 的原生格式,零依赖):两端都拿不到静态类型,
// 取值按不可信数据收窄(GUI 侧 sanitizeTrailSummary),改字段必须两端一起改。
// method 只此一个:summary = 双层聚合(明细层窗口 + 累计层终身计数,读时 heal),
// 形状与 /skill-trail 报告的 JSON 导出同构(TrailSummary + 每行的 sessionIDs)。
import { Rpc } from "@opencode/plugin/rpc"

const totalsSchema = {
  type: "object",
  properties: {
    total: { type: "number" },
    userTriggers: { type: "number" },
    modelTriggers: { type: "number" },
    errors: { type: "number" },
    firstUsedAt: { type: "number" },
    lastUsedAt: { type: "number" },
  },
  required: ["total", "userTriggers", "modelTriggers", "errors", "firstUsedAt", "lastUsedAt"],
  additionalProperties: false,
} as const

const skillRowSchema = {
  type: "object",
  properties: {
    skillID: { type: "string" },
    name: { type: "string" },
    total: { type: "number" },
    userTriggers: { type: "number" },
    modelTriggers: { type: "number" },
    errors: { type: "number" },
    sessions: { type: "number" },
    sessionIDs: { type: "array", items: { type: "string" } },
    lastUsedAt: { type: "number" },
    firstUsedAt: { type: "number" },
    agents: {
      type: "array",
      items: {
        type: "object",
        properties: { agent: { type: "string" }, count: { type: "number" } },
        required: ["agent", "count"],
        additionalProperties: false,
      },
    },
    contexts: { type: "array", items: { type: "string" } },
    lifetime: totalsSchema,
  },
  required: [
    "skillID",
    "total",
    "userTriggers",
    "modelTriggers",
    "errors",
    "sessions",
    "sessionIDs",
    "lastUsedAt",
    "firstUsedAt",
    "agents",
    "contexts",
    "lifetime",
  ],
  additionalProperties: false,
} as const

export const SkillTrail = Rpc.define({
  id: "skill-trail",
  methods: {
    summary: {
      input: { type: "object", properties: {}, additionalProperties: false },
      output: {
        type: "object",
        properties: {
          generatedAt: { type: "number" },
          sessionCount: { type: "number" },
          recordCount: { type: "number" },
          windowFrom: { type: "number" },
          windowTo: { type: "number" },
          availableCount: { type: "number" },
          unusedBasis: { type: "string", enum: ["window", "totals"] },
          lifetimeCoverage: {
            type: "object",
            properties: { from: { type: "number" }, to: { type: "number" } },
            required: ["from", "to"],
            additionalProperties: false,
          },
          skills: { type: "array", items: skillRowSchema },
          unused: {
            type: "array",
            items: {
              type: "object",
              properties: { id: { type: "string" }, name: { type: "string" } },
              required: ["id"],
              additionalProperties: false,
            },
          },
        },
        required: ["generatedAt", "sessionCount", "recordCount", "availableCount", "unusedBasis", "skills", "unused"],
        additionalProperties: false,
      },
    },
  },
  events: {},
})
