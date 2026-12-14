# 轨迹页签

本仓库自研的会话观察器：按轮次列出每一步、工具调用与结果、注入的上下文和自动唤醒；每一步是一个请求圆点，写了字或思考过的步骤标「助手」，只调了工具的标「工具」，具体的工具调用各占一行也标「工具」；subagent 调用下面缩进挂着子会话里的工具调用（标「子调用」，更淡的琥珀）；账本窄于 620px 时种类标签收成同色的图标。表头一行是当前的系统提示词。点一行或一个圆点，在右侧的检查器里看记录或请求的详情，时间概览条同时缩到这一轮；再点一下回到什么都没选。界面照 DSH（DeepSeek Harness）的「轨迹」页做，读起来接近；它不是官方 Web UI 的功能，没有可搬运的官方实现。

## 入口

- 会话顶部的页面条（对话｜轨迹）：`apps/gui-plugins/src/trajectory/renderer.tsx` 注册 `region: "main"` 的页面，选中时铺满会话区。
- 页签主体从上到下是工具栏、时间概览条、账本，选中后在右边出检查器：`apps/gui-plugins/src/trajectory/tab.tsx`。
- 检查器宽度存在插件存储的 `inspector` 键（`plugin.trajectory` 命名空间），默认 440，范围 320–720。
- 不需要任何自定义插件：老会话、别的项目的会话打开都有完整数据。

## 代码地图

- `apps/gui-plugins/src/trajectory/index.ts` — 插件定义、检查器宽度存储、i18n
- `apps/gui-plugins/src/trajectory/renderer.tsx` — 页面注册、懒加载、账本样式的注册
- `apps/gui-plugins/src/trajectory/tab.tsx` — 组装：工具栏、概览条、账本与检查器的分栏，虚拟列表，滚动位置记忆，选中状态，拖宽；官方上下文接口的读取（`createLatest`）也在这里
- `apps/gui-plugins/src/trajectory/prompt.ts` — 官方上下文接口返回值的解码（系统提示词分段、工具定义、模型、窗口）、会话核对、重读依据
- `apps/gui-plugins/src/trajectory/ledger.tsx`、`ledger.css` — 账本的一行：请求圆点、轮次标签、种类标签、选中竖条、工具行两栏、摘要行
- `apps/gui-plugins/src/trajectory/overview.tsx`、`timeline.ts` — 时间概览条；`timeline.ts` 把行换算成泳道条。选中某一轮里的行时只画这一轮（右上角写明第几轮），没选中画整个会话。按实际时长排时，没有任何条在跑的空档不按真实长度画：`fitTimeline` 把它压成一段固定宽度的斜纹「空闲」带（悬停显示真实时长），所有空闲带合计约占忙的时间的一成半。轨道上可以点一根条选中对应行、按住拖动框选一段（区间外的条和账本的行淡下去，Escape 或双击取消）、滚轮以指针为中心缩放、放大后按住右键拖动平移（`viewport.ts` 是纯计算）；悬停半秒出提示。这些只在「时长」打开时有
- `apps/gui-plugins/src/trajectory/inspector.tsx` — 检查器：头、页签；记录的概述／预览／原始内容／来源／参数／结果／Schema／计时，请求的概述／选项／用量／计时，系统行的概述／系统提示词／工具
- `apps/gui-plugins/src/trajectory/rows.ts` — 会话消息 → 行（轮次、步骤、工具、上下文、事件、摘要）；步骤带请求号和尝试次数，有步骤时最前面加一行系统提示词。`stepTitle` 决定步骤行的正文（文字、思考、仅工具调用），`stepKind` 据此决定标签是「助手」还是「工具」。`compactionTrigger` 只读官方消息字段区分压缩行触发方式（`metadata.source === "proactive-compaction"` 或紧邻前一步发起 `compact_context` → 主动压缩、`reason === "auto"` → 自动压缩、其余 `reason === "manual"` → 手动压缩），`compactionKindKey` 供账本与检查器头共用。子调用：`subcallTargets` 把子会话配到一次 subagent 调用上，`buildSubcalls` 把子会话消息里的工具片段做成 `subtool` 行，`withSubcalls` 把它们插到对应的调用行后面
- `apps/gui-plugins/src/trajectory/machine.ts` — 折叠（轮次、调用、子调用三面）、可见行、轮次分区（`turnSections`、`turnRows`）、选中的落点（`toggleSelection`）、跟随底部
- `apps/gui-plugins/src/trajectory/search.ts` — 搜索的匹配和状态机
- `apps/gui-plugins/src/trajectory/layout.ts` — 宽屏并排、窄屏覆盖的判定和宽度夹取
- `apps/gui-plugins/src/trajectory/usage.ts`、`format.ts` — 每步用量（含经 `ctx.pricing` 按每一步模型精确折算的实际/参考费用）、计时和数值写法

