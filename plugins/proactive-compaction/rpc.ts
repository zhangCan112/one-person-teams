// proactive-compaction 的 RPC 契约 —— 唯一一份定义，两端共用：
//   server 端（plugins/proactive-compaction/index.ts）拿它注册处理器（ctx.rpc.register）；
//   自有 Web UI 设置页（apps/app/src/settings/proactive-compaction/）拿它读写托管服务里的配置。
// 配置字段与 JSON Schema 由 config.ts 的契约派生，这里不再重复字段清单。
import { Rpc } from "@opencode/plugin/rpc"
import { CONFIG_JSON_SCHEMA } from "./config"

export const ProactiveCompaction = Rpc.define({
  id: "proactive-compaction",
  methods: {
    getConfig: {
      input: { type: "object", properties: {}, additionalProperties: false },
      output: CONFIG_JSON_SCHEMA,
    },
    setConfig: {
      input: {
        type: "object",
        properties: CONFIG_JSON_SCHEMA.properties,
        additionalProperties: false,
      },
      output: CONFIG_JSON_SCHEMA,
    },
  },
  events: {},
})
