# 洞察页（上下文洞察）

全局统计与体检页：KPI 行（会话、词元用量、费用、中断会话、工具调用、活跃天数）、每日用量双柱、活跃度热力格、词元构成环图、工具/项目/模型/技能排行、异常会话（点击直达）、工具耗时（中位）、从未触发的技能、会话卡片（搜索、排序、点开跳转）。定位不只是用量：要从统计里发现 Agent 可能的问题（工具失败率、慢工具、中断、技能从未触发——「体检信号」）。统计的是所在服务器上的全部会话（跨项目、含归档），不是单个会话。版式参照 DSH 的 dsh-context 上下文洞察页（DSH 的构图语言：KPI 是居中的 Stat 卡、图表撑满卡身、排行行是彩点+同色细条、会话卡带迷你构成环）；没有可搬运的官方实现。

## 入口

- 竖排侧栏的「上下文洞察」行，Automations 之下、新建会话之上：`apps/app/src/shell/titlebar/titlebar.tsx` 的 `insightsButton`（新导航原型分支和 fallback 分支都插了）；导航走 `openInsights`（`navigate("/insights")`）。
- 旧版会话列表侧栏（`NavigationSessions`）里也有一行，在新建会话行上面：`apps/app/src/shell/navigation/list.tsx` 的 `navigation-insights` 行，经 `sidebar.tsx` 传入。
- 路由 `/insights`：`apps/app/src/shell/routes/routes.tsx`（懒加载与 `preloadRoute` 分支）。

## 代码地图

- `apps/app/src/insights/route.tsx` — 页面组件：头部（范围段选、多服务器下拉）、KPI、各卡片、会话卡片；骨架驻留的薄驱动 `createSkeletonHold`（pending → 状态机事件、持有定时器、随宿主清理）
- `apps/app/src/insights/machine.ts` — 加载骨架的驻留状态机：hidden/shown/leaving 三相位，淡入 140ms、最短驻留 300ms、渐出 180ms，纯 transition + 定时器事件；测试在 `machine.test.ts`
- `apps/app/src/insights/controller.ts` — 服务器与范围选择、核心数据读取（TanStack query）、全部派生数据
- `apps/app/src/insights/data.ts` — 取数与纯聚合：统计聚合、会话全量分页（含归档）、范围边界、词元合计、每日归集、项目/工具/模型排行、计费桶，以及接入「模型价格」（[model-pricing](model-pricing.md)）的会话与统计参考费用计算（`sessionResolvedCost`、`statsCostSummary`）
- `apps/app/src/insights/charts.tsx` — 环图（图例带占比）、每日双柱（网格线）、热力格（月份/星期标尺 + 少多图例；locale 感知，不硬编码）（纯 SVG/CSS，无图表库）
- 颜色预算（对齐 DSH 的用色分布）：强蓝只归每日柱状图与热力格；排行行彩点细条走语义色轮（info/success/warning/writer/plan，深浅色自适应），四张卡各错开起始色。词元有两套桶色，画的都是构成（桶色随构成变化），不是单指标环（单指标画出来每张卡同色，一屏蓝圈）。用途九色在 `route.tsx` 的 `METER_COLORS`：每类一色、静态 600 档，去向卡与会话迷你环跨卡一致。计费五色 `TOKEN_COLORS`：缓存读取=蓝（与词元柱同源）、输入=琥珀、输出=绿、推理=紫、缓存写入=粉——只给无插件数据时的回落「词元构成」卡。
- `apps/app/src/insights/format.ts` — 数值、词元、时间格式
- `apps/app/src/insights/insights.css` — 样式。配色纪律见文件头注（对齐 DSH stat dialog）：彩色只留给热力格、每日双柱与环图（单一 accent 阶梯），红黄只标失败/中断，其余灰阶层；卡片是 `bg-layer-01` 层底无描边，交互态用 `overlay-hover`，数字 `tabular-nums`；只用主题语义变量（`--v2-*`），深浅色自动跟随。卡头的标题不折行，说明文字靠 `min-width: 0` 才缩得动、省略号才生效（flex 子项默认最小宽度是内容宽度，不归零会把标题挤成两行）

## 数据

全部来自所连服务器的官方公开接口，页面只读。

