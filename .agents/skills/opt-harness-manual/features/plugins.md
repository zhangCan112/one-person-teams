# 插件体系

本仓库有三类“插件”，不要混用：

1. **自定义插件**（`plugins/`）：跑在官方 OpenCode 托管服务里的服务端插件，只依赖官方公开插件 SDK；由官方自动发现，不进界面构建。见 ADR 0003。
2. **内置 GUI 插件**（`apps/gui-plugins/`）：自有 Web UI 的窗内功能，每个都是独立文件夹，经 GUI 插件 SDK 注册面板、命令、设置页和槽位。
3. **第三方 GUI 插件**：别人为官方 OpenCode 写的 `./gui-experimental` 界面代码包；自有 Web UI 通过托管服务公开接口 `GET /api/plugin/gui` 取得并在窗口里执行。见 ADR 0002。

面板落在两类位置：`region: "side"` 是会话侧栏页签；`region: "main"` 是会话顶部页签条里的整页页面（对话是第一个页签），宿主在 `apps/app/src/runtime/plugin/main-tabs.tsx`。

插件开关只关窗口里的界面；服务端插件是否加载由官方配置文件 `plugins` 决定。

## 入口

- 窗口宿主：`apps/app/src/runtime/plugin/root.tsx`（`PluginRoot`）、`host.tsx`、`render.tsx`
- 第三方桥接：`apps/app/src/runtime/plugin/web-bridge.tsx`
- 会话侧栏面板：`apps/app/src/runtime/plugin/panels.tsx`、`side-region.tsx`
- 插件设置页：`apps/app/src/runtime/plugin/settings-page-view.tsx`
- 内置插件清单：`apps/gui-plugins/src/main.ts`（主进程侧）与 `apps/gui-plugins/src/renderer.ts`（窗口侧）
- SDK：`apps/plugin/src/gui/`，公开入口 `@opencode/plugin/gui`

## 代码地图

窗口宿主（`apps/app/src/runtime/plugin/`）：

- `root.tsx`、`host.tsx` — 插件实例、生命周期、上下文与贡献注册
- `machine.ts`、`instance-machine.ts`、`store-machine.ts` — 加载、重载、存储
- `panels.tsx`、`side-region.tsx`、`pane-drag.tsx`、`mobile.tsx` — 面板与布局
- `render.tsx`、`commands.tsx`、`dialogs.tsx`、`embeds.tsx` — 槽位、命令、对话框、原生嵌入
- `web-bridge.tsx`、`web-href.ts`、`ipc.ts`、`ipc-machine.ts` — 第三方插件桥接与 Ipc
- `extension-plugins.tsx`、`plugin-gui-machine.ts`、`attach-machine.ts` — 扩展列表与安装

GUI 插件 SDK（`apps/plugin/src/gui/`）：

- `plugin.ts`、`declarations.ts`、`registries.ts` — 定义、声明、注册表
- `host.ts`、`builtin.ts` — 宿主协议与仅内置使用的 API
- `browser.ts`、`file.ts`、`review.ts`、`updater.ts` — 插件之间共享的 contract
- `host-apis.ts`、`pricing.ts`、`scope.ts`、`solid.ts`、`reactive.ts` — 上下文 API（含只读 `ctx.pricing` 与统一成本折算规则）与 Solid 辅助

内置插件（`apps/gui-plugins/src/`）：

- `btw/` — `/btw` 侧问，不写回会话
- `pinpoint/` — Pinpoint 逐点评审侧栏页签与胶囊（配合 `plugins/pinpoint-tool`），见 [pinpoint](pinpoint.md)
- `context/` — Context 页签与上下文占用，见 [context-panel](context-panel.md)
- `debug/` — 调试条、堆快照、内存/动效诊断
- `details/` — 会话详情与“移动到 worktree”
- `file/` — 文件面板与预览，见 [workspaces-files](workspaces-files.md)
- `goal/` — 目标胶囊：状态、已用轮数与暂停/恢复/清除，见 [goal](goal.md)
- `microsoft-office/` — Office 文档预览
- `review/` — 代码审查面板，见 [workspaces-files](workspaces-files.md)
- `sources/` — 回复来源/引用页签
- `terminal/` — 终端面板
- `trajectory/` — 轨迹页签（过程｜决策复盘二级视图），见 [trajectory](trajectory.md)、[decision-review](decision-review.md)
- `shadow-clone/` — 影分身模式输入框控制行开关、提示词变更弹层与影分身工作台（看板 + 会话树/拓扑，仅影分身会话显示；原独立工作台页签已合并进此插件，配合 `plugins/shadow-clone`），见 [shadow-clone](shadow-clone.md)
- `updater/` — 版本检查与更新提示

