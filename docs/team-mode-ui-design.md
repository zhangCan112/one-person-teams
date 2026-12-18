# 团队模式 · UI 设计说明（讨论稿）

> 日期：2026-12-18（按反馈修订：Light 风格 + 只做开关与提示词变更入口；入口位置按使用时反馈从会话头部右上角调整到 composer 底部控制行，覆盖新建会话草稿；补充 §4 Agent 团队工作台设计与原型）。
> 状态：composer 底部控制行开关（含新会话草稿的首条 prompt 前提交）与提示词变更弹层已实现；Agent 团队工作台（原 `Agent Team` Tab 合并进 `team-mode`，只在团队模式会话显示）已按 §4 实现（`apps/gui-plugins/src/team-mode`、`plugins/team-mode/src/workbench.ts`）。
> 原型文件：[composer 原型](prototypes/team-mode/index.html)、[Agent 团队工作台原型](prototypes/team-mode/team-workbench.html)（静态自包含 HTML，直接浏览器打开；`?view=topology&scale=many` 查看几十个会话、Fork 下还有嵌套子会话的拓扑视图）。
> 架构依据：[团队模式架构设计](team-mode-architecture.md)。

## 0. 本轮范围

当前只设计并验证 composer 底部控制行的两个入口（新建会话草稿与已有会话共用同一位置，原「会话头部右上角」方案因新建会话草稿页没有会话头部、使用时不顺手而调整）：

1. **团队模式开关**：位于输入框底部控制行（与 Build / 模型 / Max 同排）；默认关闭，**仅在会话开始前可由用户手动选择**；会话开始后锁定只读，不能强行开启或切换。新建会话草稿的选择在首条 prompt 发送前提交给服务端。开启后首条请求就注入固定 `team:policy` 并开放 4 个任务工具。
2. **查看提示词变更**：紧邻开关的图标按钮（`code` 图标，悬停/聚焦 tooltip；团队模式关闭时隐藏，开启时显示），点击后展示开启后会带来的变更（system prompt、任务工具、子 Agent 汇报指引、缓存影响）。

**已并入 §4**：原 `Agent 团队` Tab 合并进 `team-mode` 插件，改为「团队工作台」（看板 + 拓扑两视图），并且只在开启团队模式的会话显示；详见 §4。

> 说明：原型视觉已确认；原型里的开关交互用于演示开启/关闭外观。实现时会按「会话开始前可选、开始后只读（`TEAM_MODE_LOCKED`）」收紧开关的可用时机，视觉布局不变。

## 1. 视觉风格

- 跟随 One Person Teams 默认 **light 风格**：`#f8f8f8` 页面背景、`#fcfcfc` / `#ffffff` 表面、`#171717` 主文字、`#6f6f6f` 正文、`#e5e5e5` 弱边框、`#034cff` 交互蓝。
- 与现有实现一致的 13px 正文 / 紧凑行高、圆角 7–13px、细边框与轻阴影；不使用深色背景。
- 开关开启态使用浅蓝底 + 蓝色轨道；关闭态回到中性。

![Light 原型（开启态）](prototypes/team-mode/prototype-light.png)

## 2. 交互与状态

### 2.1 输入框底部控制行

- `[团队模式 开关]` ＋ `[查看提示词变更图标按钮]`，与现有 Build / 模型 / Max 按钮同排，位于输入框内；新建会话草稿和已有会话 composer 使用同一位置。
- 点击开关（仅在会话开始前可用；会话开始后只读、不能切换）：
  - 开启：按钮变为蓝色开启态；会话内出现「团队模式 ON · team:policy 已生效 · +4 个任务工具 · 首条请求起生效」提示卡；toast 反馈。
  - 关闭：回到中性态；提示卡变为「团队模式 OFF · 不注入 policy / 任务工具 · 标准控制工具仍可用」。
- 开关只影响当前根会话及其后代；当前原型静态展示根会话状态，不接真实 RPC。会话开始后再次尝试切换应被服务端拒绝（`TEAM_MODE_LOCKED`）；页面显示只读状态。

