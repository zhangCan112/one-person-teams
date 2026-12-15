# Agent 团队页签

One Person Teams 自研的 Agent 团队拓扑页：在会话顶部页面条里与「对话」「轨迹」并列，把当前会话所属的主 Agent 协作团队画成上下两层——上层「主 Agent 协作层」横向排列各主 Agent 及其开启/消息关系，下层「子 Agent 执行层」按主 Agent 分列展示各自的子 Agent 执行列；同时保留官方原生委派/追问/回传通信、工作区隔离与配色、模型与思考强度、Token 占比、美元费用，以及右侧可收起的协作时间线和检查器中的主 Agent 协作记录。

## 入口

- 会话顶部页面条（对话｜轨迹｜Agent 团队；英文界面显示 `Agent team`）：`apps/gui-plugins/src/agent-team/renderer.tsx` 注册 `region: "main"` 页面（桌面端页签、移动端菜单项），由 `apps/gui-plugins/src/renderer.ts` 装配。
- 页签主体（工具栏、双层画布、右侧协作时间线、右侧检查器）：`apps/gui-plugins/src/agent-team/tab.tsx`。
- 全局偏好存储键：`plugin.agent-team.viewport`（定义于 `apps/gui-plugins/src/agent-team/index.ts`），保存视口对齐（`align`，默认 `top-left`）与 Token 占比模式（`shareMode`，默认 `global`）。

## 代码地图

- `apps/gui-plugins/src/agent-team/index.ts` — 插件定义、`ViewportPrefs` 全局存储声明、多语言目录
- `apps/gui-plugins/src/agent-team/renderer.tsx` — 注册 `region: "main"` 页面、空闲预加载 `./tab` 与样式注入
- `apps/gui-plugins/src/agent-team/tab.tsx` — 会话家族与同僚主 Agent 拉取、工具栏（过滤、关系图例强调、聚焦切换、时间线开关、对齐/占比/缩放/刷新）、选中与聚焦状态、右侧协作时间线、右侧检查器装配
- `apps/gui-plugins/src/agent-team/topology.ts` — 纯逻辑：溯源根会话（`findRootSessionID`）、启发式提取主 Agent 同僚通信（`peerKindOfToolName`、`extractPeerCommunications`、`discoverMentionedPeerIDs`）、构建拓扑（`buildTopology`，含主 Agent 连通团队与同僚边/对分组）、提取原生层级通信（`extractParentCommunications`）、工作区分类与图例（`workspaceLegend`）、Token 占比（`tokenShares`）、计费归类（经 `resolveCost`）、运行中过滤（`filterTopology`）
- `apps/gui-plugins/src/agent-team/session-sync.ts` — 会话家族与同僚主 Agent 同步器（`createSessionSync`），沿 `parentID` 溯源、向下 BFS、同步消息，并沿主 Agent 的开启/消息工具调用传递式拉取对端顶层会话
- `apps/gui-plugins/src/agent-team/layout.ts` — 双层泳道布局（`layoutTopology`）：上层主 Agent 卡片、横向相邻/跨列同僚边（跨列走上方通道）、下层按主 Agent 分列并按 BFS 顺序堆叠、按深度缩进和左侧主干路由的层级边，以及按 `focusMainID` 裁剪执行层
- `apps/gui-plugins/src/agent-team/canvas.tsx` — 可平移缩放画布：双层底板与标题、SVG 层级边与同僚边（实线/虚线与方向箭头）、边徽章（层级通信计数、开启、消息 ×N）、节点卡片、关系强调、聚焦高亮与空状态
- `apps/gui-plugins/src/agent-team/inspector.tsx` — 右侧检查器：节点详情、层级边通信、主 Agent 同僚对详情（含「主 Agent 协作」关系列表与「协作记录」时间线卡片），支持展开正文、复制会话 ID 和加载更早的上级消息
- `apps/gui-plugins/src/agent-team/labels.ts` — 卡片/边/同僚关系的文案与相对方向药丸（`peerEdgeBadgeText`、`peerDirectionGlyph`、`peerRelativePills`、`peerMessageDirections` 等）
- `apps/gui-plugins/src/agent-team/viewport.ts` — 视口适配（`computeFitTransform`）、按钮/滚轮缩放（`computeZoomTransform`）与节点定位（`computeFocusTransform`）
- `apps/gui-plugins/src/agent-team/styles.css` — `.at-` 作用域样式、状态边色、工作区五色色板、双层底板、同僚关系视觉语法、协作时间线与检查器样式（适配 `[data-color-scheme="dark"]`）
- `apps/gui-plugins/src/agent-team/i18n/en.ts`、`apps/gui-plugins/src/agent-team/i18n/zh.ts`、`apps/gui-plugins/src/agent-team/i18n/zht.ts` — 英文、简体、繁体三套文案

