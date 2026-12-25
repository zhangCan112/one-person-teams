# Pinpoint

Agent 通过工具 `pinpoint` 把方案或长文本按要点交给用户逐点评审，也可用选择题要点（单选/多选，带可选推荐答案和始终可用的“其他”自由输入）收集答案：会话里打开原生评审面板，用户可就纯文本要点逐点点「同意」或对整点写批注，可在要点正文里选中一行/一段文字添加引用批注，也可对 Mermaid 图表切换只读源码、点击元素或源码行做行级批注、点击空白处标注整图（图表自动配色），再填总体意见并选择剩余未批注要点的含义，提交或取消后把结构化反馈返回给模型。由内置 GUI 插件 `apps/gui-plugins/src/pinpoint` 与自带服务端插件 `plugins/pinpoint-tool` 两半实现，经官方公开的 `session.form` 请求连接。决定见 `docs/adr/0010-pinpoint-review-panel.md`。

## 入口

- 工具：`pinpoint`，由服务端插件 `plugins/pinpoint-tool` 注册（Code Mode，命名空间 `pinpoint`，权限动作仍是 `pinpoint`，目录短描述见 `plugins/pinpoint-tool/review.ts` 的 `PINPOINT_SHORT_DESCRIPTION`）；只在顶层会话可用，子会话与自动化调用被拒绝；插件加载时移除官方 `question`，只保留 `pinpoint`，禁用插件即恢复
- 侧栏页签：会话侧栏 `pinpoint:review` 面板，每个待处理表单一个 `pinpoint:<formID>` 页签（`width: 560`、`transient`、`closeSideOnLastTab: true`）；收到新表单自动打开
- 输入框上方胶囊：`pinpoint` 的 `ComposerPill`，有待处理表单时显示，按草稿显示批注/作答/同意计数；多个待处理表单时列出
- 命令面板：`pinpoint.open`（打开待评审 → 最新一份）
- 自动同步：`scripts/bundled-plugins.ts` 的 `BUNDLED_PLUGINS` 含 `pinpoint-tool`

## 代码地图

- `plugins/pinpoint-tool/index.ts` — 服务端入口：注册 `pinpoint` 工具，拒绝子会话/自动化，创建表单、等待结果并返回给模型
- `plugins/pinpoint-tool/review.ts` — 工具描述与 JSON Schema、输入校验与要点 id 生成、`feedback` JSON 解析（含图表目标与逐点同意）、目标快照校验、给模型的结果摘要与格式化
- `plugins/pinpoint-tool/mermaid.ts` — 纯逻辑：扫描 Markdown 里的 Mermaid 围栏，供服务端校验 `diagram.block/line` 与摘要定位源码行
- `plugins/pinpoint-tool/forms.ts` — 创建 `session.form` 输入的载荷构造、等待结果（`form.replied`/`form.cancelled` 事件订阅、立即读取与独立低频轮询兜底，单次读取卡住不阻塞另一条路径 + 中断取消）
- `apps/gui-plugins/src/pinpoint/index.ts` — 内置插件声明：图标、文案、会话级 `drafts` 存储 schema
- `apps/gui-plugins/src/pinpoint/codec.ts` — 从表单 `metadata` 收窄评审快照、批注计数、构造 `answer.feedback` JSON
- `apps/gui-plugins/src/pinpoint/drafts.ts` — 草稿读取、空草稿、清理已结束评审的草稿
- `apps/gui-plugins/src/pinpoint/review-machine.ts` — 提交/取消生命周期状态机（attempt 防迟到结果）
- `apps/gui-plugins/src/pinpoint/renderer.tsx` — 面板注册（`transient`、`closeSideOnLastTab`）、会话挂载/重连时的表单同步、自动打开/通知、草稿清理、胶囊、命令
- `apps/app/src/runtime/server/data.ts` — 窗口宿主数据层：对不带 `location` 的原始 `form.created` 事件，按事件自己的 `sessionID` 调用 `session.form.invalidate` + `form.sync`（不依赖当前路由会话，也不限 Pinpoint）
- `apps/gui-plugins/src/pinpoint/panel.tsx` — 评审面板：要点卡片与就地批注编辑器、纯文本要点「同意」、选择题选项/推荐答案/自定义输入、总体意见、固定操作栏；用 `MarkdownProvider codeBlocks` 把 mermaid 围栏交给 `PinpointMermaid`，批注卡支持元素/行 meta
- `apps/gui-plugins/src/pinpoint/mermaid-block.tsx` — Pinpoint Mermaid 卡片：Pele 渲染、图表/源码切换、最大化、点击元素/源码行/空白处批注、高亮与响应式宽度
- `apps/gui-plugins/src/pinpoint/mermaid-source.ts` — 纯函数：Mermaid 围栏扫描、元素描述→源码行映射（flowchart/sequence/state/class/er + 通用回退）
- `apps/gui-plugins/src/pinpoint/diagram-dom.ts` — 标记 SVG 可交互元素与源码行、分配 `data-pp-tone` 调色、边命中路径与批注高亮
- `apps/gui-plugins/src/pinpoint/diagrams.ts` — `diagramWidth`：按正文栏宽计算显示宽度（窄图原尺寸、略宽缩到栏宽、超宽保持 ≥85% 比例）
- `apps/gui-plugins/src/pinpoint/styles.css` — 面板样式（用 `--v2-*` 令牌，随主题切换；含 Mermaid 卡片、源码视图、自动调色板与 `--pele-*` 变量映射）
- `apps/gui-plugins/src/pinpoint/i18n/en.ts`、`apps/gui-plugins/src/pinpoint/icons/pinpoint.svg` — 英文源文案与自定义图标
- `apps/app/src/runtime/plugin/transient-panel-machine.ts` — 通用 opt-in 面板 transient 清理状态机（最后页签离开收起侧栏、同面板剩余页签选中、会话隔离）
- `apps/app/src/runtime/plugin/new-tab-machine.ts` — New tab 生命周期与无其他已存页签时收起侧栏
- `apps/app/src/runtime/plugin/panels.tsx` — 会话侧栏页签 region：将列表变化与 transient 清理接入两个状态机
- `apps/app/src/runtime/plugin/host-layout-machine.ts` — `open-for-panel`/`open-user` 侧栏归属与面板状态选择
- `apps/app/src/runtime/plugin/host-apis.tsx` — `Layout` 宿主 API 与页签打开/关闭/归属接线
- `apps/plugin/src/gui/registries.ts` — `Panel` 与 `PanelTab` 公共类型和 `closeSideOnLastTab` TSDoc
- `apps/gui-plugins/README.md` — `Panel.closeSideOnLastTab` 指南说明

