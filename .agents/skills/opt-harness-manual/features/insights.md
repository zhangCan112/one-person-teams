# 洞察页（上下文洞察）

全局统计与体检页：KPI 行（会话、词元用量、费用、中断会话、工具调用、活跃天数）、每日用量双柱、活跃度热力格、词元构成环图、工具/项目/模型/技能排行、异常会话（点击直达）、工具耗时（中位）、从未触发的技能、会话卡片（搜索、排序、点开跳转）。定位不只是用量：要从统计里发现 Agent 可能的问题（工具失败率、慢工具、中断、技能从未触发——「体检信号」）。统计的是所在服务器上的全部会话（跨项目、含归档），不是单个会话。版式参照 DSH 的 dsh-context 上下文洞察页；没有可搬运的官方实现。

页面是配置驱动看板：版本化看板配置、卡片注册表、本机应用级持久化、按参数取数的纯选择器与纯函数自动布局（默认预设覆盖全部 17 张卡片）。编辑模式可增删卡片、拖拽排序（另有键盘/触屏可用的前移/后移按钮）、调整宽高、切换布局风格、恢复默认预设与单卡配置，所有修改即时持久化；布局随视口自动重排（桌面 12 栏、平板 6 栏、手机 1 栏）。视觉上只用中性表面与层级，颜色只留给数据与失败/中断语义；桌面端单卡配置为右侧弹层，≤720px 为底部面板；360px 下无横向滚动、交互控件触控目标 ≥44px；键盘可完成新增、删除、排序、调尺寸与配置且焦点不丢失；空状态、加载骨架、错误重试与 reduced-motion 降级都可用。会话区默认配置仍为全部会话（topN null），首屏只渲染 12 张卡片，底部「加载更多」每次追加 24 张，避免数百张卡片一次铺满 DOM；搜索（延迟值驱动）或排序/技能筛选变化时回到首屏 12 张。

## 入口

- 竖排侧栏的「上下文洞察」行，Automations 之下、新建会话之上：`apps/app/src/shell/titlebar/titlebar.tsx` 的 `insightsButton`（新导航原型分支和 fallback 分支都插了）；导航走 `openInsights`（`navigate("/insights")`）。
- 旧版会话列表侧栏（`NavigationSessions`）里也有一行，在新建会话行上面：`apps/app/src/shell/navigation/list.tsx` 的 `navigation-insights` 行，经 `sidebar.tsx` 传入。
- 路由 `/insights`：`apps/app/src/shell/routes/routes.tsx`（懒加载与 `preloadRoute` 分支）。

## 代码地图

