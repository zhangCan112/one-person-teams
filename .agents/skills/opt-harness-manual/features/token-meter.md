# 词元去向（token-meter 插件）

harness 自带的服务端自定义插件：把每次 LLM 请求的词元按**用途**归因（系统提示词/工具定义/用户消息/注入内容/技能注入/工具调用/会话历史/模型思考 + 模型回复），供洞察页「词元去向」卡取数。官方公开接口给不了这个维度（usage 只按计费桶分，按用途需要看请求体本身），所以照 [skill-trail](skill-trail.md) 的模子自记录。

## 入口

- RPC `token-meter` 的 `summary` 方法（契约 `plugins/token-meter/rpc.ts`，两端共用）：洞察页取数。落在哪个 location 的实例上都报全部会话。
- 无命令出口；探针 `TOKEN_METER_PROBE=1` 写 tmpdir JSONL。

## 代码地图

- `plugins/token-meter/index.ts` — 接线层：`ctx.session.hook("context")` 采集（每次 agent 主循环请求发出前，结构化上下文；compaction/title/generate 走各自独立钩子，不混入）+ `session.step.ended/failed` 事件（真值 tokens）+ RPC 注册。
- `plugins/token-meter/meter.ts` — 纯函数：分部计量（按**模型消息**形状分桶——role + content 部件，2026-12-10 实证：钩子载荷不是会话记录的 type/text 形状；tool-call 输入与工具结果回灌记「工具调用」，skill 工具的结果记「技能注入」，reasoning 部件回放记「模型思考」）、真值缩放（prompt 总量 × 字符占比）、聚合。
- `plugins/token-meter/store.ts` — 持久层 `TokenStore`：每个会话一份用途累计、每个 location 一份终身累计，都是写入那一刻加好的数；读的时候只取现成的数。头注「多实例」是读写纪律的出处。
- `plugins/token-meter/coord.ts` — 进程内协调器：所有 location 的实例共用一个 JS realm；`serial` 让同一个存储键上的读-改-写不交错，`shared` 放挂起计量。
- `plugins/token-meter/rpc.ts` — RPC 契约（JSON Schema）。

## 数据

- **计量模型**：prompt 总量（input+cacheRead+cacheWrite）是真值，按各类别**字符占比**摊分（估算——跨语言/JSON 有畸变）；「模型思考」是两股账合并展示——prompt 里的回放摊分（reasoning 部件确实随请求计费，估算）+ 生成真值（usage 的 reasoning，存储分键 `reasoningGen`）；「模型回复」直接取 usage 真值。界面注明「总量为真值 · 分项为估算」。
- **分桶（2026-12-10 实证，官方 2.4.6 的钩子载荷形状）**：`messages` 是模型消息（role + content 部件）——user 文本记「用户消息」，带 `metadata.instruction` 标记的记「注入内容」（子目录指令文件以 user 消息进入上下文）；assistant 的 reasoning 部件记「模型思考」回放、text 部件记「会话历史」、tool-call 与 tool-result 记「工具调用」；role "tool" 的 tool-result 同上，工具名为 skill 的记「技能注入」。系统提示词照分段文本记（其中一段的 `metadata.experimental.instructions` 数组带 core/* 六个来源清单，整体不按来源拆）。媒体部件没有字符可量，进不了任何桶（已知盲区）。未知 role/部件跳过不记（宁缺毋错）。
- 配对：context 钩子的计量按会话挂起（覆盖式），挂在进程级键值表上（重载不丢）；step 事件谁先取到谁入账，取走即删——同一个事件送到多个实例也只入账一次。
- 存储（`ctx.storage`，所有 location 的实例共用）：`meter:<sessionID>` 该会话的用途累计（八类 prompt + 思考/回复生成真值共 10 个数，约 160 字节，不随步数增长），会话被删除时由 `session.deleted` 清理；`meter:scope:<目录>` 每个 location 一份终身累计；`meter:totals` 旧版的全局累计，只读保留、汇总时相加。没有「每会话最多几步」「最多留几个会话」的上限。
- RPC `summary` = 全部终身桶 + 本实例未落盘的增量，以及全部会话的用途构成（`sessions[]`，洞察页会话卡迷你环按 sessionID 取用；环覆盖整个会话）。只有插件装载之后有请求的会话才有数据，无数据不渲染环——缺数据≠零值。

## 状态机

- 采集全链 try/catch 降级；单事件失败不影响后续；RPC 注册失败只少出口。
- 一步入账 = 会话累计落盘成功，增量再进终身桶；哪一步写失败，这一步两边都不计。
- 界面侧：RPC 失败/畸形/还没记到数据（steps=0）时，「词元去向」卡回落到计费桶的「词元构成」卡。

## 规则

- 记录的形状由洞察页要什么倒推：要合计就在写入时累加，不存没人读的逐步记录（2026-12-10，ADR 0003 的修订）。
- 事件订阅会送到全部 location 的实例，钩子不会。靠事件采集就得自己保证只记一次——这里靠「取走即删」的挂起计量；skill-trail 靠 location 过滤 + 按身份去重。机制见 [plugins](plugins.md)。
- 同步后不用重启托管服务：全局目录落盘即热装载，新实例接着记账。验证口径是 `POST /api/rpc/token-meter/summary` 的 `steps` 和 `sessions[]` 跟着会话走。
- 副本依赖被 `scripts/bundled-plugins.ts` 钉版本：`package.json` 写 `workspace:*` / `catalog:`。
- 上下文构成的单会话真值视图（另一维度）用官方 `experimental.session.contextUsage`，会话页 Context 面板已展示，不用本插件。

## 官方对应

- 无官方对应。DSH 的「Token 统计」按用途拆分来自其自家 server 的 token meter（控制全栈才能计量）；本插件用公开插件 SDK 的会话钩子达到同等级的近似。

## 测试

- `plugins/token-meter/meter.test.ts`、`store.test.ts`、`coord.test.ts` — 分部计量（模型消息形状夹具）、真值缩放、恰好入账一次（同一事件多个实例、重复到达、重载交接）、长会话不截断、终身层分桶、旧版数据兼容、降级、协调器契约；关键行为逐个做过变异验证。
- RPC 通路与洞察卡无单测，真实页面人工验收：同步后刷新洞察页即见。
