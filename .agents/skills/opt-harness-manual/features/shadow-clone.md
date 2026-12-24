# 影分身模式（Shadow clone mode）与影分身工作台

会话启动选项、提示词变更说明与影分身工作台：在新建会话输入框底部控制行或已创建但未开始的会话 composer 中选择是否开启影分身模式；会话开始后锁定只读。开启后首条请求注入固定的 `shadow-clone:policy`，引导主 Agent 主动使用上下文隔离：对建立在当前对话上下文之上、只关心结果而不关心中间过程的工作，默认交给 `subagent_fork`（阻塞式 fork-and-return：仅根会话可调用、fork 深度限制 1；fork 切在当前 in-flight assistant 消息之前，继承此前历史含当前用户消息，主会话等待其执行完并直接拿到最终交接结果，中间过程留在分支里，回主线核对事实后继续；小步骤或紧耦合改动可直接处理）；需要干净独立上下文的探索或评审用 fresh `subagent`：被网络、限额或限流、服务重启等意外中断时带原 fresh 子 Agent 的 `sessionID` 继续同一会话，任务进入下一阶段时再新起一个 fresh 子 Agent。`subagent_fork` 只在影分身模式开启时暴露，模式关闭时从 tools 隐藏、执行时也会拒绝；非根成员因前缀缓存一致性仍看到同一工具配置，由执行层深度限制拒绝。fork 意外中断（包括托管服务重启）时，`subagent_fork` 以持久化 pending 账本记录原 fork 会话与调用消息；主线在重启后重试同类调用会复用原 fork 会话而不是再 fork 一份：若官方 OpenCode 已自动重启原 fork 就等待其结果，若原 fork 仍未在跑则向原会话补发重启续行通知后等待；等待期间遇到非用户主动中断也会自动续跑原 fork，只有用户取消或真正失败才返回中断/失败。开启影分身模式的会话顶部页面条会出现「影分身」工作台：深色主上下文护盾 + 全宽「进度轨道」（Fork 分身继承前缀虚线、Fresh 子 Agent 全新上下文虚线、真实状态带与回传节点）+ 需要主 Agent 卡片 + 拉近镜头抽屉。服务端逻辑、fork 委派、完成交接等待与成员/动态快照属 [plugins/shadow-clone](../../../../plugins/shadow-clone/index.ts)。

## 入口

- 实验开关（设置 › 实验 › 影分身模式）：`apps/gui-plugins/src/shadow-clone/settings.tsx` 渲染插件设置行，读写全局存储 `plugin.shadow-clone.experimental`（默认 `enabled: false`）。关闭时不显示输入框的影分身模式开关（草稿/已有会话控制都不挂载），不列出影分身工作台页，`BuiltinPromptGate` 也不应用草稿里的影分身选择并清除待提交标记；开启后这些入口正常出现。
- 新建会话草稿输入框底部控制行（`composer.controls` 内置 slot，与 Build / 模型 / Max 同排）：`apps/gui-plugins/src/shadow-clone/renderer.tsx` 注册 `ShadowCloneControl`；包含「影分身模式」开关，影分身模式开启时才显示「查看提示词变更」图标按钮。
- 已有会话 composer 同一位置：显示根会话有效模式，开始前可切换，开始后/子会话只读；个人状态通过 `ShadowCloneRpc` 读取。
- 提示词变更弹层：`policy-dialog.tsx`，由 `ctx.dialogs.open` 打开，展示固定 policy 全文、`subagent_fork` 工具与缓存说明。
- 影分身工作台（会话顶部页面条 `影分身`，原独立 `agent-team` 页签已合并到 `shadow-clone` 插件）：只在根会话 `mode.enabled === true` 时列出；草稿/非影分身会话不显示；影分身会话空闲或完成后仍保留。按方案 B 实现为「进度轨道」：顶部主上下文护盾展示进入主会话的回传条数、留在分支的 tokens 和最近回传包；需要主 Agent 卡片展示失败/中断分支或旧版待读取消息；轨道按同一时间窗画出主 Agent 深色主线和每个 Fork / Fresh 子 Agent 的真实活动带，Fork 前方虚线标注继承主会话前缀、Fresh 子 Agent 前方虚线标注全新上下文不继承；点击轨道或需要主 Agent 项在底部「拉近镜头」查看真实事件、来源说明、模型/Token/工作区、最近根会话回传与打开完整会话入口；已归档会话在轨道与拉近镜头显示「会话已归档」标记，点击「打开完整对话」仍会切到该会话的对话页（即使目标标签页此前停在影分身页）。