- `apps/app/src/insights/route.tsx` — 页面外壳：页头（标记图标、标题与副标题、多服务器下拉、范围段选、编辑开关）、编辑工具条（布局风格段选、添加缺失卡片下拉、恢复默认）、看板栅格与单卡编辑工具带、单卡配置面板挂载、空态/错误条；卡片内容通过 `createCardRenderer(controller)` 得到的 `renderCard(card)` 渲染。编辑交互含 HTML5 拖拽排序（按目标左右半区落前/后，落点指示）、键盘前移/后移、宽高选择（选项由 `BOARD_COLUMNS`/`MAX_CARD_ROWS` 派生）、删除与配置；看板项用 `@solid-primitives/keyed` 的 `<Key>` 按卡片 id 保持 DOM，操作后把焦点还给同一卡片的控件或相邻卡片；卡片标题从注册表 `titleKey` 取，不再维护重复的 id→文案 switch。按钮图标全部来自 `icons.tsx` 的内联 SVG，不再依赖 Unicode 符号。
- `apps/app/src/insights/icons.tsx` — 洞察页专用内联 SVG 图标集（KPI 图标、编辑/排序/拖拽/配置/关闭/搜索/重置/箭头等），统一 24 视框、currentColor 描边、aria-hidden，不引业务文案与第三方图标包。
- `apps/app/src/insights/card-view.tsx` — 卡片呈现模块：`createCardRenderer(controller)` 返回 `renderCard(card): JSX.Element`，把 controller 的派生数据翻译成各卡片在 `@/ui-kit` 中的视图分支（KPI 带图标/语义色调、每日用量、热力、词元构成、异常会话、会话列表及四类排行），并集中维护卡片专属组件（`SessionCard`、`SessionSection`、`RankingTable`、`RankingBars`、`CompositionBar`、`SkillTotals`、`Section`）与数据色表 `TOKEN_COLORS`/`METER_COLORS`、用途 key 收窄（`METER_PURPOSES`）与会话迷你环切片/提示（会话卡左侧 64px 迷你环中心显示会话词元总数与「词元」标签，环心随构成着色并在悬停时展开明细；卡片底色取主用途色的极轻环境光晕；标题最多两行，项目名与时间保持单行且时间右对齐；底栏用「费用 + 数值」展示费用、右侧放结局徽章，失败/中断卡片描边带语义色；右上角是圆形跳转箭头；卡片入场按序号错峰淡入）。词元去向默认行列表上方加全宽构成条；热力卡加步数/连续活跃胶囊；每日图带本地化图例与双指标工具提示；会话区搜索框带清空按钮、排序段选有 aria-pressed，超过首屏后显示 `common.loadMore` 与已载/总数进度。
- `apps/app/src/insights/skeleton.tsx` — 骨架模块：`createInsightsSkeleton(loading)` 把驻留状态机与定时器驱动收在内部，只向 route 暴露 `skeleton()`/`leaving()` 两个视图读取器；`InsightsSkeleton` 按默认预设与当前视口宽度走 `layoutBoard` 渲染骨架栅格、12 张会话占位（对齐首屏）和错峰微光；内部 `createSkeletonHold` 负责 pending→状态机事件与定时器清理。
- `apps/app/src/insights/machine.ts` — 加载骨架的驻留状态机：hidden/shown/leaving 三相位，淡入 140ms（CSS）、最短驻留 300ms、渐出 180ms，纯 transition + 定时器事件；测试在 `machine.test.ts`。
- `apps/app/src/insights/controller.ts` — 服务器与范围选择、四组 TanStack query；`insights.prefs` 存时间范围，`insights.board` 存本机应用级看板配置（经 `BoardPersistence` 校验，非法整体回退默认预设）；提供 `board.config/set/reset/setLayoutStyle/addCard/removeCard/resizeCard/moveCard/setCardStyle/setCardParams`，所有卡片派生走 `selectors.ts` 按当前 board 参数取数；会话卡片打开走 `openSession`（与自动化任务打开会话同一套标签页逻辑）。性能：`priceOf` 以模型键缓存参考价解析并在价格/目录变化时整体换新，`sessionCostOf` 按 sessionID 按需缓存折算结果，会话搜索用 `createDeferred` 延迟过滤排序。
- `apps/app/src/insights/board.ts` — 带版本号的看板配置模型：`BOARD_VERSION = 1`、布局风格 `balanced`/`compact`/`spacious`、卡片 `id`/`order`/`size`/`style`/`params`；`parseBoardConfig` 严格校验（未知版本、未知/重复卡片、非法 order/尺寸/样式/参数、不兼容组合均拒绝），`resolveBoardConfig` 失败整体回退 `createDefaultBoard()` 默认预设；`BoardPersistence` 为持久化编解码器；`orderedCards`/`findCard`/`cardParams`/`cardStyle` 为读取辅助；`addBoardCard`/`removeBoardCard`/`resizeBoardCard`/`reorderBoardCard`/`setBoardLayoutStyle`/`setBoardCardStyle`/`updateBoardCardParams` 为纯编辑操作；单测在 `board.test.ts`。
- `apps/app/src/insights/layout.ts` — 自动布局纯函数：`boardColumns(width)` 桌面 ≥1100 为 12 栏、平板 720–1099 为 6 栏、手机 <720 为 1 栏；`layoutMetrics(style, width)` 给三种布局风格的间距与行半径（balanced gap 14/rowMin 84，compact 8/64，spacious 20/100）；`packBoardCards` 按 `order` 顺序、宽度 `size.w`、高度 `size.h` 做首次适配密集补位（先上后下、先左后右，前面的洞会被后面补上）；`layoutBoard(board, width)` 输出每卡网格坐标与总行数；纯单测在 `layout.test.ts`。
- `apps/app/src/insights/cards.ts` — 卡片注册表 `CARD_REGISTRY`：17 张内置卡片（6 张 KPI、每日用量、热力格、词元构成、工具/项目/模型/技能排行、异常会话、慢工具、未触发技能、会话区），声明区域、本地化标题键 `titleKey`（`CardTitleKey`）、默认顺序、12 栏尺寸、可用样式、默认样式与参数、参数解析器；`BOARD_COLUMNS`/`MAX_CARD_ROWS` 是尺寸上限的唯一来源。每卡至少两种样式/口径（KPI stat/inline、每日 bars/rows/table、热力 heatmap/bars、词元 auto/rows/donut、排行 rows/bars/table、异常 list/table、慢工具 rows/table、未触发技能 chips/list/table、会话 cards/list）。`incompatibilityOf` 定义不兼容组合（每日 rows 只支持单一指标、会话展示项至少保留一项、异常会话至少选一种结局），解析与编辑操作都会拒绝这些组合；旧版参数缺新字段（日粒度/周粒度、排行排序、热力周数、模型分组、会话展示项/分组、异常顺序）时按当前默认补齐。
- `apps/app/src/insights/config-panel.tsx` — 单卡配置面板：接口只需 `card`/`controller`/`onClose`，语言与标题分别从 `controller.language` 与注册表 `titleKey` 取；面板经 `solid-js/web` 的 `Portal` 挂到 `document.body`，面板自身带 `data-floating-overlay`（避免被 shell 的 `contain: content` / `overflow-hidden` 裁剪、叠层或原生页面盖住，并让插件宿主隐藏原生页面视图），点击外层透明关闭层关闭但不压黑看板（配置即时生效时仍能看清卡片变化），桌面右侧弹层、≤720px 底部抽屉；在注册表声明的样式间切换（每个样式项带 `StyleGlyph` 预览图标），并按卡片渲染统计控件（每日指标与 day/week 粒度、热力周数 8/12/16/26、Token 来源 auto/meter/billing 与 Top N、排行 metric/sort/topN、模型排行 groupBy model/provider、异常会话 outcomes 多选/order/topN、慢工具 metric/sort/topN、未触发技能 Top N（含全部）、会话区 groupBy none/project/model/outcome、sort、topN 与 8 个展示项）；不兼容样式与选项禁用并显示原因说明；改动即时写回 `controller.board.setCardStyle/setCardParams`。打开时聚焦关闭按钮，Tab/Shift+Tab 在面板内循环，Esc 或点击面板外透明关闭层关闭，关闭后焦点回到原配置按钮。
- `apps/app/src/insights/selectors.ts` — 按配置参数取数的纯选择器：KPI、每日用量（`metric` both/tokens/cost、`granularity` day/week）、热力格（`weeks`）、词元构成（`source` auto/meter/billing、`topN`，返回全量 `allPurposes`）、排行（`metric`/`sort`/`topN`；模型排行 `groupBy` model/provider 按 provider 聚合）、异常会话（`outcomes`/`topN`/`order`）、慢工具（`metric` durationP50/calls、`sort`/`topN`）、未触发技能（`topN`，null 为全部）、会话列表（`sort`/`topN`/搜索/技能筛选/展示项）与会话分组 `selectSessionGroups`（none/project/model/outcome）；统计范围保持服务器、时间范围、跨项目含归档规则。
- `apps/app/src/insights/data.ts` — 取数与纯聚合：统计聚合、会话全量分页（含归档）、范围边界、词元合计、每日归集、项目/工具/模型排行、计费桶，以及接入「模型价格」（[model-pricing](model-pricing.md)）的会话与统计参考费用计算（`sessionResolvedCost`、`statsCostSummary`）。`fetchCore` 并行发出统计、活动会话（`archived: false` 明确排除归档）与归档会话三路请求，再用 `mergeSessions` 按 id 去重（归档重复项只补缺），避免旧版服务端在省略 archived 时把归档项混进活动列表造成重复计 KPI 与重复渲染。
- `apps/app/src/insights/format.ts` — 数值、词元、时间格式化。
- `apps/app/src/ui-kit/` — 可复用内置图表/UI 组件库，统一从 `index.ts` 导出：`Stat`、`BarChart`、`DonutChart`、`MiniDonut`、`Heatmap`、`RankingList`/`RankingRow`、`DataTable`、`EmptyState`、`ErrorState`（以及 `CHART_SERIES_COLORS`、`RANKING_TONES`、`RankingFlagTone`）。组件有 typed props、不引用洞察页业务类型，样式集中在 `ui-kit.css`，只用主题语义变量、支持深浅色；带 `aria-label`/`role`、键盘可达的行/表格/重试按钮与 `prefers-reduced-motion` 降级；响应式容器查询处理窄卡片。`ui-kit.lab.tsx` 是全部组件的预览页。洞察页是首个使用方：每日用量→`BarChart`（单系列取整纵轴、图例、悬停/触摸工具提示、逐系列单遍求最大值）、词元构成→`DonutChart`（弧段留缝、图例与扇区联动高亮）、热力格→`Heatmap`（`data-tip` 悬停提示、今日描边）、各类排行→`RankingList`（彩点 + 行底进度轨、`flagTone` 语义色）、异常会话→`DataTable`（点击/Enter/Space 直达会话）、会话迷你环→`MiniDonut`（64px、弧段留缝、最小可见切片、悬停明细提示、中心可放自定义内容或隐藏）、KPI→`Stat`（`stacked`/`inline`，新增可选 `icon`/`tone`）、空态→`EmptyState`、错误条→`ErrorState`。
- `apps/app/src/insights/insights.css` — 只保留页面布局与页面专属样式（页头、看板栅格、卡片外壳、编辑工具条与两行单卡工具栏、配置面板、会话卡片/芯片、骨架屏、移动端 44px 触控规则与 reduced-motion 降级）；组件级样式在 `ui-kit/ui-kit.css`。卡片用 base 表面 + inset 1px 发丝描边 + 极轻阴影替代大模糊投影，配置遮罩去掉 backdrop-filter；颜色只留给数据与失败/中断语义，其余用中性主题变量；异常会话表格在页面侧用 `.ins-issues-table` 覆盖为紧凑可点击行视觉。旧的固定版式 `charts.tsx` 与过时 `.ins-skill-block` 样式已删除。
- 颜色预算（对齐 DSH 的用色分布）：强蓝只归每日柱状图与热力格；排行行细条走语义色轮（info/success/warning/writer/plan，深浅色自适应），四张卡各错开起始色。词元有两套桶色，画的都是构成（桶色随构成变化），不是单指标环。用途九色在 `card-view.tsx` 的 `METER_COLORS`：每类一色、静态 600 档，去向卡与会话迷你环跨卡一致；会话迷你环可把主用途色以极低比例混成卡片左上角的环境光晕。计费五色 `TOKEN_COLORS`：缓存读取=蓝（与词元柱同源）、输入=琥珀、输出=绿、推理=紫、缓存写入=粉——只给无插件数据时的回落「词元构成」卡。

