# 影分身模式（Shadow clone mode）与影分身工作台

会话启动选项、提示词变更说明与影分身工作台：在新建会话输入框底部控制行或已创建但未开始的会话 composer 中选择是否开启影分身模式；会话开始后锁定只读。开启后首条请求注入固定的 `shadow-clone:policy`，把主 Agent 定位为掌握全局的规划者、编排者、整合者与验证者，以正向原则与行业术语（context engineering、context rot、ex-ante context isolation、guard the context window、prefix caching、single-writer principle、verified handoff）引导主 Agent 对委派保持积极、主动的态度：主动寻找可交给子 Agent 的实质性工作，按任务的自然边界切分阶段、控制规模、设置相称的轮次预算，并计入简报、验证、并行 token 与延迟等委派开销；按任务上下文在 fork 与 fresh 之间选择，小步骤或紧耦合改动可直接留在主线。依赖当前对话继承的上下文、约束与决策且执行过程留在分支里的工作选择 `subagent_fork`（真实子 Agent fork：仅根会话可调用，嵌套子 Agent 包括 fork 调用的 fresh `subagent` 受整体配置的 subagent 深度限制；fork 切在当前 in-flight assistant 消息之前，继承此前对话前缀含当前用户消息，调用立即返回 running 子会话 ID，可并发发起多个 fork，完成后通过官方 `<background-result kind="subagent">` 通知回传 `verified handoff` 与证据，中间过程留在分支里）；需要干净独立上下文与独立视角的任务交给 `subagent` 工具的 fresh 子 Agent。被网络、限额或限流、服务重启等意外中断时，由委派它的会话带上原 fresh 子 Agent 的 `sessionID` 继续同一会话；用户取消时尊重取消，任务进入下一阶段时再新起一个 fresh 子 Agent。fork 失败、被中断或被取消时，由主 Agent 选择重新定范围、重新分派 fork、改用 fresh 子 Agent 或接手，并在最终回答中说明结果状态。提示词采用分层职责与正向引导：policy 拥有完整原则与角色契约，工具描述只写能力机制，输入说明只写参数语义，fork 首条任务提示只保留身份、背景边界与任务内容；主动压缩插件的影分身 System Reminder 分别提示常规路由，并在压缩阈值说明 `compact_context` 缩小主线已有上下文、`subagent_fork` 保留前缀用于下一阶段、fresh 子 Agent 用于独立上下文。提示词描述工具能力与结果回传机制，把后台执行还是阻塞等待的调度选择留给 Agent 自己判断。`subagent_fork` 只在影分身模式开启时保留在共享工具配置，模式关闭时从 tools 隐藏、执行时也会拒绝；非根成员因前缀缓存一致性仍看到同一工具配置，由执行层深度限制拒绝。开启影分身模式的会话顶部页面条会出现「影分身」工作台：深色主上下文护盾 + 全宽「进度轨道」（Fork 分身继承前缀虚线、Fresh 子 Agent 全新上下文虚线、真实状态带与回传节点）+ 需要主 Agent 卡片 + 拉近镜头抽屉；顶部统计分别显示 Fork 与 Fresh 数量。进度轨道使用 sessionization 将超过 inactivity 阈值的空闲间隔折叠成固定宽度断口：断口标出省略的真实时长，端点保留 wall-clock time、段内刻度使用 active/elapsed time；跨断口 span 与幽灵段连续绘制，NOW 尾巴、回传节点与分叉幽灵段共用同一单调 piecewise scale；底部拉近镜头含 focus+context 真实时间比例总览。服务端逻辑、fork 委派、完成记录与成员/动态快照属 [plugins/shadow-clone](../../../../plugins/shadow-clone/index.ts)。

## 入口

