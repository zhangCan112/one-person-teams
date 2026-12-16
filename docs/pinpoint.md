# Pinpoint：让模型把方案交给用户逐点评审

本文记录需求、调研、设计、验证结果和已知限制。实现分两半：自带服务端插件 `plugins/pinpoint-tool` 注册工具 `pinpoint` 并等待官方表单请求；内置 GUI 插件 `apps/gui-plugins/src/pinpoint` 在会话里显示评审面板与输入框上方胶囊。决定见 [ADR 0010](adr/0010-pinpoint-review-panel.md)。

## 一、要解决的事

模型写出方案、交接简报或阶段列表后，用户往往需要逐条提意见，而不是在聊天里笼统地说“改一下”。需要一个类似 Question 工具的阻塞式内置工具：Agent 把方案交给用户逐点 review，用户加备注/批注，提交后把结构化意见返回给 Agent，供它继续生成或修改。后续阶段目标交接会首先使用它。

## 二、从 `E:\pinpoint-skill` 借鉴什么、不照搬什么

参考项目 `pinpoint` 是 skill + Python CLI + 本地 Flask 编辑页 + `.pinpoint/` 目录的循环：用户逐块标注，master markdown 里插入 `<!-- pp: note -->` 标记，Agent 用 `wait.py` 阻塞等待、改 master、`consume.py` 对账、最后 `export.py` 导出。

值得借鉴的想法：

- **阻塞式工具调用就是一次评审回合**：Agent 调用后原地等待，用户提交即拿到结果，不需要用户回聊天里再说一句“应用注解”。
- **沉默不等于同意**：未标注块不能被推定为同意；提交时显式区分“未表态（`undecided`）”与“同意（`agreed`）”。
- **不静默丢批注**：提交要么整体成功，要么明确报错；错误、取消和未解决状态必须可见。
- **提交操作永远可见**：参考项目踩过“批注多了 Apply 按钮被挤出视口”的坑；我们的提交区固定在面板底部。
- **就地批注**：用户点某个要点后就地写批注，不让用户在选中项与侧栏之间来回对照。
- **草稿不丢、中断诚实**：输入不被重建/轮询冲掉；取消和中断都不能当成通过。

不照搬的部分：

- 不引入独立 Flask 服务、端口、锁、浏览器标签、手动 Reload、`wait.py`、`.pinpoint/` 目录和 CLI 胶水：这些是外挂形态的代价，在 One Person Teams 里由工具调用和原生 UI 直接取代。
- 不做 `<!-- pp: note -->` 标记、master 文档、baseline 快照、LCS 重锚、`consume`/`export` 收敛门槛：原项目需要这些是因为 Agent 会在用户批注期间直接编辑同一篇 master 文件。我们的工具调用产生的是一份**不可变快照**，每轮修订就是再次调用 `pinpoint` 传新版本；批注按要点 `id` 对应，不存在位置锚漂移、孤儿批注或重锚问题。
- 不做图形元素映射、直接改写原文、跨会话待评审中心、离线模式。行内选区批注已做：用户可以在要点正文里选中任意一段文字（或一行、一个列表项），把所选文字作为引用附到批注上。

## 三、做法

```
Agent 调用 pinpoint({ title, summary?, points })
        │
        ▼
┌──────────── 托管服务里的 plugins/pinpoint-tool ────────────┐
│ ① 校验输入、补全要点 id                                     │
│ ② ctx.session.form.create({ metadata: { kind: "pinpoint",   │
│      version: 1, summary?, points }, fields: [feedback] })   │
│ ③ 等待 form.replied / form.cancelled / context.signal       │
│    · 先读一次 form.get 防竞态；事件流 + 低频轮询兜底        │
│    · 被停止时 form.cancel，不当作同意                       │
│ ④ 解析 answer.feedback 的 JSON，把批注映射回要点，返回摘要  │
└─────────────────────────────────────────────────────────────┘
        │ form.created / form.replied / form.cancelled（官方事件流）与 session.form.sync
        ▼
┌──────────── 窗口里的 apps/gui-plugins/src/pinpoint ─────────┐
│ 会话发现待处理的 pinpoint 表单                               │
│  · 自动打开宽侧栏页签（pinpoint:<formID>），输入框上方显示胶囊│
│  · 面板：标题/摘要/进度 → 编号要点卡片 + 就地批注 → 总体意见 │
│    → 底部固定操作栏：未批注要点 [Undecided | Agree as-is]、  │
│      取消评审、主按钮                                        │
│  · 草稿存在 Store.session，关页签、刷新不丢                  │
│  · 提交调 session.form.reply（answer.feedback 为 JSON 字符串）│
│  · 取消调 session.form.cancel（有草稿先确认）                │
└──────────────────────────────────────────────────────────────┘
```