## 配置与布局

- 看板配置形状：`{ version: 1, layoutStyle: "balanced" | "compact" | "spacious", cards: BoardCard[] }`；每张卡 `{ id, order, size: { w, h }, style, params }`。`insights.board` 经 `BoardPersistence` 解码时严格校验：未知版本、未知卡片、重复 id/order、越界或非整数尺寸（`w` 1..12、`h` 1..4）、未知或该卡不支持的样式、非法参数、不兼容组合一律整体回退默认预设，不保留半份有效字段；读取时 controller 的 `boardConfig` 也走 `parseBoardConfig(...) ?? createDefaultBoard()`。
- 默认预设（`createDefaultBoard()`，顺序即 `CARD_IDS` / 默认 `order` 0..16）：
  - 6 张 KPI（`kpi-sessions`、`kpi-tokens`、`kpi-cost`、`kpi-interrupted`、`kpi-tools`、`kpi-active`）：尺寸 `2×1`，样式 `stat`，无参数。
  - `daily-usage`：`6×1`，`bars`，`{ metric: "both", granularity: "day" }`。
  - `activity-heatmap`：`3×1`，`heatmap`，`{ metric: "steps", weeks: 16 }`。
  - `token-composition`：`3×1`，`auto`，`{ source: "auto", topN: 10 }`。
  - 四张排行 `tool-ranking` / `project-ranking` / `model-ranking` / `skill-ranking`：各 `3×1`，`rows`，`topN: 10`，`sort: "desc"`；默认 `metric` 依次为 `calls` / `tokens` / `steps` / `loads`，`model-ranking` 默认 `groupBy: "model"`。
  - `issue-sessions`：`6×1`，`list`，`{ outcomes: ["failed", "interrupted"], topN: 10, order: "recent" }`。
  - `slow-tools`：`3×1`，`rows`，`{ metric: "durationP50", topN: 10, sort: "desc" }`。
  - `unused-skills`：`3×1`，`chips`，`{ topN: null }`（全部）。
  - `session-list`：`12×1`，`cards`，`{ sort: "recent", topN: null, groupBy: "none", display: 8 项全 true }`。
  - 顶层 `layoutStyle: "balanced"`。桌面 1440 下排成 5 行：KPI 一行六格、主卡四列（每日 6 + 热力 3 + 词元 3）、第二排四张排行各 3、异常 6 + 慢工具 3 + 未触发技能 3、会话整行 12。
