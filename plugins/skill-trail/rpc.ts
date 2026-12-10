// skill-trail 的 RPC 契约 —— 唯一一份定义，两端共用：
//   server 端(index.ts setup)拿它注册处理器(ctx.rpc.register)；
//   GUI 端(apps/app/src/insights/data.ts)拿它构造子客户端(client.rpc(SkillTrail).summary)。
// 形状用 JSON Schema(官方 RPC 的原生格式，零依赖)：两端都拿不到静态类型，取值按不可信数据收窄
//   (GUI 侧 sanitizeTrailSummary)，改字段必须两端一起改。
// method 只此一个：summary = 每个技能的加载合计(次数、失败数、出现过的会话)与从未加载的可见技能。
//   数是写入时累加好的，这里只是把 storage 里现成的数报出来。input.from 给了(洞察页选了时间范围)就
//   报范围内口径——插件按日分桶在写入时累加出来的，旧版终身账没有按天数据，范围口径不含它；
//   缺省报终身口径(含旧版账)。输出里的 since/unused/availableCount 与 sessionIDs 始终终身口径，
//   sessionIDs 供洞察页点技能行筛会话卡(会话卡自己已按范围筛过，交集即范围内出现过的)。
import { Rpc } from "@opencode/plugin/rpc"

export const SkillTrail = Rpc.define({
  id: "skill-trail",
  methods: {
    summary: {
      input: {
        type: "object",
        properties: {
          // 范围起点（Unix 毫秒，含）：给了就按它报范围内口径（按日分桶求和）；缺省 = 终身口径。
          // 命名对齐官方统计接口的 from（洞察页 fetchCore 同名参数）。
          from: { type: "number" },
        },
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          generatedAt: { type: "number" },
          // 统计起点（插件最早记下的一次加载，终身口径）：页面判断「插件起点是否落在所选范围内」用
          since: { type: "number" },
          availableCount: { type: "number" },
          skills: {
            type: "array",
            items: {
              type: "object",
              properties: {
                skillID: { type: "string" },
                name: { type: "string" },
                total: { type: "number" },
                errors: { type: "number" },
                sessionIDs: { type: "array", items: { type: "string" } },
              },
              required: ["skillID", "total", "errors", "sessionIDs"],
              additionalProperties: false,
            },
          },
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
        required: ["generatedAt", "availableCount", "skills", "unused"],
        additionalProperties: false,
      },
    },
  },
  events: {},
})