## 数据

- 官方表单 `session.form`：工具调用创建，`metadata` 为 `{ kind: "pinpoint", version: 1, summary?, points: [{ id, title?, content, choices? }] }`；`choices` 是 `{ multiple, options: [{ id, label, description?, recommended? }] }`（`recommended: true` 标记可选的推荐答案）；`fields` 只有一个隐藏字符串字段 `feedback`
- 用户提交：界面调 `session.form.reply`，`answer.feedback` 是 JSON 字符串 `{ version: 1, annotations: [{ pointId, comment, quote?, diagram?: { block, line?, id?, label?, kind? } }], answers?: [{ pointId, selected, custom? }], agreed?: string[], overall?, unannotated: "undecided" | "agreed" }`；同一要点可有多条批注（整点批注不带 `quote`/`diagram`，所选文字批注带 `quote`（≤1000 字符），图表批注带 `diagram`：`block` 是 1 起的 Mermaid 块序号，`line` 是 1 起源码行（省略=整图），`id`/`label`/`kind` 是元素信息）；`agreed` 是逐点同意的纯文本要点 id（与批注独立，可并存）；服务端按不可变快照校验 `block`、`line` 与 `agreed` 目标；`answers` 按要点顺序，`selected` 是选项 id（按选项顺序），`custom` 是自定义答案（≤2000 字符），空答案不提交；取消调 `session.form.cancel`
- 事件：`form.replied`/`form.cancelled` 与带 `location` 的 `form.created` 由公开事件流与 `ServerRef.data.session.form` 维护；服务端插件创建的 `form.created` 不带 `location`（共享数据层会忽略），窗口宿主的 `createDesktopData` 另听原始 `form.created`，对任意会话（包括当前未路由但仍在后台运行的会话）调用 `invalidate` + `form.sync` 拉取表单；会话挂载/重连时 `renderer.tsx` 也会 `form.sync`
- 窗口持久化：`Store.session` 的 `drafts` 键，形状 `{ reviews: { [formID]: { overall, points, selections?, answers?, agreed?, unannotated } } }`，`selections[pointID]` 为 `{ id, quote, comment, diagram? }[]`（`diagram` 可选，触发图表批注），`answers[pointID]` 为 `{ selected, custom, customSelected }`，`agreed[pointID]` 为布尔值；`selections`、`answers`、`agreed` 可选以兼容旧草稿；提交/取消/表单消失后清理
- 服务端插件无存储、无 RPC；`pinpoint-tool` 不写插件 storage