- 复现默认预设与恢复默认流程：
  1. 首次进入 `/insights`（或清掉 `localStorage["insights.board"]` 后刷新）即用上述默认预设；非法存储值也会整体落回默认预设。
  2. 点页头「编辑看板」进入编辑模式，此时布局段选为「均衡」，「添加卡片」下拉无可选项（17 张卡都已存在）。
  3. 任意增删卡片、拖拽或按钮排序、改宽高、切布局风格、改单卡样式/参数后，编辑都即时写入 `insights.board`。
  4. 点编辑条右侧「恢复默认」：`controller.board.reset()` 用 `createDefaultBoard()` 整体替换并持久化；17 张卡立刻回到上述顺序、尺寸、样式与默认参数，布局风格回到 balanced，刷新后保持。
  5. 自动化证据：`board.test.ts` 断言默认预设完整、与现有口径一致、每次返回独立对象、非法配置与持久化解码整体回退默认；`layout.test.ts` 断言默认预设 1440/768/360 的坐标与无重叠；浏览器人工核对默认渲染与「恢复默认」按钮回到 17 张卡、2/12..12/12 ×1 与 balanced。
- 编辑模式（仅页面本地信号，不持久化）：页头编辑开关 `insights.edit.open`/`done`（带图标与 `aria-pressed`，编辑态反白）；编辑条有布局风格段选（`balanced`/`compact`/`spacious`）、缺失卡片添加下拉、恢复默认按钮。每张卡顶部工具带含：拖拽手柄（`draggable`，HTML5 拖放，按目标左右半区落前/后并显示描边/落点指示）、前移/后移按钮（禁用边界项，键盘 Enter/Space 与触屏可用）、宽度 `1..12`/高度 `1..4` 下拉、配置按钮与移除按钮；桌面端工具带固定两行（上行拖拽/前后移/配置/移除，下行等宽宽高下拉），窄至 2 栏 KPI 也不折成不规则三行，移动端改为可换行布局并保持 44px 目标。所有操作经 `controller.board.*` 纯函数校验后写回持久化；布局函数即时重新补位。
- 焦点管理：卡片用 `<Key>` 按 id 保持 DOM；排序或调尺寸后恢复同一卡片对应控件焦点；移除卡片后焦点落到相邻卡片的配置按钮（无相邻卡落到页头编辑开关）；配置面板打开时把焦点移到关闭按钮，Tab/Shift+Tab 在面板内循环，Esc/遮罩/关闭按钮关闭后焦点回到原配置按钮；退出编辑模式会关闭配置面板。
- 配置面板不兼容与提示：每日 `rows` 与 `metric: "both"` 互斥（选择框禁用并提示 `insights.config.incompatible.dailyRows`）；会话展示项 8 项至少保留一项（最后一项禁用并提示 `insights.config.incompatible.sessionDisplay`）；异常会话 outcomes 至少选一种（最后一项禁用并提示 `insights.config.incompatible.issueOutcomes`）；词元 `donut` 用全部用途且提示 Top N 仅用于 rows 样式。不兼容组合在解析与编辑纯函数层同样被拒绝。
- 响应式布局：JS 视口宽度驱动 `layoutBoard`；≥1100 为 12 栏、720–1099 为 6 栏、<720 为 1 栏，卡片宽度在窄栏数下自动夹到栏数内；手机全部单列按 order 重排。`insights.css` 在 ≤720px 下统一把头部控件、编辑条按钮、卡片工具、搜索框、配置面板控件与会话卡触控目标提到至少 44px，配置面板改为底部面板并处理安全区；360px 宽度下无横向滚动、文字不溢出。
- 单卡渲染按 `card.style` 选择组件：KPI→`Stat`（stat 左对齐大数 / inline 横向单行；带图标，失败/中断语义用 `tone` 着色图标瓦片）；每日用量→`BarChart`/`RankingList`/`DataTable`（rows 仅单一指标；支持 day/week 聚合；bars 带本地化图例与双指标 tooltip）；热力格→`Heatmap`/`BarChart`（weeks 8/12/16/26；heatmap 带步数与连续活跃胶囊、悬停日期/步数提示）；词元构成→当前自适应/`RankingList`/`DonutChart`（source auto/meter/billing，topN 对 rows 生效，donut 用全部用途且面板提示 Top N 仅用于 rows；rows/auto 顶部有全宽用途构成条）；排行→`RankingList`/`BarChart`/`DataTable`（metric/sort/topN；模型可按 model/provider 分组；行值/比例跟随所选 metric，失败/错误 flag 用语义色）；异常会话→紧凑列表/带表头表格（outcomes/order/topN）；慢工具→rows/table（metric/sort/topN）；未触发技能→chips/无表头列表/表格（topN 可全部）；会话区→卡片网格/单列列表（groupBy none/project/model/outcome、sort、topN、8 个展示项；首屏 12 张，每次「加载更多」+24 张）。所有空数据分支都落到 `EmptyState`。
- 空态、骨架、错误与动效：空看板显示居中虚线空态卡（`insights.edit.empty`）；核心数据失败显示 `ErrorState` + 重试按钮；骨架屏与真内容同布局类、卡即灰面、微光扫过并驻留至少 300ms；`prefers-reduced-motion: reduce` 下关闭微光/骨架进出场/配置面板动画/会话卡入场错峰以及卡片、按钮、会话卡过渡和悬停位移。