## 代码地图

- `apps/gui-plugins/src/shadow-clone/index.ts` — 内置 GUI 插件声明：`draft`/`experimental` 全局存储、`fresh` 插件图标（`icons/fresh.svg`，Fresh 子 Agent 星光）与 `en`/`zh`/`zht` 文案目录
- `apps/gui-plugins/src/shadow-clone/settings.tsx` — 设置 › 实验 › 影分身模式开关（读写 `experimental` 存储）
- `apps/gui-plugins/src/shadow-clone/renderer.tsx` — 注册 `composer.controls` `BuiltinSlot`、实验开关的 `SettingsPage` 行（`page: "experimental"`, `section: "experimental"`）、`BuiltinPromptGate`（草稿选择在首条 prompt 前写入 `setStartMode`）、`BuiltinPanel` 影分身工作台与按会话可见性缓存、样式注入与打开 `policy-dialog`；实验开关关闭时 `ShadowCloneControl`、工作台列表与草稿 gate 均不生效
- `apps/gui-plugins/src/shadow-clone/control.tsx` — `ShadowCloneControl`：草稿模式（读写草稿选择）与会话模式（快照/订阅/toggle 状态机）共用的开关与策略按钮
- `apps/gui-plugins/src/shadow-clone/draft.ts` — 草稿选择键、`draftChoiceOf`、`nextDraftOf`：按 server 记录下一个提交草稿及其开关值
- `apps/gui-plugins/src/shadow-clone/policy-dialog.tsx` — 通过 `getPolicyDelta` 读取并展示提示词变更，含加载失败重试
- `apps/gui-plugins/src/shadow-clone/machine.ts` — composer 会话控制生命周期纯状态机（`transitionShadowClone`）与选择器
- `apps/gui-plugins/src/shadow-clone/codec.ts` — 将 RPC 的 unknown 载荷收窄为 `ShadowCloneSnapshot`（含 members/activity/worktrees）、模式应答、`changed` 事件与 `PolicyDelta`（兼容无任务字段的快照）
- `apps/gui-plugins/src/shadow-clone/workbench.tsx` — 影分身工作台组件：快照加载/订阅/重连、成员会话同步、进度轨道 + 护盾/需要主 Agent/拉近镜头、已归档分支标记、30 秒时钟重算活动轨道到 NOW、选中分支与打开完整会话（以 `conversation` 选项确保切到对话页）
- `apps/gui-plugins/src/shadow-clone/workbench-timeline.ts` — 纯投影（方案 B 核心）：生成 Fork/Fresh 轨道、继承/全新虚线、时间窗与刻度、分支状态（执行/等待/空闲/已回传/已完成/失败/中断）与归档标记、任务事件与主线回传节点、主上下文收据、需要主 Agent 项、Token 汇总
- `apps/gui-plugins/src/shadow-clone/workbench-model.ts` — 基础成员/会话投影：显式成员归并（Lead/Fork/子 Agent）、Fork 有效父级 `forkOfSessionID`、官方 `parentID` 子 Agent、状态/Token/费用/归档标记、协作动态名称；旧看板/树辅助仍保留但工作台不再使用
- `apps/gui-plugins/src/shadow-clone/workbench-sync.ts` — 通过官方数据同步拉取显式成员会话与其直接子会话（不使用同僚启发式）
- `apps/gui-plugins/src/shadow-clone/workbench.css` — `.tmw-` 作用域工作台样式：深色护盾（固定调色板 token）、渐变轨道、幽灵前缀段、信标/回传帽、拉近镜头与窄屏滚动，仅用主题/调色板 token 与 `color-mix`，含暗色适配
- `apps/gui-plugins/src/shadow-clone/styles.css` — `.tm-` 作用域 composer 控制与弹层样式
- `apps/gui-plugins/src/shadow-clone/i18n/en.ts`、`zh.ts`、`zht.ts` — 三套文案
- `apps/app/src/composer/composer.tsx`、`apps/app/src/composer/editor/editor.tsx` — Composer 接受宿主 `controls` 并渲染在底部控制行
- `apps/app/src/new-session/screen.tsx`、`apps/app/src/new-session/view.tsx` — 草稿 composer 提供 `session: undefined` 的 `composer.controls` 输入
- `apps/app/src/session/composer/region.tsx` — 已有会话 composer 提供会话/服务/目录输入
- `apps/plugin/src/gui/builtin.ts`、`apps/gui-plugins/README.md` — `composer.controls` 内置 slot 与 `ComposerControlsSlotInput` 契约及文档
- `apps/gui-plugins/src/renderer.ts`、`apps/gui-plugins/src/main.ts` — 将 `shadow-clone` 列入内置 GUI 插件
- `plugins/shadow-clone/src/rpc.ts`、`plugins/shadow-clone/index.ts` — 服务端 `ShadowCloneRpc` 与 `snapshot`（含 members/activity/worktrees）/`setStartMode`/`getPolicyDelta`/`changed` 的实现
- `plugins/shadow-clone/src/workbench.ts` — 服务端纯投影：显式成员列表（lead/fork/官方 parentID 子 Agent）、状态/模型/Token/费用/目录，以及从 Fork/inbox 汇总的近期动态
- `plugins/shadow-clone/src/policy.ts` — 固定 `shadow-clone:policy`（含共享工作区写范围冲突/worktree 与 todo list 范围规则）与 `ShadowClonePolicyDelta`
- `plugins/shadow-clone/src/prompt.ts` — `ShadowClonePrompt`：根会话解析、policy 追加/移除、`subagent_fork` 工具按模式隐藏与模式解析回调
- `plugins/shadow-clone/src/delegation.ts` — `subagent_fork` 阻塞 fork-and-return 工具、fork 成员管理与公开 HTTP API adapter；负责认领 pending 原 fork、判断已重启等待/未重启补发续行通知、中断自动续跑；fork 创建并登记、发送首条 prompt 前即归档 fork 会话（恢复路径也在等待/续跑前归档），结果交回后清 pending；fork 首条任务提示带 todo list 重设提醒
- `plugins/shadow-clone/src/recovery.ts` — fork 意外中断恢复的纯判断：从根会话上下文找到被重启打断的 `subagent_fork` 调用、按调用名/前缀匹配 pending 候选、从 fork 上下文尾部区分运行中/终态 idle/未收尾错误尾
- `plugins/shadow-clone/src/waiters.ts` — `ShadowCloneForkWaiters`：阻塞等待 fork 完成（事件与状态轮询双通道、取消/删除拒绝，携带中断原因）
- `plugins/shadow-clone/src/control.ts` — fork 执行收尾事件处理：记录完成账本并唤醒阻塞等待
- `plugins/shadow-clone/src/mailbox.ts` — 事件去重/位置过滤与完成交接 inbox 账本记录
- `.agents/skills/opt-harness-manual/features/plugins.md` — 内置 GUI 插件与自定义插件清单