- 实验开关（设置 › 实验 › 影分身模式）：`apps/gui-plugins/src/shadow-clone/settings.tsx` 渲染插件设置行，读写全局存储 `plugin.shadow-clone.experimental`（默认 `enabled: false`）。关闭时不显示输入框的影分身模式开关（草稿/已有会话控制都不挂载），不列出影分身工作台页，`BuiltinPromptGate` 也不应用草稿里的影分身选择并清除待提交标记；开启后这些入口正常出现。`subagent_fork` 没有单独实验开关，只由会话的影分身模式门控。
- 新建会话草稿输入框底部控制行（`composer.controls` 内置 slot，与 Build / 模型 / Max 同排）：`apps/gui-plugins/src/shadow-clone/renderer.tsx` 注册 `ShadowCloneControl`；包含「影分身模式」开关，影分身模式开启时才显示「查看提示词变更」图标按钮。
- 已有会话 composer 同一位置：显示根会话有效模式，开始前可切换，开始后/子会话只读；个人状态通过 `ShadowCloneRpc` 读取。
- 提示词变更弹层：`policy-dialog.tsx`，由 `ctx.dialogs.open` 打开，展示固定 policy 全文、`subagent_fork` 控制工具与缓存说明；`policy.subagent` 只作短摘要并指向服务端 policy。
- 影分身工作台（会话顶部页面条 `影分身`，原独立 `agent-team` 页签已合并到 `shadow-clone` 插件）：只在根会话 `mode.enabled === true` 时列出；草稿/非影分身会话不显示；影分身会话空闲或完成后仍保留。按方案 B 实现为「进度轨道」：顶部主上下文护盾展示进入主会话的回传条数、留在分支的 tokens 和最近回传包；顶部计数同时展示运行中、需要你、已回传、Fork 数量与 Fresh 数量；需要主 Agent 卡片展示失败/中断分支或旧版待读取消息；轨道按同一时间窗画出主 Agent 深色主线和每个 Fork / Fresh 子 Agent 的真实活动带，Fork 前方虚线标注继承主会话前缀、Fresh 子 Agent 前方虚线标注全新上下文不继承；点击轨道或需要主 Agent 项在底部「拉近镜头」查看真实事件、来源说明、模型/Token/工作区、最近根会话回传与打开完整会话入口；已归档会话在轨道与拉近镜头显示「会话已归档」标记，点击「打开完整对话」仍会切到该会话的对话页（即使目标标签页此前停在影分身页）。

## 代码地图