## 数据

全部来自所连服务器的官方公开接口，页面只读。

- KPI、热力格、工具明细、模型、每日步骤数、技能调用总数：`GET /api/experimental/session/stats`（`tools=detail`，按查看者时区分天）。工具明细行带 `durationP50`（中位执行耗时，体检的「慢工具」信号）。接口标 experimental，形状可能变，读取要留余。
- 会话卡片、每日用量、项目分布、会话 KPI：`GET /api/session`（`limit=200&order=desc` 翻页；活动一路显式带 `archived=false`，归档一路 `archived=true`），与统计同源、含归档。省略 `archived` 时当前服务端会同时返回归档项，必须显式排除并对两路结果按 id 去重（`mergeSessions`），否则归档会话会重复出现并虚增 KPI。注意**不能**用数据层的同步清单（`ctx.data.session.list()`）：它只同步界面在用的一小部分，会话数、每日柱状图都会偏小。
- 技能排行（按技能名）：`client.rpc(SkillTrail).summary(from !== undefined ? { from } : {})`（`plugins/skill-trail/rpc.ts` 的契约），载荷 unknown，`sanitizeTrailSummary` 收窄后使用：每个技能的 `total`（加载次数）、`errors`（失败数）——给了 `from` 是范围内口径（插件按日分桶求和，旧版终身账没有按天数据不计入），没给（全部时间）是终身口径（含旧版账）；`sessionIDs`（终身口径，点行筛会话卡）。载荷还带 `since`（统计起点，终身口径）与 `unused`/`availableCount`（可见技能里 agent 从未自行触发的清单——「描述没写好」信号）。范围进查询键：换范围走新键重读，重读期间保留上一份。
- 词元去向（按用途归因）：`client.rpc(TokenMeter).summary({})`（`plugins/token-meter/rpc.ts` 的契约），`sanitizeTokenMeter` 收窄。prompt 分项=真值总量×字符占比估算，思考=回放摊分+生成真值（合并展示），模型回复=真值。没有数据时该卡回落到计费桶的「词元构成」。会话卡迷你环画用途构成（`summary` 的 `sessions[]` 按 sessionID 取用，环覆盖整个会话），环心显示会话统计口径的词元总数（`tokens` 展示项开启时；关闭则不显示中心内容；无环数据时底栏回落显示词元数）；悬停展开各用途的百分比与词元数，无障碍名称仍是 top 3 桶摘要；插件没记过词元的会话不渲染环（缺数据≠零值）。`sessions[]` 是插件存储的口径、跨全部项目，不挑 location——官方托管服务按工作目录各建一套插件实例，调用落在哪个实例上都得报全部会话，读写纪律见 [token-meter](token-meter.md)。用途配色在 `card-view.tsx` 的 `METER_COLORS`（每类一色、静态 600 档、跨卡一致），计费桶色 `TOKEN_COLORS` 只给回落卡；卡里逐项的百分比以全部用途之和为分母（`card-view.tsx` 的 flag）。单会话的当前上下文构成（真值、另一维度）走官方 `experimental.session.contextUsage`，在会话页 Context 面板。
- 按天的 token 由会话最后一次活动日归集——统计接口没有按天词元，这是近似。
- 费用口径（[model-pricing](model-pricing.md)）：`controller.ts` 结合 `settings.modelPricing` 与服务器模型目录生成生效参考价（目录已有官方价的模型优先取目录单价，取代旧用户参考价并兜底 `opencode-go` 等服务端记零的套餐模型）。模型排行与「预估费用」KPI 总览基于 `GET /api/experimental/session/stats` 的分模型 `tokens` 精确折算（KPI 显示实际 + 参考合计，有参考价时副行写明拆分）；会话卡片、按费用排序与每日用量费用柱按会话 `tokens` 与当前 `model` 折算（中途换过模型为近似）。
- 插件清单（「无归因」提示用）：`client.plugin.list()`（官方公开接口 `GET /api/plugin`），`sanitizePluginIds` 收窄成 id 集合。所选服务器没有 `token-meter` 时，会话工具栏显「无归因」提示芯片（键 `insights.sessions.no-meter` 与 `.tip`，en/zh/zht 均已补齐）；清单取不到就不显示，宁缺毋错。
- 技能调用只有工具层面的总数与成败（统计接口的 `skill` 行）。
- 按技能名的细分来自 harness 自带的 skill-trail 插件：RPC `skill-trail` 的 `summary` 方法（契约 `plugins/skill-trail/rpc.ts`），给出每个技能的加载次数、失败数与出现过的会话（每个技能最近 300 个，见 [skill-trail](skill-trail.md)），随所选时间范围变（范围内口径按插件的按日分桶求和）。插件没装载、失败或畸形时回落到统计口径的技能卡；插件装载之后的加载才有记录，说明行只在「插件起点落在所选范围内」（或选了全部时间）时标注统计起点——范围完全被插件覆盖时不标。DSH 有而本页没有：耗时统计环、按命令拆分、按天费用的精确归因。