自定义插件（`plugins/`）：

- `plugins/harness-modes/` — One Person Teams 自带的两个模式（极简模式、创造模式），启动时自动同步到全局插件目录；见 [modes](modes.md)
- `plugins/glm-quota-wakeup/` — 智谱额度耗尽后按重置时间创建自动化任务唤醒会话；判定逻辑在 `failure.ts`、`plan.ts`
- `plugins/skill-trail/` — 技能加载的按技能合计（洞察页技能排行的 RPC 出口；TUI 侧栏视图只在上游仓库使用），启动时自动同步到全局插件目录；见 [skill-trail](skill-trail.md)
- `plugins/token-meter/` — 按用途的词元归因（洞察页「词元去向」），启动时自动同步到全局插件目录；见 [token-meter](token-meter.md)
- `plugins/goal-tool/` — 让模型用 `create_goal` 自己给会话设目标，续行沿用官方 `/goal`；目标因意外中断被官方暂停后，会话重新跑起来时立刻自动执行 `/goal resume`（用户主动暂停的不恢复）；启动时自动同步到全局插件目录；见 [goal](goal.md)
- `plugins/proactive-compaction/` — 主动压缩（水位提醒与隔离式原地压缩），经 RPC 与设置页同步配置；启动时自动同步到全局插件目录；见 [proactive-compaction](proactive-compaction.md)
- `plugins/staged-goals/` — 阶段目标（侧通道规划 + 逐阶段委托官方 `/goal`，自带 `./gui-experimental` 阶段胶囊与侧栏页签）；启动时自动构建并同步到全局插件目录；见 [staged-goals](staged-goals.md)
- `plugins/pinpoint-tool/` — Pinpoint 服务端工具 `pinpoint`：用官方 `session.form` 把评审快照交给内置 `pinpoint` 界面并阻塞等待批注；启动时自动同步到全局插件目录；见 [pinpoint](pinpoint.md)
- `plugins/shadow-clone/` — 影分身模式服务端核心：开始前锁定模式、`shadow-clone:policy` 注入、阻塞式 fork-and-return 的 `subagent_fork`、显式成员/动态快照与 `ShadowCloneRpc`；启动时自动同步到全局插件目录；见 [shadow-clone](shadow-clone.md)
- `plugins/decision-review/` — 决策复盘服务端驱动：在旁路分支会话跑两步提示词（show-me-your-work、reflect）、保存合并报告、`DecisionReviewRpc`（`get` / `start` / `cancel` / `discuss` 与 `changed`）与 `read_decision_review` 工具；启动时自动同步到全局插件目录；见 [decision-review](decision-review.md)

## 数据

- 第三方 GUI 插件清单与代码包来自托管服务公开接口：`GET /api/plugin`、`GET /api/plugin/gui?id=…`；`plugin.updated` 事件触发重新拉取和求值
- 内置插件用 `ctx` 注册贡献，数据通过 `ctx.sessions`、`ctx.layout`、`ctx.storage`、各 contract 读取；没有模块级状态
- 插件存储键有命名空间：窗口 `plugin.<id>.<key>`，主进程 `plugin.<id>`；迁移用 `from` / `legacy`，不丢用户数据
- 自定义插件跑在托管服务侧，存储和会话接口由官方 SDK 提供，都装在全局插件目录才生效。`plugins/harness-modes`、`plugins/skill-trail`、`plugins/token-meter`、`plugins/goal-tool`、`plugins/proactive-compaction`、`plugins/staged-goals`、`plugins/pinpoint-tool`、`plugins/shadow-clone` 与 `plugins/decision-review` 由启动脚本自动同步（`scripts/bundled-plugins.ts`，带界面代码包的会先构建再拷贝）；`plugins/glm-quota-wakeup` 要手动跑 `plugins/glm-quota-wakeup/scripts/sync-global.ts`。托管服务监听全局目录、同步落盘即热装载（2026-12-09 实证：落盘与 `loading plugin` 日志同秒），新实例接着记账，不用重启。
- 服务端插件按 location 各建一套实例：托管服务为一个工作目录建一套（`Plugin.Context.location`），按需启动、闲置后回收；所有实例共用同一份插件 storage，插件 RPC 可能落在任意一个实例上（2026-12-09 实证，见 ADR 0003 的修订）。所以自定义插件的状态只能放 storage：读走 `ctx.storage.scan`，写按键分区保证单写者。
- 实例之间的四条事实（2026-12-10 在官方 OpenCode 2.4.2 上实测，细节见 ADR 0003 的修订）：事件订阅送到**全部** location 的实例（同一个事件 7 个实例同毫秒收到），钩子只在会话所属的实例触发；事件自带 `location`；所有实例共用同一个 JS realm；热装载时同一目录的旧实例先销毁、新实例随后建立，不重叠。靠事件采集的插件必须自己保证同一条数据只记一次：按事件的 `location` 过滤、按天然身份在进程级去重表里只放行一次、同一个键的读-改-写全进程串行。`plugins/token-meter/coord.ts` 与 `plugins/skill-trail/coord.ts` 是同一份模式，新插件照抄。
- 记录的形状由消费方倒推：合计在写入时累加，存储里只留界面要的数，不存没人读的明细——逐步明细会带来两头的上限（每会话最多几步、最多留几个会话），2026-12-10 两个插件都为此改过。

