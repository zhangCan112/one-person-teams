// harness-modes 的 RPC 契约：自有 Web UI 的输入区用它读取当前可用工具，供极简模式的会话级配置按来源分组勾选。
import { Rpc } from "@opencode/plugin/rpc"

export const HarnessModes = Rpc.define({
  id: "harness-modes",
  methods: {
    listTools: {
      input: { type: "object", properties: {}, additionalProperties: false },
      output: {
        type: "array",
        items: {
          type: "object",
          properties: {
            name: { type: "string" },
            permission: { type: "string" },
            description: { type: "string" },
            source: { type: "string" },
            namespace: { type: "string" },
            mcpServer: { type: "string" },
            mcpTitle: { type: "string" },
          },
          required: ["name", "permission", "description", "source"],
        },
      },
    },
  },
  events: {},
})
