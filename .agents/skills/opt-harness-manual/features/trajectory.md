# 轨迹页签

本仓库自研的会话观察器，按「AI 工作日记」的写法把一轮会话讲清楚：用户蓝卡片 → 每一步的「思考」淡紫卡片（可带「回复」描边卡片）→ 缩进挂在步骤下面的行动（工具调用两行：调用与结果）→ 灰色的环境行（系统提示词、上下文、事件）。工具栏有「完整过程 / 只看思考」视图开关、统计和筛选；上面一条「会话节奏带」按轮画成步骤缩略图：每步一格，格宽按这一步生成的 token（推理 + 输出）分，格内紫是思考、橙是工具调用（这一步的可见输出 token）、青绿是纯回复；每轮右侧写步数、行动次数、生成 token 合计和工具构成。界面最初照 DSH（DeepSeek Harness）的「轨迹」页做，2026-12-17 起改成现在这种按步骤分组的叙事布局；它不是官方 Web UI 的功能，没有可搬运的官方实现。

## 入口

- 会话顶部的页面条（对话｜轨迹）：`apps/gui-plugins/src/trajectory/renderer.tsx` 注册 `region: "main"` 的页面，选中时铺满会话区。
- 轨迹页签顶部是二级视图切换「过程｜决策复盘」（`ViewSwitch`），默认停在「过程」；空会话也显示切换。「决策复盘」的流程、数据与规则见 [decision-review](decision-review.md)。
- 「过程」主体从上到下是工具栏、会话节奏带、账本（滚动区），选中一行后右边出检查器；点「时间详情」时节奏带换成原来的三泳道时间轴：`apps/gui-plugins/src/trajectory/tab.tsx`。
- 检查器宽度存在插件存储的 `inspector` 键（`plugin.trajectory` 命名空间），默认 440，范围 320–720。
- 「过程」视图不需要任何自定义插件：老会话、别的项目的会话打开都有完整数据。「决策复盘」视图需要自定义插件 `plugins/decision-review`。

## 代码地图

- `apps/gui-plugins/src/trajectory/index.ts` — 插件定义、检查器宽度存储、i18n
- `apps/gui-plugins/src/trajectory/renderer.tsx` — 页面注册、懒加载、账本与决策复盘样式的注册
- `apps/gui-plugins/src/trajectory/tab.tsx` — 组装：二级视图切换（`subview`，默认 `process`）、工具栏、节奏带／详细时间轴、账本与检查器的分栏；虚拟列表（逐行 `measureElement` 量高）、滚动位置记忆、选中状态、拖宽；「展开全文」的行集合、行动预览与「还有 N 次行动」的展开；官方上下文接口的读取（`createLatest`）；筛选索引
- `apps/gui-plugins/src/trajectory/review.tsx`、`review.css`、`review-model.ts`、`review-codec.ts` — 决策复盘视图、样式、视图选择器与 RPC/事件解码；见 [decision-review](decision-review.md)
- `apps/gui-plugins/src/trajectory/toolbar.tsx` — 工具栏：「完整过程 / 只看思考」开关、统计（轮／步／行动）、筛选框（候选列表、`part:` 等内容类型）、时间详情与时长开关、轮次／子调用开关、带计数的快捷芯片（隐藏 0 的类目）
- `apps/gui-plugins/src/trajectory/ledger.tsx`、`ledger.css` — 账本的一行：用户卡片、步骤的思考／回复卡片（默认两行／四行截断，可展开全文；思考标题右边带「耗时 X 秒」标签和复制按钮，复制这一步的完整思考，不受截断影响）、行动行（工具名参数一行、结果一行、耗时与状态）、环境行、摘要行、步骤编号与竖轨、请求圆点；颜色约定：用户蓝、思考紫、工具调用橙、回复青绿、错误红；工具栏、节奏带和窄表样式也在这里
- `apps/gui-plugins/src/trajectory/story.ts` — 纯逻辑：`rowDecorations` 把步骤行、行动、子调用和行动摘要划成一组（间距和竖轨用）；工具名摘要
- `apps/gui-plugins/src/trajectory/rhythm.ts`、`rhythm-view.tsx` — 上层步骤缩略图：`buildRhythm` 把每轮的步骤行（以及它后面的工具／子调用行）汇成 `TurnStep`（思考 token、输出 token、生成合计、工具名、第一条行动行 id、思考耗时），并算每轮的行动次数与工具构成；`stepShares` 决定格内分配（带工具的步骤橙色至少 15%，纯回复步骤青绿至少 20%）。组件画每轮一行：每步一个按钮，CSS `flex-basis: 4px` 保底 + `flex-grow` 生成 token 分配格宽，差距大但不会等宽；悬停出提示（token、思考耗时、工具名），点格子选中该步并滚到顶部，点橙色区选中该步第一条行动并滚到顶部；点轮次标签滚到该轮顶部。节奏带最高只露五行（约 198px），更多轮次在带内滚动；选中行所在的轮次滚进带内可视范围
- `apps/gui-plugins/src/trajectory/overview.tsx`、`timeline.ts` — 点「时间详情」后才出现的三泳道时间概览条；`timeline.ts` 换算泳道条和空闲带，`overview.tsx` 画出来并支持点选、框选、缩放、平移和悬停提示
- `apps/gui-plugins/src/trajectory/inspector.tsx` — 检查器：头、页签；记录的概述／预览（思考、回复分节）／原始内容／来源／参数／结果／Schema／计时，请求的概述／选项／用量／计时，系统行的概述／系统提示词／工具
- `apps/gui-plugins/src/trajectory/rows.ts` — 会话消息 → 行（轮次、步骤、工具、上下文、事件、摘要）；步骤带全量 `reply`／`reasoning` 和预览 `text`／`thinking`，还带 `reasoningTokens`／`outputTokens`（来自消息 `tokens.reasoning`／`tokens.output`）和 `reasoningDuration`（各 reasoning 片段 `time.completed − time.created` 之和），轮次带全量 `body`；`compact` 触发判定、子调用配对和插入同前
- `apps/gui-plugins/src/trajectory/machine.ts` — 折叠（轮次、行动、多出来的行动、子调用）、可见行、轮次分区、选中的落点、跟随底部
- `apps/gui-plugins/src/trajectory/filter.ts` — 筛选：查询语法、分面（`kind`、`part` 内容类型、`tool`、`skill`、`source`、`event`、`trigger`、`status`）、`part` 的芯片计数、候选、状态机
- `apps/gui-plugins/src/trajectory/layout.ts` — 宽屏并排、窄屏覆盖的判定和宽度夹取
- `apps/gui-plugins/src/trajectory/usage.ts`、`format.ts` — 每步用量（含费用折算）、计时和数值写法（新增 `clock` 到分钟的时刻）