## 数据

- 插件 RPC `shadow-clone`（从 `@opt-harness/plugin-shadow-clone/rpc` 导入 `ShadowCloneRpc`）：`snapshot({ sessionID })`、`setStartMode({ sessionID, enabled })`、`getPolicyDelta({})`、`assignWorktree` 与 `changed` 事件；所有调用携带 `{ location: { directory }, signal }`。
- 草稿没有 session id：开关值保存在 GUI 插件全局存储 `plugin.shadow-clone.draft`（`drafts[server\ndraftID]` + `next[server]` 指向当前待提交草稿；首次从旧键 `plugin.team-mode.draft` 迁移）；`BuiltinPromptGate` 在新 session 创建后、首条 prompt 发送前读取 `next[server]`，先 `snapshot` 确认 session 尚未选择/未锁定，再 `setStartMode` 并清除标记。只有内置插件的 gate 会被宿主询问。
- `snapshot` 返回 `{ sessionID, rootSessionID, mode, worktrees, members, activity, policyRevision, changedAt }`；子会话/ fork 的 `sessionID` 与 `rootSessionID` 不同，开关只允许在根会话且未锁定时操作；服务端拒绝返回稳定错误码（如 `SHADOW_CLONE_MODE_LOCKED`、`SHADOW_CLONE_LEAD_REQUIRED`）。
- `members` 由服务端显式投影：Lead（root）、`shadow-clone/<root>/members` 里的 Fork 成员（`parentSessionID = forkOfSessionID`、`forkOfSessionID`、`boundaryMessageID`、`executionGeneration`）、以及从官方 `parentID` 链归到根或 Fork 下的普通子 Agent；附 `status`/`outcome`/模型/Token/费用/目录。
- `shadow-clone/<root>/pending/<childSessionID>` 是 `subagent_fork` 调用的持久化 pending 账本（成员记录 + 当前 `callMessageID`）：首条 prompt 前写入，跨服务重启保留，每次新调用继续等待同一 fork 时更新 `callMessageID`，最终结果（含失败/中断）交回主线后清除；成员/fork 删除与会话清理一并清掉。没有 pending 键的旧成员在重启后也会按根会话上下文兜底识别。重启后重试只复用它，不再创建重复 fork。
- Fork 会话的官方标题在成员登记后、首条 prompt 前通过官方插件 SDK `session.update` 设为 `<成员名> (fork from <来源会话标题>)`：成员名与工作台记录的 Fork 分身名称一致（未传 `subagent_fork.name` 时为 `fork-1` 等默认名），来源会话无标题时回退为来源 session ID；标题更新失败不阻断 fork，后续用户手动改名不受影响。fork 会话在成员登记与标题同步后、发送首条 prompt 前即用官方 SDK `session.update({ sessionID, archived: true })` 归档（失败忽略）；恢复路径也在等待/续跑前补归档。归档只影响活动列表可见性，不阻断 prompt、执行、等待、回传与继续对话，因此 fork 从创建起就不进入活动会话列表，运行中的 fork 也会同时显示运行状态与「会话已归档」（归档不代表已结束）；归档会话仍可在导航的已归档列表或影分身工作台查看，`打开完整对话` 使用 `Tabs.open({ focus: true, conversation: true })` 打开并切到对话页。fork 的首条任务提示会提醒 fork：若继承历史里有主会话的 todo list，开始前删除它或替换成只包含自己任务步骤的 todo list，不要完成或沿用主会话的 todo list；`shadow-clone:policy` 也要求主会话有 todo list 时只把 fork 的目标限定到其中一两步。
- `activity` 从 Fork 创建与 `shadow-clone/<root>/inbox/*` 完成账本记录（新流程只写 completion；历史 agent-message 兼容读取）汇总并按时间倒序限制条数；不存储额外 activity/audit 文件。
- `setStartMode` 写服务端 `shadow-clone/<rootSessionID>/mode`（见 `plugins/shadow-clone/src/store.ts`），并把模式镜像到官方会话 metadata `shadowClone: { enabled, rootSessionID }`（`setStartMode` 时即时写入；已有会话在首个 context 钩子按需补写）；fork 子会话继承同一份 metadata，但 `sessionID !== rootSessionID`，供主动压缩插件据此只提醒真正的根会话而不再提醒 fork 成员再次 fork。UI 不写会话存储，只写插件全局草稿偏好；`changed` 在服务端锁定（会话开始）、模式变化、Fork 注册/移除与 Fork 完成收尾时刷新界面。
- 共享任务板与 `team_task_*` 工具已移除；`send_message` / `wait_agent` 工具已移除；`session_message` / 存储中旧 `team-mode` 命名空间的数据不迁移、不再读取。`subagent_fork` 的工具调用阻塞到 fork 结束并在结果里返回最终交接文本，不以后台通知注入主会话；完成事实仍以 `deliveredAt` 已落账的 completion 记录写入 inbox 账本供工作台投影。主会话取消或会话删除会拒绝阻塞等待；公开插件接口没有中断 fork 会话的方法，取消后 fork 可能继续跑完并写入完成账本。
- 工作台进度轨道的数据来源（当前不新增服务端字段）：`members` 的 `kind` 区分 `fork`（Fork 分身）与 `subagent`（Fresh 子 Agent）；`createdAt`/`updatedAt`/`status`/`outcome` 与 `session` 时间决定轨道起止、状态与耗时；`activity` 的 `message`/`completion` 生成分支事件、主线「收到消息/收到回传」节点与护盾里的回传包（新流程只有 completion 记录且在写入时即带 `deliveredAt`；`message` 仅作历史兼容读取，目标为根会话且 `deliveredAt` 缺失的旧 `message` 使分支进入等待并进入需要主 Agent）；失败/中断分支进入需要主 Agent；`role`/`boundaryMessageID` 用于说明 Fork 来源，`parentID` 解析 Fresh 子 Agent 的委派者；分支 Token 来自会话投影。未记录的步数、文件产物、结构化回传正文与主体“当前动作”不会伪造，轨道只显示真实事件与状态文案。