## 状态机

- `apps/gui-plugins/src/pinpoint/review-machine.ts` — 编辑/发送中/已解决/已释放；提交与取消都带 attempt，失败回到编辑并保留错误，迟到结果被忽略
- 表单自身的生命周期在官方托管服务；窗口只根据 `data.session.form.list` 推导待处理评审

## 规则

- 改界面代码前读 `apps/gui-plugins/AGENTS.md` 与 `apps/app/AGENTS.md` 的 Solid、本地化、字体与滚动规则；只 import 公开 SDK 与工作区 UI 包，不引 `@/` 或 `@opt-harness/app`
- 改服务端插件前读 `plugins/pinpoint-tool/README.md` 与 ADR 0010：只用官方公开 `session.form` 与事件流，不引入自定义 RPC 或插件存储
- **未批注 ≠ 同意**：默认 `unannotated: "undecided"`，用户可在底部显式改为 `agreed`；纯文本要点的逐点同意是独立显式状态（草稿 `agreed[pointID]`、反馈 `agreed[]`），与批注互不影响；`recommended` 只是推荐选项，界面不自动预选，仍提交普通 `answers`；取消和中断返回 `cancelled`，摘要明确不能当作批准
- 不设自动超时；只在用户点取消或 `context.signal` 中断时取消表单；取消调用前不传已中断的 signal
- 待处理表单是托管服务里的运行时请求：刷新页面不丢，但托管服务重启、插件重载或工具调用被中断会结束本次评审，需要 Agent 重新调用 `pinpoint`；没有跨会话的评审历史，历史留在会话的工具调用记录里。
- `transient` 面板在表单加载完成前保留隐藏的已存页签，避免刷新后表单还没同步就被清理；自动打开用 `opened` 集合记录，用户手动关掉页签后不反复弹开
- 提交反馈或取消表单后页签从 `list` 消失，宿主 transient 清理将其从已存页签移除；若它是该面板最后一个已存页签且该会话侧栏打开，`apps/app/src/runtime/plugin/transient-panel-machine.ts` 的通用状态机发出收起侧栏效果（无论是否还有其他非固定已存页签、无论当前选中哪个页签；其他已存页签保留，固定页签如阶段目标不算已存页签；New tab 和原本关闭的侧栏不强行收起）；若仍有其他待处理 Pinpoint 页签，保持侧栏打开并选中下一个 Pinpoint 页签；`183b6c8` 的无其他已存页签/仅固定页签/New tab 既有行为由 `new-tab-machine.ts` 继续覆盖；手动关闭普通页签不走 transient 自动清理路径
- 不要依赖共享数据层把服务端插件创建的 `form.created` 写进 store（事件无 `location`）；`apps/app/src/runtime/server/data.ts` 的原始 `form.created` 兜底负责实时发现当前未路由/后台会话里的 Pinpoint 表单，删掉它会让这类会话上的工具调用一直等不到评审面板
- 依赖官方 `session.form` 的表单字段校验与 `form.created`/`form.replied`/`form.cancelled` 事件载荷；升级官方 OpenCode 后要复核契约形状和 `session.form.create` 行为
- 评审快照不可变，批注按要点 id 对应；修订由 Agent 再次调用 `pinpoint`，不要引入原 pinpoint 的 master 标记协议
- 选中文字批注从 `.pp-point-content[data-point-id]` 内的浏览器选区捕获（只认完全落在同一要点内的选区），保存规范化后的纯文本引用，不保存字符偏移；浮动按钮 `批注所选` 由选区矩形相对面板定位，选区折叠、滚动或点击别处收起；多条引用批注 + 一条整点批注同属该要点
- 选择题：单选时选其他会清空选项、选选项会取消其他（保留已输入文本但不提交）；多选时其他可与选项并存，`customSelected` 决定是否提交自定义文本；输入非空自定义答案会自动切到其他。已作答的选择题算已处理（进度条与未批注/未作答计数），点击“其他”的 radio/checkbox 或直接在文本域输入都算切换。推荐选项带「推荐」徽标与「同意推荐」快捷选中，不自动预选
- Mermaid 图表：`panel.tsx` 用 `MarkdownProvider codeBlocks` 接管 `mermaid` 围栏，不改共享 Markdown 组件；`mermaid-block.tsx` 调用共享 `renderMermaidSvg` 与 `diagram-preview`，源码视图只读并显示原始行号，点击源码行/图表元素/空白处分别创建或聚焦行级/整图批注（同一 `block`+`line` 共用卡片）。**标注绝不改写 Mermaid 源码**：只新增 DOM 属性（`data-pp-element`、`data-pp-line`、`data-pp-tone`、命中路径），目标元数据存草稿并在提交时由服务端 `validateFeedbackTargets` 按快照核对；无效 Mermaid 源码回退为共享 Markdown 代码块，图表只读、不提供拖拽改图。
- 图表配色与映射：`diagram-dom.ts` 按元素角色/顺序写 `data-pp-tone`（流程节点蓝、判断琥珀、数据青、起止绿、子程序紫；时序参与者循环蓝/紫/青/琥珀/玫红；注释暖黄、子图灰蓝；类图紫、ER 实体青），CSS 用 `color-mix` 随明暗主题自适应；`mermaid-source.ts` 解析块和元素→行映射（flowchart/sequence/state/class/er，其他类型按 id/标签回退整图），纯函数单测覆盖重复块、多行元素、源码保留；SVG 文本选中仍走正文引用批注
- 要点 Markdown 中的文件链接与行内文件路径沿会话屏幕的 Markdown 上下文交给 `ctx.links`，由文件插件在当前会话打开新的侧栏文件页签，Pinpoint 页签保留；`panel.tsx` 的嵌套 `MarkdownProvider` 只覆盖 `codeBlocks`，`openLocalFile` 未传入时继承父级（`apps/session-ui/src/context/markdown.tsx`）
- 改完界面代码后跑根 `bun run typecheck`、`bun run test`、`bun run lint`；改 `plugins/pinpoint-tool` 后跑该插件的 test/typecheck 并 `bun run plugins:sync`；停用服务端插件在全局配置 `plugins` 加 `-pinpoint-tool`