### 2.2 查看提示词变更弹层

![提示词变更弹层](prototypes/team-mode/prototype-light-policy.png)

弹层固定四块内容：

1. **`+ system · team:policy`**：展示固定 policy 全文（v1 只说明默认共享 checkout + 建议性 writeScopes；worktree 分配接口预留但**不写入 policy 承诺**）；说明仅在会话开始前开启时生效、同树成员文本完全一致。
2. **`+ tools`**：`team_task_create` / `team_task_list` / `team_task_get` / `team_task_update`；并注明标准控制工具 `subagent_fork` / `send_message` / `wait_agent` 不随团队模式开关隐藏。
3. **`~ subagent`**：子 Agent 汇报指引变化（团队开启时移除旧的「完成时用 send_message 发送自包含结果」指引，协作改由共享任务板协调；最终结果由运行时投递）。
4. **`cache`**：团队模式在会话开始前选定，首条请求即携带对应的 system prompt 与任务工具；不存在会话中途切换带来的前缀重建；动态任务列表不进固定 system prompt。

关闭弹层：`知道了` 按钮、右上角关闭按钮、点击遮罩或按 `Esc`。

## 3. 后续待讨论

- Agent 团队工作台方案见 §4；实现前再复核动态持久化范围、成员状态刷新频率与拓扑细节。
- 关闭态是否需要更多视觉提示，或仅在开关/提示词弹层中体现。
- 文案与 i18n（本轮原型为中文示意，实现时按项目 i18n 规范接入）。
- 已按反馈把入口从会话头部右上角调整到 composer 底部控制行（与 Build / 模型 / Max 同排）；是否进一步收进模型/推理菜单（DSH 的做法）留待后续 review。

## 4. Agent 团队工作台（原 Agent Team Tab 合并方案）

> 状态：已按此实现，原型见 [team-workbench.html](prototypes/team-mode/team-workbench.html)；实现入口 `apps/gui-plugins/src/team-mode/workbench.tsx`，服务端成员/动态投影 `plugins/team-mode/src/workbench.ts`。
> 目标：以「让 Agent 团队的工作可视化」为核心，把原 `Agent Team` 拓扑页合并进 `team-mode` 插件，形成一个能看清**进度、任务、成员、协作和 Fork 子会话**的团队工作台。

### 4.1 定位与可见性

- **合并**：原 `apps/gui-plugins/src/agent-team` 的页签注册、拓扑画布、检查器、时间线与会话同步代码迁入 `team-mode` 插件；不再保留独立的 `agent-team` 插件/页签，避免两个「Agent 团队」入口。
- **只在团队模式会话存在**：Tab 跟随根会话的 Team 模式状态——`mode.enabled === true` 时才列出 `Agent 团队` 页签；关闭团队模式的会话不显示该 Tab（不是显示空状态）。草稿页没有会话，不显示 Tab。
- **生命周期**：开启团队模式的会话开始后 Tab 出现并锁定；空闲、完成、失败后仍保留（`enabled` 仍为真），用于回看历史工作。团队成员的 Fork/子会话被路由打开时，仍展示同一个 Team 根会话的工作台，并高亮当前成员。
- **只读观察**：工作台展示任务板与成员/协作状态，不直接修改任务或成员；任务仍由 Lead/队友通过 `team_task_*` 工具维护，消息由 `send_message` / 完成通知驱动。

### 4.2 页面结构

![Agent 团队工作台 · 看板原型](prototypes/team-mode/team-workbench.png)

自上而下、从左到右：

