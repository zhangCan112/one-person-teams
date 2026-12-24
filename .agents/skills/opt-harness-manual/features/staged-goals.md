# 阶段目标（`staged-goals`）

把一个总目标在侧通道里规划成多个阶段，逐阶段交给官方 `/goal` 推进；每个阶段都是独立的目标，各有评审与 50 轮预算，而规划过程与待开始阶段不进入会话记录。另有**跨会话交接计划**：在侧栏点「起草交接计划」注入提示词，模型用 Pinpoint 评审后调用 `draft_staged_goals` 存草稿；用户选目标模式与模型后派发到新会话执行。由自带的双半自定义插件 `plugins/staged-goals` 实现（服务端 + 界面代码包）。决定见 `docs/adr/0008-staged-goals-through-side-channel.md` 与 `docs/adr/0011-cross-session-handoff-plan.md`。

## 入口

- 命令：`/stages <总目标>`（服务端注册，命令文字不进会话记录）；命令面板 `staged-goals.open`（「打开阶段目标」）
- 阶段胶囊：输入框上方的活动胶囊行，排在官方目标胶囊旁边（`order: 10`），有队列时显示；点开看阶段列表、当前阶段续行轮数、评审意见与快捷操作
- 侧栏页签：会话侧栏固定页签「设置阶段目标」（`staged-goals:stages`，`pinned: true`，`fallback: true`），无队列/草稿时录入总目标或点「起草交接计划」，有队列时看全文、编辑待开始阶段，有草稿时显示只读交接计划、模式/模型/变体选择与「在新会话执行」；移动端提供菜单视图
- 模型工具：`draft_staged_goals`（`plugins/staged-goals` 注册，Code Mode 命名空间 `stages`），只保存当前会话的交接计划草稿；起草提示词要求先用 `pinpoint` 工具评审
- 自动同步：`scripts/bundled-plugins.ts`（`BUNDLED_PLUGINS` 含 `staged-goals`，同步前构建 `./gui-experimental`）

## 代码地图

- `plugins/staged-goals/index.ts` — 服务端入口：把插件 SDK 接到 `src/driver.ts`，注册 `Stages` RPC、官方 `changed` 订阅、`/stages` 命令、模式/模型清单与模型工具 `draft_staged_goals`
- `plugins/staged-goals/src/driver.ts` — 服务端队列与交接计划驱动：会话级串行链、队列读写/转换/保存、侧通道规划（`session.generate`）与迟到结果校验、交 `/goal` 与拒绝处理、起草提示词注入、草稿保存、派发与失败回滚、启动清理、通知界面
- `plugins/staged-goals/src/transfer.ts` — 跨会话交接计划的形状、校验、模型工具定义、起草提示词（按 writing-for-agents 写法）、派发目标校验与队列构造
- `plugins/staged-goals/src/machine.ts` — 服务端纯状态机：跟随官方目标、跳过、停止推进、继续推进、替换待开始阶段、规划成功/失败、超时与过期清理
- `plugins/staged-goals/src/planner.ts` — 规划提示词与回复解析
- `plugins/staged-goals/src/store.ts` — `queue/<sessionID>` 与 `transfer/<sessionID>` 读写、分页扫描与结构校验（`readQueue`、`readDraft`）
- `plugins/staged-goals/src/official.ts` — 官方 `opencode.goal` 应答收窄
- `plugins/staged-goals/src/rpc.ts`、`plugins/staged-goals/src/stages.ts` — 两半共用的 `Stages` / `OfficialGoal` RPC 契约、上限常量与选择器
- `plugins/staged-goals/src/gui.tsx` — 界面入口：注册样式、胶囊、侧栏页签、命令，以及窗口侧 RPC/事件驱动器与打开新会话标签
- `plugins/staged-goals/src/transfer-panel.tsx` — 跨会话交接计划视图：只读简报与阶段、草稿/已派发记录、模式/模型/变体选择、派发与重新起草
- `plugins/staged-goals/src/window-machine.ts` — 窗口侧纯状态机：快照（队列与交接计划草稿）、退避重试、RPC 订阅、切会话缓存与动作互斥
- `plugins/staged-goals/src/pill.tsx`、`plugins/staged-goals/src/panel.tsx` — 胶囊弹出层与侧栏页签（含待开始阶段编辑器和交接计划入口）
- `plugins/staged-goals/src/view.ts`、`plugins/staged-goals/src/codec.ts` — 共用的动作与视图模型（队列状态到动作、忙碌/禁用与确认策略、状态文案、阶段展示）与 RPC 应答/快照/草稿/选项解码；`panel.tsx`、`transfer-panel.tsx` 与 `pill.tsx` 只消费这一份模型