## 数据

全部数据只读来自官方 OpenCode 的公开 HTTP API 与实时会话事件流（经 `props.session.server.data`）：只读取，不写回会话；取数只用官方已有的同步接口（会话、消息、项目的 `sync`），不依赖任何自定义接口。

- **根会话与多级拓扑**：`findRootSessionID` 沿 `parentID` 向上溯源至根会话（防环，最多 32 跳）；随后从根向下 BFS 调用 `session.sync(id, { children: true })` 与 `session.message.sync(id)` 收集所有子、孙会话（单次上限 200 节点），并从消息里的 `subagent` 调用补捞可能漏页的子会话 id；新子会话经实时事件到达时自动补拉。
- **主 Agent 同僚团队（启发式）**：官方 OpenCode 核心没有内置的主 Agent 间会话消息工具，因此同僚关系由纯启发式层从主 Agent 消息里的工具调用提取，假设顶层会话（无 `parentID`）才是主 Agent：
  - 工具名启发式（`peerKindOfToolName`）：含 `session`/`main` 加 `spawn`/`create`/`new`/`start`/`open`，或含 `spawn` 加 `agent`/`team`，或单独 `spawn` 归为 `spawn`（开启主 Agent）；含 `message`，或含 `send`/`reply`/`notify`/`post` 加 `session`/`main`/`agent` 归为 `message`（消息）；含 `subagent`、`goal`、`skill` 的工具不参与。
  - 目标会话 id 只从结构化字段读取：`state.metadata` 与 `state.input` 的 `sessionID`/`sessionId`/`targetSessionID`/`toSessionID`/`childSessionID` 等，或工具输出文本里的 `sessionID: ses_…`、`sessionID="…"`、`"sessionID":"…"`；跳过自引用；指向已有层级子会话（有 `parentID`）的引用不算同僚。
  - `buildTopology` 从当前根主 Agent 出发，仅沿消息中已存在于会话列表里的顶层会话传递式发现主 Agent，上限 `MAX_PEER_MAINS = 24`（含根）；同一对主 Agent 汇总为一条 `spawn` 边和/或一条 `message` 边（`PeerPair`/`PeerEdge`），消息按方向统计，双向时 `bidirectional=true`；当前主 Agent 作为第一列。
  - `createSessionSync.syncFamily` 按同样启发式传递式拉取同僚主 Agent：根及每个同僚主会话都同步 `children: true` 与消息，从而继续发现下一跳，上限同为 `MAX_PEER_MAINS`；对端会话若是层级子会话则跳过；同一同步缓存使重复同步不再发起请求；`loadOlderParentMessages` 加载主会话更早消息时也会补拉其中提到的同僚主会话。
  - 约束：未知目标在同步进会话列表前不会出现在图中；同僚关系只连顶层主 Agent，不连层级子会话；没有结构化 `sessionID` 或工具名不匹配的调用不会被猜测。
- **三层关系视觉语法**：
  - 层级（主/子 Agent 委派与回传）：中性实线、普通箭头；边徽章显示委派次数与回传次数。
  - 开启（`spawn`）：紫色实线/紫色徽章，徽章文字「开启」，箭头按开启方向；同对多条也归到该紫色边。
  - 消息（`message`）：墨色虚线/虚线边框徽章，徽章文字「消息 ×N」；单向显示单向箭头，双向显示两端箭头与「⇄」。
  - 工具栏关系图例显示层级/开启/消息数量，点击可只强调某类关系（其余边与徽章淡化），再次点击恢复；聚焦切换左侧的「全部团队｜聚焦：<主 Agent>」，聚焦时执行层只显示所选主 Agent 的子 Agent 列，上层主 Agent 卡片仍全部保留，点击其它主 Agent 卡片可切换聚焦对象。