- `apps/gui-plugins/src/shadow-clone/index.ts` — 内置 GUI 插件声明：`draft`/`experimental` 全局存储、`fresh` 插件图标（`icons/fresh.svg`，Fresh 子 Agent 星光）与 `en`/`zh`/`zht` 文案目录
- `apps/gui-plugins/src/shadow-clone/settings.tsx` — 设置 › 实验 › 影分身模式开关（读写 `experimental` 存储）
- `apps/gui-plugins/src/shadow-clone/renderer.tsx` — 注册 `composer.controls` `BuiltinSlot`、实验开关的 `SettingsPage` 行（`page: "experimental"`, `section: "experimental"`）、`BuiltinPromptGate`（草稿选择在首条 prompt 前写入 `setStartMode`）、`BuiltinPanel` 影分身工作台与按会话可见性缓存、样式注入与打开 `policy-dialog`；实验开关关闭时 `ShadowCloneControl`、工作台列表与草稿 gate 均不生效
- `apps/gui-plugins/src/shadow-clone/control.tsx` — `ShadowCloneControl`：草稿模式（读写草稿选择）与会话模式（快照/订阅/toggle 状态机）共用的开关与策略按钮
- `apps/gui-plugins/src/shadow-clone/draft.ts` — 草稿选择键、`draftChoiceOf`、`nextDraftOf`：按 server 记录下一个提交草稿及其开关值
- `apps/gui-plugins/src/shadow-clone/policy-dialog.tsx` — 通过 `getPolicyDelta` 读取并展示提示词变更，含加载失败重试
- `apps/gui-plugins/src/shadow-clone/machine.ts` — composer 会话控制生命周期纯状态机（`transitionShadowClone`）与选择器
- `apps/gui-plugins/src/shadow-clone/codec.ts` — 将 RPC 的 unknown 载荷收窄为 `ShadowCloneSnapshot`（含 members/activity/worktrees）、模式应答、`changed` 事件与 `PolicyDelta`（兼容无任务字段的快照）
- `apps/gui-plugins/src/shadow-clone/workbench.tsx` — 影分身工作台组件：快照加载/订阅/重连、成员会话同步、顶部 Fork/Fresh 计数、进度轨道 + 护盾/需要主 Agent/拉近镜头（含断口徽标与 focus+context 总览）、已归档分支标记、30 秒时钟重算活动轨道到 NOW、选中分支与打开完整会话（以 `conversation` 选项确保切到对话页）
- `apps/gui-plugins/src/shadow-clone/workbench-timeline.ts` — 纯投影（方案 B 核心）：sessionization 断口尺度（`buildTimelineTimeScale`、`TIMELINE_INACTIVITY_GAP_MS`、`TIMELINE_GAP_WIDTH_RATIO`、单调 `ratioOf`/`activeElapsedOf`/overview 线性比例）、生成 Fork/Fresh 轨道、继承/全新虚线、时间窗与 active 刻度、跨断口与 NOW 尾巴、分支状态（执行/等待/空闲/已回传/已完成/失败/中断）与归档标记、任务事件与主线回传节点、主上下文收据、需要主 Agent 项、Token 汇总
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
- `plugins/shadow-clone/src/rpc.ts`、`plugins/shadow-clone/index.ts` — 服务端 `ShadowCloneRpc` 与 `snapshot`（含 members/activity/worktrees）/`setStartMode`/`getPolicyDelta`/`changed` 的实现；插件入口装配导出/导入 fork adapter
- `plugins/shadow-clone/src/workbench.ts` — 服务端纯投影：显式成员列表（lead/fork/官方 parentID 子 Agent）、状态/模型/Token/费用/目录，以及从 Fork/inbox 汇总的近期动态；显式 Fork 成员在官方 `parentID` 下仍保持 `kind: "fork"`
- `plugins/shadow-clone/src/policy.ts` — 固定 `shadow-clone:policy`（正向原则表述：context engineering / context rot / guard the context window / ex-ante context isolation / single-writer principle / verified handoff，含主 Agent 规划、编排、整合、验证角色、主动委派与对称决策规则、fork 与 fresh 选择、按任务自然边界切分阶段、共享工作区写范围与单写者规则、todo list 范围、失败与恢复路径）与 `ShadowClonePolicyDelta`；不承诺未接线的 worktree 隔离，也不按文件数目切分阶段
- `plugins/shadow-clone/src/prompt.ts` — `ShadowClonePrompt`：根会话解析、policy 追加/移除、`subagent_fork` 工具按模式隐藏与模式解析回调
- `plugins/shadow-clone/src/delegation.ts` — `subagent_fork` 工具、fork 成员管理与公开 HTTP API adapter：组合 export/import 创建带 `parentID` 与 `fork` 指针的真实子 Agent 会话，重写消息 ID、重置成本与 token，登记成员、设置标题后发送首条 prompt 并立即返回 `state: "running"`；失败时清理成员和孤立会话；工具描述只写能力机制与 subagent 深度，输入说明只写参数语义，fork 首条任务提示保持最小（身份、继承背景边界与任务负载）
- `plugins/proactive-compaction/reminder.ts` — 影分身根会话的 System Reminder：常规水位提醒为 routing reminder（`SHADOW_CLONE_ROUTING_REMINDER_PROMPT`），条件式提示可按可分离块选择 `subagent_fork` 或 fresh 子 Agent，小步骤可留在主线；压缩阈值提示说明 `compact_context` 缩小主线已有上下文、`subagent_fork` 保留前缀用于下一阶段、fresh 子 Agent 用于独立上下文，并保留工具能力说明与调度自主权
- `plugins/shadow-clone/src/control.ts` — fork 执行收尾事件处理：把成功/失败/中断完成事实幂等写入 inbox 账本供工作台投影；官方 OpenCode 负责子 Agent 的背景结果通知与唤醒父会话
- `plugins/shadow-clone/src/mailbox.ts` — 事件去重/位置过滤与完成交接 inbox 账本记录
- `.agents/skills/opt-harness-manual/features/plugins.md` — 内置 GUI 插件与自定义插件清单