### 工具输入

- `title`：必填，≤200 字符。
- `summary`：可选一句话上下文，≤1000 字符，不是评审要点。
- `points`：1–50 个要点，每个有 `id?`、`title?`、`content`（Markdown），可选 `choices`。
  - `id` 可省略，服务端按顺序补 `p1`、`p2`…，并避开显式 id 与重复；显式 id 只能由字母、数字、`.`、`-`、`_` 组成，至多 64 字符。
  - `content` 单点 ≥1 字符、≤20000 字符；所有要点合计 ≤100000 字符。按 Markdown 渲染，支持 ` ```mermaid ` 围栏图（流程图、时序图等）；对选择题要点，`content` 是选项上方的题干或说明，仍必填。模型只提供语义化的 Mermaid 源，不嵌入原始 HTML/CSS 或 Mermaid 颜色/样式覆盖；界面自动配色、支持图表/源码切换，并可点击图表元素或源码行做行级批注、点击空白处标注整图。
  - `choices` 把要点变成可选题：`{ multiple?, options: [{ id?, label, description?, recommended? }] }`。`multiple` 默认 `false`（单选），最多 20 个选项；选项 `id` 规则同要点 id（可省略，自动补 `o1`、`o2`… 并避开冲突），`label` 必填且 ≤200 字，`description` ≤1000 字，`recommended: true` 可选地标记模型推荐答案（单选至多一个，多选可多个）。
  - 纯文本要点可用逐点「同意」明确确认（与批注独立，可同时存在）；选择题用 `recommended` 表达可选推荐，界面提供一键同意推荐但不自动预选。
  - 每个选择题都自带一个“其他”自定义文本答案，模型不要再添加 “Other” 选项，也不要用 Markdown `- [ ]` 假装选择题。
- 不合法的参数直接返回模型可读的错误，不创建表单、不等待用户。
- 工具描述说明何时使用（结构化方案/长文本逐点评审、单选/多选/自由输入问题）、如何拆要点、选择题写法、会阻塞到提交或取消、收到批注与答案后如何修订并再次调用；工具可自行解决的事不要调用。
- 走默认 Code Mode（命名空间 `pinpoint`，权限动作仍是 `pinpoint`）：目录只显示命名空间短描述 `Use when you want the user to answer questions or review a plan, proposal, or any long text point by point.`，完整描述与 schema 按需 `search`；`context.automation` 和子会话（`session.parentID`）调用被拒绝。

### 反馈载荷与语义

界面通过 `session.form.reply` 提交的 `answer`：

```json
{
  "feedback": "{\"version\":1,\"annotations\":[{\"pointId\":\"stage-1\",\"quote\":\"验收标准\",\"comment\":\"把这里写具体\"},{\"pointId\":\"flow\",\"comment\":\"评审节点需要超时说明\",\"diagram\":{\"block\":1,\"line\":3,\"id\":\"C\",\"label\":\"评审\",\"kind\":\"node\"}},{\"pointId\":\"flow\",\"comment\":\"整张图保持从左到右\",\"diagram\":{\"block\":1}},{\"pointId\":\"stage-1\",\"comment\":\"整段再短一点\"}],\"answers\":[{\"pointId\":\"db\",\"selected\":[\"pg\"]},{\"pointId\":\"features\",\"selected\":[\"auth\",\"search\"],\"custom\":\"离线同步\"}],\"agreed\":[\"stage-1\"],\"overall\":\"总体方向可以\",\"unannotated\":\"undecided\"}"
}
```

- 每个要点最多允许一条“整点批注”（不带 `quote`/`diagram`）、多条“所选文字批注”（带 `quote`，即用户选中的文字，至多 1000 字符）和多条“图表批注”（带 `diagram`），外加一条可选总体意见；同一要点允许多条批注，按界面顺序返回。
- 图表批注目标 `diagram`：`{ block, line?, id?, label?, kind? }`。`block` 是要点内第几张 Mermaid 图（1 起），`line` 是图内源码行号（1 起），`id`/`label`/`kind` 可选（如 `node`、`edge`、`participant`、`message`、`note`、`group`、`slice`）。带 `line` 表示行级元素/源码行批注，省略 `line` 且无元素信息表示整图批注；同一点内同一 `block` + `line` 的点击共享一张批注卡。图表批注不携带 `quote`，`quote` 仍只用于正文选中文字。
- 服务端 `validateFeedbackTargets` 用与界面相同的 Mermaid 围栏扫描把 `diagram.block`、`diagram.line` 对照不可变评审快照：不存在的块、越界行或未知要点会作为无效反馈返回，不会张冠李戴；单测覆盖重复图/多块/越界目标。
- 选择题答案在 `answers` 数组里：`{ pointId, selected: string[], custom? }`，按要点顺序返回；`selected` 是选中的选项 id（按选项顺序，单选至多一个；防御性地丢弃不存在的选项 id），`custom` 是用户启用并填写的自定义答案（至多 2000 字）。没有作答的选择题不会出现在 `answers` 里。只作答选择题也可以提交，文本型评审仍可只有批注。推荐选项不会自动预选。
- 纯文本要点的逐点同意放在 `agreed` 数组（要点 id，按要点顺序，没有时省略）；与批注相互独立，可同时存在；服务端按快照校验目标是存在的纯文本要点。
- 没有批注、答案和逐点同意的要点才受底部 `unannotated` 开关约束；逐点同意的要点不再计入未批注。未改成 `agreed` 时摘要会提醒“不要把未批注要点当作已批准”。
- 没有批注、答案、逐点同意且仍是未表态时，主按钮显示为 “Submit without notes”；没有批注/答案/逐点同意且选择全部同意时显示为 “Approve all”。
- 取消评审（`form.cancel`）与调用中断返回 `outcome: "cancelled"` 和“不要当作批准”的明确文案。
- 工具结果 `content` 给模型看的摘要包括：标题、总体意见、逐条批注（引用要点 id 与标题/序号；引用批注附 `Quote: "…"`；图表批注附 `Diagram N · line L · 元素` 或 `Diagram N · whole diagram`，并附 `Source: 对应 Mermaid 源码行`）、选择题答案（`Answers (N)`，含 `Selected: 选项标签 [id]` 与 `Custom: …`）、逐点同意（`Agreed (N)`，明确为用户确认这些文本要点原文）、未批注要点清单及其用户选择；`metadata` 含 `outcome`、`annotationCount`、`answerCount`、`agreedCount`、`unannotated`。

### 界面设计

- **入口**：Agent 调用后，当前会话自动打开一个宽 560px、可拖拽调整的侧栏页签（`pinpoint:<formID>`，`transient`，表单结束后自动离开；若已没有其他待处理 Pinpoint 表单页签，且该会话侧栏打开，侧栏一并收起——无论是否还有其他非固定已存页签、也无论当前选中哪个页签，其他已存页签仍保留在会话布局中，重新打开侧栏后仍可见可选，固定页签如「设置阶段目标」不算已存页签；若仍有其他待处理 Pinpoint 表单页签，侧栏保持打开并显示下一个 Pinpoint 页签）；输入框上方出现 warning 色调的胶囊（按草稿显示批注、已答题或已同意数），点击重新打开；窗口失焦时按应用通知设置发一次系统通知。表单恢复加载前，已保存的页签保持隐藏，避免被 transient 清理提前丢掉。
- **面板结构**：
  - 顶部粘性头部：自定义准星图标 + `PINPOINT REVIEW` 小标、标题、可选摘要、要点/批注/已答题/已同意数量与一条 2px 进度条。
  - 中间滚动文档区：编号要点纵向排布，不做厚重卡片盒；要点编号在左侧窄栏（有批注、作答或逐点同意后变成 accent 色），右侧是标题、Markdown 正文、选择题区（如有）和就地批注区。纯文本要点底部有「同意 / 已同意」切换按钮（再点取消，不清空批注）；旁边是低对比度的 “添加批注” 入口，点击后就地展开带浅 accent 底的整点批注编辑器并聚焦；已有草稿时直接展开显示；可移除。选择题要点不显示逐点同意按钮，只保留下方的批注入口。
  - **选择题**：`choices` 要点在正文下方显示 “单选” / “可多选” 提示和一组圆角选项行（左侧为自定义圆形 radio 或圆角方形 checkbox 标记 + 标签 + 可选说明）；被标记推荐的选项带「推荐」徽标，提示行右侧有「同意推荐 / 已同意推荐」切换按钮，一键选中全部推荐选项（再点取消，手动改动后不再高亮）。选中项有浅 accent 底、accent 描边与外圈光晕。最后一行始终是「其他」自由输入行：包含同样可选的 radio/checkbox 标记与文本域；单选时选择其他会清空选项，直接在其他文本域打字也会切到其他；多选时其他可与任意选项同时选中；取消勾选其他会保留已输入文字但不提交它。键盘支持原生 radio 方向键与 checkbox 空格，`:focus-visible` 有清晰焦点环。没有推荐时不显示徽标和按钮。
  - **选中文字批注**：在任一要点正文里拖动选中一行、一个列表项或一段文字（支持跨该要点内的多个块，不能跨要点），选区附近浮出深色小按钮「批注所选」。点击后在要点下方新增一张引用批注卡：上半是带 accent 竖线的引用文字（最多 3 行，超出省略），下半是自动聚焦的批注输入框并可移除；可以针对一段文字多次选中、添加多条批注，也可以同时保留一条整点批注。引用只保存选中的文本本身（不做字符偏移锚定），快照不可变所以不会漂移；滚动或点击别处会收起浮动按钮。
  - **Mermaid 图表**：Pinpoint 用 `MarkdownProvider codeBlocks` 接管要点 Markdown 里的 ` ```mermaid ` 围栏，由 `mermaid-block.tsx` 渲染自绘卡片，复用共享 `@opt-harness/session-ui` 的 `renderMermaidSvg`（Pele）与 `diagram-preview`。卡片沿用 raised 表面、0.5px 细描边与 11px 圆角，`--pp-*` 映射到 Pele 的 `--pele-*` 变量，高度随内容增长；`diagrams.ts` 继续按正文栏宽测量显示宽度（窄图原尺寸居中、略宽缩到栏宽、超宽保持 ≥85% 最小可读比例并横向滚动）。右上角工具条有「Source / Diagram」切换和最大化按钮；源码视图只读显示原始 Mermaid 行（带行号，不写回源码、不插标记），点击任意行创建/聚焦该行的批注卡；图表视图点击元素（节点、边、参与者、消息、注释、子图、饼图条目等）或空白处分别创建/聚焦行级或整图批注卡，同一 `block` + `line` 共享一张卡，重复点击已批注元素会聚焦已有卡片而不重复创建。为细线边添加透明加宽命中路径；图表 SVG 的文字选中仍按原逻辑作为正文引用批注，拖动选区不会误触元素批注。
  - **图表配色与高亮**：UI 自动给 SVG 元素分配 `data-pp-tone` 并套用明暗自适应的 `color-mix` 调色板，不消耗模型上下文：流程图普通节点蓝、判断菱形琥珀、数据/存储青、起止绿色、子程序紫；时序图参与者按出现顺序循环蓝/紫/青/琥珀/玫红（头尾参与者与生命线/激活条同色）；注释暖黄，子图灰蓝；类图紫、ER 实体青。被批注的行在源码视图与图中同时用 accent 描边/光晕高亮；整图批注给卡片加 accent 边框；最大化预览克隆保留配色与高亮。无效 Mermaid 源码仍回退为共享 Markdown 的代码块。
  - 末尾是 “总体意见” 文本域。
  - 底部固定操作栏（不随内容滚走）：左侧批注、已答选择题与已同意计数，右侧剩余未批注/未作答/未同意要点分段选择（原生 radio，支持键盘方向键）或 “All points addressed” 状态；其下是取消评审（有草稿时用应用确认对话框）与主按钮；提交失败/超时在操作栏内显示错误并保留草稿。
  - 所有要点都批注完、作答完或逐点同意完后，分段选择隐藏，显示 “All points addressed”。头部计数同步；进度条按“有批注、有作答或有逐点同意的要点数 / 总要点数”计算。
