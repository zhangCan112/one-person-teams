# 词元去向（token-meter 插件）

harness 自带的服务端自定义插件：把每次 LLM 请求的词元按**用途**归因（系统提示词/工具定义/用户消息/注入内容/技能注入/工具结果/会话历史 + 模型思考/模型回复），供洞察页「词元去向」卡取数。官方公开接口给不了这个维度（usage 只按计费桶分，按用途需要看请求体本身），所以照 [skill-trail](skill-trail.md) 的模子自记录。

## 入口

- RPC `token-meter` 的 `summary` 方法（契约 `plugins/token-meter/rpc.ts`，两端共用）：洞察页取数。落在哪个 location 的实例上都报全部会话。
- 无命令出口；探针 `TOKEN_METER_PROBE=1` 写 tmpdir JSONL。

## 代码地图

- `plugins/token-meter/index.ts` — 接线层：`ctx.session.hook("context")` 采集（每次 agent 主循环请求发出前，结构化上下文；compaction/title/generate 走各自独立钩子，不混入）+ `session.step.ended/failed` 事件（真值 tokens）+ RPC 注册；实例所在的 location 决定它写哪个累计桶。
- `plugins/token-meter/meter.ts` — 纯函数：分部计量（按 message 类型分桶、assistant 的 tool 部件回灌记「工具调用」）、真值缩放（prompt 总量 × 字符占比）、聚合。
- `plugins/token-meter/store.ts` — 持久层 `TokenStore`：明细滚动窗（按 assistantMessageID 幂等，冷会话先水合再续写）、累计层（按 location 分桶、读-改-写）、读路径（一次前缀扫描取回全部会话窗与累计桶）。头注「多实例」是读写纪律的出处。
- `plugins/token-meter/rpc.ts` — RPC 契约（JSON Schema）。

## 数据

- **计量模型**：prompt 总量（input+cacheRead+cacheWrite）是真值，按各类别**字符占比**摊分（估算——跨语言/JSON 有畸变）；思考/回复直接取 usage 真值。界面注明「总量为真值 · 分项为估算」。
- 配对：context 钩子的计量按会话挂起（覆盖式），step 事件到达即消费；插件重载丢失挂起计量的步骤不入账（宁缺毋错）。只有插件装载之后的请求有记录。
- 存储（`ctx.storage`，所有 location 的实例共用）：`meter:<sessionID>` 会话滚动窗（每个会话最近 128 步，保留最近 64 个会话）；`meter:scope:<目录>` 每个 location 一个终身累计桶；`meter:totals` 是旧版的全局累计，只读保留、汇总时相加（2026-12-09 起不再写）；旧版会话单 `meter:index` 已废，启动清理时删。
- RPC `summary` = 全部累计桶 + 本实例未落盘的增量，以及全部会话的用途构成（`sessions[]`，洞察页会话卡迷你环按 sessionID 取用；明细窗内的会话才有，无明细不渲染环——缺数据≠零值）。

## 状态机

- 采集全链 try/catch 降级；单事件失败不影响后续；RPC 注册失败只少出口。
- 落账闸：明细持久化成功才计进累计层；累计桶写回失败时增量留队，下次落账补上。
- 界面侧：RPC 失败/畸形/还没记到数据（steps=0）时，「词元去向」卡回落到计费桶的「词元构成」卡。

## 规则

- 插件状态只放 storage：读走扫描，写按键分区保证单写者。不要让实例用内存当事实，也不要多个实例共写一个键——会话环「时有时无」就是这么来的（2026-12-09，见 [plugins](plugins.md) 与 ADR 0003 的修订）。
- 同步后不用重启托管服务：全局目录落盘即热装载，新实例接着记账；重载恰好卡在某一步中间时，那一步不入账。验证口径是 `POST /api/rpc/token-meter/summary` 的 `steps` 和 `sessions[]` 跟着会话走。
- 副本依赖被 `scripts/bundled-plugins.ts` 钉版本：`package.json` 写 `workspace:*` / `catalog:`。
- 上下文构成的单会话真值视图（另一维度）用官方 `experimental.session.contextUsage`，会话页 Context 面板已展示，不用本插件。

## 官方对应

- 无官方对应。DSH 的「Token 统计」按用途拆分来自其自家 server 的 token meter（控制全栈才能计量）；本插件用公开插件 SDK 的 `http` 层钩子达到同等级的近似。

## 测试

- `plugins/token-meter/meter.test.ts`、`store.test.ts` — 分部计量、真值缩放、幂等、落账闸、LRU、多实例（跨实例可见、累计层分桶不互覆、重放不双计）、冷会话水合、扫描翻页、畸形载荷、启动清理（22 例）。
- RPC 通路与洞察卡无单测，真实页面人工验收：同步后刷新洞察页即见。
