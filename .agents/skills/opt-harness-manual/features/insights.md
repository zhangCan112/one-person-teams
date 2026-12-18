# 洞察页（上下文洞察）

全局统计与按需 AI 解读页。页头用「体检 / 用量」两段切换：**体检**是默认视图，突出事实概览、按需 AI 解读与健康信号；**用量**保留原来的可配置看板（17 张卡、编辑模式、单卡配置、布局风格、恢复默认）。统计范围是所在服务器上的全部会话（跨项目、含归档），不是单个会话。版式参照 DSH 的 dsh-context 上下文洞察页；没有可搬运的官方实现。

体检视图结构（自上而下）：事实条（范围、更新时间、会话/词元/工具失败率/参考等效成本）+「AI 体检」按钮与模型/思考强度选择器 → AI 解读区（仅在点击后出现）→ 5 格 KPI 条 → 词元去向 + 每日用量 → 工具健康 + 异常会话 → 从未触发的技能 → 紧凑会话列表。AI 只在点击按钮时调用，不自动分析；模型只解读汇总数据，不参与统计计算。

## 入口

- 竖排侧栏的「上下文洞察」行，Automations 之下、新建会话之上：`apps/app/src/shell/titlebar/titlebar.tsx` 的 `insightsButton`（新导航原型分支和 fallback 分支都插了）；导航走 `openInsights`（`navigate("/insights")`）。
- 旧版会话列表侧栏（`NavigationSessions`）里也有一行，在新建会话行上面：`apps/app/src/shell/navigation/list.tsx` 的 `navigation-insights` 行，经 `sidebar.tsx` 传入。
- 路由 `/insights`：`apps/app/src/shell/routes/routes.tsx`（懒加载与 `preloadRoute` 分支）。

## 代码地图

- `apps/app/src/insights/checkup-view.tsx` — 体检视图：事实条与 AI 模型浮层、AI 解读区（analyzing 骨架 / ready 结论与卡片 / error 重试，stale 提示条）、KPI 条、词元去向（Top 4 + 其他分组，可展开全部用途，含构成条）、每日用量（默认词元单指标带刻度，可切费用）、工具健康（失败率最高前 5 + 中位耗时最长前 4 + 其余工具说明）、异常会话、从未触发的技能（整行标签，可展开）、紧凑会话列表（搜索、最近/词元/费用排序、仅异常会话筛选、首屏 8 条每次 +24、点击打开会话；列表项显示用途迷你条、词元数、结局或非零参考费用）。卡片操作滚到并高亮对应区块（`chk-flash`）。
- `apps/app/src/insights/checkup.css` — 体检视图样式：全部 `chk-` 前缀类，只用主题语义变量；含骨架占位尺寸、聚焦样式、1180/900/640px 响应式与 reduced-motion 降级。
- `apps/app/src/insights/analysis.ts` — AI 解读的纯逻辑：`ANALYSIS_INSTRUCTIONS` 提示词、`analysisPrompt(snapshot, retry)`、`buildAnalysisSnapshot`（由看板聚合数据与代码生成的 `evidence` 清单构造快照；cost 区分参考/实际、工具标 `smallSample`、词元去向标注 `coverageStart`、附 `caveats`）、`fingerprintSnapshot`、`parseAnalysisResult`（宽容截取 JSON、严格校验 severity/target/evidence id、≤4 张卡按严重度排序、证据全无效的卡丢弃、正文数字必须出现在快照里、空 cards 合法）。
- `apps/app/src/insights/analysis-machine.ts` — AI 解读状态机：`idle | analyzing | ready | error`，带 attempt id、snapshotKey、model、rangeLabel；过期 attempt 的 succeed/fail 被忽略，`cancel` 只离开 analyzing，`isAnalysisStale` 判断 ready 结果是否落后于当前快照。单测在 `analysis-machine.test.ts`。
- `apps/app/src/insights/palette.ts` — 计费桶与用途固定色、`meterLabel`；`card-view.tsx` 与 `checkup-view.tsx` 共用。
- `apps/app/src/insights/controller.ts` — 服务器与范围选择、四组 TanStack query、按需默认模型查询；在原来可配置看板的派生数据之外新增体检视图固定取数（`checkupDays`、`checkupComposition`、`checkupIssues`、`checkupUnusedSkills`、`checkupSessions`、`checkupProjects`、`checkupModels`、`allTools`）；模型选项来自所选服务器模型目录（`enabled` 模型、`variants` 档位、默认模型标注）；`insights.prefs` 存时间范围，`insights.board` 存看板配置，`insights.ai` 按服务器存模型/思考强度选择；`analysis` 对外暴露状态、快照 key、模型选择与 `start/cancel/collapse`。调用官方公开接口 `api.experimental.generate.text({ prompt, model: { providerID, id, variant? } })`：不创建 Agent、不写会话记录；解析失败重试一次（最多两次调用），60 秒超时中止，取消/换服务器/换快照/卸载时中止并忽略过期结果；结果只保存在页面内存，不持久化。
- `apps/app/src/insights/route.tsx` — 页面外壳：页头（标题、副标题、多服务器下拉、范围段选、体检/用量段选；仅用量视图显示「编辑看板」）、错误条、体检视图挂载 `CheckupView`、用量视图保留看板栅格与编辑交互、单卡配置面板挂载；切到体检会关闭编辑与配置面板。
- `apps/app/src/insights/skeleton.tsx` — 骨架模块：`InsightsSkeleton` 按 `view` 渲染体检骨架（事实条 + KPI 条 + 卡片灰面）或原用量看板骨架；驻留状态机与定时器仍由 `createSkeletonHold` 驱动。
- `apps/app/src/insights/cards.ts`、`board.ts`、`layout.ts`、`card-view.tsx`、`config-panel.tsx`、`selectors.ts`、`data.ts`、`format.ts`、`icons.tsx`、`insights.css` — 用量视图的看板注册表、配置模型/持久化、自动布局、卡片渲染、配置面板、选择器、取数与聚合、格式、图标、样式（见「配置与布局」）。
- `apps/app/src/ui-kit/` — 可复用图表/UI 组件库（`Stat`、`BarChart`、`DonutChart`、`MiniDonut`、`Heatmap`、`RankingList`、`DataTable`、`EmptyState`、`ErrorState` 等）；体检视图复用 `BarChart`、`EmptyState` 与主题变量。

