# pinpoint-tool

One Person Teams 自带的 Pinpoint 评审工具：让模型把方案或长文本按要点交给用户逐点批注或逐点同意，或就单选/多选问题收集答案与自由输入，并把用户的结构化反馈返回给模型。选择题可带可选推荐答案，Mermaid 图表支持源码/图表切换、元素级和整图批注。它是一个只有服务端一半的自定义插件，由官方 OpenCode 托管服务加载；界面是同一时间加入的内置 GUI 插件 `apps/gui-plugins/src/pinpoint`。

## 行为

- 模型调用 `pinpoint({ title, summary?, points: [{ id?, title?, content, choices? }] })`。
- 输入校验：`title` 非空、至多 200 字；`summary` 至多 1000 字；`points` 1–50 个；`id` 可省略（按顺序补 `p1`、`p2`…，避开显式 id 与重复），至多 64 字符；`content` 非空、单点至多 20000 字、总计至多 100000 字。`choices` 可选：`{ multiple?, options: [{ id?, label, description?, recommended? }] }`，`multiple` 默认 `false`，至多 20 个选项；选项 `id` 可省略（自动补 `o1`、`o2`… 并避开显式 id），`label` 必填、至多 200 字，`description` 至多 1000 字，`recommended: true` 可选地标记推荐答案（单选至多一个，多选可多个）。界面始终为选择题提供“其他”自定义文本答案，模型不需要添加 Other 选项。
- 纯文本要点可逐点「同意」（与批注独立）；选择题用推荐选项与「同意推荐」一键选中，推荐不会自动预选。
- `content` 按 Markdown 渲染，支持 ` ```mermaid ` 围栏图（如流程图、时序图）：Pinpoint 图表卡片用共享 Pele 渲染，自动套用随明暗主题变化的分角色配色；宽图保持可读比例并可横向滚动；右上角按钮可在「图表 / 源码」间切换并最大化缩放；点击图中元素或源码行可加行级批注，点击图表空白处可标注整图。模型只需要提供语义化的 Mermaid 源，不要嵌入原始 HTML/CSS 或 Mermaid 颜色/样式覆盖；图表外观由界面主题决定。
- 插件通过官方公开的 `session.form.create` 创建一张待处理表单：`metadata` 携带 `kind: "pinpoint"`、`version: 1`、可选 `summary` 与要点快照；`fields` 只有一个隐藏字符串字段 `feedback`，界面提交的 `answer.feedback` 是 JSON 字符串。
- 工具阻塞等待 `form.replied` / `form.cancelled`，同时立即读一次表单详情并每 2 秒轮询兜底；事件订阅与轮询都不依赖某一次读取完成，单次读取卡住或事件流断掉时另一条路径仍能结束等待；调用被停止时取消表单并返回“已取消”，不把中断当成同意。不设自动超时。
- 反馈 JSON 形状：`{ version: 1, annotations: [{ pointId, comment, quote?, diagram?: { block, line?, id?, label?, kind? } }], answers?: [{ pointId, selected: string[], custom? }], agreed?: string[], overall?, unannotated: "undecided" | "agreed" }`。同一要点允许多条批注：整点批注、带 `quote`（用户选中的文字，≤1000 字符）的引用批注，以及带 `diagram` 的图表批注（`block` 为要点内第几张 Mermaid 图、1 起；`line?` 为源码行号、1 起，省略表示整图；`id?`/`label?`/`kind?` 为元素信息，如节点 `A` / `需求` / `node` 或消息 `i0` / `提交批注` / `message`）；共至多 100 条。`agreed` 是逐点同意的纯文本要点 id（与批注独立，可并存）；服务端按不可变快照校验 `diagram.block`、`diagram.line` 与 `agreed` 目标，越界、未知要点或把选择题标为同意都会作为无效反馈返回。选择题每个要点最多一条答案：`selected` 是选中的选项 id，`custom` 是自定义答案（≤2000 字）。服务端校验后把批注、答案与逐点同意映射回要点，返回给模型：总体意见、逐条批注（带要点 id、标题，引用批注附 `Quote: "…"`，图表批注附 `Diagram N · line L · 元素`/`whole diagram` 与 `Source: 对应 Mermaid 源码行`）、选择题答案（带 `Selected: 选项标签 [id]` 与 `Custom: …`）、逐点同意（`Agreed (N)`）、未批注要点，以及用户对剩余未批注要点选的是“未表态”还是“同意”。
- 只在顶层会话可用；子会话、自动化调用被拒绝。走默认 Code Mode（命名空间 `pinpoint`，权限动作仍是 `pinpoint`），目录显示短描述 `Use when you want the user to answer questions or review a plan, proposal, or any long text point by point.`，完整描述与 schema 按需 `search`。
- 加载时从工具注册表移除官方 `question`，只保留 `pinpoint` 作为提问/评审入口；禁用本插件（`-pinpoint-tool`）即恢复。
- 不存任何插件状态、不注册 RPC；表单随工具调用结束消失（与官方 Question 工具相同）。

## 文件

| 文件 | 作用 |
| --- | --- |
| `index.ts` | 插件入口：注册 `pinpoint` 工具，接入官方 `session.form` 与事件流 |
| `review.ts` | 纯逻辑：工具描述与 JSON Schema、输入校验与要点/选项编号、反馈解析与目标校验、给模型的摘要与各类结果 |
| `mermaid.ts` | 纯逻辑：扫描 Markdown 里的 Mermaid 围栏（与界面源码视图共用行号约定），供校验和摘要定位源码行 |
| `forms.ts` | 表单创建输入构造、等待表单结果（事件订阅 + 立即读取 + 独立轮询兜底 + 中断取消） |
| `review.test.ts`、`forms.test.ts`、`mermaid.test.ts` | 上述纯逻辑的单测 |

## 开发与安装

```
bun run --cwd plugins/pinpoint-tool test
bun run --cwd plugins/pinpoint-tool typecheck
```

不用手动安装：UI 托管进程和开发服务器启动时会确保本插件装在全局插件目录 `~/.config/opencode/plugins/pinpoint-tool`，并且和仓库源码一致（见 `scripts/bundled-plugins.ts`）。要手动重新同步：`bun run plugins:sync`。

要关掉：在全局配置的 `plugins` 里加 `-pinpoint-tool`。

决定见 `docs/adr/0010-pinpoint-review-panel.md`。