1. **页签条**：`对话 | 轨迹 | Agent 团队`。`Agent 团队` 只在团队模式会话出现；右侧显示 `团队模式已开启` 与根会话 ID。
2. **团队头部**：`团队工作台` 标题、`团队模式` 徽标、共享目录/成员数/任务数/最近更新时间；右侧为运行状态、`看板 | 拓扑` 视图切换与刷新。
3. **进度总览**：`已完成 / 进行中 / 待处理 / 阻塞` 数量与分段进度条（完成率按非删除任务计算，比例来自后端任务状态）；右侧汇总团队成员与运行中数量、总 Token、费用（沿用实际/参考/套餐内四态口径）。阻塞数量突出显示，便于第一时间发现卡点。
4. **成员条**：横向成员卡，包含头像、名称、类型徽标（`Lead` / `Fork 队友` / `子 Agent`）、运行状态、当前任务（或下一步/最近完成）、模型、Token、工作区。默认只显示 Lead/最近活跃的前几位（例如 4 张），其余折叠为 `+N 全部成员` 入口（打开可搜索的成员列表）；不能因为产生几十个会话把成员条或顶部布局撑爆。点击成员筛选/高亮其任务并切到成员详情。
5. **任务看板**（默认视图）：
   - 四列由任务状态派生：`待处理` = `pending` 且 `ready`；`阻塞` = `pending` 且未 `ready`；`进行中` = `in_progress`；`已完成` = `completed`。`deleted` 不展示。阻塞作为独立列而不是折叠在待处理里。
   - 任务卡：任务编号、标题、负责人（或 `待领取`）、状态/就绪/等待依赖徽标、写入范围（writeScopes，超长显示 +N）、更新时间；运行中任务带运行态标记。
   - 工具栏：总数、`全部 / 仅阻塞 / 有负责人` 过滤；卡片只读，点击选中后在右侧查看详情。
6. **右侧详情与协作动态**：
   - 选中任务详情：状态、负责人、更新时间、描述、写入范围、上游阻塞与下游依赖（由完整任务列表反推）、`writeScopeWarnings` 冲突提示、`打开执行会话` 入口。
   - 协作动态：按时间列出任务领取/完成、消息发送、Fork 加入、完成通知、任务创建/阻塞变化等；点击动态定位任务或成员。实时刷新优先走 TeamModeRpc `changed`，首次/回填来自快照与官方会话/事件数据。
7. **拓扑视图 → 会话树 / 分支泳道**（`看板 | 拓扑` 切换）：

![Agent 团队工作台 · 几十个会话与 Fork 嵌套子会话的会话树原型](prototypes/team-mode/team-workbench-topology.png)

- **场景**：已经产生几十个会话（图中示例 22 个会话、3 个 Fork 分支），Fork 队友下面还有自己的普通 subagent 子对话，甚至继续嵌套。此时自由画布/平铺节点会迅速不可读，因此 `拓扑` 改为**根会话摘要 + 分支泳道 + 嵌套树**：顶部一条 `lead` 根会话摘要，下面每个一级子会话（Fork 队友或普通子 Agent）占一条宽度固定的泳道，泳道内部按 `parent` 嵌套缩进并用左侧连接线表示层级；一个分支的后代始终留在自己的泳道里。
- **折叠与信息密度**：每个节点卡显示名称、类型（`Fork 队友` / `子 Agent`）、状态、当前任务、Token/费用（足够空间时）；默认展开运行中与最近的分支/节点，已结束的同级子会话折叠成 `+N 个已结束子会话（展开）`；泳道头部汇总该分支会话数/运行中数/Token。底部固定显示 `共 N 个会话 · 可见 M 个 · 折叠 K 个`，避免用户不知道还有多少。
- **几十个会话的操作**：工具条提供 `全部 / 仅运行中 / 未完成` 过滤与会话搜索；泳道横向滚动（或按需换成左树右详情），泳道内纵向滚动，节点按需渲染/虚拟化；默认规则是「运行中与最近分支优先展开，已结束折叠」，用户点击可展开/收起单节点、单分支或全部。大量节点时不能用自由缩放硬塞一屏。
- **右侧会话详情**：选中任一树节点（包括 Fork 下的子 Agent）时，右侧显示该会话的归属链（`lead · Lead → 前端-agent · Fork → 看板组件迁移`；Fork 用 `forkOfSessionID`，普通 subagent 用 `parentID`）、当前任务、类型与状态、模型/Token/费用、最近一条真实对话摘要，以及 `打开完整对话` 入口；下方协作动态仍保留，方便同时看到结构和工作进展。
- **保留的能力**：原 Agent Team 的工作区配色、模型/思考强度、Token 占比、费用四态、通信/消息内容与检查器能力迁入该视图的节点/详情；拓扑与看板共用同一份显式 `members` 数据，不再保留两套成员模型，也不使用启发式同僚推断。

