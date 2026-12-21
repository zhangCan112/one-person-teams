# 主动压缩（proactive-compaction）

One Person Teams 自带的主动压缩能力：会话达到用户设定的水位线时，在出站请求尾部注入客观提醒，由模型判断是否处于合适任务断点并自主调用 `compact_context` 发起原地主动压缩；默认关闭，不影响官方 OpenCode 的 `/compact` 与自动压缩。主 Agent、子 Agent 与影分身 fork 会话都适用同样的压缩提醒与工具，不按 `parentID` 或 fork 身份禁用。影分身模式开启时还会对根会话叠加影分身提醒阈值（默认 20%，支持窗口百分比或固定词元数）：越过时提示用 `subagent_fork` 分叉适合隔离的实质工作，原有压缩水位到达时在同一条提醒里同时说明 `subagent_fork` 与 `compact_context` 的适用场景；fork 成员会话不会收到再次 fork 的提醒，但仍收到普通压缩提醒。

## 入口

- 设置页：`/settings?tab=proactive-compaction`（`apps/app/src/settings/shell.tsx`、`apps/app/src/settings/pages.ts`、`apps/app/src/settings/route.ts`）
- 设置搜索：`apps/app/src/settings/search-catalog.ts`
- 模型工具：`compact_context`（由 `plugins/proactive-compaction/index.ts` 注册，仅关闭时隐藏，开启时主 Agent、子 Agent 与 fork 均可用）
- 同步清单：`scripts/bundled-plugins.ts`（`BUNDLED_PLUGINS`）

## 代码地图

- `plugins/proactive-compaction/index.ts` — 服务端自定义插件接线：只把插件 SDK 的存储、模型清单、会话、生成、工具与钩子接到生命周期模块，并注册 RPC 与事件订阅
- `plugins/proactive-compaction/lifecycle.ts` — 会话主动压缩生命周期与跨实例共享状态：水位提醒周期、影分身根会话角色（读官方会话 `metadata.shadowClone`）、一次性令牌（发放/消费/过期/取消）、检查点重置、摘要准备与超时/失败回落、配置缓存、工具重载器、模型窗口缓存与会话状态共享
- `plugins/proactive-compaction/probe.ts` — 可选诊断探针（`PROACTIVE_COMPACTION_PROBE=1`）
- `plugins/proactive-compaction/config.ts` — 配置契约单一归属（字段边界、默认值、JSON Schema、配置比较、局部 patch / 存储快照解析）与按 `kind` 驱动的提醒/总结预设操作、选项和来源说明（插件与自有 Web UI 共用）
- `plugins/proactive-compaction/presets.ts` — 水位提醒词与压缩总结提示词的行业 Top 级预设清单（出处见 `docs/proactive-compaction-research.md`）
- `plugins/proactive-compaction/reminder.ts` — 词元计量、官方预写起点上限钳制、主动压缩与影分身双水位判定、冷却去重、占位符渲染与消息尾端注入
- `plugins/proactive-compaction/compaction.ts` — `compact_context` 判定、按 `keepRecentMessages` 选定 `keepID`、转写序列化与自定义摘要 prompt 组装
- `plugins/proactive-compaction/rpc.ts` — 插件 RPC 契约（`ProactiveCompaction`），配置 Schema 由 `config.ts` 派生，两端共用
- `plugins/proactive-compaction/coord.ts` — 进程内多实例共享表与写串行协调器
- `apps/app/src/settings/proactive-compaction/proactive-compaction.tsx` — 设置页组件与 RPC 驱动
- `apps/app/src/settings/proactive-compaction/machine.ts` — 设置页加载 / 未装载 / 乐观串行保存状态机（配置比较复用 `config.ts` 的 `sameConfig`）
- `apps/app/src/settings/proactive-compaction/proactive-compaction.css` — 设置页样式

## 数据