## 状态机

- `apps/gui-plugins/src/shadow-clone/machine.ts`：`idle` / `active(phase: loading|retrying|live|failed, toggle?)` / `disposed`；每 composer 控制只挂一个活跃目标；切换会话、移动目录、断线重连触发重新 attach；快照失败按 1s/2s/4s 重试 3 次后隐藏；迟到/旧 attempt 结果忽略；`changed` 只接受当前订阅且匹配 session/root 的快照。
- 会话 toggle：仅 `live`、根会话、未锁定且无在途请求时允许；成功用应答快照更新并 toast；`SHADOW_CLONE_MODE_LOCKED` 本地标记锁定；取消/卸载会中止 fetch、toggle 与订阅。草稿 toggle：只写插件全局存储并 toast，不调用会话 RPC。
- 提示词弹层：`createLatest` 读取 `getPolicyDelta`，显示 loader / 错误+重试 / 内容，不 suspend 整个页面；关闭由 `ctx.dialogs.open` 的 Dialog 负责（按钮、右上角、遮罩、`Esc`）。
- 工作台：`workbench.tsx` 按 `server/session/directory/connected/refreshTick` 重新 attach，订阅 `changed`；快照失败显示错误与重试；同步成员会话后 bump `syncRevision` 重建基础模型；`timeline` memo 依赖基础模型与 30 秒 `clock` signal，重建纯投影让活动轨道延伸到 NOW；根会话切换时清空选中分支，选中分支不存在时回落到列表第一项；只在有分支时渲染拉近镜头。

