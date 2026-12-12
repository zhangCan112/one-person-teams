# Agent 团队页签

One Person Teams 自研的多级子代理调用拓扑页：在会话顶部页面条里与「对话」「轨迹」并列，把当前会话所属整棵主→子→孙会话树画成可拖拽缩放的有向图，展示官方原生委派/追问/回传通信、工作区隔离与配色、模型与思考强度、Token 占比和美元费用；单击节点或连线在右侧检查器看详情，双击卡片或点跳转按钮直接进入对应会话。

## 入口

- 会话顶部页面条（对话｜轨迹｜Agent 团队；英文界面显示 `Agent team`）：`apps/gui-plugins/src/agent-team/renderer.tsx` 注册 `region: "main"` 页面（桌面端页签、移动端菜单项），由 `apps/gui-plugins/src/renderer.ts` 装配。
- 页签主体（工具栏、画布、右侧检查器）：`apps/gui-plugins/src/agent-team/tab.tsx`。
- 全局偏好存储键：`plugin.agent-team.viewport`（定义于 `apps/gui-plugins/src/agent-team/index.ts`），保存视口对齐（`align`，默认 `top-left`）与 Token 占比模式（`shareMode`，默认 `global`）。

## 代码地图

- `apps/gui-plugins/src/agent-team/index.ts` — 插件定义、`ViewportPrefs` 全局存储声明、多语言目录
- `apps/gui-plugins/src/agent-team/renderer.tsx` — 注册 `region: "main"` 页面、空闲预加载 `./tab` 与样式注入
- `apps/gui-plugins/src/agent-team/tab.tsx` — 会话家族拉取、工具栏、可平移缩放画布、节点卡片、连线徽章与右侧检查器
- `apps/gui-plugins/src/agent-team/topology.ts` — 纯逻辑：溯源根会话（`findRootSessionID`）、构建拓扑（`buildTopology`）、提取原生通信（`extractParentCommunications`）、工作区分类与图例（`workspaceLegend`）、Token 占比（`tokenShares`）、四态计费归类（`resolveBilling`）、过滤（`filterTopology`）、树布局（`layoutTopology`）、视口适配（`computeFitTransform`）与按钮/滚轮缩放（`computeZoomTransform`）
- `apps/gui-plugins/src/agent-team/styles.css` — `.at-` 作用域样式、状态边色与工作区五色色板（适配 `[data-color-scheme="dark"]`）
- `apps/gui-plugins/src/agent-team/i18n/en.ts`、`apps/gui-plugins/src/agent-team/i18n/zh.ts`、`apps/gui-plugins/src/agent-team/i18n/zht.ts` — 英文、简体、繁体三套文案

## 数据

全部数据只读来自官方 OpenCode 的公开 HTTP API 与实时会话事件流（经 `props.session.server.data`）：只读取，不写回会话；取数只用官方已有的同步接口（会话、消息、项目的 `sync`），不依赖任何自定义接口。