- **交互与可达性**：`Mod+Enter` 在面板任意位置提交；`Cancel` 是普通按钮；所有图标按钮/输入框有 `aria-label`；使用应用字体、颜色令牌与明暗主题；窄于 520px 时收紧边距并隐藏分段选择的小标签；动效只用 100–220ms 的 ease-out 自定义曲线与按压缩放，尊重 `prefers-reduced-motion`。
- **草稿**：按会话存 `Store.session` 的 `drafts`（`reviews[formID] = { overall, points, selections?, answers?, agreed?, unannotated }`；`selections[pointID]` 是 `{ id, quote, comment, diagram? }[]`，`diagram` 为 `{ block, line?, id?, label?, kind? }`；`answers[pointID]` 是 `{ selected: string[], custom: string, customSelected: boolean }`；`agreed[pointID]` 是布尔值，记录纯文本要点逐点同意，缺省兼容旧草稿），关页签或刷新不丢；提交成功、取消或在别处解决后自动清理；会话关闭时不保留视图状态。
- **宿主机制**：不使用官方问题卡片/请求浮层，评审期间输入框仍可用；官方 `message-timeline` 因存在待处理 form 仍会显示等待状态，这是通用行为。Pinpoint 只在 `BuiltinPanel` 上声明通用的 `closeSideOnLastTab` opt-in，宿主不识别 Pinpoint id 或 DOM 选择器；`apps/app` 用通用 transient 生命周期状态机处理面板停止列出页签后的侧栏收起与下一个同面板页签选中，其他未 opt-in 的 transient 面板合同不变；`apps/plugin` 只增加带 TSDoc 的通用 `Panel` 字段及指南说明。