## 状态机

- 四组数据（核心统计 + 会话全量、skill-trail RPC、token-meter RPC、插件清单）每台连接一份 TanStack query，共用 `controller.ts` 的 `readPolicy`：**每次进入洞察页都重读**（`refetchOnMount: "always"`；核心三路并行发出），页面是「进来这一刻」的数据，新聊的会话和它的环回来就看得到，不用刷新整个页面；重读期间保留上一份，不闪加载态；窗口聚焦不重读（`staleTime` 无限）。核心查询另按服务器 key 缓存最近一份真实快照（`coreCache`，占位数据不写回），换范围或重读时 `view`/KPI 继续显示上一份，只有该服务器尚无快照的首取才进骨架；`stats.refreshing` 为真时页头底边显示一条中性细进度线（`ins-refreshing-line`，reduced-motion 下静止），不阻塞范围段选与编辑。应用内离开再回来同样触发重读（路由重挂）。
- 首取 pending（进页面第一取、换服务器）显示**骨架屏**（`skeleton.tsx` 的 `InsightsSkeleton`，route 通过 `createInsightsSkeleton(loading)` 只读 `skeleton()`/`leaving()`）：按默认预设与当前视口宽度走同一个 `layoutBoard` 和 `ins-board` 栅格（`uikit-stat`/`ins-card`/`ins-session`），**卡即灰面**——每张卡整体一块圆角灰面、行级细条已废弃，`min-height` 对齐真卡典型高度（实测回填在 `insights.css`）以保证换真数据那一刻零位移，会话区骨架槽与真列表首屏一致为 12 张；一道中性微光从左向右扫过，每卡错峰（1.5s ease-in-out，宿主上内联负 `animation-delay` 错相），配色纪律不破（颜色只留给数据）。骨架出现后淡入 140ms 并至少驻留 300ms（数据一到就换会像闪烁）：数据早到等驻留结束，驻留过了进 180ms 渐出，渐出结束整树一次性替换为真内容——驻留、渐出、换服务器重开一轮走 `machine.ts` 的驻留状态机（纯 transition，驱动与定时器收在 `skeleton.tsx` 的 `createSkeletonHold`）。`prefers-reduced-motion` 时微光与进出场动画都停住（进出场瞬间替换、驻留时长不变）。换范围走 `placeholderData` 保留上一份，不进骨架；核心数据失败同样走驻留与渐出，落回错误条 + 重试。
- 核心数据失败显错误条 + 重试按钮；两组 RPC 与插件清单失败静默为 undefined，各自回落（技能卡回统计口径、词元卡回计费桶、不显「无归因」提示）。
- 技能行点选筛会话：`ui.skill`（controller 的 store 字段）记选中的 skillID，会话卡片按 RPC 的 `sessionIDs` 过滤；再点同行或点工具栏的筛选芯片清除（✕ 按钮内联 SVG，带 `aria-label`）。会话工具栏自身排序在 `ui.sort`，会话区配置改排序时会同步初始值；搜索框在 `ui.search`（原始输入即时回显，过滤走 `createDeferred` 延迟值；有内容时输入框内出现清除按钮）。首屏显示 `SESSION_PAGE_SIZE=12` 张，底部「加载更多」按 `SESSION_PAGE_STEP=24` 追加，进度用 `已载 / 总数` 表示；搜索、排序、技能筛选、分组或 topN 改变时回到首屏。
- 会话卡片点击：`tabs.addSessionTab` + `rememberSessionRoute` + `select`，和自动化任务打开会话同一套；异常会话表格行可点击/Enter/Space 直达会话。