## 数据

全部来自官方公开接口，页面不写任何东西，也不修改会话和请求。

- 消息正文是托管服务已保存的会话消息；`rows.ts` 给账本卡片保留全文（用户 `body`、助手 `reply` 和 `reasoning`），预览字段仍用于筛选、搜索和检查器之外的摘要。
- 系统提示词分段（带来源和全文）、工具定义、带变体的模型、上下文窗口来自 `client.experimental.session.contextUsage`，参数是 `includeText: true` 加 `topItems: 1`；和「上下文」页签（`apps/gui-plugins/src/context/usage-view.tsx`）读的是同一个接口。
- 一个请求就是一个步骤：圆点画在步骤行上，请求号按时间排，失败的那次是红点。请求检查器里的状态、模型、错误、重试取自那条助手消息；重试是 `retry.attempt`，即这条消息是第几次尝试，官方数据没有上限。
- 系统提示词是服务端按当前配置现生成的，不是历史记录；什么时候变过由官方的 `type: "system"` 通知消息交代，轨迹页把它们画成环境行。检查器的概述里写明了这一点。
- 官方没有、所以这一页不再有的三样：每一步请求发出的消息条数和哈希、不起助手消息的旁路请求（比如生成标题）、请求的原始选项（比如 `maxTokens`）。
- 官方消息的 `tokens.output` 和 `tokens.reasoning` 是两个分开的数（DSH 的输出含推理）：合计要相加，内容就是 `output`。OpenCode 在协议层拿提供商的包含推理总生成数减去 `reasoning_tokens` 后存入 `output`（可见输出），`reasoning` 单独存；两者互斥，相加等于这一步生成总量。工具调用是模型生成的可见输出，工具名和参数算在 `output` 里；**工具执行结果不产生 token**，它进入下一步请求的输入（与系统提示词、工具定义、历史一起，缓存读写只是同一批输入的计费／缓存拆分）。节奏带的紫色只用 `reasoning`，橙色只用带工具调用步骤的 `output`，青绿只用纯回复步骤的 `output`，不算输入和缓存；某一步的 `output` 无法再拆成“正文”和“工具参数”，同一步既回复又调工具时整步可见输出归橙色。提供商不上报推理 token 时 `reasoning` 为 0，思考会被并进 `output`；当前 Alibaba／OpenAI 兼容协议会上报。每步费用经 `ctx.pricing` 与 `resolveCost` 按该助手消息自身的 `model` 与 `tokens` 精确计算（官方成本 > 0 用实际，否则有生效参考价时按单价折算，推理按输出价），并在请求的「用量」与每步用量表中展示；见 [model-pricing](model-pricing.md)。
- 现行数据契约以本条目和 `apps/gui-plugins/src/trajectory/rows.ts` 为准；请求与系统提示词的解码在 `apps/gui-plugins/src/trajectory/prompt.ts`。
- 筛选只看已加载的消息：最新一页，加上滚到顶后读进来的更早的页；子调用行的文字和技能调用取自子会话已同步的那一页。官方公开接口没有服务端搜索（`session.message.list` 只有 `limit`、`cursor`、`type`），搜不到还没加载的历史。
- 文字搜的是会话消息而不是行（行上只有 120 字的预览），范围分五种：用户正文、助手正文和思考、工具名和参数、工具结果和错误、上下文行和事件行。不带字段的词在任何范围里找，`user:`、`assistant:`、`args:`、`result:`、`context:` 限定范围。`part:thinking|reply|action` 是内容类型：步骤行带思考和／或回复，工具行和子调用行是行动。
- 分面八个：`kind`（照旧的种类分面，压缩自成一类）、`part`（内容类型）、`tool`（工具名，含子调用）、`skill`、`source`（上下文来源）、`event`（事件的消息类型）、`trigger`（压缩触发方式）、`status`。值不分大小写整项相等；不带值表示这个分面有任何一个值。
- 快捷芯片把内容类型（用户、思考、回复、行动）、子调用、上下文、压缩、技能、事件列成一排；数量为 0 的类目只在被选中时出现。技能调用口径见 `plugins/skill-trail/trail.ts`，与旧版相同。