## 数据

- 插件 RPC `shadow-clone`（从 `@opt-harness/plugin-shadow-clone/rpc` 导入 `ShadowCloneRpc`）：`snapshot({ sessionID })`、`setStartMode({ sessionID, enabled })`、`getPolicyDelta({})`、`assignWorktree` 与 `changed` 事件；所有调用携带 `{ location: { directory }, signal }`。
- 草稿没有 session id：开关值保存在 GUI 插件全局存储 `plugin.shadow-clone.draft`（`drafts[server\ndraftID]` + `next[server]` 指向当前待提交草稿；首次从旧键 `plugin.team-mode.draft` 迁移）；`BuiltinPromptGate` 在新 session 创建后、首条 prompt 发送前读取 `next[server]`，先 `snapshot` 确认 session 尚未选择/未锁定，再 `setStartMode` 并清除标记。只有内置插件的 gate 会被宿主询问。
- `snapshot` 返回 `{ sessionID, rootSessionID, mode, worktrees, members, activity, policyRevision, changedAt }`；子会话/ fork 的 `sessionID` 与 `rootSessionID` 不同，开关只允许在根会话且未锁定时操作；服务端拒绝返回稳定错误码（如 `SHADOW_CLONE_MODE_LOCKED`、`SHADOW_CLONE_LEAD_REQUIRED`）。
- `members` 由服务端显式投影：主 Agent（lead/root）、`shadow-clone/<root>/members` 里的 Fork 成员（`parentSessionID = forkOfSessionID`、`forkOfSessionID`、`boundaryMessageID`、`executionGeneration`）、以及从官方 `parentID` 链归到根或 Fork 下的普通子 Agent；新版 Fork 在官方会话里带 `parentID = root` 与 `fork = { sessionID, boundary }`，显式成员表保证它与 fresh 子 Agent 区分，附 `status`/`outcome`/模型/Token/费用/目录。
- `subagent_fork` 通过公开 HTTP API `GET /api/experimental/session/{id}/export?sanitize=false` 与 `POST /api/experimental/session/import` 创建真实子 Agent：导入时设置新会话 ID、`parentID = 根会话`、`fork = { sessionID, boundary }`，重写全部消息 ID、重置成本与 token，并清理 `revert`/`outcome`。创建后立刻登记成员、设置标题，再发首条 prompt；首条 prompt 失败会删除成员和孤立会话。不再有 pending 账本、阻塞 waiter 或重启恢复模块。
- `activity` 从 Fork 创建与 `shadow-clone/<root>/inbox/*` 完成账本记录（新流程只写 completion；历史 agent-message 兼容读取）汇总并按时间倒序限制条数；不存储额外 activity/audit 文件。官方运行时另外把 `<background-result kind="subagent">` 投递到主会话；插件账本只用于工作台回传投影，不再向主会话重复注入通知。
- `setStartMode` 写服务端 `shadow-clone/<rootSessionID>/mode`（见 `plugins/shadow-clone/src/store.ts`），并把模式镜像到官方会话 metadata `shadowClone: { enabled, rootSessionID }`（`setStartMode` 时即时写入；已有会话在首个 context 钩子按需补写）；fork 子会话继承同一份 metadata，但 `sessionID !== rootSessionID`，供主动压缩插件据此只提醒真正的根会话而不再提醒 fork 成员再次 fork。UI 不写会话存储，只写插件全局草稿偏好；`changed` 在服务端锁定（会话开始）、模式变化、Fork 注册/移除与 Fork 完成收尾时刷新界面。
- 共享任务板与 `team_task_*` 工具已移除；`send_message` / `wait_agent` 工具已移除；`session_message` / 存储中旧 `team-mode` 命名空间的数据不迁移、不再读取。`subagent_fork` 调用在首条 prompt 入队后立即返回 `{ sessionID, name, rootSessionID, parentID, boundaryMessageID, depth: 1, state: "running" }`，可并发发起多个 fork；子 Agent 结束由官方 background-result 通知回传，插件控制模块按 `session.execution.*` 事件幂等写入 completion 账本。`shadow-clone:policy`、工具描述、fork 首条任务提示与影分身 System Reminder 采用分层职责与正向原则（context engineering、context rot、ex-ante context isolation、guard the context window、prefix caching、single-writer principle、verified handoff），明确主 Agent 的规划、编排、整合、验证角色与对 fork/fresh 子 Agent 的主动委派态度；阶段按任务的自然边界切分，不按文件数限制；工具描述保持角色中性，主动选择指导由主会话 policy 拥有；fork 仍只能在根会话发起，嵌套 fresh 子 Agent 受整体配置的 subagent 深度限制。
- 工作台进度轨道的数据来源（当前不新增服务端字段）：`members` 的 `kind` 区分 `fork`（Fork 分身）与 `subagent`（Fresh 子 Agent），顶部计数对应 `counts.forks` / `counts.fresh`；`createdAt`/`updatedAt`/`status`/`outcome` 与 `session` 时间决定轨道起止、状态与耗时；`activity` 的 `message`/`completion` 生成分支事件、主线「收到消息/收到回传」节点与护盾里的回传包（新流程只有 completion 记录且在写入时即带 `deliveredAt`；`message` 仅作历史兼容读取，目标为根会话且 `deliveredAt` 缺失的旧 `message` 使分支进入等待并进入需要主 Agent）；失败/中断分支进入需要主 Agent；`role`/`boundaryMessageID` 用于说明 Fork 来源，`parentID` 解析 Fresh 子 Agent 的委派者；分支 Token 来自会话投影。未记录的步数、文件产物、结构化回传正文与主体“当前动作”不会伪造，轨道只显示真实事件与状态文案。时间轴先把记录时间戳按 `TIMELINE_INACTIVITY_GAP_MS`（默认 5 分钟，`buildTimelineModel` 可用正数 `inactivityGapMs` 覆盖，0/非法值回退默认）sessionize 成活动段；每个超过阈值的 idle span 折叠为 `TIMELINE_GAP_WIDTH_RATIO`（默认 4%，断口很多时等宽压缩到总预算 60%）的固定断口，活动段按 active duration 分剩余宽度；没有任何正时长活动段时整窗退化为单段线性轴（零宽窗口退化为 50% 单点），避免零时长段与断口溢出；`ratioOf` 在段内/断口内单调线性插值（端点不加事件边距），`activeElapsedOf` 跳过省略时间；`segments`/`gaps` 的 `overview*Ratio`、`overview` 与 `linearRatioOf` 保留真实 wall-clock 比例供 focus+context 使用；活动 NOW 尾巴延伸最后一段而不是新增合成断口，running 终点用 `nowRatio`，回传/主线节点与分支幽灵段共用 `ratioOf` 与 `startRatio`。断口徽标按估算宽度自动错行避免重叠，轨道色带宽度取断口起止差，focus+context 标记位于裁切层之外以保证端点完整可见。