## 四、用到的官方接口

只使用公开插件 SDK 与公开 HTTP API，不碰官方内部模块：

- 服务端：`ctx.tool.transform`（注册 `pinpoint`）、`ctx.session.get`（拒绝子会话）、`ctx.session.form.create/get/cancel`（等待 `ctx.event.subscribe` 的 `form.replied`/`form.cancelled` 事件）、`ctx.event.subscribe`、`context.signal`。不写插件存储、不注册 RPC。
- 窗口：内置 GUI 插件 SDK（`BuiltinPanel`、`ComposerPill`、`Command`、`Style`、`ctx.stores`、`ctx.layout`、`ctx.attention`、`ctx.dialogs`）与 `ServerRef.data.session.form` 的 `list/sync/reply/cancel`。带 `location` 的 `form.created` 由数据层写入；服务端插件创建的 `form.created` 事件不带 `location`，会被数据层忽略，所以窗口同时监听 `data.on("form.created")` 原始事件，遇到无 `location` 的 Pinpoint 表单时先 `invalidate` 再 `form.sync` 主动拉取列表。事件流本身仍负责 `form.replied`/`form.cancelled`。

## 五、验证记录

（2026-12-15，分支 `pinpoint`，worktree）

- 依赖：`bun install` 成功（新增工作区包 `plugins/pinpoint-tool` 已写入 `bun.lock`）。
- 服务端插件：`bun run --cwd plugins/pinpoint-tool test` 18 通过、0 失败（85 个断言）；`bun run --cwd plugins/pinpoint-tool typecheck` 通过。
- 内置 GUI 插件：`bun run --cwd apps/gui-plugins test` 927 通过、0 失败（其中 `src/pinpoint` 14 个测试、49 个断言）；`bun run --cwd apps/gui-plugins typecheck:tsc` 通过。
- 全仓：`bun run lint` 通过（`lint-styles` 0 new violations，`check-text` 0 problems）；`bun run typecheck` 全部包通过；`bun run test` 全部包通过；`bun run build` 构建成功（含内置 GUI 插件）。
- 插件同步：`bun run plugins:sync pinpoint-tool` 与最终 `bun run plugins:sync` 成功；`opencode plugin list` 列出 `pinpoint-tool`，`GET /api/plugin` 中 `pinpoint-tool` 状态为 `active`。
- 官方表单契约：通过公开 HTTP API 在临时会话 `ses_d86d8dc70ffeYSFDvAqZkfhlpJ` 创建了 `metadata.kind = "pinpoint"` 的表单（字段 `feedback`），返回的 `FormInfo` 形状与 `codec.ts` 预期一致。
- 界面实测（本机构建产物以 `UI_PORT=5188` 起独立 UI 托管进程，没有触碰已有 `5173` 进程；用浏览器自动化驱动）：
  - 打开临时会话时，待处理的 pinpoint 表单自动打开宽侧栏页签，输入框上方出现「Pinpoint 评审」胶囊，中文/英文文案与明暗令牌渲染正常；页签标题、头部进度条、要点编号、Markdown 正文、就地批注编辑器、总体意见和固定底部操作栏布局正常。
  - 点击「添加批注」就地展开编辑器并聚焦；输入批注与总体意见后计数、进度条与主按钮（`直接提交` → `发送反馈`）实时更新；选择「同意」后提交；草稿在刷新页面后保留并随页签恢复。
  - 选中文字批注：在要点正文中建立浏览器选区并触发 `mouseup` 后，选区附近出现「批注所选」浮动按钮；点击后在要点下方出现带蓝色竖线、三行截断引用的批注卡，输入框自动聚焦；填写批注后刷新计数、头部进度条与胶囊计数，卡片样式与正文排版协调。临时会话与页面均已清理。
  - 点击「发送反馈」后调用 `session.form.reply`，服务端表单列表清空，页签与胶囊自动消失；带草稿点击「取消评审」弹出确认对话框，确认后调用 `session.form.cancel`，表单清空、界面收起。临时会话与页面均已清理。
