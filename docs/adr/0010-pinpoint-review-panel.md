---
status: accepted
date: 2026-12-15
---

# Pinpoint：内置 GUI 评审面板 + 自带工具插件，经官方 session.form 连接

One Person Teams 内置 Pinpoint 能力：Agent 通过工具 `pinpoint` 把方案/长文本按要点交给用户逐点评审，用户批注后把结构化反馈返回给 Agent，供其修订并继续工作（首先是阶段目标交接计划）。实现为内置 GUI 插件 `apps/gui-plugins/src/pinpoint`（侧栏宽页签 + 输入框上方胶囊）和自带服务端插件 `plugins/pinpoint-tool`（注册工具 `pinpoint`），两者只通过官方公开的 `session.form` 请求通道连接。调研与实测见 [pinpoint](../pinpoint.md)。

## 背景

用户需要一种类似 Question 工具、但针对方案/长文本逐点评审的内置能力：Agent 阻塞等待，用户逐点加备注/批注，提交后 Agent 拿到结构化意见继续修改。用户明确要求 UI 与交互做好，不照搬之前 `E:\pinpoint-skill` 的外挂 Flask 页面。后续阶段目标交接需要先把生成的交接计划（交接简报 + 阶段列表）交给用户用 Pinpoint 评审，再根据反馈继续生成或修改。

## Considered Options

- **只做内置 GUI 插件。** 被否决：内置 GUI 插件只在窗口里运行，无法向托管服务注册工具；`apps/` 之外必须有服务端插件，因此采用 `goal`（内置界面）+ `goal-tool`（服务端工具）的同构做法。
- **照搬原 pinpoint 的 master markdown + 标记行 + baseline/LCS 重锚 + consume/export。** 被否决：这些协议是为“Agent 在用户批注期间直接编辑同一篇文档”设计的；内置工具每次调用是一份不可变快照，修订就是再次调用传新版本。没有文件编辑，就没有位置锚漂移、孤儿批注和重锚，也不必引入 `.pinpoint/` 目录、CLI 和本地服务。
- **做双半自定义插件（服务端 + `./gui-experimental` 界面代码包），走自己的 RPC 与存储。** 被否决：界面只能用公开 GUI SDK 并需要构建打包同步，不是内置 GUI 插件；而官方 `session.form` 已提供与 Question 相同的待处理请求生命周期、事件、回复和取消，不需要另存一份请求状态或依赖 RPC 落在同一实例。
- **改 `apps/app` 的请求模型，把 Pinpoint 做成接管输入区的 composer dock。** 被否决：宿主不得认识插件内部 kind；问卷式 dock 空间也放不下长方案阅读。宽侧栏页签 + 胶囊已足够，且不改宿主代码。
- **不阻塞的工具（先返回 later 再靠用户消息推进）。** 被否决：用户提交后不应再回聊天说“继续”；阻塞式调用是 Question 与 relay ask_user 的共同经验。
- **把未批注要点默认当成同意。** 被否决：这是参考项目早期被用户反馈修正过的问题。面板底部显式选择 `undecided`（默认）或 `agreed`，摘要里再次强调未表态不是批准。
- **加自动超时。** 被否决：用户阅读方案需要时间，短超时会把人从审阅中掐断；只在用户停止调用或取消评审时结束。

## Consequences

- `scripts/bundled-plugins.ts` 的 `BUNDLED_PLUGINS` 增加 `pinpoint-tool`，启动时同步到全局插件目录；根 `package.json` 的 `typecheck`、`test` 纳入该插件。
- `apps/gui-plugins/src/renderer.ts` 注册内置插件 `pinpoint`；它声明会话级 `drafts` 存储保存草稿。`apps/app`、`apps/plugin` 无改动。
- 所有会话（顶层、非自动化）里模型都能看到 `pinpoint` 工具；子会话与自动化调用被拒绝。要彻底关掉需在全局配置 `plugins` 里加 `-pinpoint-tool`。
- 待处理请求随官方表单生命周期消失：刷新页面可恢复，托管服务重启/插件重载/工具调用中断会结束评审，不做持久化恢复与历史记录。
- 批注粒度为一个要点一条整点批注 + 多条所选中文字引用批注（`annotations[].quote`，仅保存引用文本，不做字符偏移或跨要点选区）+ 一条总体意见，不做直接改写原文或原有标记协议；以后要做更细的锚点可在不可变快照上追加字段，不需要引入 master 文档。
- 扩展：要点可通过 `choices` 成为单选/多选问题（`metadata.points[].choices`），界面始终提供“其他”自由输入，答案放在反馈的 `answers` 数组；文本要点与 `answers` 可混合在一个评审里。Pinpoint 插件加载时移除官方 Question，只保留 `pinpoint` 作为提问/评审入口；禁用 `pinpoint-tool` 即恢复。
- 扩展：要点 Markdown 支持 ` ```mermaid ` 围栏图。Pinpoint 通过 `MarkdownProvider codeBlocks` 接管 Mermaid 围栏，复用共享 `renderMermaidSvg`（Pele）与 `diagram-preview`（最大化缩放/平移），自绘卡片提供：按栏宽测量排版（宽图保持最小可读比例并横向滚动）、自动分角色主题配色、只读源码↔图表切换、点击节点/连线/参与者/消息/注释/子图或源码行进行同一行级目标的批注、点击空白处标注整图。草稿与反馈新增可选 `diagram: { block, line?, id?, label?, kind? }`；服务端按不可变快照校验块序号与行号，源码视图和标注 UI 永不改写原始 Mermaid 文本。模型只提供语义化 Mermaid 源码，不注入 HTML/CSS 或颜色/样式覆盖，外观由界面主题决定。
- 扩展：纯文本要点有独立于批注的逐点「同意」（草稿 `agreed[pointID]`、反馈 `agreed`），底部全局未批注开关只作用于其余要点；选择题选项可带可选 `recommended` 标记，界面提供一键同意推荐但不自动预选；`agreed` 与 `recommended` 分别按不可变快照校验。
- 沿用 `session.form` 公开契约（`metadata.kind = "pinpoint"`、隐藏字段 `feedback` 的 JSON 字符串、`form.created/replied/cancelled` 事件）；升级官方 OpenCode 后需复核这一契约。