## 数据

全部来自官方公开接口，页面不写任何东西，也不修改会话和请求。

- 消息正文是托管服务已保存的会话消息。
- 系统提示词分段（带来源和全文）、工具定义、带变体的模型、上下文窗口来自 `client.experimental.session.contextUsage`，参数是 `includeText: true` 加 `topItems: 1`；和「上下文」页签（`apps/gui-plugins/src/context/usage-view.tsx`）读的是同一个接口。
- 一个请求就是一个步骤：圆点画在步骤行上，请求号按时间排，失败的那次是红点。请求检查器里的状态、模型、错误、重试取自那条助手消息；重试是 `retry.attempt`，即这条消息是第几次尝试，官方数据没有上限。
- 系统提示词是服务端按当前配置现生成的，不是历史记录；什么时候变过由官方的 `type: "system"` 通知消息交代，轨迹页把它们画成上下文行。检查器的概述里写明了这一点。
- 官方没有、所以这一页不再有的三样：每一步请求发出的消息条数和哈希、不起助手消息的旁路请求（比如生成标题）、请求的原始选项（比如 `maxTokens`）。
- 官方消息的 `tokens.output` 和 `tokens.reasoning` 是两个分开的数（DSH 的输出含推理）：合计要相加，内容就是 `output`。每步费用经 `ctx.pricing` 与 `resolveCost` 按该助手消息自身的 `model` 与 `tokens` 精确计算（官方成本 > 0 用实际，否则有生效参考价时按单价折算，推理按输出价），并在请求的「用量」与每步用量表中展示；见 [model-pricing](model-pricing.md)。
- 界面的规格、与 DSH 的差距表、文案键清单在 `docs/trajectory-dsh-ui-parity.md`；`docs/trajectory-data-shapes.md` 里关于自定义插件记录的部分已经过时。改数据前先读前一份。

## 状态机

- `apps/gui-plugins/src/trajectory/machine.ts` — 跟随底部、折叠（`Fold` 的三面整体开关加例外清单：轮次、调用、子调用）、可见行（折叠处插摘要行；子调用行跟着调用行走，调用行藏掉时一起藏掉）
- `apps/gui-plugins/src/trajectory/search.ts` — 搜索：关、开，命中列表变化时保持当前位置
- 提示词的读取有三态（还在读、读不到、读到了），由 `prompt.ts` 的 `promptLoad` 从 `createLatest` 的结果推出；同一个会话重读失败时留着上一次读到的。
- 选中状态在 `tab.tsx` 的 store 里：一行（`{ kind: "row", id }`）或一个请求（`{ kind: "request", id }`，`id` 是步骤行的 id），换了会话或行消失就当作没选中。再点同一个选中的行或圆点就取消选中（`toggleSelection`）；同一行从记录换成请求不算再点
- 时间概览条画哪些行由选中推出，不另存状态：选中的行属于第 N 轮就画 `turnRows` 的第 N 轮，否则画全部行
- 虚拟列表要等滚动容器进了文档再启用：`ref` 执行时元素还没插入，`ownerDocument.defaultView` 是空，虚拟列表会静默跳过滚动监听；判断走 signal，直接读 `isConnected` 没人追踪