## 规则

- 侧栏条目有两处：竖排侧栏头部（`insightsButton`，所有侧栏变体的公共入口）和旧版会话列表侧栏（`NavigationList` 的行）；`SidebarCustomized`、`RecentSessions`、inbox 等变体只有竖排头部这一处。
- 布局路由类型在 `apps/app/src/shell/state/layout.tsx` 的 `LayoutRoute` 联合里，titlebar 的 draft 分支把 `insights` 与 home/automations 等同列。
- 时间范围偏好存在 `persisted("insights.prefs")`，整个应用记一份；看板配置存在 `persisted("insights.board")`（本机应用级），校验失败回退默认预设；编辑模式与配置面板开关是页面本地信号，不持久化。
- 文案键前缀 `insights.*`；en/zh/zht 的全部洞察页键均已补齐（含编辑、配置面板、样式标签与不兼容提示），术语对齐应用既有词典与 GLOSSARY：词元、缓存、子代理、已归档、技能、服务器、提供商、项目；zht 用工作階段、封存、快取、伺服器、提供者、專案。数量短语通过 `language.plural()` 走 `.one`/`.other`，不在组件里硬编码可见文案。
- 旧的固定版式实现（已删除的旧图表模块）、旧卡片过时文案键（`insights.kpi.cache*`）与死样式已清理；模块分层为「`cards.ts`/`board.ts`/`layout.ts`/`selectors.ts` 纯模型与计算 → `controller.ts` 读数与持久化 → `card-view.tsx`/`skeleton.tsx` 呈现 → `route.tsx` 页面外壳与编辑交互 → `config-panel.tsx` 单卡配置」。新增卡片先登记 `cards.ts`（含 `titleKey`），在 `card-view.tsx` 的 `renderCard` 与 `config-panel.tsx` 补上渲染/配置分支，同时补 `board.test.ts` 默认预设/参数解析与 i18n 三语键。