## 数据

- 插件存储：每个会话至多一条队列（`queue/<sessionID>`）与至多一份交接计划草稿（`transfer/<sessionID>`），全 location 实例共用；结束超过 30 天（`ENDED_TTL_MS`）的队列自动清理；`session.deleted` 时 `driver.forgetSession` 删除该会话的两类键并通知界面
- 交接计划草稿：`{ sessionID, directory, objective, brief, stages: [{ id, objective }], confirmAfterOpening, createdAt, updatedAt, dispatched?: { sessionID, at } }`；`stages[0]` 是第一个阶段，阶段具体内容由对话决定，其目标不带编号；是否需用户确认记为必填布尔 `confirmAfterOpening`
- 执行队列在跨会话派发时携带 `confirmAfterOpening?: true`；第一个阶段达成时若为 true，队列进入 `awaiting` 等待用户确认，不接下一阶段；用户点「确认并继续」调 `Stages.confirm` 后才接下一阶段；为 false/缺省时照旧自动推进
- RPC `staged-goals`：方法 `get`（返回 `{ queue, draft }` 快照）、`plan`、`update`、`skip`、`stop`、`resume`、`confirm`、`retry`、`discard`、`requestDraft`、`dispatch`、`options`，事件 `changed`（载荷 `{ sessionID, queue, draft }`）；窗口调用均携带 `{ location: { directory }, signal }` 落在会话所属实例
- 模型工具：`stages.draft_staged_goals({ objective, brief, stages: [{ objective }], confirmAfterOpening })` 只保存当前会话草稿；拒绝子会话、自动化、未完成目标或已有队列；派发由界面 RPC 触发
- 依赖官方接口：服务端用 `ctx.session.generate`、`ctx.session.command({ name: "goal" })`、`ctx.session.synthetic`、`ctx.session.create` / `remove`、`ctx.agent.list`、`ctx.model.list`、`ctx.provider.list`、`ctx.model.default`、`ctx.tool.transform`、`ctx.rpc(OfficialGoal)` 的 `get` 与 `changed` 事件、`ctx.storage`、`ctx.command.transform`；窗口用公开 GUI SDK（`ComposerPill`、`Panel`、`Command`、`Style`、`ctx.ui.*`、`ctx.dialogs`、`ctx.toast`、`ctx.tabs.open`、`createLatest`）
- 界面代码包：由 `plugins/staged-goals/vite.config.ts` 用 `@opencode/plugin/gui/vite` 编成单文件 CJS（`./gui-experimental`），托管服务经 `GET /api/plugin/gui` 提供给窗口

## 状态机

- `plugins/staged-goals/src/machine.ts` — 队列生命周期（`planning` / `running` / `stopped` / `failed` / `done`）与阶段推进
- `plugins/staged-goals/src/window-machine.ts` — 窗口对各会话队列的订阅、快照拉取/重试与动作互斥

## 规则