- 端到端工具调用（临时会话，经公开 API 发起 prompt，模型自动调用 `pinpoint`）：
  - 成功路径：服务端插件在会话上创建表单，脚本回填 `E2E-COMMENT-42` 与 `E2E overview` 后，工具调用完成并把 `outcome: submitted`、逐条批注与总体意见返回给模型（模型消息里出现 `Pinpoint review "E2E reply" was submitted by the user...` 与批注原文）。
  - 取消路径：非交互 runner 无法回答表单时，工具收到 `form.cancelled` 并以 `outcome: cancelled` 返回“没有收到反馈、不要当作同意”的摘要；没有挂起或异常。临时会话均已删除。

### 修复：真实工具调用时面板不出现

2026-12-15 在 `main` 上用浏览器自动化复测真实工具调用流程时发现：模型调用 `pinpoint` 后表单已在服务端创建，但界面没有打开面板，回合一直停在等待状态。原因是服务端插件经 `ctx.session.form.create` 创建的表单发出的 `form.created` 事件没有 `location`，而窗口数据层只接收带 `location` 的事件；官方 Question 工具创建的表单事件带 `location`，所以不会触发。

修复后窗口监听原始 `form.created` 事件，对无 `location` 的 Pinpoint 表单执行 `invalidate` + `form.sync` 拉取列表。复测（临时会话，模型自动调用 `pinpoint`，真实面板操作）：表单创建后约 1 秒侧栏面板自动打开；点击「添加批注」、输入「UI 实测批注 88」并点击「发送反馈」后，表单清空、模型收到批注并完成回复；临时会话已删除。