- KPI、热力格、工具明细、模型、每日步骤数、技能调用总数：`GET /api/experimental/session/stats`（`tools=detail`，按查看者时区分天）。工具明细行带 `durationP50`（中位执行耗时，体检的「慢工具」信号）。接口标 experimental，形状可能变，读取要留余。
- 会话卡片、每日用量、项目分布、会话 KPI：`GET /api/session`（`limit=200&order=desc` 翻页 + `archived=true` 一路），与统计同源、含归档。注意**不能**用数据层的同步清单（`ctx.data.session.list()`）：它只同步界面在用的一小部分，会话数、每日柱状图都会偏小。
- 技能排行（按技能名）：`client.rpc(SkillTrail).summary(from !== undefined ? { from } : {})`（`plugins/skill-trail/rpc.ts` 的契约），载荷 unknown，`sanitizeTrailSummary` 收窄后使用：每个技能的 `total`（加载次数）、`errors`（失败数）——给了 `from` 是范围内口径（插件按日分桶求和，旧版终身账没有按天数据不计入），没给（全部时间）是终身口径（含旧版账）；`sessionIDs`（终身口径，点行筛会话卡）。载荷还带 `since`（统计起点，终身口径）与 `unused`/`availableCount`（可见技能里 agent 从未自行触发的清单——「描述没写好」信号）。范围进查询键：换范围走新键重读，重读期间保留上一份。
- 词元去向（按用途归因）：`client.rpc(TokenMeter).summary({})`（`plugins/token-meter/rpc.ts` 的契约），`sanitizeTokenMeter` 收窄。prompt 分项=真值总量×字符占比估算，思考=回放摊分+生成真值（合并展示），模型回复=真值。没有数据时该卡回落到计费桶的「词元构成」。会话卡迷你环只画用途构成（`summary` 的 `sessions[]` 按 sessionID 取用，环覆盖整个会话），环的悬停提示是 top 3 桶的用途摘要；插件没记过词元的会话不渲染环（缺数据≠零值）。`sessions[]` 是插件存储的口径、跨全部项目，不挑 location——官方托管服务按工作目录各建一套插件实例，调用落在哪个实例上都得报全部会话，读写纪律见 [token-meter](token-meter.md)。用途配色在 `route.tsx` 的 `METER_COLORS`（每类一色、静态 600 档、跨卡一致），计费桶色 `TOKEN_COLORS` 只给回落卡；卡里逐项的百分比以全部用途之和为分母（`route.tsx` 的 flag）。单会话的当前上下文构成（真值、另一维度）走官方 `experimental.session.contextUsage`，在会话页 Context 面板。
- 按天的 token 由会话最后一次活动日归集——统计接口没有按天词元，这是近似。
- 费用口径（[model-pricing](model-pricing.md)）：`controller.ts` 结合 `settings.modelPricing` 与服务器模型目录生成生效参考价（目录已有官方价的模型优先取目录单价，取代旧用户参考价并兜底 `opencode-go` 等服务端记零的套餐模型）。模型排行与「预估费用」KPI 总览基于 `GET /api/experimental/session/stats` 的分模型 `tokens` 精确折算（KPI 显示实际 + 参考合计，有参考价时副行写明拆分）；会话卡片、按费用排序与每日用量费用柱按会话 `tokens` 与当前 `model` 折算（中途换过模型为近似）。
- 插件清单（「无归因」提示用）：`client.plugin.list()`（官方公开接口 `GET /api/plugin`），`sanitizePluginIds` 收窄成 id 集合。所选服务器没有 `token-meter` 时，会话工具栏显「无归因」提示芯片（键 `insights.sessions.no-meter`，现只有英文源文案）；清单取不到就不显示，宁缺毋错。
- 技能调用只有工具层面的总数与成败（统计接口的 `skill` 行）。
- 按技能名的细分来自 harness 自带的 skill-trail 插件：RPC `skill-trail` 的 `summary` 方法（契约 `plugins/skill-trail/rpc.ts`），给出每个技能的加载次数、失败数与出现过的会话（每个技能最近 300 个，见 [skill-trail](skill-trail.md)），随所选时间范围变（范围内口径按插件的按日分桶求和）。插件没装载、失败或畸形时回落到统计口径的技能卡；插件装载之后的加载才有记录，说明行只在「插件起点落在所选范围内」（或选了全部时间）时标注统计起点——范围完全被插件覆盖时不标。DSH 有而本页没有：耗时统计环、按命令拆分、按天费用的精确归因。