## 规则

- 只用公开接口：会话消息和 `experimental.session.context*`。不要读官方内部文件或数据库，也不要再为这一页写自定义插件（`docs/adr/0003-custom-plugins-under-plugins.md`）。
- 接口标着 experimental，返回形状可能变：解码逐项校验、永不抛错；读不到时界面写明失败，不留一直转圈的加载。窗口的数不对只影响窗口自己，系统提示词和工具照常。
- `createLatest` 的 `latest` 在换会话后的重读期间和重读失败之后都留着上一个会话的返回体：只有 `sessionID` 对得上的才能显示。
- 读取的来源键要带最后一条助手消息的 `streamed` 和 `completed`：消息一开始就有 id，流完才补这两个数，窗口的当前占用要到那时才更新。
- 焦点在行里的控件上（请求圆点）时，行自己的键盘处理要让开，否则键盘永远打不开请求。
- 注入内容（嵌套 `AGENTS.md`、后台任务、子代理、技能正文、自动唤醒）都是已保存的会话消息，从消息读，不要另建快照；自动唤醒（automation）不新开一轮。
- 子调用：打开轨迹页时先 `session.sync(会话, { children: true })` 读子会话清单，再给配上的子会话各 `message.sync` 一页，不翻更早的页。父子怎么对：官方接口给的工具片段没有 `metadata.sessionID`，先认调用结果里写的「sessionID: ses_…」，没写的按时间配（子会话创建时刻在调用结束后 2 秒内，取最接近的一次）；对不上的子会话不出行。只列子会话的工具调用，不列它的助手步骤；时间概览条不画子调用；搜索只搜父会话的消息。
- 颜色只写主题的 CSS 变量和 `color-mix`；Tailwind 的调色板类名（`text-blue-600` 这类）在这套主题里没有定义，会变成灰色。
- 行渲染遵守 `apps/app/AGENTS.md` 的「Timeline stability」：虚拟列表、焦点、滚动写入和 `:has()` 规则同样适用。
- 文案有英文、简体和繁体（`i18n/en.ts`、`zh.ts`、`zht.ts`），三份的键集要一致；计数文案用 `.one`／`.other`，占位符用双花括号。
- 步骤行的标签和正文是同一条规则（`stepTitle`）：思考过又调了工具的步骤是「助手」，正文是它的思考；只有既没写字也没思考的才算「只调了工具」。
- 在浏览器里验收前，先确认开发服务器提供的是新代码：文件监听偶尔会漏掉一次保存，页面跑的还是旧的转换结果（直接请求模块文件，搜新代码里的标识符）。漏了就把改动过的文件的修改时间刷新一下，不必重启。

## 官方对应

- 无官方对应。设计照 DSH 的轨迹页（`@deepseek-ai/dsh-client-ui-trajectory`，文案沿用它的词典）；数据来源是官方 OpenCode 的公开接口，界面实现全部自研。
- 第一个可用版本提交是 `9f9cf2b`；照 DSH 重做界面是 `2eea243`；改读官方上下文接口、去掉自定义插件是 `91c4024`。

## 测试

- `apps/gui-plugins/src/trajectory/*.test.ts` — 行、折叠与分区、时间概览的换算、布局、格式、搜索、用量；`prompt.test.ts` 覆盖接口返回的解码、会话核对和重读依据；`rows.test.ts` 覆盖 `compactionTrigger` / `compactionKindKey` 压缩触发判定与 `buildSubcalls` 父子配对（结果里的 id、按时间、对不上）
- 界面行为没有单元测试，靠在真实会话上逐项看；要挑一个别的项目、从没装过自定义插件的老会话