### 增强：选择题要点（单选 / 多选 / 自定义答案）

2026-12-15 在 `main` 上实现并验证：

- 服务端插件：`bun test` 23 通过（131 断言），`bun run typecheck` 通过；覆盖 `choices` 校验/选项 id 生成、`answers` 反馈解析与摘要格式化。
- 内置 GUI 插件：`bun test src/pinpoint` 17 通过（68 断言）；全仓 `bun run lint`、`bun run typecheck`、`bun run test` 均通过（gui-plugins 936 通过）。
- 真实浏览器端到端（临时会话，模型自动调用 `pinpoint`，三个要点：单选 + 多选 + 文本）：面板约 1 秒自动打开，显示单选/可多选提示、选项卡片与始终可见的「其他」输入；选择单选 `PostgreSQL`、多选 `登录`/`搜索` 并自定义输入 `离线同步`、文本批注 `文字批注 OK`、总体意见后提交；头部显示 `1 条批注 · 已回答 2 题`，底部显示 `全部要点已处理`，模型收到 `Answers (2)`、`Selected: PostgreSQL [pg]`、`Selected: 登录 [auth], 搜索 [search]`、`Custom: 离线同步` 与文本批注；表单清空，临时会话已删除。

### 增强：Mermaid 图表（流程图 / 时序图）

2026-12-15 在 `main` 上实现并验证：

- 服务端插件：`bun test` 24 通过（137 断言），`bun run typecheck` 通过；新增工具描述与 `content` schema 的 Mermaid 指导断言，并验证含 ` ```mermaid ` 围栏的正文原样保留。
- 内置 GUI 插件：`bun test src/pinpoint` 21 通过（81 断言），新增 `diagrams.test.ts` 覆盖窄图/适宽图/超宽图/异常测量；全仓 `bun run lint` 通过（`lint-styles` 0 新增违规）、`bun run typecheck` 全部通过、`bun run test` 全部通过（gui-plugins 940 通过）、`bun run build` 成功；`bun run plugins:sync pinpoint-tool` 与功能手册校验通过。
- 真实浏览器端到端（临时会话，模型自动调用 `pinpoint`，两个要点：流程图 + 时序图）：表单创建后约 1 秒面板自动打开并渲染 Mermaid SVG；适宽流程图（原生 416px）保持原尺寸居中、卡片 476×91、11px 圆角与 raised 表面（浅色 `#fafafa`，深色 `#242424`），最大化按钮常显（`opacity 0.72`、`aria-label="最大化图表"`）。点击最大化打开共享图表预览对话框（缩放/平移控件、`100%`、关闭按钮正常），关闭后返回面板。
- 宽图与响应式：7 节点横向流程图原生 948×61，测得显示宽度 806px（`ceil(948 × 0.85)`）而非压到 448px，卡片横向滚动（`scrollWidth 834 > clientWidth 474`）；临时把面板根宽缩到 380px 后 SVG 从 416px 重新测量为 354px 并可横向滚动，恢复后面板回到 416px；面板宽度变化由同一个 `ResizeObserver` 触发重排。
- SVG 文本批注与提交：在流程图的 SVG 标签「接口」上建立选区，浮动「批注所选」出现；点击后生成引用卡「接口」，填写 `接口这一步需要补充协议` 并提交；模型收到 `Annotations (1)`、`Quote: "接口"` 与该批注，表单清空、面板收起。无效 Mermaid 源码回退为可见代码块；临时会话已删除，除既有的插件列表/内置服务未连接提示外无控制台错误。

### 增强：Mermaid 源码切换、元素级批注与自动配色

2026-12-15 在 `main` 上实现并验证：

