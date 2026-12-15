# Pinpoint

Agent 通过工具 `pinpoint` 把方案或长文本按要点交给用户逐点评审，也可用选择题要点（单选/多选，带始终可用的“其他”自由输入）收集答案：会话里打开原生评审面板，用户可就整点写批注，也可在要点正文里选中一行/一段文字添加引用批注，再填总体意见并选择未批注要点的含义，提交或取消后把结构化反馈返回给模型。由内置 GUI 插件 `apps/gui-plugins/src/pinpoint` 与自带服务端插件 `plugins/pinpoint-tool` 两半实现，经官方公开的 `session.form` 请求连接。设计与调研见 `docs/pinpoint.md`，决定见 `docs/adr/0010-pinpoint-review-panel.md`。

## 入口

- 工具：`pinpoint`，由服务端插件 `plugins/pinpoint-tool` 注册（Code Mode，命名空间 `pinpoint`，权限动作仍是 `pinpoint`，目录短描述见 `plugins/pinpoint-tool/review.ts` 的 `PINPOINT_SHORT_DESCRIPTION`）；只在顶层会话可用，子会话与自动化调用被拒绝
- 侧栏页签：会话侧栏 `pinpoint:review` 面板，每个待处理表单一个 `pinpoint:<formID>` 页签（`width: 560`、`transient`）；收到新表单自动打开
- 输入框上方胶囊：`pinpoint` 的 `ComposerPill`，有待处理表单时显示，有批注时显示数量；多个待处理表单时列出
- 命令面板：`pinpoint.open`（打开待评审 → 最新一份）
- 自动同步：`scripts/bundled-plugins.ts` 的 `BUNDLED_PLUGINS` 含 `pinpoint-tool`

## 代码地图

- `plugins/pinpoint-tool/index.ts` — 服务端入口：注册 `pinpoint` 工具，拒绝子会话/自动化，创建表单、等待结果并返回给模型
- `plugins/pinpoint-tool/review.ts` — 工具描述与 JSON Schema、输入校验与要点 id 生成、`feedback` JSON 解析、给模型的结果摘要与格式化
- `plugins/pinpoint-tool/forms.ts` — 创建 `session.form` 输入的载荷构造、等待结果（初始读取 + `form.replied`/`form.cancelled` 事件 + 低频轮询兜底 + 中断取消）
- `apps/gui-plugins/src/pinpoint/index.ts` — 内置插件声明：图标、文案、会话级 `drafts` 存储 schema
- `apps/gui-plugins/src/pinpoint/codec.ts` — 从表单 `metadata` 收窄评审快照、批注计数、构造 `answer.feedback` JSON
- `apps/gui-plugins/src/pinpoint/drafts.ts` — 草稿读取、空草稿、清理已结束评审的草稿
- `apps/gui-plugins/src/pinpoint/review-machine.ts` — 提交/取消生命周期状态机（attempt 防迟到结果）
- `apps/gui-plugins/src/pinpoint/renderer.tsx` — 面板注册、表单同步/自动打开/通知、草稿清理、胶囊、命令
- `apps/gui-plugins/src/pinpoint/panel.tsx` — 评审面板：要点卡片与就地批注编辑器、选择题选项/自定义输入、总体意见、固定操作栏；观察 Mermaid 就绪与面板宽度变化调用 `layoutDiagrams`
- `apps/gui-plugins/src/pinpoint/diagrams.ts` — 按正文栏宽测量 Mermaid SVG（窄图原尺寸、略宽缩到栏宽、超宽保持 ≥85% 比例并横向滚动），写入 `--pp-diagram-width`
- `apps/gui-plugins/src/pinpoint/styles.css` — 面板样式（用 `--v2-*` 令牌，随主题切换；含 Mermaid 图表卡片与 `--pele-*` 主题变量映射）
- `apps/gui-plugins/src/pinpoint/i18n/en.ts`、`apps/gui-plugins/src/pinpoint/icons/pinpoint.svg` — 英文源文案与自定义图标

## 数据

- 官方表单 `session.form`：工具调用创建，`metadata` 为 `{ kind: "pinpoint", version: 1, summary?, points: [{ id, title?, content, choices? }] }`；`choices` 是 `{ multiple, options: [{ id, label, description? }] }`；`fields` 只有一个隐藏字符串字段 `feedback`
- 用户提交：界面调 `session.form.reply`，`answer.feedback` 是 JSON 字符串 `{ version: 1, annotations: [{ pointId, comment, quote? }], answers?: [{ pointId, selected, custom? }], overall?, unannotated: "undecided" | "agreed" }`；同一要点可有多条批注（整点批注不带 `quote`，所选文字批注带 `quote`，至多 1000 字符）；`answers` 按要点顺序，`selected` 是选项 id（按选项顺序），`custom` 是自定义答案（≤2000 字符），空答案不提交；取消调 `session.form.cancel`
- 事件：`form.replied`/`form.cancelled` 与带 `location` 的 `form.created` 由公开事件流与 `ServerRef.data.session.form` 维护；服务端插件创建的 `form.created` 不带 `location`（数据层会忽略），窗口在 `renderer.tsx` 里另听原始 `form.created`，对 Pinpoint 表单调用 `invalidate` + `form.sync` 拉取；会话挂载/重连时也会 `form.sync`
- 窗口持久化：`Store.session` 的 `drafts` 键，形状 `{ reviews: { [formID]: { overall, points, selections?, answers?, unannotated } } }`，`selections[pointID]` 为 `{ id, quote, comment }[]`，`answers[pointID]` 为 `{ selected, custom, customSelected }`；`selections`、`answers` 可选以兼容旧草稿；提交/取消/表单消失后清理
- 服务端插件无存储、无 RPC；`pinpoint-tool` 不写插件 storage