## 配置与布局（用量视图，保持不变）

- 看板配置形状：`{ version: 1, layoutStyle: "balanced" | "compact" | "spacious", cards: BoardCard[] }`；每张卡 `{ id, order, size: { w, h }, style, params }`。`insights.board` 经 `BoardPersistence` 解码时严格校验，非法整体回退默认预设。
- 默认预设覆盖 17 张卡（6 张 KPI + 每日用量、活跃度、词元构成 + 工具/项目/模型/技能排行 + 异常会话、慢工具、未触发技能 + 会话区）；桌面 12 栏、平板 6 栏、手机 1 栏，批量布局由 `layout.ts` 纯函数首次适配密集补位。
- 编辑模式（仅页面本地信号，不持久化；只在用量视图显示）：增删卡片、拖拽/键盘排序、调宽高、切布局风格、恢复默认；所有修改即时持久化，非法组合在解析与编辑纯函数层拒绝；焦点管理与配置面板焦点陷阱沿用原实现。
- 响应式与触控：JS 视口宽度驱动 `layoutBoard`；`insights.css` 在 ≤720px 下保证触控目标 ≥44px、配置面板改底部抽屉、360px 无横向滚动；`prefers-reduced-motion` 下关闭微光/骨架/错峰入场/面板动画与卡片过渡。
- 单卡渲染按 `card.style` 选择组件（KPI→`Stat`，每日→`BarChart`/`RankingList`/`DataTable`，热力→`Heatmap`/`BarChart`，词元→`RankingList`/`DonutChart`，排行→`RankingList`/`BarChart`/`DataTable`，异常→`DataTable`，慢工具/未触发技能→列表/表格，会话区→卡片网格/列表）；空数据落到 `EmptyState`。

## 数据

全部来自所连服务器的官方公开接口与自带插件，页面只读（AI 解读仅在点击时发出模型请求，不写入会话记录或看板数据）。

- KPI、热力格、工具明细、模型、每日步骤数、技能调用总数：`GET /api/experimental/session/stats`（`tools=detail`，按查看者时区分天）。工具明细带 `durationP50`。
- 会话卡片/收紧列表、每日用量、项目分布、会话 KPI：`GET /api/session`（分页拉取，活动路显式 `archived=false`、归档路 `archived=true`，按 id 去重）。
- 技能排行与未触发技能：`client.rpc(SkillTrail).summary(from?)`（`plugins/skill-trail/rpc.ts`；范围内口径按日分桶求和；`unused`/`availableCount` 为终身口径）。按技能名点选筛会话沿用原逻辑。
- 词元去向：`client.rpc(TokenMeter).summary({})`（`plugins/token-meter/rpc.ts`），没有数据时回落到计费桶「词元构成」；单会话用途构成用于会话列表迷你条。单会话当前上下文构成走官方 `experimental.session.contextUsage`，在会话页 Context 面板。
- 按天词元由会话最后一次活动日归集（近似）；费用按 `model-pricing` 的参考价与实际费用口径折算，体检视图将「参考等效成本」与「实际扣费」分开展示。
- AI 解读快照：控制器从上述已有聚合构造（不含会话正文、会话标题、文件路径或工具输出）；`evidence` 清单（如 `overview.toolFailureRate`、`outcomes`、`tool:<name>:failures`、`tool:<name>:p50`、`purpose:<key>`、`skills.unused`）由代码按当前语言渲染成文案，模型只能引用清单里的 id。模型目录来自所选服务器 `data.location.model.list()`（`enabled` 模型与 `variants`），默认模型通过 `api.model.default()` 查询；调用 `api.experimental.generate.text({ prompt, model })`（experimental）。提示词与校验规则都收在 `analysis.ts`。