- 公开 HTTP API：插件 RPC `POST /api/rpc/proactive-compaction/getConfig`、`POST /api/rpc/proactive-compaction/setConfig`；服务端经公开插件 SDK 调 `ctx.session.compact`（`delivery: "steer"`）、`ctx.model.list`、`ctx.experimental.generate.text`（experimental）
- 事件：服务端订阅 `session.step.ended`、`session.step.failed`（真值词元锚点）、`session.compaction.ended`、`session.compaction.failed`（周期重置）、`session.metadata.updated`（同步影分身根会话角色）
- 存储：托管服务插件 `ctx.storage` 键 `config`（所有 location 实例共享，默认 `enabled: false`）；不写入 `opencode.jsonc` 或浏览器 `localStorage`

## 状态机

- `apps/app/src/settings/proactive-compaction/machine.ts` — 设置页加载、插件未装载降级与重试、乐观写入串行队列与失败回滚、切换服务器重置

## 规则

- 改动前必读 `AGENTS.md`、ADR 0001、ADR 0003 与 `docs/adr/0007-proactive-compaction-through-official-compaction.md`。
- 开关关闭时不向工具注册表添加 `compact_context`（开关切换时跨实例触发 `ctx.tool.reload()`），且工具带 `options: { codemode: false }` 直接暴露；关闭态在普通会话与 Code Mode 目录里均彻底不可见，`context` 钩子仅作关闭态兜底删除。开启态不按会话身份隐藏工具或跳过提醒，主 Agent、子 Agent 与影分身 fork 一视同仁；影分身只限制 fork 不能再次 fork。
- `compaction` 钩子必须只消费由 `compact_context` 登记的一次性令牌；`keepRecentMessages = 0` 时写入合法 JSON 值 `metadata.keepID: null` 覆盖官方默认保留起点；绝不拦截手动 `/compact` 或官方自动压缩。
- 生效水位自动钳制在官方后台预写起点之前，否则官方 `usePrecomputed` 会直接换入预写摘要并跳过 `compaction` 钩子。
- 动态提醒只追加在出站 `event.messages` 尾部，不改 `event.system` 静态前缀，也不落库。
- 影分身相关增强只在主动压缩开启且会话是影分身开启树的根会话时生效：读取 shadow-clone 写入官方会话 metadata 的 `shadowClone: { enabled, rootSessionID }`，要求 `enabled === true` 且 `sessionID === rootSessionID`；fork 成员会话（sessionID 不同）和关闭影分身的会话只走原有主动压缩提醒。两个水位共用 `cooldownSteps` 与压缩后重置；影分身阈值支持窗口百分比（默认 20%）或固定词元数（默认 200,000）。
- 探针 `PROACTIVE_COMPACTION_PROBE=1` 写 tmpdir JSONL，失败静默。

## 官方对应

- 无官方对应。官方 OpenCode v2.5.1 仅提供硬阈值自动压缩与手动 `/compact`，未向模型暴露上下文余量提醒或主动压缩工具；调研对照见 `docs/proactive-compaction-research.md`。

## 测试

- `plugins/proactive-compaction/config.test.ts` — 配置契约接口：默认值与边界钳制、patch 与快照区别、两种提示词预设的增删改/选项/来源说明、字段比较与 Schema 覆盖、RPC 收窄
- `plugins/proactive-compaction/reminder.test.ts` — 开关关闭不注入、非根会话同样提醒、未知窗口保护、冷却去重、预写上限钳制、影分身双阈值与根会话/成员区别、组合提醒文案、压缩重置与宽限期、尾端注入
- `plugins/proactive-compaction/compaction.test.ts` — 工具描述与拒绝条件、失败回滚、`keepID` 切分、提醒剥离与工具截断
- `plugins/proactive-compaction/lifecycle.test.ts` — 会话生命周期事件序列：关闭态、子会话同样提醒与压缩、影分身根会话/成员会话角色与 metadata 更新、摘要超时、失败回落、令牌过期/取消/作废、检查点重置与跨实例共享
- `plugins/proactive-compaction/index.test.ts` — 插件接线集成：关闭隐藏工具、子会话可用、越线注入、主动压缩接管与官方默认压缩隔离
- `apps/app/src/settings/proactive-compaction/machine.test.ts` — 设置页状态机加载、未装载重试、乐观保存排队回滚与切服务器重置