## 状态机

- 四组数据（核心统计 + 会话全量、skill-trail RPC、token-meter RPC、插件清单）每台连接一份 TanStack query，共用 `controller.ts` 的 `readPolicy`：**每次进入洞察页都重读**（`refetchOnMount: "always"`，整页约 170ms），页面是「进来这一刻」的数据，新聊的会话和它的环回来就看得到，不用刷新整个页面；重读期间保留上一份，不闪加载态；窗口聚焦不重读（`staleTime` 无限）；`placeholderData` 让换范围时保留上一份。应用内离开再回来同样触发重读（路由重挂）。
- 首取 pending（进页面第一取、换服务器）显示**骨架屏**（`route.tsx` 的 `InsightsSkeleton`）：与真实版式同一套布局类（`ins-kpi`/`ins-card`/`ins-session`），**卡即灰面**——每张卡整体一块圆角灰面、行级细条已废弃，`min-height` 对齐真卡典型高度（实测回填在 `insights.css`）以保证换真数据那一刻零位移；一道中性微光从左向右扫过，每卡错峰（1.4s ease-in-out，宿主上内联负 `animation-delay` 错相），配色纪律不破（颜色只留给数据）。骨架出现后淡入 140ms 并至少驻留 300ms（页面一次加载 ~170ms，数据一到就换会像闪烁）：数据早到等驻留结束，驻留过了进 180ms 渐出，渐出结束整树一次性替换为真内容——驻留、渐出、换服务器重开一轮走 `machine.ts` 的驻留状态机（纯 transition，驱动与定时器在 `route.tsx` 的 `createSkeletonHold`）。`prefers-reduced-motion` 时微光与进出场动画都停住（进出场瞬间替换、驻留时长不变）。换范围走 `placeholderData` 保留上一份，不进骨架；核心数据失败同样走驻留与渐出，落回错误条 + 重试。
- 核心数据失败显错误条 + 重试按钮；两组 RPC 与插件清单失败静默为 undefined，各自回落（技能卡回统计口径、词元卡回计费桶、不显「无归因」提示）。
- 技能行点选筛会话：`ui.skill`（controller 的 store 字段）记选中的 skillID，会话卡片按 RPC 的 `sessionIDs` 过滤；再点同行或点工具栏的 ✕ 芯片清除。
- 会话卡片点击：`tabs.addSessionTab` + `rememberSessionRoute` + `select`，和自动化任务打开会话同一套。

## 规则

- 侧栏条目有两处：竖排侧栏头部（`insightsButton`，所有侧栏变体的公共入口）和旧版会话列表侧栏（`NavigationList` 的行）；`SidebarCustomized`、`RecentSessions`、inbox 等变体只有竖排头部这一处。
- 布局路由类型在 `apps/app/src/shell/state/layout.tsx` 的 `LayoutRoute` 联合里，titlebar 的 draft 分支把 `insights` 与 home/automations 等同列。
- 时间范围偏好存在 `persisted("insights.prefs")`，整个应用记一份。
- 文案键前缀 `insights.*`；zh/zht 已补（术语对齐应用既有词典：词元、缓存、子代理、已归档、技能；zht 用工作階段/封存/快取/伺服器），数量短语走 `.other`。apps/app 的本地化规则见 `apps/app/AGENTS.md` 的「Localization」。

## 测试

- `apps/app/src/insights/data.test.ts` — 范围边界、词元合计与缓存命中、范围内筛选、每日归集、项目/工具/模型排行、skill-trail RPC 载荷收窄、插件清单收窄。
- `apps/app/src/insights/machine.test.ts` — 驻留状态机的纯 transition：数据早到等驻留、驻留先过直接渐出、缓存命中不进骨架、换服务器在渐出中途重开一轮、不适用的事件原样返回。
- `apps/app/src/shell/state/layout.test.ts` 的「%s has its own layout route」表覆盖 `/insights`。
- 界面行为没有单测，在真实页面逐项人工验收。