## 规则

- 改界面前读 `apps/gui-plugins/AGENTS.md` 与 `apps/app/AGENTS.md` 的 SolidJS、Localization、Performance 节；窗口 `setup` 同步，不用 `createEffect`/`createRenderEffect`/`createComputed`，无模块级状态，不导入 `@opt-harness/app`/`@/`，不用 `crypto.randomUUID()`。
- 所有可见文案、`aria-label` 与 toast 必须走 `ctx.t`/`ctx.plural`，三套 i18n 键保持一致；颜色和字体只用主题 token，不新增字面色值或字体族。
- 开关在会话开始后只读但仍显示当前状态（不隐藏）；子会话/fork 只看根会话有效模式且只读；服务端仍必须校验锁定与根会话资格。
- 影分身工作台页只属于影分身会话；非影分身会话不能出现空占位；成员会话路由时展示同一影分身工作台并高亮当前分支。
- 归档不是不可用：成员会话的 `time.archived` 投影到工作台节点与时间线分支，轨道与拉近镜头显示「会话已归档」；归档成员仍保留在工作台并可打开，打开完整对话必须落到对话页而不是停在影分身页。
- Fork 与 Fresh 都必须在工作台里被显式区分：`kind === "fork"` 显示 Fork 分身、继承主会话前缀虚线、分叉事件与紫到蓝/绿轨道；`kind === "subagent"` 显示 Fresh 子 Agent、全新上下文不继承虚线、Fresh 启动/完成事件与青到蓝/绿轨道；Fresh 可由根会话或 Fork 委派并展示委派者，不按「官方 parentID 为空 = 主 Agent 同僚」处理；工作台成员/层级只来自快照显式成员和官方 parentID，不恢复原 agent-team 的同僚工具调用启发式。
- 工作台不再出现看板、任务列、任务卡、负责人/领取、拓扑画布或团队式文案；进度轨道不显示伪百分比，节点与时间窗只来自真实时间戳，活动带在等待/失败/成功时使用对应状态样式，不伪造步骤数或结构化回传字段。
- 弹层加载失败必须给出错误与重试，不静默空白；懒加载 chunk 用 `onIdle` 预加载；composer 控制保持紧凑，窄宽度随底部控制行横向滚动；工作台大列表使用滚动容器/折叠避免一次铺开几十个会话。
- 服务端行为与架构约定见 [docs/team-mode-architecture.md](../../../../docs/team-mode-architecture.md)（历史文档）；当前影分身 Tab 的设计目标与原型见 [docs/shadow-clone-tab-ui-design.md](../../../../docs/shadow-clone-tab-ui-design.md)；旧 [docs/team-mode-ui-design.md](../../../../docs/team-mode-ui-design.md) 仅作历史参考。

