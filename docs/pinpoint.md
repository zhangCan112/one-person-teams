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
- `points`：1–50 个要点，每个有 `id?`、`title?`、`content`（Markdown）。
  - `id` 可省略，服务端按顺序补 `p1`、`p2`…，并避开显式 id 与重复；显式 id 只能由字母、数字、`.`、`-`、`_` 组成，至多 64 字符。
  - `content` 单点 ≥1 字符、≤20000 字符；所有要点合计 ≤100000 字符。
- 不合法的参数直接返回模型可读的错误，不创建表单、不等待用户。
- 工具描述说明何时使用（结构化方案/长文本需要用户逐点评审或批准）、如何拆要点、会阻塞到提交或取消、收到批注后如何修订并再次调用；快速选择题用官方 Question，工具可自行解决的事不要调用。
- `options.codemode = false`：作为直接工具暴露；`context.automation` 和子会话（`session.parentID`）调用被拒绝。

### 反馈载荷与语义

界面通过 `session.form.reply` 提交的 `answer`：

```json
{
  "feedback": "{\"version\":1,\"annotations\":[{\"pointId\":\"stage-1\",\"quote\":\"验收标准\",\"comment\":\"把这里写具体\"},{\"pointId\":\"stage-1\",\"comment\":\"整段再短一点\"}],\"overall\":\"总体方向可以\",\"unannotated\":\"undecided\"}"
}
```

- 每个要点最多允许一条“整点批注”（不带 `quote`）和多条“所选文字批注”（带 `quote`，即用户选中的文字，至多 1000 字符），外加一条可选总体意见；同一要点允许多条批注，按界面顺序返回。没有批注的要点仍是未表态，除非用户选了同意。
- `unannotated` 只能是 `undecided`（默认）或 `agreed`；面板底部的分段选择显式决定未批注要点的含义，未改成 `agreed` 时返回给模型的摘要会提醒“不要把未批注要点当作已批准”。
- 没有批注且选择全部同意时，主按钮显示为 “Approve all”；没有批注且仍是未表态时显示为 “Submit without notes”。
- 取消评审（`form.cancel`）与调用中断返回 `outcome: "cancelled"` 和“不要当作批准”的明确文案。
- 工具结果 `content` 给模型看的摘要包括：标题、总体意见、逐条批注（引用要点 id 与标题/序号）、未批注要点清单及其用户选择；`metadata` 含 `outcome`、`annotationCount`、`unannotated`。

### 界面设计

- **入口**：Agent 调用后，当前会话自动打开一个宽 560px、可拖拽调整的侧栏页签（`pinpoint:<formID>`，`transient`，表单结束后自动离开）；输入框上方出现 warning 色调的 “Pinpoint · N notes” 胶囊，点击重新打开；窗口失焦时按应用通知设置发一次系统通知。表单恢复加载前，已保存的页签保持隐藏，避免被 transient 清理提前丢掉。
- **面板结构**：
  - 顶部粘性头部：自定义准星图标 + `PINPOINT REVIEW` 小标、标题、可选摘要、要点/批注数量与一条 2px 进度条。
  - 中间滚动文档区：编号要点纵向排布，不做厚重卡片盒；要点编号在左侧窄栏（批注后变成 accent 色），右侧是标题、Markdown 正文和就地批注区。未批注时只有一行低对比度的 “添加批注” 入口，点击后就地展开带浅 accent 底的整点批注编辑器并聚焦；已有草稿时直接展开显示；可移除。
  - **选中文字批注**：在任一要点正文里拖动选中一行、一个列表项或一段文字（支持跨该要点内的多个块，不能跨要点），选区附近浮出深色小按钮「批注所选」。点击后在要点下方新增一张引用批注卡：上半是带 accent 竖线的引用文字（最多 3 行，超出省略），下半是自动聚焦的批注输入框并可移除；可以针对一段文字多次选中、添加多条批注，也可以同时保留一条整点批注。引用只保存选中的文本本身（不做字符偏移锚定），快照不可变所以不会漂移；滚动或点击别处会收起浮动按钮。
  - 末尾是 “总体意见” 文本域。
  - 底部固定操作栏（不随内容滚走）：左侧批注计数，右侧未批注要点分段选择（原生 radio，支持键盘方向键）或 “All points annotated” 状态；其下是取消评审（有草稿时用应用确认对话框）与主按钮；提交失败/超时在操作栏内显示错误并保留草稿。
  - 所有要点都批注完后，分段选择隐藏，显示 “All points annotated”。
- **交互与可达性**：`Mod+Enter` 在面板任意位置提交；`Cancel` 是普通按钮；所有图标按钮/输入框有 `aria-label`；使用应用字体、颜色令牌与明暗主题；窄于 520px 时收紧边距并隐藏分段选择的小标签；动效只用 100–220ms 的 ease-out 自定义曲线与按压缩放，尊重 `prefers-reduced-motion`。
- **草稿**：按会话存 `Store.session` 的 `drafts`（`reviews[formID] = { overall, points, selections?, unannotated }`；`selections[pointID]` 是 `{ id, quote, comment }[]`），关页签或刷新不丢；提交成功、取消或在别处解决后自动清理；会话关闭时不保留视图状态。
- **不改宿主**：不使用官方问题卡片/请求浮层，因此 `apps/app` 与 `apps/plugin` 均不需要改动；评审期间输入框仍可用。官方 `message-timeline` 因存在待处理 form 仍会显示等待状态，这是通用行为。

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

## 六、已知限制

- 和官方 Question 一样，待处理表单是托管服务里的运行时请求：页面刷新不影响，但托管服务重启、插件重载或工具调用被中断会结束本次评审；Agent 需要重新调用 `pinpoint`。没有跨会话的评审历史，历史留在会话的工具调用记录里。
- 内置 GUI 插件在 Web UI 始终运行；若在全局配置里禁用 `pinpoint-tool`，模型就看不到 `pinpoint` 工具。
- 批注粒度是“整点批注 + 所选文字引用批注 + 总体意见”，不做直接改写原文；所选文字以文本引用保存，不保存字符偏移，也不支持跨要点的选区（选区必须落在同一个要点正文内）。
- 工具调用会阻塞模型的回合，用户读多久都等多久（不设自动超时，避免把阅读掐断）；用户不提交时只能取消评审或停止这次调用。
- 依赖官方 `session.form` 的表单字段校验与公开事件载荷；升级官方 OpenCode 后应复核 `form.created`/`form.replied`/`form.cancelled` 的形状与 `session.form.create` 行为（与服务端插件的 `pinpoint-tool` 单测和手动验收一起看）。服务端插件创建的表单事件目前不带 `location`，窗口为此保留了原始事件监听 + `form.sync` 兜底；若官方修正事件携带 `location`，该兜底不会造成额外请求。