## 状态机

- AI 解读：`analysis-machine.ts` 的 `idle | analyzing | ready | error`；`start` 记录 attempt、snapshotKey、model、rangeLabel；仅当前 attempt 的 `succeed`/`fail` 生效；`cancel` 仅离开 analyzing；`reset` 兜底回 idle。控制器在取消/收起/换服务器/换快照/卸载时中止请求并推进 attempt；超时 60 秒按失败处理；解析校验失败重试一次。结果不持久化；ready 结果的 snapshotKey 与当前 `fingerprintSnapshot` 不一致时展示过期提示条与「按当前数据重新分析」；当前模型选择与结果所用模型不同时提示「当前选择已更改 · 重新分析后生效」；已有结果时切换范围不会自动重跑。
- 模型选择持久化在 `insights.ai`（`servers[serverKey] = { providerID, id, variant? }`）；保存的模型/档位若已不在目录中回落到该服务器默认模型/默认档位；换模型时若当前档位不被新模型支持则回到默认；无档位模型在浮层显示不支持思考强度档位。
- 洞察数据：四组数据（核心统计 + 会话全量、skill-trail RPC、token-meter RPC、插件清单）每台连接一份 TanStack query，**每次进入洞察页都重读**（`refetchOnMount: "always"`），重读保留上一份、不闪加载态；首取 pending 显示骨架（`machine.ts` 驻留状态机：淡入 140ms、最短 300ms、渐出 180ms）；核心失败显示错误条 + 重试。
- 技能行点选筛会话、搜索框、排序、异常会话筛选与分页：共享控制器 `ui` 状态；体检视图搜索仍走延迟值；首屏 8 条、每次 +24，搜索/排序/筛选/技能变化回到首屏。
- 会话卡片/行点击：`tabs.addSessionTab` + `rememberSessionRoute` + `select`。

## 规则

- 侧栏条目有两处：竖排侧栏头部（`insightsButton`）和旧版会话列表侧栏（`NavigationList` 的行）。
- 体检视图与用量视图共用页头范围段选；体检视图不显示「编辑看板」，切到体检会关闭编辑态与配置面板。
- 文案键前缀 `insights.*`；体检视图与 AI 提示词相关新增键（`insights.view.*`、`insights.checkup.*`）已在 en/zh/zht 补齐，术语对齐 GLOSSARY（词元、会话、子代理、已归档、技能、服务器；zht 用工作階段、封存、快取、伺服器）。数量短语走 `language.plural()`，不拼硬编码文案。
- 模块分层：纯模型/计算（`analysis.ts`、`analysis-machine.ts`、`selectors.ts`、`board.ts`、`layout.ts`）→ 控制器（`controller.ts`）→ 呈现（`checkup-view.tsx`、`card-view.tsx`、`skeleton.tsx`）→ 页面外壳（`route.tsx`）→ 配置面板（`config-panel.tsx`）。新增卡片先登记 `cards.ts`，并在 `card-view.tsx`、`config-panel.tsx` 补渲染/配置分支与测试/三语键。

## 测试

- `apps/app/src/insights/analysis.test.ts` — 快照构造（参考/实际费用分离、小样本标记、meter/billing 口径与覆盖起点、caveats）、回复解析（代码块外文字、严重度排序、证据 id 过滤与丢弃空证据卡、空 cards 合法、非法 target/超 4 卡/编造数字拒绝）、提示词与指纹稳定性。
- `apps/app/src/insights/analysis-machine.test.ts` — AI 解读状态机：开始/成功/失败/取消/重置、过期 attempt 忽略、ready 结果的新旧快照判定。
- `apps/app/src/insights/data.test.ts`、`selectors.test.ts`、`board.test.ts`、`layout.test.ts`、`machine.test.ts` — 原有用量视图与数据/看板/布局/骨架状态机测试。
- `apps/app/src/shell/state/layout.test.ts` 的「%s has its own layout route」表覆盖 `/insights`。
- 界面行为没有单测，在真实页面人工验收：路由与两处侧栏入口；体检/用量切换与用量视图编辑；骨架与 reduced-motion；核心数据失败与重试；AI 体检按钮禁用/加载骨架/取消/结果卡片/证据跳转（异常会话筛选、工具健康、词元去向、从未触发技能、按词元排序）/收起/重新分析/切换范围过期提示/切换模型后提示/超时与错误重试/空 cards；模型浮层（默认模型、档位切换、无档位模型、按服务器记忆、点击外部与 Esc 关闭）；体检视图搜索/排序/筛选/加载更多/点击会话；深浅主题与 360px 无横向滚动。
- 完成改动后在 `apps/app` 与仓库根目录运行 `bun run typecheck`、`bun run test`、`bun run lint`，均需通过。