- 服务端插件：`bun test` 32 通过（166 断言），`bun run typecheck` 通过；新增 `mermaid.test.ts`（4 个用例，含块/行/CRLF/围栏属性），以及 `diagram` 目标解析、`validateFeedbackTargets` 快照校验、元素/源码行/整图摘要格式化的回归测试。
- 内置 GUI 插件：`bun test src/pinpoint` 35 通过（129 断言），新增 `mermaid-source.test.ts` 覆盖块解析、flowchart（子图/链式/重复边/`&` 分组/下划线 id）、sequence（帧/激活/注释）、state/class/ER 与通用回退映射，并断言映射不改写源码；全仓 `bun run lint` 通过（`lint-styles` 0 新增违规）、`bun run typecheck` 全部通过、`bun run test` 全部通过（gui-plugins 954 通过）、`bun run build` 成功；`bun run plugins:sync pinpoint-tool` 与功能手册校验（878 处路径引用）通过。
- 真实浏览器端到端（临时会话，模型自动调用 `pinpoint`，两个要点：流程 + 时序，混合 5 条批注）：流程图切到源码视图后源码行与原始 Mermaid 文本逐行一致，点击源码第 3 行生成 `Diagram 1 · line 3` 卡片；切回图表点击节点 `A` 生成 `Diagram 1 · line 2 · node "需求" (id: A)`；点击图表空白处生成 `Diagram 1 · whole diagram`；正文选中文字生成引用批注；时序图点击消息标签生成 `Diagram 1 · line 4 · message "提交批注" (id: i0)`。提交后模型收到 `Annotations (5)`，含 `Source: B --> C{评审}`、`Source: A[需求] --> B[接口]`、`Source: U->>P: 提交批注`、整图与文字引用，表单清空；除既有插件列表提示外无控制台错误。
- 批注稳定性与回归：同一行/同一元素的重复点击聚焦已有卡片而不重复创建；重复的完全相同 Mermaid 块在同一要点里通过 DOM 顺序区分成 `Diagram 1` / `Diagram 2` 并各自保存；删除一条批注后其余批注值保持不变；SVG 文本拖动选区仍生成正文引用批注而不误触元素批注；在新页面重新挂载后草稿与已标注元素/源码行高亮恢复；边线加宽命中路径可点击；无效 Mermaid 源码仍回退为可见代码块；浅色/深色主题下自动配色（流程节点/判断/数据/起止/子图、时序参与者/注释、state/class/ER）与最大化预览配色正常；所有测试会话已删除。

### 增强：逐点同意与选择题推荐答案

2026-12-16：新增纯文本要点逐点同意（`agreed`）与选择题可选的 `recommended` 推荐答案；单测覆盖校验、目标校验、计数、反馈载荷与摘要。真实浏览器端到端验证了模型调用后无需刷新自动打开、同意/同意推荐交互及模型收到的摘要；所有临时会话已删除。

### 修复：提交反馈后空侧栏不关闭

2026-12-16：Pinpoint 提交反馈或取消后，待处理表单从 `session.form.list` 消失，`transient` 页签随之离开；侧栏仍保持打开。除了没有固定页签时会弹出的 New tab 空面板外，有固定页签（如阶段目标「设置阶段目标」）时固定页签不属于已存页签，strip 非空，侧栏同样不会收起，只剩固定页签的空状态占满侧栏。现在 `new-tab-machine.ts` 的快照区分 `empty`（strip 无任何页签）与 `stored`（至少有一个已存页签，固定页签不算）：侧栏保持打开且最后一个已存页签消失（或有页签的 strip 清空）时发出 `emptied` 效果，与关闭最后一个页签一样收起侧栏（还有已存页签或 New tab 时保持打开）；`new-tab-machine.test.ts` 新增固定页签保留时仍收起的回归用例。`bun run lint`、`bun run typecheck`、`bun run test`、`bun run build` 与功能手册校验均通过，并在真实运行中的 Web UI（含固定页签「设置阶段目标」）用临时 Pinpoint 表单验证：填写「真实浏览器验证批注」后点「发送反馈」，Pinpoint 页签消失且侧栏 `aria-hidden="true"`、宽度收为 0；临时会话已删除。

### 修复：其他已存页签存在时 Pinpoint 结束后不收起侧栏