## 测试

- `apps/app/src/insights/data.test.ts` — 范围边界、词元合计与缓存命中、范围内筛选、每日归集、项目/工具/模型排行、skill-trail RPC 载荷收窄、插件清单收窄；`mergeSessions` 按 id 去重保留活动项；`fetchCore` 同时发出统计与活动/归档两路列表（活动路 `archived: false`）并去重、归档 id 集合正确。
- `apps/app/src/insights/board.test.ts` — 默认预设完整（版本、顺序、区域、尺寸、默认样式与参数、每卡至少两种样式/口径）、配置编解码/JSON 往返、非法配置逐项整体回退默认预设（含持久化解码与不保留半份字段）、独立对象、旧版/新版单卡参数解析、`incompatibilityOf` 报告与解析/编辑操作拒绝不兼容组合。
- `apps/app/src/insights/selectors.test.ts` — 各统计选择器默认参数结果与现状一致；`metric`/`topN`/`order`/`outcomes`/`source`/`sort`/`granularity`/`groupBy` 等参数切换；日/周粒度聚合、排行升降序、模型按 provider 分组聚合、会话按 none/project/model/outcome 分组、Token 全量用途与 topN 截断；搜索/技能筛选结果。
- `apps/app/src/insights/layout.test.ts` — 自动布局纯函数：默认预设桌面/平板/手机的栏数与坐标、三种布局风格档位、删除/改宽/改高/排序后的密集补位、无重叠与栏宽夹取、空看板与 `packBoardCards` 单栏安全。
- `apps/app/src/insights/machine.test.ts` — 驻留状态机的纯 transition：数据早到等驻留、驻留先过直接渐出、缓存命中不进骨架、换服务器在渐出中途重开一轮、同一轮重复 loading 不重置、不适用的事件原样返回、渐出视图。
- `apps/app/src/shell/state/layout.test.ts` 的「%s has its own layout route」表覆盖 `/insights`。
- 界面行为没有单测，在真实页面逐项人工验收：路由与两处侧栏入口；骨架驻留与 reduced-motion；核心数据失败与重试；会话卡与异常会话跳转；会话搜索/清除/排序/技能筛选、首屏 12 张与每次 +24 的加载更多；桌面 1440 与 360px 下的编辑增删、拖拽与键盘排序、调宽高（两行工具带）、布局风格、单卡配置、恢复默认、焦点保持与配置面板焦点陷阱；单卡切换样式（bars/rows/table/donut/heatmap 等）与有助于理解的悬停提示；深浅主题与无横向滚动。
- 完成改动后在 `apps/app` 与仓库根目录运行 `bun run typecheck`、`bun run test`、`bun run lint`，均需通过。