## 状态机

- `apps/gui-plugins/src/shadow-clone/machine.ts`：`idle` / `active(phase: loading|retrying|live|failed, toggle?)` / `disposed`；每 composer 控制只挂一个活跃目标；切换会话、移动目录、断线重连触发重新 attach；快照失败按 1s/2s/4s 重试 3 次后隐藏；迟到/旧 attempt 结果忽略；`changed` 只接受当前订阅且匹配 session/root 的快照。
- 会话 toggle：仅 `live`、根会话、未锁定且无在途请求时允许；成功用应答快照更新并 toast；`SHADOW_CLONE_MODE_LOCKED` 本地标记锁定；取消/卸载会中止 fetch、toggle 与订阅。草稿 toggle：只写插件全局存储并 toast，不调用会话 RPC。
- 提示词弹层：`createLatest` 读取 `getPolicyDelta`，显示 loader / 错误+重试 / 内容，不 suspend 整个页面；关闭由 `ctx.dialogs.open` 的 Dialog 负责（按钮、右上角、遮罩、`Esc`）。
- 工作台：`workbench.tsx` 按 `server/session/directory/connected/refreshTick` 重新 attach，订阅 `changed`；快照失败显示错误与重试；同步成员会话后 bump `syncRevision` 重建基础模型；`timeline` memo 依赖基础模型与 30 秒 `clock` signal，重建纯投影与断口尺度让活动轨道延伸到 NOW；根会话切换时清空选中分支，选中分支不存在时回落到列表第一项；只在有分支时渲染拉近镜头，镜头内的 focus+context 总览随同一 `timeline` memo 重算。