## 状态机

- `apps/gui-plugins/src/trajectory/machine.ts` — 跟随底部、折叠、可见行、轮次分区、选中的落点
  - `Fold.calls` 有 `open`（完整过程）和 `folded`（只看思考）两态：完整过程默认每步先露 `PREVIEW_CALLS`（3）条行动，多出来的插入 `summary/more/<步骤 id>` 摘要行（「还有 N 次行动」），点它把步骤记进 `callExpanded` 列出全部；`callExceptions` 里的步骤收起全部行动（双击步骤）。只看思考把每步的全部行动收成 `summary/calls/<步骤 id>` 一行，`callExceptions` 里的步骤单独展开。切换视图（`setCallsMode`）清掉这两份单步例外。
  - 轮次折叠、子调用折叠与之前相同；摘要行 id 为 `summary/<of>/<target>`。
- 行装饰：`story.rowDecorations` 把步骤行和它后面的行动、子调用、行动摘要划成一组，决定组内／组尾留白和竖轨，筛选后缺行也能正确归组。
- 思考／回复的「展开全文」状态在 `tab.tsx` 的 `expandedText`（按会话 key 生效）；行动摘要和「还有 N 次行动」在 `machine.ts` 的折叠状态里。
- 提示词的读取有三态（还在读、读不到、读到了），由 `prompt.ts` 的 `promptLoad` 从 `createLatest` 的结果推出；同一个会话重读失败时留着上一次读到的。
- 选中状态在 `tab.tsx` 的 store 里：一行（`{ kind: "row", id }`）或一个请求（`{ kind: "request", id }`，`id` 是步骤行的 id），换了会话或行消失就当作没选中；再点同一个选中的行或圆点就取消选中（`toggleSelection`）。
- 节奏带画哪些轮由 `rows()` 算出（`rhythm.buildRhythm`），选中行所在的轮次高亮（`activeTurn`）；点轮次标签调用 `revealRow(轮次行, "start")`，点步骤格子调用 `selectAndReveal(步骤行, "start")`（滚到该步顶部并打开检查器），点橙色工具区调用 `selectAndReveal(该步第一条行动行, "start")`（被预览／折叠藏起来的行动由 `revealRow` 先展开）。虚拟列表用 `align: "start"` 把目标贴到列表头部（下面不够填满一屏时自然停在最底）；选中后 `activeTurn` 变化会把对应轮次滚进节奏带可视范围。详细时间轴（`overview.tsx`）由 `view.detailTimeline` 开关决定，选中的行属于第 N 轮时只画这一轮（`turnRows`）。
- 虚拟列表要等滚动容器进了文档再启用；行高逐行 `measureElement`，估高只是第一帧的起点；外壳的 `data-index` 在 `onMount` 后再交给虚拟列表。
- 筛选时列表只显示命中的行（不看折叠），表里行的装饰按显示顺序重算；关掉筛选回到筛选前的位置。