- **根会话与多级拓扑**：`findRootSessionID` 沿 `parentID` 向上溯源至根会话（防环，最多 32 跳）；随后从根向下 BFS 调用 `session.sync(id, { children: true })` 与 `session.message.sync(id)` 收集所有子、孙会话（单次上限 200 节点），并从消息里的 `subagent` 调用补捞可能漏页的子会话 id；新子会话经实时事件到达时自动补拉。
- **三类原生通信**（另在节点详情列出 `handoff_to` 系统交接）：从父会话消息提取**首次委派**（不带 `input.sessionID` 的 `subagent` 调用）、**续派追问**（带 `input.sessionID` 的 `subagent` 调用）和**结果回传**（`<background-result kind="subagent">` 合成消息）；优先按显式 `sessionID` 配对，缺失时按创建时间窗口（2.5 秒）回退配对，汇总在连线徽章并可在检查器展开正文或加载更早的父消息。
- **视口对齐、布局与过滤**：视口适配默认左上（`top-left`），可切换为居中（`center`）并持久化；布局方向支持横向（`lr`）与纵向（`tb`）；「仅运行中」过滤（`filterTopology`）保留全部运行中节点及其通往根会话的祖先链以维持树连通。
- **Token 总计与两种占比模式**：节点 `totalTokens` 汇总 `input + output + reasoning + cache.read + cache.write`，工具栏展示全队总计；`tokenShares` 支持**全局占比**（`global`，默认，各节点自身消耗占全队总计，加总约 100%）与**逐层分摊**（`nested`，非根节点以自身加全部后代的 `subtreeTokens` 占父节点 `subtreeTokens`，根节点不显示）。占比始终基于完整树计算，不受「仅运行中」过滤影响；分母为零或父/根节点未加载时不显示百分比。卡片在 Token 数后展示百分比（悬停显示 `分子 / 分母`），检查器单列「Token 占比」。
- **模型与思考强度**：卡片展示模型 id 及官方保存在 `model.variant` 上的思考强度；未设或为 `default` 时视为模型默认，卡片省略、检查器写「模型默认」。
- **工作区四类与配色语言**：以根会话目录为基准分四类——`main`（与根同目录，素色）、`subfolder`（根目录下子目录，未隔离，带芯片无色相）、`worktree`（同项目其他目录，规范仓路径相同的历史 `projectID` 同样归入）与 `other`（其他项目或无项目）。工作区色相按首次出现顺序取 `.at-hue-0`…`4` 循环，标在卡片顶边、工作区芯片、跨工作区连线徽章和工具栏图例上；根工作树保持素色，左侧竖条专表状态（运行中/已完成/失败/已中断/空闲）。卡片上非主工作区芯片独占一行（`.at-node-workspace`），避免与模型名争宽截断；工具栏放大/缩小按钮通过 `computeZoomTransform` 锚定在树本身，不再把左上对齐的树滑出屏幕。
- **费用与四态规则**（经 `ctx.pricing` 接入 [model-pricing](model-pricing.md)）：统一为美元，不做换算；卡片与检查器按 `resolveBilling`（底层共用 `resolveCost`）分四类：1. `actual`（官方 `cost > 0`）显示美元金额加「实际」标签；2. `reference`（官方 `cost === 0`、有用量且模型有生效参考价）按会话 Token 与当前模型单价折算，显示金额加「参考」标签（中途换过模型的会话为近似）；3. `plan`（官方 `cost === 0`、无生效参考价但有用量）显示「套餐内」（繁「方案內」、英 `Plan`）；4. `none`（无用量）不显示。工具栏分列「实际合计」与「参考合计」两个独立数值，永不重复计费。

## 规则

- 改动前必读 `apps/gui-plugins/AGENTS.md` 与 `apps/app/AGENTS.md` 的 SolidJS、Localization、Scrolling 节：窗口 `setup` 保持同步，禁止导入 `createEffect`/`createRenderEffect`/`createComputed`（改用 `createKeyed`、`createMemo`、事件处理器），不得导入 `@opt-harness/app`，文案全部经 `ctx.t`/`ctx.plural` 且 `en.ts`/`zh.ts`/`zht.ts` 键集一致，不调用 `crypto.randomUUID()`。
- 颜色只写主题 CSS 变量与 `color-mix`，暗色适配写 `[data-color-scheme="dark"]`，禁止 `prefers-color-scheme`。
- 颜色语义不可混用：左侧竖条表示状态，色相专表根工作树之外的工作区，主工作树卡片保持素色。
- `ViewportPrefs` 是普通 `Schema.Struct`，由持久化层 `Persistence.withInitial` 逐字段恢复；新增字段时旧偏好缺失该字段会自动回落到 `initial` 并保留原有字段。
- 占比计算必须以完整拓扑为输入；切换「仅运行中」过滤不得改变任何可见节点的百分比。

## 官方对应

- 无官方对应。One Person Teams 自研页面，仅通过官方 OpenCode 的公开 HTTP API 与事件流取数，不改动官方代码（见 `docs/adr/0001-hard-fork-web-ui-public-api-only.md`）。

## 测试

- `apps/gui-plugins/src/agent-team/topology.test.ts` — 根会话溯源与防环、多级拓扑与三类原生通信配对、运行中过滤、非重叠横向/纵向布局、左上/居中视口适配、工具栏按钮缩放防出屏与滚轮定点缩放、思考强度、工作区四类与配色（含过滤重编号与规范路径合并）、全局/逐层 Token 占比（含过滤不变与零/缺分母省略）、四态费用与实际/参考双合计