## 规则

- 改界面前读 `apps/gui-plugins/AGENTS.md` 与 `apps/app/AGENTS.md` 的 SolidJS、Localization、Performance 节；窗口 `setup` 同步，不用 `createEffect`/`createRenderEffect`/`createComputed`，无模块级状态，不导入 `@opt-harness/app`/`@/`，不用 `crypto.randomUUID()`。
- 所有可见文案、`aria-label` 与 toast 必须走 `ctx.t`/`ctx.plural`，三套 i18n 键保持一致；颜色和字体只用主题 token，不新增字面色值或字体族。
- 开关在会话开始后只读但仍显示当前状态（不隐藏）；子会话/fork 只看根会话有效模式且只读；服务端仍必须校验锁定与根会话资格。
- 影分身工作台页只属于影分身会话；非影分身会话不能出现空占位；成员会话路由时展示同一影分身工作台并高亮当前分支。
- 归档不是不可用：成员会话的 `time.archived` 投影到工作台节点与时间线分支，轨道与拉近镜头显示「会话已归档」；归档成员仍保留在工作台并可打开，打开完整对话必须落到对话页而不是停在影分身页。
- Fork 与 Fresh 都必须在工作台里被显式区分：`kind === "fork"` 显示 Fork 分身、继承主会话前缀虚线、分叉事件与紫到蓝/绿轨道；`kind === "subagent"` 显示 Fresh 子 Agent、全新上下文不继承虚线、Fresh 启动/完成事件与青到蓝/绿轨道；新版 Fork 虽是官方 `parentID` 子 Agent，仍由显式成员记录（或快照未列出的官方 `parentID + fork` 兜底）保持 Fork 分类；Fresh 可由根会话或 Fork 委派并展示委派者，不按「官方 parentID 为空 = 主 Agent 同僚」处理；工作台成员/层级只来自快照显式成员和官方 parentID/fork 元数据，不恢复原 agent-team 的同僚工具调用启发式。
- 工作台不再出现看板、任务列、任务卡、负责人/领取、拓扑画布或团队式文案；进度轨道不显示伪百分比，节点与时间窗只来自真实时间戳，活动带在等待/失败/成功时使用对应状态样式，不伪造步骤数或结构化回传字段。
- 进度轨道时间轴必须是 broken / piecewise-linear：只用 sessionization 断口折叠 idle span，断口等宽并标出省略真实时长；事件、分支起止、回传节点、主线节点、刻度和幽灵段共用同一单调映射，跨断口状态带连续画过断口；端点刻度是 wall-clock time，段内刻度是排除断口后的 active elapsed；底部拉近镜头必须保留真实 wall-clock 比例的 focus+context 总览，不得用断口后的比例冒充真实时长比例。
- 弹层加载失败必须给出错误与重试，不静默空白；懒加载 chunk 用 `onIdle` 预加载；composer 控制保持紧凑，窄宽度随底部控制行横向滚动；工作台大列表使用滚动容器/折叠避免一次铺开几十个会话。
- 影分身相关模型提示词（`shadow-clone:policy`、`subagent_fork` 工具描述与输入说明、fork 首条任务提示、主动压缩插件的两条影分身 System Reminder）采用分层职责、正向引导和原则性描述，使用行业通用 lead word（如 context engineering、context rot、ex-ante context isolation、guard the context window、prefix caching、single-writer principle、verified handoff），避免「不要/绝不」等反向约束措辞与具体任务例子。policy 是规则唯一归属层，工具描述和输入说明只写能力与参数，fork 首条提示只留身份、背景边界和任务。提示词明确主 Agent 的规划、编排、整合、验证角色与对 fork/fresh 子 Agent 的主动委派态度，阶段按任务自然边界切分而非按文件数；只描述工具能力与结果回传机制，后台执行或阻塞等待的调度交给 Agent 自己判断。提示词不承诺未接线的 worktree 隔离，也不包含强制评审指令。
- 服务端行为与架构约定见 [docs/team-mode-architecture.md](../../../../docs/team-mode-architecture.md)（历史文档）；当前影分身 Tab 的设计目标与原型见 [docs/shadow-clone-tab-ui-design.md](../../../../docs/shadow-clone-tab-ui-design.md)；旧 [docs/team-mode-ui-design.md](../../../../docs/team-mode-ui-design.md) 仅作历史参考。