## 官方对应

- 无官方对应。影分身模式为 One Person Teams 自研能力：服务端是自定义插件 `plugins/shadow-clone`（只用官方公开插件 SDK 与公开 HTTP API，见 `docs/adr/0003-custom-plugins-under-plugins.md`），界面是内置 GUI 插件 `apps/gui-plugins/src/shadow-clone`（只用 `@opencode/plugin/gui` 与内置 `gui/builtin`），不改官方 OpenCode。

## 测试

- `apps/gui-plugins/src/shadow-clone/machine.test.ts` — attach/detach、快照失败重试与旧 attempt 忽略、`changed` 匹配与子会话保留 sessionID、toggle 单飞/成功/锁定拒绝/卸载中止。
- `apps/gui-plugins/src/shadow-clone/codec.test.ts` — snapshot（含无任务字段的兼容）/mode 应答/changed/policy delta 的解码与畸形载荷拒绝。
- `apps/gui-plugins/src/shadow-clone/draft.test.ts` — 草稿选择键、按 server 取下一个待提交草稿及其开关值。
- `apps/gui-plugins/src/shadow-clone/workbench-model.test.ts` — 显式成员树/嵌套 Fork 子 Agent、归档状态投影、统计、旧看板/树辅助与消息摘要提取。
- `apps/gui-plugins/src/shadow-clone/workbench-timeline.test.ts` — Fork/Fresh 轨道来源与状态、归档状态投影、8 分钟最小时间窗与刻度、回传收据/原因主节点对齐、需要主 Agent 项（失败/旧未送达消息兼容）、completion 作为回传事件、空根会话。
- `plugins/shadow-clone/src/recovery.test.ts` — 重启中断调用识别、fork 上下文尾部状态分类、pending 候选匹配（调用名/前缀/跨重启调用消息 ID/跳过已完成兄弟与已认领）。
- `plugins/shadow-clone/src/delegation.test.ts` — 普通 fork 流程、结果交回清理 pending、重启后复用/等待已自动重启原 fork、未自动重启时补发续行通知、已完成原 fork 直接返回、运行中意外中断自动续跑与用户中断不续跑。
- `plugins/shadow-clone/src/*.test.ts` — 服务端状态机、RPC、fork、inbox、成员/动态投影与清理测试（见 `plugins/shadow-clone`）。