## 规则

- 「过程」视图只用公开接口：会话消息和 `experimental.session.context*`。不要读官方内部文件或数据库，也不要把「过程」的数据搬进自定义插件（`docs/adr/0003-custom-plugins-under-plugins.md`）；「决策复盘」由独立的自定义插件驱动，见 [decision-review](decision-review.md)。
- 接口标着 experimental，返回形状可能变：解码逐项校验、永不抛错；读不到时界面写明失败，不留一直转圈的加载。窗口的数不对只影响窗口自己，系统提示词和工具照常。
- `createLatest` 的 `latest` 在换会话后的重读期间和重读失败之后都留着上一个会话的返回体：只有 `sessionID` 对得上的才能显示。
- 读取的来源键要带最后一条助手消息的 `streamed` 和 `completed`：消息一开始就有 id，流完才补这两个数，窗口的当前占用要到那时才更新。
- 焦点在行里的控件上（请求圆点、复制按钮、展开按钮）时，行自己的键盘处理要让开。
- 注入内容（嵌套 `AGENTS.md`、后台任务、子代理、技能正文、自动唤醒）都是已保存的会话消息，从消息读，不要另建快照；自动唤醒（automation）不新开一轮。
- 子调用：打开轨迹页时先 `session.sync(会话, { children: true })` 读子会话清单，再给配上的子会话各 `message.sync` 一页，不翻更早的页。父子怎么对：先认调用结果里的 `sessionID: ses_…`，没写的按时间配（子会话创建时刻在调用结束后 2 秒内，取最接近的一次）；对不上的子会话不出行。只列子会话的工具调用，不列它的助手步骤；节奏带不画子调用；筛选按种类、工具名、参数和结果都搜得到子调用行。
- 筛选是筛选不是搜索：符合条件的行全部留在表里，输入框右边写「N 条」。筛选不看折叠；关掉筛选回到筛选前的位置。新消息来了列表不跳。
- 输入框是查询的唯一来源：芯片点了、候选接受了，都是改输入框里的文字（`kind:compaction `、`part:thinking `、`skill:`），不另存一份选中的分面。
- 颜色只写主题的 CSS 变量和 `color-mix`；Tailwind 的调色板类名（`text-blue-600` 这类）在这套主题里没有定义，会变成灰色。
- 行渲染遵守 `apps/app/AGENTS.md` 的「Timeline stability」：虚拟列表、焦点、滚动写入和 `:has()` 规则同样适用。
- 文案有英文、简体和繁体（`i18n/en.ts`、`zh.ts`、`zht.ts`），三份的键集要一致；计数文案用 `.one`／`.other`，占位符用双花括号。
- 步骤行的旧 `stepTitle`／`stepKind` 仍用于种类分面和检查器兜底，界面按思考／回复／行动卡片画，不再统一标「助手」。
- 在浏览器里验收前，先确认开发服务器提供的是新代码：文件监听偶尔会漏掉一次保存，页面跑的还是旧的转换结果（搜新代码里的标识符）；漏了就把改动过的文件的修改时间刷新一下，不必重启。

## 官方对应

- 无官方对应。设计最初照 DSH 的轨迹页（`@deepseek-ai/dsh-client-ui-trajectory`，文案沿用它的词典）；数据来源是官方 OpenCode 的公开接口，界面实现全部自研。
- 第一个可用版本提交是 `9f9cf2b`；照 DSH 重做界面是 `2eea243`；改读官方上下文接口、去掉自定义插件是 `91c4024`；改写成按步骤分组的「工作日记」布局是本次改动。

## 测试

- `apps/gui-plugins/src/trajectory/*.test.ts` — 行、折叠与分区、时间概览的换算、布局、格式、筛选（含 `part` 分面与计数）、用量；`story.test.ts` 覆盖步骤分组与工具名摘要；`rhythm.test.ts` 覆盖步骤缩略图的汇总、工具构成、格内占比（15%／20% 保底）与缺失数据处理；`rows.test.ts` 覆盖全文保留、token 字段、思考时长、压缩触发判定和子调用配对；`review-model.test.ts`、`review-codec.test.ts` 覆盖决策复盘的视图派生、分轮/筛选/时间格式与 RPC 解码
- 界面行为没有单元测试，靠在真实会话上逐项看；要挑一个别的项目、从没装过自定义插件的老会话