### 4.3 Fork 与子会话语义（重点）

- **官方事实**：`subagent_fork` 走 `POST /api/session/{id}/fork`，官方返回的 fork 会话是 `parentID = null`、仅带 `fork = { sessionID, boundary }` 的平级会话，不会出现在官方的 `parentID` 子树里。Team 侧在 `team/<rootSessionID>/fork/<childSessionID>` 和 `team/<rootSessionID>/members` 里显式记录了 `forkOfSessionID`、`boundaryMessageID`、`name`、`depth`、`executionGeneration`。
- **UI 语义**：我们把这个 Fork 会话当作**当前会话的子会话**处理。有效父级以显式 `forkOfSessionID` 为准（v1 为根会话/Lead），Fork 队友在拓扑中画在 Lead 之下的子会话分支，在成员条和详情中明确标成 `Fork 队友`，**不能因为官方 `parentID` 为空就把它当成独立主 Agent 或同僚**。
- **禁止瞎猜**：团队成员与层级不使用原 Agent Team 的「顶层会话 = 主 Agent 同僚 / 扫描工具调用猜目标会话」启发式；成员集合来自 `TeamModeRpc` 的显式成员表（根 + `members` 注册的 Fork + 官方 `parentID` 下的普通 subagent）。消息/工具调用只用于展示实际对话与协作记录，不参与成员归属判断。
- **实际 Fork 对话也要跟踪上**：Fork 会话的消息通过官方公开会话 API 拉取，展示其真实对话内容、运行状态、模型/Token/费用、最近结果与相关任务；从拓扑节点/成员详情/任务负责人可直接打开该 Fork 会话。Fork 的加入、执行完成、完成通知、失败/清理等进入协作动态。
- **普通 subagent 与嵌套**：官方 `subagent` 走 `parentID` 挂在对应父会话下；如果 Fork 队友再委派普通 subagent，这些 subagent 的 `parentID` 指向 Fork 会话，拓扑中归入该 Fork 队友的子树（它们仍为 Team root 的成员），继续嵌套则逐层缩进。所有成员解析都回收到根 Team。
- **会话树构建规则**：以根 `lead` 为树根；每个成员的有效父级 = `kind === "fork"` 时取显式 `forkOfSessionID`，否则取官方 `parentID`；找不到父级的成员挂在根下并标注异常，不靠名字/工具调用猜。Fork 的子 subagent 因为官方 `parentID` 指向 Fork 会话，自然落在该 Fork 的子树里；右侧切换/打开对话时仍能顺着归属链回到根 Team。
- **成员路由**：直接打开 Fork/子会话时，`TeamModeRpc.snapshot` 返回 `rootSessionID`；Agent 团队 Tab 用根会话数据渲染同一工作台并高亮当前成员。
- **v1 边界**：Fork 深度限制为 1（Fork 不能再 Fork），但它自己的普通 subagent 仍按官方层级跟踪；共享 checkout，工作区徽标显示共享目录（worktree 分配接口预留、默认关闭）。

### 4.4 数据与 RPC（已实现）

`TeamModeRpc.snapshot` 已扩展为 `{ sessionID, rootSessionID, mode, tasks, worktrees, members, activity, policyRevision, changedAt }`：

