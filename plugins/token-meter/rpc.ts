// token-meter 的 RPC 契约 —— 唯一一份定义,两端共用:
//   server 端(index.ts setup)拿它注册处理器(ctx.rpc.register);
//   GUI 端(apps/app/src/insights/data.ts)拿它构造子客户端(client.rpc(TokenMeter).summary)。
// 形状用 JSON Schema(官方 RPC 的原生格式,零依赖):两端都拿不到静态类型,取值按不可信
// 数据收窄(GUI 侧 sanitizeTokenMeter),改字段必须两端一起改。
// method 只此一个:summary = 按用途的终身词元归因（prompt 各类别=真值总量×字符占比估算，
// 思考=回放摊分+生成真值（合并展示），模型回复=usage 真值）。
import { Rpc } from "@opencode/plugin/rpc"

const PURPOSE_KEYS = ["system", "tools", "user", "injected", "skill", "tool", "history", "reasoning", "output"] as const

export const TOKEN_METER_PURPOSES = PURPOSE_KEYS

export const TokenMeter = Rpc.define({
  id: "token-meter",
  methods: {
    summary: {
      input: { type: "object", properties: {}, additionalProperties: false },
      output: {
        type: "object",
        properties: {
          generatedAt: { type: "number" },
          steps: { type: "number" },
          promptTotal: { type: "number" },
          reasoning: { type: "number" },
          output: { type: "number" },
          firstAt: { type: "number" },
          purposes: {
            type: "array",
            items: {
              type: "object",
              properties: {
                key: { type: "string", enum: [...PURPOSE_KEYS] },
                tokens: { type: "number" },
              },
              required: ["key", "tokens"],
              additionalProperties: false,
            },
          },
          sessions: {
            type: "array",
            items: {
              type: "object",
              properties: {
                sessionID: { type: "string" },
                purposes: {
                  type: "array",
                  items: {
                    type: "object",
                    properties: {
                      key: { type: "string", enum: [...PURPOSE_KEYS] },
                      tokens: { type: "number" },
                    },
                    required: ["key", "tokens"],
                    additionalProperties: false,
                  },
                },
              },
              required: ["sessionID", "purposes"],
              additionalProperties: false,
            },
          },
        },
        required: ["generatedAt", "steps", "promptTotal", "reasoning", "output", "purposes"],
        additionalProperties: false,
      },
    },
  },
  events: {},
})
