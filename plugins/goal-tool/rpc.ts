// 官方 goal 插件（`opencode.goal`）RPC 的调用契约：本插件只调用，不注册。
//
// 形状用 JSON Schema 照官方 `@opencode/schema/goal` 的 `Definition` 抄写（官方 RPC 的原生格式，零依赖），
// 只列 `get` 的入参和本插件读的字段，没列的字段照样在返回值里。静态类型拿不到，取值在 state.ts 的
// readGoal 里按不可信数据收窄。官方改了 id 或方法名，这里的调用会失败：工具如实告诉模型没设上，自动恢复
// 只记日志不插手。
import { Rpc } from "@opencode/plugin/rpc"

export const OfficialGoal = Rpc.define({
  id: "opencode.goal",
  methods: {
    get: {
      input: { type: "object", properties: { sessionID: { type: "string" } }, required: ["sessionID"] },
      output: {
        anyOf: [
          { type: "null" },
          {
            type: "object",
            properties: {
              id: { type: "string" },
              objective: { type: "string" },
              status: { type: "string", enum: ["active", "paused", "complete"] },
              reason: { type: "string" },
              updatedAt: { type: "number" },
            },
            required: ["id", "objective", "status"],
          },
        ],
      },
    },
  },
  events: {},
})