## 状态机

- `apps/gui-plugins/src/pinpoint/review-machine.ts` — 编辑/发送中/已解决/已释放；提交与取消都带 attempt，失败回到编辑并保留错误，迟到结果被忽略
- 表单自身的生命周期在官方托管服务；窗口只根据 `data.session.form.list` 推导待处理评审

## 规则

- 改界面代码前读 `apps/gui-plugins/AGENTS.md` 与 `apps/app/AGENTS.md` 的 Solid、本地化、字体与滚动规则；只 import 公开 SDK 与工作区 UI 包，不引 `@/` 或 `@opt-harness/app`
- 改服务端插件前读 `plugins/pinpoint-tool/README.md` 与 ADR 0010：只用官方公开 `session.form` 与事件流，不引入自定义 RPC 或插件存储
- **未批注 ≠ 同意**：默认 `unannotated: "undecided"`，用户可在底部显式改为 `agreed`；取消和中断返回 `cancelled`，摘要明确不能当作批准
- 不设自动超时；只在用户点取消或 `context.signal` 中断时取消表单；取消调用前不传已中断的 signal
- `transient` 面板在表单加载完成前保留隐藏的已存页签，避免刷新后表单还没同步就被清理；自动打开用 `opened` 集合记录，用户手动关掉页签后不反复弹开
- 不要依赖数据层把服务端插件创建的 `form.created` 写进 store（事件无 `location`）；删掉 `renderer.tsx` 的原始事件监听会让工具调用后界面一直等不到评审面板
- 评审快照不可变，批注按要点 id 对应；修订由 Agent 再次调用 `pinpoint`，不要引入原 pinpoint 的 master 标记协议
- 选中文字批注从 `.pp-point-content[data-point-id]` 内的浏览器选区捕获（只认完全落在同一要点内的选区），保存规范化后的纯文本引用，不保存字符偏移；浮动按钮 `批注所选` 由选区矩形相对面板定位，选区折叠、滚动或点击别处收起；多条引用批注 + 一条整点批注同属该要点
- 选择题：单选时选其他会清空选项、选选项会取消其他（保留已输入文本但不提交）；多选时其他可与选项并存，`customSelected` 决定是否提交自定义文本；输入非空自定义答案会自动切到其他。已作答的选择题算已处理（进度条与未批注/未作答计数），点击“其他”的 radio/checkbox 或直接在文本域输入都算切换
- Mermaid 图表：要点 Markdown 的 ` ```mermaid ` 围栏由共享 `apps/session-ui/src/components/markdown.tsx` 渲染成 SVG；Pinpoint 不改共享组件，只在 `styles.css` 映射 `--pele-*` 令牌、卡片表面与常显的最大化按钮，并由 `diagrams.ts` 写入显示宽度（`svg { width/min-width: var(--pp-diagram-width) }` 配合内联 `max-width:100%` 实现窄图居中、宽图横向滚动）。最大化/缩放/平移复用共享 `diagram-preview`；SVG 文本照常可选中引用批注。模型只提供语义化 Mermaid 源，不注入 HTML/CSS 或颜色/样式覆盖
- 改完界面代码后跑根 `bun run typecheck`、`bun run test`、`bun run lint`；改 `plugins/pinpoint-tool` 后跑该插件的 test/typecheck 并 `bun run plugins:sync`；停用服务端插件在全局配置 `plugins` 加 `-pinpoint-tool`

## 官方对应

- 无官方对应；底层表单请求复用与官方 Question 工具相同的公开 `session.form` 机制与 `form.*` 事件，界面面板为 One Person Teams 自有内置插件
- 参考项目 `E:\pinpoint-skill`（只读调研）：借鉴阻塞等待、未批注语义、防静默丢失与固定提交区，不照搬其 Flask 页面与 master 标记协议

## 测试

- `plugins/pinpoint-tool/review.test.ts` — 输入校验与要点/选项 id 生成、单选多选 `choices` 解析、反馈 JSON（含 `quote`、同要点多条批注、`answers`）解析、模型可见摘要与各类结果
- `plugins/pinpoint-tool/forms.test.ts` — 表单载荷契约、初始状态/事件/取消/中断等待行为
- `apps/gui-plugins/src/pinpoint/codec.test.ts` — 表单 metadata 收窄（含选择题）、整点/引用批注与作答计数、反馈载荷构造（含多条引用批注与选择题答案/自定义答案）、草稿清理
- `apps/gui-plugins/src/pinpoint/diagrams.test.ts` — 图表宽度排版：窄图原尺寸、适宽图缩到栏宽、超宽图保持最小可读比例与异常测量
- `apps/gui-plugins/src/pinpoint/review-machine.test.ts` — 提交/取消生命周期、失败重试、迟到结果忽略、终态
