// proactive-compaction 的 RPC 契约 —— 唯一一份定义，两端共用：
//   server 端（plugins/proactive-compaction/index.ts）拿它注册处理器（ctx.rpc.register）；
//   自有 Web UI 设置页（apps/app/src/settings/proactive-compaction/）拿它读写托管服务里的配置。
import { Rpc } from "@opencode/plugin/rpc"

const CUSTOM_PRESET_SCHEMA = {
  type: "object",
  properties: {
    id: { type: "string" },
    name: { type: "string" },
    prompt: { type: "string" },
  },
  required: ["id", "name", "prompt"],
  additionalProperties: false,
} as const

const CONFIG_SCHEMA = {
  type: "object",
  properties: {
    enabled: { type: "boolean" },
    thresholdMode: { type: "string", enum: ["percent", "tokens"] },
    thresholdPercent: { type: "number" },
    thresholdTokens: { type: "number" },
    cooldownSteps: { type: "number" },
    keepRecentMessages: { type: "number" },
    reminderPreset: { type: "string" },
    reminderPrompt: { type: "string" },
    customReminderPresets: { type: "array", items: CUSTOM_PRESET_SCHEMA },
    summaryPreset: { type: "string" },
    summaryPrompt: { type: "string" },
    customSummaryPresets: { type: "array", items: CUSTOM_PRESET_SCHEMA },
  },
  required: [
    "enabled",
    "thresholdMode",
    "thresholdPercent",
    "thresholdTokens",
    "cooldownSteps",
    "keepRecentMessages",
    "reminderPreset",
    "reminderPrompt",
    "customReminderPresets",
    "summaryPreset",
    "summaryPrompt",
    "customSummaryPresets",
  ],
  additionalProperties: false,
} as const

export const ProactiveCompaction = Rpc.define({
  id: "proactive-compaction",
  methods: {
    getConfig: {
      input: { type: "object", properties: {}, additionalProperties: false },
      output: CONFIG_SCHEMA,
    },
    setConfig: {
      input: {
        type: "object",
        properties: CONFIG_SCHEMA.properties,
        additionalProperties: false,
      },
      output: CONFIG_SCHEMA,
    },
  },
  events: {},
})