- `members: MemberView[]`：`sessionID`、`name`、`kind: "lead" | "fork" | "subagent"`、`parentSessionID?`（普通 subagent 用官方 parentID；Fork 用 `forkOfSessionID`）、`forkOfSessionID?`、`boundaryMessageID?`、`executionGeneration?`、`status`/`outcome`、`title?`、`agent?`、`model?`、`tokens?`、`cost?`、`directory?`、`currentTaskIDs[]`；由服务端 `plugins/team-mode/src/workbench.ts` 结合 `TeamMembers`、`TeamStore` 与官方会话列表组装，客户端不用猜。
- `activity: TeamActivityItem[]`（最近 60 条）：`id`、`at`、`kind`（task / message / completion / fork）、`actorSessionID?`、`actorName?`、`targetSessionID?`、`targetName?`、`taskID?`、`taskStatus?`、`taskSubject?`、`content?`、`deliveredAt?`，从任务 updatedAt、Fork 创建和 `team/<root>/inbox/*` 消息汇总并按时间倒序；未新增持久化 audit 文件。
- `changed` 事件已覆盖任务工具写入、模式变更、启动锁定/执行开始、Fork 注册/移除、`send_message`、inbox 事件与 Fork 完成通知；任务状态/依赖/filter 派生仍在客户端纯函数完成。
- 拓扑复用官方会话同步（session/messages/模型/Token/费用/工作区/对话内容），但成员来源改为显式 `members`；原 `agent-team` 的同僚启发式扫描已移除。
- **可见性与缓存**：`renderer.tsx` 按会话缓存快照并订阅 `changed`；`BuiltinPanel.list` 只在 `mode.enabled === true` 时列出 `Agent 团队` 页签；成员会话经 `snapshot.rootSessionID` 解析到根；状态未知/失败时先不显示，失败最多重试 3 次。

### 4.5 交互与异常状态

- 任务卡点击 → 右侧详情；成员卡点击 → 高亮该成员并过滤/高亮其任务；动态项点击 → 定位任务/成员；会话树节点点击 → 右侧会话详情（归属链、最近对话、`打开完整对话`）。
- 顶部刷新按钮触发快照重读；实时更新通过 `changed` + 官方会话事件；切换 `看板 | 拓扑` 不丢失选中对象与过滤条件。
- 空状态：团队模式已开启但还没有任务 → 看板空态提示「等待 Lead 创建任务」；只有 Lead → 成员条显示 Lead，Fork/子 Agent 区域为空态；快照 RPC 请求失败 → 局部错误与重试，不清空已有数据。
- 大规模会话：成员条溢出折叠为 `+N`；看板各列独立滚动（任务上限 256）；会话树按分支泳道横向滚动、泳道内纵向滚动、节点虚拟化/按需加载，默认折叠已结束子会话，并提供搜索/仅运行中/未完成过滤；防止几十上百个节点一次铺开。
- 窄屏/移动端：成员条横向滚动/折叠；看板列横向滚动或切为按列切换；会话树按分支切换或折叠为可展开列表；右侧详情折叠为抽屉/底部面板；Tab 仍走移动端菜单项。
- 无障碍/样式沿用项目规范：`.tm-` 作用域、主题 token、`ctx.t` 三套文案、无硬编码英文；拓扑已有 `.at-` 样式迁入后统一命名空间。

### 4.6 实现拆分（已完成）

1. **合并入口**：移除独立 `agent-team` 插件注册并删除其目录；`Agent 团队` 页签改由 `team-mode` 注册 `BuiltinPanel`，按会话可见性缓存只在团队模式会话列出。
2. **数据层**：`plugins/team-mode/src/workbench.ts` 投影显式成员与近期动态；`TeamModeRpc.snapshot` 增加 `members`/`activity`，`changed` 补充 Fork/消息/完成通知触发；GUI `codec.ts` 同步解码 tasks/members/activity/worktrees。
3. **看板工作台**：`workbench.tsx` 实现头部摘要、成员条溢出折叠、四列看板、任务详情与协作动态，接上 `changed` 实时刷新与失败重试。
4. **拓扑重构**：`workbench.tsx` + `workbench-model.ts` 以「会话树 / 分支泳道」承载显式成员树与 Fork 下嵌套 subagent，支持筛选、搜索、节点/泳道折叠计数、右侧会话详情与「打开完整对话」，并保留费用/Token/工作区信息。
