// proactive-compaction 的 RPC 契约 —— 唯一一份定义，两端共用：
//   server 端（plugins/proactive-compaction/index.ts）拿它注册处理器（ctx.rpc.register）；
//   自有 Web UI 设置页（apps/app/src/settings/proactive-compaction/）拿它读写托管服务里的配置。
import { Rpc } from "@opencode/plugin/rpc"
import { REMINDER_PRESETS, SUMMARY_PRESETS } from "./presets"

const NUDGE_PRESET_ENUM = [...REMINDER_PRESETS.map((p) => p.id), "custom"]
const SUMMARY_PRESET_ENUM = [...SUMMARY_PRESETS.map((p) => p.id), "custom"]

const CONFIG_SCHEMA = {
  type: "object",
  properties: {
    enabled: { type: "boolean" },
    thresholdMode: { type: "string", enum: ["percent", "tokens"] },
    thresholdPercent: { type: "number" },
    thresholdTokens: { type: "number" },
    cooldownSteps: { type: "number" },
    keepRecentMessages: { type: "number" },
    reminderPreset: { type: "string", enum: NUDGE_PRESET_ENUM },
    reminderPrompt: { type: "string" },
    summaryPreset: { type: "string", enum: SUMMARY_PRESET_ENUM },
    summaryPrompt: { type: "string" },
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
    "summaryPreset",
    "summaryPrompt",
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