## 官方对应

- 无官方对应；底层表单请求复用与官方 Question 工具相同的公开 `session.form` 机制与 `form.*` 事件，界面面板为 One Person Teams 自有内置插件
- 参考项目 `E:\pinpoint-skill`（只读调研）：借鉴阻塞等待、未批注语义、防静默丢失与固定提交区，不照搬其 Flask 页面与 master 标记协议

## 测试

- `plugins/pinpoint-tool/review.test.ts` — 输入校验与要点/选项 id 生成、单选多选 `choices` 解析（含推荐答案校验）、反馈 JSON（含 `quote`、`diagram` 图表目标、同要点多条批注、`answers`、`agreed`）解析、快照目标校验、模型可见摘要（含元素/源码行/整图）与各类结果
- `plugins/pinpoint-tool/forms.test.ts` — 表单载荷契约、初始状态/事件/取消/中断等待行为
- `plugins/pinpoint-tool/mermaid.test.ts` — Mermaid 围栏扫描、块序号/行号与 CRLF/未闭合围栏约定
- `apps/gui-plugins/src/pinpoint/codec.test.ts` — 表单 metadata 收窄（含选择题与推荐选项）、整点/引用批注与作答/同意计数、推荐答案匹配、反馈载荷构造（含多条引用批注、图表目标、选择题答案/自定义答案与 `agreed`）、图表目标比较、草稿清理
- `apps/gui-plugins/src/pinpoint/mermaid-source.test.ts` — Mermaid 块解析、flowchart（子图/链式/重复边/`&` 分组/下划线 id）、sequence（帧/激活/注释）、state/class/ER 与通用回退的元素→源码行映射，且不修改原源码
- `apps/gui-plugins/src/pinpoint/diagrams.test.ts` — 图表宽度排版：窄图原尺寸、适宽图缩到栏宽、超宽图保持最小可读比例与异常测量
- `apps/gui-plugins/src/pinpoint/review-machine.test.ts` — 提交/取消生命周期、失败重试、迟到结果忽略、终态
- `apps/app/src/runtime/plugin/transient-panel-machine.test.ts` — 通用 opt-in transient 侧栏收起与其他已存页签保留、同面板下一 tab 选中、当前选中其他页签/原关闭侧栏/New tab/手动关闭/跨会话/遗留 key 边界（表驱动）；2026-12-16 已在真实 Web UI 用临时 Pinpoint 表单验证保留文件页签时提交反馈收起侧栏并可重新打开选中文件页签、无其他页签场景同样收起、仅固定页签「设置阶段目标」时提交后侧栏同样收起且重新打开仍保留固定页签（临时会话与认证信息已清理）
- `apps/app/src/runtime/plugin/new-tab-machine.test.ts` — 无其他已存页签、仅固定页签与 New tab 既有行为
- `apps/app/src/runtime/plugin/host-layout-machine.test.ts` — 侧栏归属与面板状态