- **三类原生通信**（另在节点详情列出 `handoff_to` 系统交接）：从父会话消息提取**首次委派**（不带 `input.sessionID` 的 `subagent` 调用）、**续派追问**（带 `input.sessionID` 的 `subagent` 调用）和**结果回传**（`<background-result kind="subagent">` 合成消息）；优先按显式 `sessionID` 配对，缺失时按创建时间窗口（2.5 秒）回退配对，汇总在连线徽章并可在检查器展开正文或加载更早的父消息。
- **右侧协作时间线**：默认收起，工具栏「时间线」按钮带记录数徽章；展开后按时间列出所有主 Agent 同僚的开启/消息记录，顶部范围过滤为「全部｜当前主 Agent」（当前主 Agent 指聚焦主 Agent，默认是当前会话所属主 Agent）；点击任一条记录选中对应主 Agent 协作对，上层协作图高亮该对边并在检查器打开详情；工具栏「时间线」按钮或时间线头部按钮可收起。
- **双层布局**：上层主 Agent 卡片同一行横向排列，相邻主 Agent 的同僚边直接走卡片间空隙，跨列同僚边走主卡片上方的分层通道；下层每个主 Agent 一列，其子、孙会话按 BFS 顺序纵向堆叠并按深度逐级缩进，层级边经每列左侧主干正交路由。列宽按完整图的子树深度预留，所以开关聚焦只裁剪下层节点、不移动主 Agent 卡片；没有可见子 Agent 时不渲染执行层底板。运行中过滤只保留运行中节点及各自祖先链，并只保留两端仍可见的同僚边。
- **视口对齐、缩放与过滤**：视口适配默认左上（`top-left`），可切换为居中（`center`）并持久化；「仅运行中」过滤（`filterTopology`）保留全部运行中节点及其通往所属主 Agent 的祖先链以维持树连通；画布支持拖拽平移、滚轮定点缩放、按钮缩放（`computeZoomTransform` 保持树不出屏）与定位当前会话。
- **Token 总计与两种占比模式**：节点 `totalTokens` 汇总 `input + output + reasoning + cache.read + cache.write`，工具栏展示全队总计；`tokenShares` 支持**全局占比**（`global`，默认，各节点自身消耗占全队总计，加总约 100%）与**逐层分摊**（`nested`，非顶层节点以自身加全部后代的 `subtreeTokens` 占父节点 `subtreeTokens`，各主 Agent 顶层卡片不显示）。占比始终基于完整团队图计算，不受「仅运行中」过滤或聚焦影响；分母为零或父/顶层节点未加载时不显示百分比。卡片在 Token 数后展示百分比（悬停显示 `分子 / 分母`），检查器单列「Token 占比」。
- **模型与思考强度**：卡片展示模型 id 及官方保存在 `model.variant` 上的思考强度；未设或为 `default` 时视为模型默认，卡片省略、检查器写「模型默认」。
- **工作区四类与配色语言**：以当前根会话目录为主目录分四类——`main`（与根同目录，素色）、`subfolder`（根目录下子目录，未隔离，带芯片无色相）、`worktree`（同项目其他目录，规范仓路径相同的历史 `projectID` 同样归入）与 `other`（其他项目或无项目）。工作区色相按首次出现顺序取 `.at-hue-0`…`4` 循环，标在卡片顶边、工作区芯片、跨工作区连线徽章和工具栏图例上；根工作树保持素色，左侧竖条专表状态（运行中/已完成/失败/已中断/空闲），主 Agent 卡片另有紫色协作边框。卡片上非主工作区芯片独占一行（`.at-node-workspace`），避免与模型名争宽截断。
- **费用与四态规则**（经 `ctx.pricing` 接入 [model-pricing](model-pricing.md)）：统一为美元，不做换算；卡片与检查器按 `resolveCost` 分四类：1. `actual`（官方 `cost > 0`）显示美元金额加「实际」标签；2. `reference`（官方 `cost === 0`、有用量且模型有生效参考价）按会话 Token 与当前模型单价折算，显示金额加「参考」标签（中途换过模型的会话为近似）；3. `plan`（官方 `cost === 0`、无生效参考价但有用量）显示「套餐内」（繁「方案內」、英 `Plan`）；4. `none`（无用量）不显示。工具栏分列「实际合计」与「参考合计」两个独立数值，永不重复计费。
- **检查器分区**：节点详情展示层级、工作区、模型、思考强度、耗时、创建时间、费用、Token、占比与会话 ID，以及按类型变化的通信分区——主 Agent 节点额外显示「主 Agent 协作 (N)」列出与其相关的同僚对（相对方向箭头、开启/消息方向药丸，点击进入同僚对详情），保留委派的子 Agent 列表；子 Agent 节点保留「与上级的通信」、委派的子 Agent 与系统交接记录。选中同僚边或同僚对详情时显示主 Agent 协作记录分区、开启与消息方向摘要、首末记录时间，以及「协作记录 (N)」逐条卡片（开启/消息徽章、方向行、可展开正文）。