## 官方对应

- 无官方对应。影分身模式为 One Person Teams 自研能力：服务端是自定义插件 `plugins/shadow-clone`（只用官方公开插件 SDK 与公开 HTTP API，见 `docs/adr/0003-custom-plugins-under-plugins.md`），界面是内置 GUI 插件 `apps/gui-plugins/src/shadow-clone`（只用 `@opencode/plugin/gui` 与内置 `gui/builtin`），不改官方 OpenCode。

## 测试

- `apps/gui-plugins/src/shadow-clone/machine.test.ts` — attach/detach、快照失败重试与旧 attempt 忽略、`changed` 匹配与子会话保留 sessionID、toggle 单飞/成功/锁定拒绝/卸载中止。
- `apps/gui-plugins/src/shadow-clone/codec.test.ts` — snapshot（含无任务字段的兼容）/mode 应答/changed/policy delta 的解码与畸形载荷拒绝。
- `apps/gui-plugins/src/shadow-clone/draft.test.ts` — 草稿选择键、按 server 取下一个待提交草稿及其开关值。
- `apps/gui-plugins/src/shadow-clone/workbench-model.test.ts` — 显式成员树/嵌套 Fork 与 Fresh 子 Agent 区分、归档状态投影、统计、旧看板/树辅助与消息摘要提取。
- `apps/gui-plugins/src/shadow-clone/workbench-timeline.test.ts` — Fork/Fresh 轨道来源与状态、归档状态投影、时间窗与 active 刻度、断口 sessionization 与固定宽度/单调分段映射、零时长/单时间戳/阈值回退/多断口预算与舍入边界、跨断口连续 span、幽灵段与回传节点共用映射、NOW 尾巴不产生合成断口、focus+context 真实比例、回传收据/主线节点对齐、需要主 Agent 项（失败/旧未送达消息兼容）、completion 作为回传事件、空根会话。
- `plugins/shadow-clone/src/prompt-copy.test.ts` — 影分身子 Agent 提示词 registry 的风格守卫：正向引导、无负向/限制性指令，并禁止已退役或冲突的文件数、worktree、leaf worker 等措辞。
- `plugins/shadow-clone/src/prompt.test.ts` — policy 注入的 source/revision metadata、同树一致性、幂等与模式门控；`plugins/shadow-clone/index.test.ts` 覆盖 context/compaction/generate 三种 hook 注入与 snapshot/policyDelta revision 一致性。
- `plugins/shadow-clone/src/delegation.test.ts` — 真实子 Agent fork 创建与成员登记、失败清理、立即返回、并行 fork 发起、深度/名称/boundary 校验，以及工具描述、输入语义与最小 fork 首条提示。
- `plugins/shadow-clone/src/delegation-http.test.ts` — 公开 HTTP API export/import adapter：边界过滤、消息 ID 重写、parentID/fork/成本与 token、错误映射、CLI 服务发现与认证。
- `plugins/shadow-clone/src/*.test.ts` — 服务端状态机、RPC、fork、inbox、成员/动态投影与清理测试（见 `plugins/shadow-clone`）。
