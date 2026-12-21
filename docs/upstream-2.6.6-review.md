# 上游 Web UI v2.6.3 → v2.6.6 适配检查与新功能清单

- 检查日期：2026-12-20
- 本机官方服务：`opencode v2.6.3`（`opencode --version` 确认；未鉴权时 `/api/info` 返回 401，浏览器侧由 UI 托管进程观察）
- 上游范围：标签 [`v2.6.3`](https://github.com/anomalyco/opencode/tree/v2.6.3) → [`v2.6.6`](https://github.com/anomalyco/opencode/tree/v2.6.6)，中间是 v2.6.4（2026-12-18）、v2.6.5（2026-12-19）、v2.6.6（2026-12-20）三个功能/修复版；更早的部分已在 [upstream-2.6.3-review.md](upstream-2.6.3-review.md) 评审，本篇不重复
- 本仓库策略不变：不合并上游代码，只按 [ADR 0001](adr/0001-hard-fork-web-ui-public-api-only.md) 重做有价值的部分
- 拷贝基线不变：`THIRD_PARTY_NOTICES.md` 仍为 `v2.4.5`；本轮按用户要求**未改**根 catalog、各工作区 `version`、`bun.lock` 和任何源码
- 调研方法：三个 release 的 notes 原文保存在 `%TEMP%\opencode\release-v2.6.{4,5,6}.md`；`openapi-diff.ts` 对比 `openapi-v2.6.3.json` 与 `openapi-v2.6.6.json`（缓存留在 `%TEMP%\opencode\`）；用 GitHub git trees（`tree-v2.6.3.json`、`tree-v2.6.6.json`，逐文件 SHA）对整棵源码树做路径/内容对照，再对 `packages/schema`、`packages/protocol`、`packages/core`、`packages/server`、`packages/client` 的关键文件做逐文件 diff；npm registry 查询 7 个 `@opencode/*` 包发布状态。注意 v2.6.0 起官方 Web UI 是 Rune/Rust 重写的 `packages/desktop`，原 `packages/app`、`packages/session-ui`、`packages/gui-plugins`、`packages/plugin` 的界面层已不在上游树里；v2.6.4–v2.6.6 的绝大多数改动（约 2000 个文件）在 `packages/desktop` 与官方桌面端，自有 Web UI 只能按公开 HTTP API 与自身 Solid 实现重做。

## 一、依赖与版本

- 7 个 `@opencode/*` 包（`ai`、`client`、`plugin`、`protocol`、`schema`、`theme`、`util`）在 npm 上都已发布 `2.6.4`/`2.6.5`/`2.6.6`，`latest` 为 `2.6.6`。
- 对齐状态：根 `package.json` catalog 与 6 个工作区包 `version`（`apps/app|ui|session-ui|gui-plugins|plugin|patchmark`）仍是 `2.6.3`，本机托管服务也是 `2.6.3`，所以**当前版本一致、不会触发 `scripts/host.ts` 的 `noteVersion` 告警**；官方最新是 `2.6.6`。本轮未做版本对齐（用户要求先不更新仓库）。
- 若以后升到 `2.6.6`：把 7 个 catalog 版本与 6 个工作区包 `version` 一起升到 `2.6.6` 并更新 `bun.lock`；`@opencode/plugin` 在依赖里继续保持 `workspace:*`（改回 `catalog:` 会让 `gui/*` 子路径解析失败）。最好与本机托管服务升级同步，避免仓库先升、服务端仍是 2.6.3 的临时不一致。
- 这次区间里 npm 包会顺带带来的变化：
  - `@opencode/client`：生成客户端/类型新增 `plugin.gui` 的 `include`/`revision` 输入、`experimental.generate.transcription` 的 `images` 输入、`experimental.job.cancel` 的 `quiet` 输入；`solid/data.ts` 仅两处小优化（session permission/form 列表为空且 store 里也为空时不再写入、避免唤醒 reader）。
  - `@opencode/protocol`：`groups/generate.ts` 只改描述；`groups/job.ts` 加 `CancelQuery`；`groups/plugin.ts` 加 `include`/`revision` 查询参数；`simulation/image.ts` 加 `ui.recording.finish` 能力（测试模拟面）。
  - `@opencode/schema`：只改 `generate.ts`（`TranscriptionRequest.images`）与 `plugin.ts`（`GuiFile`、`GuiBundle.files/filesError`）两个文件（见二）。
  - `@opencode/ai`：改了 `openai-chat.ts` 与 Anthropic/OpenAI/OpenCode 三个内置 catalog JSON（以及 `package.json`）；自有 Web UI 未直接运行时调用其协议实现，升级后靠 `bun run typecheck` 兜底。
  - `@opencode/plugin`：上游 `packages/plugin/src` 在区间内**没有任何变化**（只有 `AGENTS.md`、`README.md`、`package.json`、`gui-experimental/tsconfig.json`）；`apps/plugin` 预计无需像 2.6.3 那样补适配，但因未实际升级未验证。
- 上游 `packages/schema/src/config/flag.ts`、`session-event.ts`、`session-error.ts` 逐字节未变：本区间**没有新的 Config.experimental flag、事件或会话错误类型**。

## 二、服务端 API 差异（openapi v2.6.3 → v2.6.6 结构化比较）

方法与局限：`openapi-diff.ts` 只比路径/方法集合与 schema 顶层属性，**看不见查询参数变化、枚举值和深层嵌套**；参数级变化与事件/flag/错误形状由 `packages/protocol`、`packages/schema` 源码 diff 补齐（已确认 schema 仅 `generate.ts`、`plugin.ts` 变化，protocol 仅 `generate.ts`、`job.ts`、`plugin.ts`、`simulation/image.ts` 变化）。

校准点：operationId 217 → 217，component schemas 633 → 634。

### 新增端点（0 个）

- 没有新增、删除路径，也没有既有路径的方法集合变化。

### 参数级新增（openapi 顶层对比看不到，来自 protocol 源码 diff）

1. `POST /api/experimental/job/{id}/cancel`（`experimental.job.cancel`）新增可选查询参数 `quiet`（`BooleanFromString`，schema `Job.CancelQuery`，默认 false）：`quiet=true` 表示调用方自己会报告取消，服务端不再排队取消通知；`opencode run` 退出时静默取消持久 shell 用到了它。响应仍是 204，其余语义不变，属 experimental。
2. `GET /api/plugin/gui`（`plugin.gui`）新增可选查询参数 `include`（字面量 `"files"`）与 `revision`（字符串）：
   - 不带 `include=files` 时响应与 2.6.3 相同：Psychoscript `./gui-experimental` 清单描述符 `{ directory, manifest, revision, options }`。
   - 带 `include=files` 时，服务端遍历活动插件目录收集 UTF-8 文件（`plugin.toml`、`icons/*.svg`、`.js/.jsx/.ts/.tsx/.json/.html/.css/.wgsl`，排除 `.d.ts`、隐藏目录、`node_modules`、`target`，限制深度 16、最多 512 个文件、单文件 2 MiB、总计 16 MiB，检查符号链接不逃出目录）；超限时在响应里给 `filesError`。返回值里的 `revision` 变成 `sha256([清单 revision, 文件列表])`；若请求带的 `revision` 与之一致，只返回基础描述符与新 `revision`、不返回 `files`，否则返回 `files` 与 `revision`。文件数组按 `path` 排序。
   - 仍需活动插件导出受支持的 `./gui-experimental` 清单，否则 `PluginNotFoundError`；不改变 legacy `.cjs` 不受支持的事实。

### 新增 schema / 变更的 schema

- **新增 `Plugin.GuiFile`**：`{ path: string（相对插件目录、正斜杠，如 plugin.toml 或 init.js）, content: string（UTF-8 内容） }`。
- **`Plugin.GuiBundle` 新增可选字段**：`files?: Plugin.GuiFile[]`（仅 `include=files` 时给出）、`filesError?: string`（`include=files` 无法包含目录时给出，如超出文件数/字节上限）。
- **`Generate.TranscriptionRequest` 新增可选字段**：`images?: ImageFile[]`（按顺序提供视觉上下文的图片，给不支持图片输入的模型会报错）。对应描述更新为：支持音频输入能力的 chat 模型与 chat-completions 转写模型；专用转写模型支持 `timestamps`，chat 模型不支持；可选的 `images` 只被同时支持音频与图片输入的 chat 模型接受。
- **没有删除任何 schema 或字段，没有破坏性 API 变更**；`SessionError`、会话/事件 schema、Config flags 全部未变。`packages/protocol/src/simulation/image.ts` 新增 `ui.recording.finish` 是官方测试/模拟面能力，不属于公开 HTTP API，与自有 Web UI 无关。

### 顺手确认：区间内的服务端能力变化并不都进了 openapi

- `GET /api/plugin/gui?include=files` 的细节（文件白名单、512/2 MiB/16 MiB 上限、`revision` 短路语义）来自 `packages/core/src/plugin.ts` diff，openapi 只描述字段不描述这些行为。
- `job.cancel?quiet=true` 与 `plugin.gui` 的两个查询参数都没有出现在 `openapi-diff.ts` 的顶层报告里，核对时需看 protocol 源码 diff，后续评审继续留意这一局限。

## 三、升级 note（非 API 形状）

### v2.6.4（Core 部分）

- **工具输出默认改为中间截断**：长工具输出、shell 输出、Code Mode `execute` 统一保留头尾两段，中间用统一标记显示被省略的行号/大小范围与完整输出保存路径；`metadata.truncated` 与 `metadata.outputPath` 保持不变，变化的是模型可见文本与省略标记格式（旧版是只保留开头并截断）。自有 Web UI 的 `apps/session-ui` 只读 `output.truncated` 并原样显示文本，不解析旧标记，**结构上无破坏**，只是展示文本会长成 `[part of lines X-Y of Z cut (N KB); full output saved to ...]` 这种格式。
- **管道型 shell 命令的非交互环境默认值**：`TERM=dumb`、`NO_COLOR=1`、`COLORTERM=""`、cat 分页器、`GIT_TERMINAL_PROMPT=0`、`GIT_EDITOR=false`、`GIT_SEQUENCE_EDITOR=false`、`DEBIAN_FRONTEND=noninteractive`、Cargo/pip 静默参数；交互式 PTY 不变，hooks 或内联变量仍可覆盖。
- **转写端点扩展**：支持音频能力的 chat 模型（含 `model.variant`）转写、`chat-completions` 后端的转写模型、以及可选 `images` 视觉上下文；前置校验音频/图片输入，提前拒绝不支持的 `timestamps`/`images`，内容过滤响应直接报错不重试（`core/generate.ts`、`core/model.ts` 新增 `supportsAudio`/`supportsImage`、`core/model-retry.ts` 不重试 `ContentFilter`）。
- **HTTP 传输改进**：keep-alive 从 5s 提到 60s（header timeout 65s）；`/api/event` 在客户端显式接受 `gzip` 时逐帧 flush 压缩（`Vary: Accept-Encoding`，不因 `*` 或只有 `br` 就压缩，保留 `Cache-Control: no-transform`）；JSON catalog 的 `GET`/`HEAD`（`/api/config`、`/api/config/shell`、`/api/model`、`/api/provider`、`/api/agent`、`/api/skill`、`/api/project`、`/api/location`，响应上限 2 MiB）加弱 `ETag` 与 `If-None-Match` 条件 `304`，CORS 暴露 `etag`、`vary`。
  - 自有 Web UI 的 UI 托管进程（`scripts/host.ts`）与发布版 Node 服务（`scripts/release/server.ts`）都会删掉转发请求的 `accept-encoding`，所以经它们访问时事件流仍不压缩，符合现有“原样转发响应体”注释；`ETag`/条件 GET 头会照常透传，但**未在 2.6.6 服务上实测**（本机托管服务仍是 2.6.3）。
- **`provider.quota` 保留结构化用量窗口信息**：Claude Agent 报 `rate_limit` 时把被拒绝的 `SDKRateLimitInfo`（源码读取 `status`、`rateLimitType`、`resetsAt`）序列化为 JSON，经 `AIError.QuotaExceeded.body` 进入 `SessionError.response.body`；`SessionError` schema 没变，旧客户端只读 `message`/`retryAfterMs` 不受影响；自有 Web UI 的 `usageLimit()` 目前只消费 `retryAfterMs`，未解析这段 body（见五.1）。
- **`read` 媒体工具结果**的模型可见文本带上路径与 MIME（`image read successfully: <path> [<mime>]`），只是模型侧文本变化。
- 其它：`models.dev` 的 Anthropic/OpenAI/OpenCode provider catalog 刷新；GitHub Copilot 图片模型可用于图片生成（从聊天模型选择器/Auto/标题生成中排除）；配置/技能目录 watch 对缺失本地目录、被替换目录的修复（不再为缺失目录反复 boot location、关闭/重建 watch 更稳）；Windows 托管服务绑定端口失败时报告占用进程；MCP OAuth 接受 Microsoft Entra 多租户 `{tenantid}` issuer 模板；上下文上限变换/Azure baseURL 展开不再把已移除模型重建成空壳；阻塞待处理 inbox 行被取消时重新检查被挂起的子 agent；`opencode run` 退出时静默取消持久 shell。

### v2.6.5（Core 部分）

- **Gemini Helium 成为 Google AI plan 默认模型**：Google AI plan 中新增 `gemini-helium`（Gemini Helium）并作为新会话/原生 TUI 登录后的默认（`high` effort），保留用户已配置的默认；Hydrogen 等模型仍可用。
- **空 stop 响应后继续执行**：模型返回空 stop 不再提前结束会话（`publish-stream-event.ts` 的 `hasVisibleOutput` 判定）。
- **Code Mode `llm()` 改为无状态**：不再创建临时会话历史，仍把用量记到父会话（与 `generate.text` 共用 `Generate.text`）。
- **首个流式模型 delta 立即发布**：不再等下一个事件才发第一批增量（`publish-stream-event.ts`）。
- 其它修复：Claude Agent 集成接受裸工具名；同源 MCP OAuth 请求会带配置的 MCP headers；列待处理权限列表不再仅为列权限激活空闲 location；TUI 增加缓存遥测。**没有 HTTP API 形状变化**。

### v2.6.6（Core / 官方 Web 部分）

- **`GET /api/plugin/gui` 支持 `include=files` 与 `revision`**（细节见二、三）：官方桌面端与官方 OpenCode Web 借此在 Web 与远程 `opencode serve` 上运行第三方实验性界面代码包（Psychoscript），按 server 隔离发现/密钥/刷新/重连重同步，主机服务器的插件在切换 server 时保持加载。
- 官方桌面端 / Rune Web 的大量性能、渲染、Sidebar、Media 面板无限滚动、启动与空闲占用优化（约 2000 个文件在 `packages/desktop` 等），属于官方桌面端/Rune 实现，自有 Web UI 无同名 TS 层可直接搬。

### 官方桌面端 / Rune Web 的本区间产品变化（仅了解，不直接照搬）

- v2.6.4：Sessions sidebar 回归并整合（顶部 Tabs 或侧栏、按项目/状态分组、共享 sections、Hidden/Hide 取代 Archive、排序与显示项）；官方 Web 支持 Safari/iOS 17.4+、Firefox 112+、Chrome/Edge 114+；统一模型选择器（Favorites/Recent/catalog）成为默认；实验性 GUI 插件 SDK 扩展（零构建 TS/JSX、新 slot/菜单、`ui.canvas`/`ui.chart` 等节点、WGSL shader、跨插件 registry、64 MiB 存储、命令权限）；Automations 页面加 Edit 按钮；Settings → Browser → Open links in 回归；听写准备/失败提示移到麦克风上方 overlay（不改变输入框高度）；记住手动聊天分栏宽度；会话 JSON 可从 Context 面板导出（复用 `session.export`）；大量无障碍与性能修复；Web 端修复未发送草稿在刷新后丢失、同源反代/SSO 会话过期卡在连接页、Web 通知恢复、终端 WebSocket 断线自动重连、macOS Cmd 快捷键、粘贴截图保留选中文本、Escape 打断时保留排队消息、`/btw` 保留引用的助手段落、>4KiB 图片附件跨刷新保留、空回复 idle 错误渲染、无空行 Markdown 管道表格、CR-only CSV/TSV、工作树草稿基础分支等。
- v2.6.5：Prompt 快捷键可配置（Settings › Shortcuts › Prompt，五种发送/换行动作，包括 `Mod+Enter` 发送、`Enter` 换行）；项目分组头部 hover 新建会话与右键批量操作；渲染 Markdown/HTML 预览的全宽切换并跨重启保留；Sidebar 重构（永久 Sessions 头、可选会话计数、Recent 按项目分组、底部 Hidden 区、会话头菜单 Pin、窄屏重命名/置顶、置顶拖拽排序）；Kabyle 语言；Linux Ctrl+Q/File › Quit；模型选择器滚动/免费模型搜索/effort 排序/键盘导航修复；输入框与快捷键/IME 修复、文件树与预览修复、无障碍改进等。
- v2.6.6：官方桌面端/Web 支持第三方实验性界面代码包（按 server 隔离）；Media 面板改为无限滚动（每次 48 项、缓存已加载页）；Sidebar 头部细化（可折叠 Pinned/Projects 头、缩进行与引导线、Show on row 改名 Show）；SVG `<text>` 渲染、启动与滚动性能、空闲 CPU/GPU 占用、侧栏/标签切换与流式 Markdown 性能修复；macOS PingFang 粗体字重、Windows 反色光标、KDE Wallet 导入、Linux 高分辨率滚轮；清空时间线阅读位置、Web 项目图标上传、Sidebar 标题截断/字重、Web split-loader 状态修复等。

## 四、先修：适配缺口

**结论：未发现破坏性适配缺口。** 本区间只有可选新增字段与可选查询参数，没有删除/重命名字段或端点，`SessionError`、事件定义、Config flags 与 `packages/plugin/src` 均未变。逐条审计如下：

1. **版本对齐**：仓库 catalog 与 6 个工作区包为 `2.6.3`，本机托管服务 `2.6.3`，二者一致；npm/官方最新 `2.6.6`。本轮按用户要求不升级，因此暂不需要改 catalog，也不会出现 `noteVersion` 警告。若只升仓库不升本机托管服务，会出现“UI 版本 2.6.6 / 服务 2.6.3”的提示；建议用户决定升级时一起处理（7 个 catalog + 6 个工作区 `version` + `bun.lock`，`@opencode/plugin` 继续 `workspace:*`）。
2. **错误类型与召回**：`packages/schema/src/session-error.ts` 未变，没有新错误 `type`；`retryAfterMs` 与 `response.body` 仍在。`provider.quota` 的 `response.body` 现在可能是 Claude Code 结构化窗口 JSON，属于新增内容而非形状破坏；自有 Web UI 的 `apps/session-ui/src/timeline-next/errors.ts` 与 `timeline/projection.ts` 的 `usageLimit()` 仍只读 `retryAfterMs`，`budgetLimit()` 已能解析 `resetsAt`，不会出错。
3. **严格解码器与枚举**：schema 没有新增枚举字面量；`Generate.TranscriptionRequest.images?`、`Plugin.GuiBundle.files?/filesError?`、`Job.CancelQuery.quiet?` 全是可选。`apps/session-ui/src/message/current-tool-state.ts` 等严格解码路径不受影响；工具输出文本标记变化不改变状态解码。
4. **事件形状**：`packages/schema/src/session-event.ts` 与事件定义文件逐字节未变，没有新事件；`@opencode/client` 2.6.4–2.6.6 的 `solid/data.ts` 只加了“permission/form 列表为空且 store 也为空时不写入”的两处判断，不改变事件消费形状。
5. **flag 与实验能力**：`packages/schema/src/config/flag.ts` 未变，没有新增/删除 flag，现有 flag 默认值语义不变；2.6.3 评审列出的 `session_asset`、`no_project`、`sidebar_multi_select`、`identity_status`、`portkey`、`bifrost` 等普通 flag 在 release 构建默认关的提醒继续有效。2.6.4–2.6.6 的 `job.cancel quiet` 与 `plugin.gui include=files` 都不受 flag 门控（后者受 active 插件是否存在及其 `./gui-experimental` 清单约束）。
6. **插件 SDK 与宿主契约**：上游 `packages/plugin/src` 无变化，`apps/plugin` 预计无需改适配（升级后以 `typecheck` 为准）；`@opencode/plugin` 保持 `workspace:*`。`Plugin.GuiBundle` 新字段全可选：`apps/app/src/runtime/plugin/web-bridge.tsx` 的 `legacyGuiBundle()` 仍只接受带 `code` 的 legacy CommonJS 响应；服务端返回 Psychoscript 描述符（无论是否带 `files`）时仍生成明确的失败条目，不会把 `undefined` 当 `code` 传下去。我们的 `.plugin.gui({ id })` 调用不带 `include`/`revision`，行为与 2.6.3 相同。**我们的界面桥接仍是 legacy-only，不会因为服务端支持 `include=files` 就自动获得 Psychoscript 界面代码包运行能力**（见六）。
7. **UI 托管进程与代理**：`scripts/host.ts` 与 `scripts/release/server.ts` 转发时删除 `accept-encoding`（维持不压缩事件流）并透传其它请求/响应头；`If-None-Match`/`ETag`/`304`/`Vary` 应可透传，但本机托管服务仍是 2.6.3，**尚未在 2.6.6 上实测**；升级服务后建议验证 `scripts/host.ts`、Vite 开发代理与发布版 Node 服务下的 catalog `304` 与 `/api/event`。当前不需要改代码。
8. **依赖升级验证**：因未实际升级，`bun run typecheck`/`test`/`build` 在 2.6.6 依赖上的结果未验证；2.6.3 评审时 `apps/plugin` 的 `ExperimentalGenerateApi` 适配已知，本次 `packages/plugin/src` 无变化，新增字段都是可选，预计风险低。

## 五、上游 Web UI 新功能，按“值不值得搬”排序

说明：本区间官方 Web UI 在 `packages/desktop` 的 Rune/Rust 实现里，**没有一个候选能直接照搬上游 TS 文件到自有 Web UI**；以下候选按公开 HTTP API/服务端能力是否现成、对自有 Web UI 的价值、在自有 Solid 层重做的成本排序，落点都写自有仓库文件。

### 1. Claude Code `provider.quota` 结构化用量窗口展示（#72241，2.6.4）

- 做了什么：Claude Agent 的 `rate_limit` 拒绝信息不再只拼进纯文本 `message`，还把被拒绝的 `SDKRateLimitInfo`（至少 `status`、`rateLimitType`、`resetsAt`）以 JSON 放进 `SessionError.response.body`；`message` 里仍带可读的重置时间。
- 涉及：`apps/session-ui/src/timeline-next/errors.ts`、`apps/session-ui/src/timeline/projection.ts` 的 `usageLimit()`（当前只认 `retryAfterMs`，`provider.quota` 不解析 `response.body`）；展示行在 `timeline-next/row.tsx` 与 `timeline/session-timeline-row.tsx` 的 `usageLimit` 分支；`budgetLimit()` 已有解析 `response.body` 的先例。
- 价值：中低。已有 `retryAfterMs` 时重置时间已能显示；新增价值主要是 body 里可能只有结构化字段的窗口名（如 `five_hour` 等 `rateLimitType`）或 `retryAfterMs` 缺失时的 `resetsAt` 兜底。成本：小（两处 `usageLimit()` 同改 + 测试，保留无 body 时回退）。
- 前提：服务端 2.6.4+ 已提供，无需 flag/新端点；2.6.3 服务端没有该字段，升级托管服务后才有。

### 2. Prompt 发送/换行快捷键可配置（#73023，2.6.5）

- 做了什么：Settings › Shortcuts › Prompt 可重绑五种发送/换行动作（send、alternate-send、queue-first、send-in-place、newline），典型用法是 `Mod+Enter` 发送、`Enter` 换行；上游同时修了快捷键覆盖在输入框/终端/菜单/设置搜索之间的一致性问题及 Return/IME 行为。
- 涉及：自有 `apps/app/src/composer/editor/editor.tsx` 的 `onKeyDown` 目前硬编码 Enter（非 composing/shift）发送、`mod`/`alt` 走 `alternate`/`first`；`apps/app/src/composer/submit.ts` 已有 `first`/`alternate` 等提交意图；`apps/app/src/settings/general/general.tsx` 只有 `followUpBehavior`（提示 `mod+enter`）与 `questionSubmitKey`；`apps/app/src/settings/model.tsx`、`apps/app/src/settings/keybinds/` 是现有持久化与按键捕获/冲突检测设施；文案在 `apps/app/src/runtime/i18n/en.ts`。
- 价值：中高（中文输入法与习惯 Enter 发送的用户受益明显；用户可切换 `Mod+Enter` 发送 / `Enter` 换行）。成本：中（新增设置 schema/默认值/持久化、五类动作映射到现有 `submit()` 意图与队列/原地发送语义、保留触屏与 IME 特判、冲突提示、i18n 与测试）。无 API/flag 前提。

### 3. 渲染 Markdown / HTML 预览全宽切换（#72826，2.6.5）

- 做了什么：官方桌面端在渲染后的 Markdown 与 HTML 文件预览工具栏加 Full width 按钮，切换为铺满文件面板，选择跨重启保留。
- 涉及：自有内置 GUI 插件 `apps/gui-plugins/src/file/artifact-view.tsx`（`ArtifactMarkdown`、`ArtifactFrame`）、`artifact-view.css`（`[data-slot="artifact-markdown-content"]` 目前 `max-width: 768px`）、`artifact-toolbar.tsx`（现有模式切换/复制/菜单，可加全宽按钮）；偏好用插件全局 Store 持久化，插件文案在 `apps/gui-plugins/src/file/i18n/en.ts`（只加英文源文案，其它语言走英文回退）。
- 价值：中（长文档/宽表格阅读体验）；成本：小到中（按钮、CSS 全宽状态、持久化、无障碍/工具提示与测试）。无 API/flag 前提；上游 Rune 代码不可直接复用，按自有插件规范重做。

### 4. CSV/TSV 预览解析修正：CR-only 换行与单列引号空行（#72622，2.6.4）

- 做了什么：官方修复分隔符文本查看器对 classic CR-only（`\r` 换行）被合并、以及单列且带引号的空行（如 `""`）被丢弃的问题。
- 涉及：自有内置 GUI 插件 `apps/gui-plugins/src/file/artifact.ts` 的 `parseDelimited()`，已核对确有问题：第 74 行 `if (char === "\r") continue` 直接把 `\r` 丢掉（`a\rb` 合并成 `ab`），第 33 行用 `row.length === 1 && row[0] === ""` 判空把引号空字段 `""` 当空行丢弃；测试在 `apps/gui-plugins/src/file/artifact.test.ts`。
- 价值：中（纯数据正确性，CSV/TSV 表格预览共享受影响）；成本：小（重做 RFC 4180 语义：识别 CR-only/CRLF 换行，区分带引号空字段与真正空行，补回归用例）。纯本地逻辑修复，无 API/flag 前提，不需要等任何上游代码。

### 5. Sidebar / 项目分组交互与头部细化（2.6.4–2.6.6 多个 PR）

- 做了什么：官方桌面端在 2.6.4 把导航整合成 Tabs 或 Sidebar（共享 sections、按项目/状态分组、Hidden/Hide 取代 Archive 等，`#72596`、`#72669`）；2.6.5 加项目分组头部 hover 新建会话与右键批量操作、会话头菜单 Pin/置顶拖拽排序、永久 Sessions 头与可选计数、Recent 按项目分组、底部 Hidden 区（`#72958`、`#72954`、`#72957`、`#72819`、`#72851`、`#73334`、`#73373`、`#73477`）；2.6.6 细化头部（可折叠 Pinned/Projects 头、分组行缩进与引导线、Show on row 改名 Show、`#73717`）。
- 涉及：自有 `apps/app/src/shell/titlebar/{titlebar.tsx,recent-sessions.tsx,auto-tab-groups.ts,auto-tab-sections.tsx,tab-groups-ui.tsx,pinned-area.tsx,sidebar-view.ts}` 与 `shell/navigation/`；我们已有顶部 tabs、置顶区域、打开标签按项目自动分组，以及实验性的 Recent sessions 侧栏（`recent-sessions.tsx`）。`Hide` 的定时（1h/4h/1d/1w/until reply/forever）在服务端 schema 中没有新字段，**大概率是官方桌面端本地状态，未验证**，我们若做需要自定存储方案，不能假设公开 API 已支持。
- 价值：中；成本：中到大，且需要产品决策（我们现有 tabs/pinned/recent 交互与上游桌面端设计并非一一对应，不宜整体照搬）。建议只挑“项目分组头部快捷新建/批量操作、可折叠头部、Show 文案”等与现有交互兼容的子项，先做设计对照再决定。

### 6. Media 面板无限滚动（#73639，2.6.6；依赖 2.6.3 的 `session_asset` 候选）

- 做了什么：官方桌面端把 Media 面板 24 项 Newer/Older 分页改为每次 48 项的无限滚动与窗口化缩略图，上滚保留已加载页。
- 涉及：自有 Web UI 目前尚未立项 2.6.3 评审的 `session_asset` Media 面板；服务端 `session_asset` 仍是 release 默认关的普通 flag（需全局配置显式开 `experimental.session_asset: true` 或 `OPENCODE_FLAGS=session_asset`）。若将来做 Media 面板，直接参考此交互；现在不是独立可搬项。

### 2.6.3 遗留（上次评审未做、仍然成立）

上一份 `upstream-2.6.3-review.md` 没有“落地状态”节；`git log` 在 2.6.3 评审后只有 `fe4cb1c chore: adapt web UI to OpenCode v2.6.3` 与 `313e693 feat(shadow-clone): replace team mode with progress tracks workbench`，没有搬运候选的记录，因此 2.6.3 的候选全部仍未落地，本篇不重复展开，详见该文档第五节：

- 高价值纯前端/API 已就绪：`automation.update` 原地编辑 + timeout/state（2.6.4 官方桌面端给 Automations 页面加了 Edit 按钮 `#72767`，进一步印证这条；自有 `apps/app/src/automations/{edit.ts,model.ts,edit-dialog.tsx}` 仍注释“HTTP 无 update，保存=create 再 delete”）、Job 实时进度展示（`Job.Progress`）、`Model.Info.experimental.defaultVariant`、`Integration.Attempt.notice` / `identity_status` 展示、`automation.update` 权限展示。
- 需要 flag 或先行验证：`session_asset` Media 面板（release 默认关）、`sidebar_multi_select` / `no_project`、`portkey` / `bifrost` / Provider discovery、`env_secrets`、MCP Apps 查看器（`mcp_apps` + 浏览器 CSP 方案）。
- 大件/遗留：Psychoscript 界面代码包运行时（本区间 2.6.6 刚把服务端取文件能力 `include=files` 补齐，见六）、标题栏 tab strip 性能重构、2.4.6 遗留导航视图菜单/Go 用量页。

## 六、自研机会与仅服务端 note

- **自研机会：输入框听写**。2.6.4 让 `POST /api/experimental/generate/transcription` 支持音频能力的 chat 模型、`model.variant` 与可选 `images` 视觉上下文；自有 Web UI 的 `apps/app/src/voice` 是语音代理交接，不是输入框听写，目前没有听写按钮/转写调用（`grep` 确认无 `generate.transcription` 调用）。上游桌面端只有 Rune 版听写 overlay（`#72014` 只是把准备/失败提示移到麦克风上方，避免输入框高度变化），没有可搬的 Solid 代码；若要做，需要自己实现录音、上传转写、错误/准备状态与输入框集成，纯前端+现有公开 API，无 flag 前提，价值取决于是否有语音输入需求。
- **自研机会：工具输出截断路径展示**。2.6.4 起服务端在截断输出上仍给 `metadata.outputPath`，文本里也带保存路径；自有 `apps/session-ui/src/tools/tool-renderer.tsx` 目前只读 `output.truncated`，不展示 `outputPath`。可考虑在工具行提供“打开/复制完整输出路径”的小入口（无 API 变更、成本小，先确认产品是否需要）。
- **`job.cancel?quiet=true`**：仅当调用方自己会报告取消时才应传 true。自有 `apps/app/src/session/requests/model.ts` 的 `cancelJob` 目前只调 `job.cancel({ id })`、靠服务端取消通知，保持默认 false 即可；以后若我们在 UI 里自报取消结果再传。
- **`GET /api/plugin/gui?include=files` / `revision`**：服务端已让 Web/远程客户端一次取到 Psychoscript 插件目录文件并按内容 hash 缓存；但自有 Web UI 的插件桥接（`apps/app/src/runtime/plugin/web-bridge.tsx`）只执行打包的 legacy CommonJS 界面代码包（`staged-goals`），没有 Psychoscript 运行时/沙箱，2.6.6 的能力暂时用不上；要在自有 Web UI 跑第三方 Psychoscript 界面代码包，仍需先立项做运行时（大件）。
- **传输/服务端行为（无需自有 Web UI 改动）**：`/api/event` 显式 gzip 流（自有 UI 托管进程/发布版服务主动删 `accept-encoding`，Vite 代理默认会转发明文/压缩均可，升级后实测确认）、JSON catalog 的 ETag/304、keep-alive 60s、工具输出中间截断、管道 shell 非交互环境变量默认值、转写扩展与内容过滤不重试、`read` 媒体文本带路径/MIME、Code Mode `llm()` 无状态、空 stop 继续、首 delta 立即发出、Claude Agent 裸工具名/结构化 quota、MCP OAuth 同源 headers、Entra 多租户 issuer、`models.dev` catalog 刷新与 GitHub Copilot 图片模型、Gemini Helium 默认、配置/技能 watch 与缺失目录修复、Windows 托管服务端口占用报告、TUI 缓存遥测。
- **仅官方桌面端/Rune Web（了解即可，不涉及自有 Web UI 改造）**：2000 个文件的 `packages/desktop` 性能/渲染/无障碍/侧栏/Media/设置/插件 SDK/平台修复；官方 Web 浏览器支持矩阵、Web 草稿/通知/终端重连/快捷方式等修复；我们核对过自有 Solid 层已有对应能力或不同实现（如草稿持久化 `runtime/persistence/drafts.ts`、拖放 `composer/dropzone.tsx`、新工作树基础分支已从项目根解析 `new-session/workspace/controller.ts`、`/btw` 插件 `apps/gui-plugins/src/btw`），这些 Rune 修复不能直接判定为我们有同一缺口，**未逐项复现验证**。
- **flag 前提提醒**：本区间没有新增 flag；2.6.3 的提醒继续有效（`session_asset`、`no_project`、`sidebar_multi_select`、`identity_status`、`portkey`、`bifrost`、`model_promotions` 等普通 flag 在 release 构建默认关；`env_secrets`、`model_speeds`、`idle_compaction`、`codemode_wait`、`todo` 为 opt-in only；开启方式仍是全局配置 `experimental.<flag>: true` 或 `OPENCODE_FLAGS=<flag>`，不要为评审偷改全局配置）。

## 七、建议顺序

1. **先不急着升级**：保持仓库 `2.6.3` 与本机托管服务 `2.6.3` 一致；等决定升级时，版本对齐单独一批做（7 个 catalog + 6 个工作区 `version` + `bun.lock`，`@opencode/plugin` 保持 `workspace:*`，跑 `typecheck`/`test`/`build`，并在 2.6.6 服务上实测 UI 托管进程/Vite/发布版服务的 ETag/304 与事件流）。
2. **零依赖小件（若做）**：CSV/TSV 解析修正（纯逻辑、已定位自有 bug）、`provider.quota` 结构化窗口展示、Markdown/HTML 预览全宽、Prompt 快捷键；同时 2.6.3 遗留的 Job 进度展示与 `automation.update` 原地编辑仍是最高价值纯前端/API 项。
3. **需产品决策的中件**：Sidebar/项目分组交互只挑与现有 tabs/pinned/recent 兼容的子项；2.6.3 遗留的 flag 调研项先开 flag 实机验证再立项。
4. **大件立项**：Psychoscript 运行时（2.6.6 已补齐 `plugin.gui include=files` 服务端侧，运行时与应用隔离仍缺）、`session_asset` Media 面板（含无限滚动交互）、MCP Apps 查看器、环境密钥管理界面、输入框听写（若需要）。
5. **文档**：若升级，更新 README/版本说明；若搬运，按 `references/porting.md` 开独立 worktree 并在本评审文档追加“落地状态”。

## 八、验证状态

- 已完成：抓取 v2.6.4/v2.6.5/v2.6.6 release notes 原文；`openapi-diff.ts v2.6.3 v2.6.6` 结构化对比（217→217 operationId、633→634 schema）；GitHub git trees v2.6.3/v2.6.6 逐文件 SHA 对照与 `packages/schema`、`packages/protocol` 源码逐文件 diff（确认无事件/flag/错误/枚举变化）；`packages/core`、`packages/server`、`packages/client` 关键文件 diff（工具输出截断、quota body、转写扩展、job cancel、plugin.gui files/revision、HTTP ETag/gzip/keep-alive、Gemini Helium、首 delta 等）；npm registry 确认 7 个包 2.6.6 已发布；核对自有仓库对应文件与候选落点（automations 仍用 create+delete、CSV/TSV 解析确有两个 bug、预览无全宽切换、Prompt 快捷键未可配置、quota 只读 retryAfterMs、web-bridge legacy-only、代理删 accept-encoding）。
- 未验证：
  - 按用户要求未改仓库任何代码/版本，未在 2.6.6 依赖上跑 `bun run typecheck`/`test`/`build`；`apps/plugin` 预计无需适配但未实测。
  - 本机托管服务仍是 2.6.3，且不能重启/替换，2.6.4–2.6.6 的 HTTP 行为（ETag/304、gzip 事件流、转写 chat 模型/images、`job.cancel quiet`、`plugin.gui include=files`）未在真实 2.6.6 服务上实测；UI 托管进程/Vite/发布版服务对 304 与压缩头的透传未实测。
  - 官方桌面端/Rune Web 的新交互（Sidebar 重构、Hide、Prompt 快捷键、全宽预览、Media 无限滚动、无障碍/性能等）只从 release notes 与源码树了解，没有在官方桌面端实机操作；`Hide` 是否纯桌面本地状态未从代码确认。
  - 候选 2/3/5 的界面改动未做浏览器复现/原型；2 需要后续按状态机/本地化/测试规范设计；听写 UI 未验证麦克风与浏览器权限细节。
  - Psychoscript 界面代码包没有真实插件样本，`include=files` 的返回结构与 `revision` 缓存行为仅从 `packages/core/src/plugin.ts` 源码确认，未对 2.6.6 服务发请求验证。