## 规则

- 改动前必读 `apps/gui-plugins/AGENTS.md` 与 `apps/app/AGENTS.md` 的 SolidJS、Localization、Scrolling 节：窗口 `setup` 保持同步，禁止导入 `createEffect`/`createRenderEffect`/`createComputed`（改用 `createKeyed`、`createMemo`、事件处理器），不得导入 `@opt-harness/app`，文案全部经 `ctx.t`/`ctx.plural` 且 `en.ts`/`zh.ts`/`zht.ts` 键集一致，不调用 `crypto.randomUUID()`。
- 颜色只写主题 CSS 变量与 `color-mix`，暗色适配写 `[data-color-scheme="dark"]`，禁止 `prefers-color-scheme`；不新增字面字体族或颜色值。
- 颜色语义不可混用：左侧竖条表示状态，色相专表根工作树之外的工作区，紫色只表主 Agent 协作/开启（主 Agent 卡片边框、开启边与徽章），消息为墨色虚线，层级为中性实线。
- 关系强调写在舞台的 `data-emphasis` 上，通过 `[data-rel]` 选择器淡化非目标关系，不使用 `:has()` 或行内样式选择。
- 协作时间线与检查器滚动容器标 `data-scrollable`，滚轮/点击行为不得影响画布平移缩放。
- `ViewportPrefs` 是普通 `Schema.Struct`，由持久化层 `Persistence.withInitial` 逐字段恢复；新增字段时旧偏好缺失该字段会自动回落到 `initial` 并保留原有字段。
- 占比计算必须以完整拓扑为输入；切换「仅运行中」过滤或聚焦不得改变任何可见节点的百分比。
- 聚焦只裁剪执行层布局，不改变完整拓扑、运行中过滤结果或同僚关系数据。

## 官方对应

- 页面本身无官方对应。One Person Teams 自研页面，仅通过官方 OpenCode 的公开 HTTP API 与事件流取数，不改动官方代码（见 `docs/adr/0001-hard-fork-web-ui-public-api-only.md`）。
- 官方原生层级通信（`subagent` 委派/追问、`<background-result kind="subagent">` 回传、`handoff_to` 交接）如实展示；主 Agent 间同僚关系因官方核心无内置主→主会话消息工具，按上文启发式从前述工具调用中推断，不虚构官方协议。

## 测试

- `apps/gui-plugins/src/agent-team/topology.test.ts` — 根会话溯源与防环、多级拓扑与原生层级通信配对、运行中过滤、启发式开启/消息同僚提取与配对/双向/父子过滤/上限、双层布局（主 Agent 顶行、子 Agent 列堆叠与深度缩进、无重叠、正交层级边）、聚焦裁剪保持主 Agent 位置、跨列同僚边上方通道与相邻同僚边、左上/居中视口适配、按钮/滚轮缩放、节点定位、思考强度、工作区四类与配色（含过滤重编号与规范路径合并）、全局/逐层 Token 占比（含过滤不变与零/缺分母省略）、四态费用与实际/参考双合计
- `apps/gui-plugins/src/agent-team/session-sync.test.ts` — 家族溯源与 BFS、补捞提及子会话、开启/消息同僚传递式同步、同僚主会话上限、重复同步缓存、失败/中断重试、按需补拉节点与消息、加载更早父消息并同步其中提及的子会话