## 状态机

- `apps/app/src/runtime/plugin/machine.ts`、`instance-machine.ts`、`plugin-gui-machine.ts` — 插件实例与界面代码包
- `apps/app/src/runtime/plugin/ipc-machine.ts`、`store-machine.ts`、`panels.tsx` 内的布局状态，`new-tab-machine.ts` 的侧栏 New tab／清空收起，以及 `transient-panel-machine.ts` 的 opt-in transient 面板清理（其他已存页签存在时收起侧栏／选中下一个同面板页签）
- `apps/gui-plugins/src/terminal/machine.ts`、`trajectory/machine.ts`、`context/machine.ts` 等各插件自己的机器
- `apps/plugin/src/gui/` 的 `Live` 状态由宿主维护：`pending`、`inactive`、可用

## 规则

改内置 GUI 插件前必读 `apps/gui-plugins/AGENTS.md`，其中几条最容易踩：

- 一个内置插件一个文件夹；宿主不得识别插件 id、命令 id 或 DOM 选择器。需要就加通用 SDK 字段。
- 窗口 `setup` 必须同步；`await` 之后要检查 `ctx.signal`；注册的一切随 owner 回收。
- `ctx.use(token)` 可能是 `pending`/`inactive`；每个用户操作都要分支并给出可执行结果，不能静默返回或无限 spinner。
- 存储键迁移用 `from` / `BuiltinPanel.legacy`；窗口存储可能晚于 setup 加载。
- 不在模块级放状态，不导入 `@opt-harness/app`、`@/` 或桌面包；窗口代码用 `uuid()`，不用 `crypto.randomUUID()`。
- 面板、命令、设置页的文案用 `ctx.t`，带数量的用 `ctx.plural`；标签要能随语言更新。

改自定义插件前读 ADR 0003 与插件自己的 README：只依赖官方公开 SDK，不引官方内部模块。全局目录是副本，以仓库为准，改了代码重新拷一次。界面要的数据先看官方公开接口给不给：给得了就不要写插件去记（轨迹页签就是这样，见 [trajectory](trajectory.md)）。写状态或接事件之前先读 `plugins/skill-trail/track.ts` 与 `plugins/token-meter/store.ts` 的头注：合计在写入时累加；每条数据都要有天然身份、只记一次；状态只放 storage，实例内存不是事实。

## 官方对应

- 官方 `packages/gui-plugins/`、`packages/plugin/src/gui/`、`packages/app/src/runtime/plugin/`（初始快照 v2.4.5）
- 本仓库没有 Electron 主进程：内置插件不声明 `mainEntry`，桌面专属插件没有搬；第三方界面改走公开 HTTP 接口（ADR 0002）
- 官方 2.4.6 对插件事件订阅做了上游过滤（#68027），升级客户端包即可获得

## 测试

- `apps/app/src/runtime/plugin/*.test.ts` — 宿主、Ipc、面板、存储、命令
- `apps/gui-plugins/src/*/**/*.test.ts` — 各内置插件的机器与契约
- `apps/plugin` 的测试 — SDK 形状与宿主协议
- `plugins/*/**/*.test.ts` — 自定义插件的纯逻辑