- 改界面代码前读 `apps/gui-plugins/AGENTS.md` 与 `plugins/harness-modes/references/gui-rules.md`：只引公开 `@opencode/plugin/gui` 和白名单外部模块，不引 `@opt-harness/*` 或 `gui/builtin`；不用 `createEffect` / `crypto.randomUUID()`
- 跟随官方目标必须走 `ctx.rpc(OfficialGoal).events.on("changed")`（仅送达会话所属目录的 1 个实例），不得改用公开事件流（会送到全部实例）
- 保留官方目标胶囊，暂停/恢复/清除当前这条目标仍在官方胶囊操作；两枚胶囊并存
- 当前阶段因会话失败等意外被官方暂停后，由 `plugins/goal-tool` 在会话重新跑起来时自动执行 `/goal resume`，本插件不另做恢复；官方目标的 `changed` 事件让阶段状态和队列照常跟进。用户主动暂停当前目标时不自动恢复
- 同会话 `/stages` 的规划提示词（`src/planner.ts`）只交代活动与机制边界（当前会话已有上下文；每次只把当前阶段目标交给 `/goal`，后面阶段不进会话），不规定阶段数量、字数或每阶段写法；用户给出的总目标是主要要求，具体拆分交给目标与上下文；阶段目标不写编号/序号或跨阶段引用；`briefMessage` 注入新会话时只说背景，不提示后面还有阶段；同会话流程不设确认门（用户发起规划即为准备执行）；`session.generate` 保持原请求结构（不传 `output` schema、不增删工具），不调用工具仍靠提示词，避免破坏长会话前缀缓存
- 跨会话交接：按钮叫「起草交接计划」，不用 `/handoff` 命令或 `handoff` 命名（handoff 是另一个 skill 且不等于规划）；模型工具名是 `draft_staged_goals`；**提示词刻意留白**：只交代活动边界、交付字段、工具入口与运行时事实，Pinpoint 只作为讨论/评审时的推荐工具（不写成强制流程），不规定阶段数量、阶段模板、每阶段内容公式、简报固定小节或字数语气；具体规划交给会话里用户和 Agent 讨论决定；**阶段目标文字不写编号或序号（不写「阶段 0/1」「Stage 1」「第一步」），也不互相引用**，顺序只由列表、队列和侧栏承载；计划保存后不自动派发，由用户选模式/模型点「在新会话执行」
- 草稿与确认门的边界：起草/保存只允许顶层会话、无未完成目标、无已有队列；一个会话至多一份草稿，重新保存覆盖旧草稿与旧派发记录；**第一个阶段后的用户确认是结构化门**：`confirmAfterOpening` 为 true 时第一个阶段达成后队列停在 `awaiting`，必须由用户点「确认并继续」才进入下一阶段（只写目标文字会被官方 goal 评审判成达成后自动接力，实测事故见 ADR 0012）；等待确认时可改待开始阶段，确认时无剩余阶段则结束；派发失败回滚新会话与队列、原草稿保持可重试；旧草稿的 `confirmStage0` 字段兼容读取
- 已知限制：规划质量取决于模型，每次规划多一次带会话上下文的模型调用；每个阶段各有 50 轮预算，整条队列最多用到「阶段数 × 50」轮；插件隐藏的是模型拆出的清单与过程，用户自己在聊天里说过的阶段仍在主会话；实例重载会打断正在进行的规划，启动时按规划中断处理，界面可重试；已派发/旧草稿暂无清理按钮（重新起草会覆盖）；`/stages` 同会话流程与跨会话交接是两条独立路径，跨会话草稿不能在原会话直接执行。
- 升级官方 OpenCode 后要复核几处不在类型里的官方行为：`/goal` 命令名和参数、`opencode.goal` RPC 的 `get` 与 `changed` 事件。
- 写交接相关提示词时遵循 `C:/Users/user/.agents/skills/writing-for-agents`（少规定写作模板、正面表述、避免重复）；改 `src/transfer.ts` 或 `src/planner.ts` 的提示词与工具描述后跑插件测试，并在真实会话里验证模型按边界落地、阶段目标无编号
- 改完界面代码后在 `plugins/staged-goals` 跑 `bun run build`，再跑 `bun run plugins:sync` 同步到全局插件目录（`plugins:sync` 也会自动先构建）；停用在全局配置 `plugins` 加 `-staged-goals`

## 官方对应

- 无官方对应；底层单个阶段的评审、续行与 50 轮上限全部委托官方 goal 插件（`packages/core/src/plugin/goal.ts`），与 [goal](goal.md) 共享官方目标能力

## 测试

- `plugins/staged-goals/src/machine.test.ts` — 服务端状态机：目标达成接力、清除/替换停下、跳过、停止/继续、编辑待开始阶段与清理
- `plugins/staged-goals/src/driver.test.ts` — 队列驱动接口：失败交接、迟到规划结果、规划失败重试、启动清理与清除目标
- `plugins/staged-goals/src/planner.test.ts` — 规划提示词边界（不写死数量/字数/模板、不写编号）与规划回复解析（含围栏、杂文、空值、超长和上限截断/拒绝）
- `plugins/staged-goals/src/store.test.ts`、`plugins/staged-goals/src/stages.test.ts` — 存储读写校验、分页与选择器
- `plugins/staged-goals/src/view.test.ts` — 动作派生（动作顺序/文案/样式/确认策略/忙碌禁用）与视图派生（队列状态、阶段状态、跳过原因本地化）
- `plugins/staged-goals/src/transfer.test.ts` — 交接计划输入校验（含 `confirmAfterOpening`）、草稿与执行队列构造、交接简报与会话标题、派发目标校验
- `plugins/staged-goals/src/driver.test.ts` — 队列与交接计划驱动：起草提示词注入、冲突拒绝、保存草稿、派发成功/校验失败/回滚、重复派发拒绝与覆盖草稿、第一个阶段后等待确认与确认后接下一阶段
- `plugins/staged-goals/src/machine.test.ts` — 队列状态机：第一个阶段后的确认门停在 `awaiting`、确认接力、停下后恢复也遵守确认门、等待确认时编辑待开始阶段
- `plugins/staged-goals/src/window-machine.test.ts` — 窗口状态机（队列与草稿快照、事件抢先、退避重试、切会话缓存、动作互斥、派发打开新会话、清理）与 RPC 解码器