2026-12-16：若用户此前打开并保留其他非固定已存页签（文件、终端、Review 等，即使侧栏已关闭），Pinpoint 表单结束、transient 页签离开后 `stored` 仍为 `true`，`new-tab-machine` 不发出 `emptied`，侧栏继续打开并回退到其他页签。现在 `Panel` 增加通用 `closeSideOnLastTab` opt-in，Pinpoint 面板声明该字段；宿主 `panels.tsx` 在 transient 清理时把各 opt-in 面板的剩余/被移除页签交给纯状态机 `apps/app/src/runtime/plugin/transient-panel-machine.ts`。该面板最后一个已存页签因不再列出而自动离开、且该会话侧栏打开时，状态机发出收起侧栏效果（不管当前选中哪个页签，也不管是否还有其他非固定已存页签；原本关闭或 New tab 保持打开，其他已存页签保留不删；手动关闭和另一会话不触发）；若仍有其他待处理 Pinpoint 页签，则保持打开并选中下一个 Pinpoint 页签。无其他已存页签、仅固定页签与 New tab 的既有行为仍由 `new-tab-machine` 覆盖，其他未 opt-in 的 transient 面板（终端、btw、sources）合同不变。`transient-panel-machine.test.ts` 覆盖上述边界；`bun run lint`、`bun run typecheck`、`bun run test`、`bun run build` 与功能手册校验均通过。

真实浏览器端到端验证（2026-12-16，本地 Web UI `http://127.0.0.1:5173` 与托管服务，临时会话已删除）：通过公开 HTTP API 创建临时会话，在界面打开并保留 `README.md` 文件页签（侧栏宽 782px、`aria-hidden="false"`），再通过 `POST /api/session/:id/form` 创建 Pinpoint 表单；界面自动选中 Pinpoint 页签后填写「真实浏览器验证批注：保留文件页签并收起侧栏」并点「发送反馈」，`session.form.list` 为空，Pinpoint 页签从界面消失，`#review-panel` 的 `aria-hidden="true"` 且宽度为 0；点「切换审查」重新打开侧栏后 `README.md` 页签仍可见、`aria-selected="true"` 且可选。随后关闭 `README.md` 页签，再创建第二张 Pinpoint 表单并填写「无其他页签场景回归验证」提交，侧栏同样收起（宽度 0、无页签），确认无其他页签场景不回归。仅固定页签场景也在真实 UI 中验证：从同源本地 UI 连接加载服务端 GUI 插件后，会话侧栏显示固定页签「设置阶段目标」，创建第三张 Pinpoint 表单（界面显示「设置阶段目标」与 Pinpoint 两个页签并选中 Pinpoint），填写「仅固定页签场景真实浏览器验证」提交后 Pinpoint 页签消失、`#review-panel` 收起为 `aria-hidden="true"`、宽度 0；手动重新打开侧栏后固定页签「设置阶段目标」仍可见、`aria-selected="true"` 且可选。临时会话与临时文件已清理，浏览器中保存的认证信息已清除。

## 六、已知限制

- 和官方 Question 一样，待处理表单是托管服务里的运行时请求：页面刷新不影响，但托管服务重启、插件重载或工具调用被中断会结束本次评审；Agent 需要重新调用 `pinpoint`。没有跨会话的评审历史，历史留在会话的工具调用记录里。
- 内置 GUI 插件在 Web UI 始终运行；若在全局配置里禁用 `pinpoint-tool`，模型就看不到 `pinpoint` 工具。
- 批注粒度是“整点批注 + 所选文字引用批注 + 图表行级/整图批注 + 总体意见”，不做直接改写原文；所选文字以文本引用保存，不保存字符偏移，也不支持跨要点的选区（选区必须落在同一个要点正文内）；图表源码视图只读，不提供直接编辑。
- 工具调用会阻塞模型的回合，用户读多久都等多久（不设自动超时，避免把阅读掐断）；用户不提交时只能取消评审或停止这次调用。
- 选择题目前提供单选/多选选项、可选推荐答案与一个自定义自由文本答案，不含选项级富文本或“其他”之外的附加条件；推荐选项不会自动预选。插件加载时移除官方 `question`，只保留 `pinpoint` 作为提问/评审入口；禁用 `pinpoint-tool` 即恢复。
- Mermaid 由共享 Pele 渲染器负责，支持 Mermaid 兼容的子集而不是 Mermaid.js 全部语法/扩展；元素到源码行的映射按图表类型做启发式解析（流程图/时序图/状态图/类图/ER 已验证，其余类型尽量按 id/标签或整图回退），一行定义多个元素时共享该行批注；不支持或解析失败的源码回退为代码块。图表是只读评审内容，不支持直接拖拽节点或改图；超宽图在卡片内横向滚动并可通过最大化视图缩放/平移；自动配色是按元素角色/顺序的默认值，不读取或改写模型源码。
- 依赖官方 `session.form` 的表单字段校验与公开事件载荷；升级官方 OpenCode 后应复核 `form.created`/`form.replied`/`form.cancelled` 的形状与 `session.form.create` 行为（与服务端插件的 `pinpoint-tool` 单测和手动验收一起看）。服务端插件创建的表单事件目前不带 `location`，窗口为此保留了原始事件监听 + `form.sync` 兜底；若官方修正事件携带 `location`，该兜底不会造成额外请求。
