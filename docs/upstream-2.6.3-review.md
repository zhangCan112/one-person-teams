# 上游 Web UI v2.5.1 → v2.6.3 适配检查与新功能清单

- 检查日期：2026-12-18
- 本机官方服务：`opencode v2.6.3`（`opencode --version` 确认；未鉴权时 `/api/info` 返回 401，浏览器侧由 UI 托管进程观察）
- 上游范围：标签 [`v2.5.1`](https://github.com/anomalyco/opencode/tree/v2.5.1) → [`v2.6.3`](https://github.com/anomalyco/opencode/tree/v2.6.3)，中间是 v2.6.0、v2.6.1、v2.6.3 三个功能/修复版（没有 v2.6.2；`process-daemon-v0.6.1` 与 `cli-rs-v0.1.0-preview.*` 属于另一条产品线，不在主线比较内）；更早的部分已在 [upstream-2.5.1-review.md](upstream-2.5.1-review.md) 评审，本篇不重复
- 本仓库策略不变：不合并上游代码，只按 [ADR 0001](adr/0001-hard-fork-web-ui-public-api-only.md) 重做有价值的部分
- 调研方法：本机 `packages/protocol/openapi.json` 两版结构化对比（缓存留在 `%TEMP%\opencode\openapi-v2.5.1.json` 与 `openapi-v2.6.3.json`）；对 `packages/protocol` 与 `packages/schema` 做逐文件 diff；三个 release 的 notes 原文保存在 `%TEMP%\opencode\release-v2.6.{0,1,3}.md`；v2.5.1 与 v2.6.3 完整源码树本地对照（`%TEMP%\opencode\src-v2.5.1`、`src-v2.6.3`）。注意 v2.6.0 起官方 Web UI 改用 Rune/Rust 重写（`packages/desktop`），原 `packages/app`、`packages/session-ui`、`packages/gui-plugins`、`packages/patchmark` 已不在上游树里，新功能以 release notes、`packages/desktop` 与协议/schema 为准。本机到 github.com 的 git 协议不通，沿用 releases 网页/API 与 codeload

## 一、依赖与版本

npm 上 7 个 `@opencode/*` 包（`ai`、`client`、`plugin`、`protocol`、`schema`、`theme`、`util`）都已发布 2.6.3。

评审前仓库 catalog 与 `apps/app` 版本仍钉在 2.5.1，而本机托管服务已经是 2.6.3，`scripts/host.ts` 的 `noteVersion` 会提示版本不一致。本轮已按例行适配对齐：

- 根 `package.json` catalog 的 7 个 `@opencode/*` 升到 2.6.3；`apps/app`、`apps/ui`、`apps/session-ui`、`apps/gui-plugins`、`apps/plugin`、`apps/patchmark` 的 `version` 统一改为 2.6.3，并更新 `bun.lock`。
- `@opencode/plugin` 在依赖里继续保持 `workspace:*`，不要改回 `catalog:`（2.4.6 的教训：npm 包没有 `gui/*` 子路径）。
- `@opencode/client` 2.6.3 的 solid 数据层会把 `credentialID` 写入 assistant/compaction 消息，并带来新端点的生成客户端方法；`@opencode/plugin` 的 npm 导出已没有 `gui/*`（改成 Psychoscript 的 `gui-experimental/*`），但我们的 `apps/plugin` 是工作区拷贝、继续保留旧的 `gui/*` 供自有 Web UI 使用。
- `apps/plugin` 为通过 2.6.3 客户端类型检查做了最小适配：`ExperimentalGenerateApi` 新的 `speech` 由服务端独占（与官方 2.6.3 一样从插件上下文 `Omit` 掉），补上 `experimental.generate.transcription` 适配（`apps/plugin/src/effect/plugin.ts`、`promise/plugin.ts`、`promise/adapter.ts`）。
- `@opencode/ai` 2.6.0 有一批破坏性变更（错误类归并到 `AIError`、移除 `ai.object`、`LanguageModel` 变成仅类型等）；本仓库代码只在 `apps/plugin` 里引用它的类型，没有运行时直接调用，升级后 typecheck 通过。

## 二、服务端 API 差异（openapi v2.5.1 → v2.6.3 结构化比较）

方法与局限：用 `openapi-diff.ts` 对比两份 `packages/protocol/openapi.json`。顶层属性对比看不见枚举变化与深层嵌套（例如 `Model.Info.experimental` 里的 `defaultVariant`、`GoRefusal.ActionKind` 的新值、`Config.experimental` flags 表），这些靠 `packages/schema` 源码 diff 补齐；事件 payload 形状另外看 `packages/protocol` 与 `packages/schema` 的事件定义文件。

校准点：operationId 212 → 217，component schemas 612 → 633。

### 新增端点（5 个 operationId，4 条新路径 + 1 个方法）

全部在 `experimental` 分组或带 experimental 标注，权限与普通 `Basic`/session token 相同（认证变更见三）：

1. `PATCH /api/experimental/automation/{automationID}`（`experimental.automation.update`）：原地更新自动化。请求 `Automation.UpdatePayload`，字段全部可选：`name`、`trigger`、`action`、`expires`（字符串或 `false` 移除）、`timeout`（字符串或 `false` 移除）、`state`（任意 JSON，`null` 重置），返回 `{ data: Automation.Info }`。保留 id、会话、运行次数和未提供字段；新 trigger/expires 会让 done 重新激活，paused 保持 paused；进行中的运行按旧设置跑完。更新 MCP event watch 要求本地会话里的 `automation_update` 工具（权限约束）。错误含 `AutomationNotFoundError`、`ForbiddenError`、`InvalidRequestError`、`SessionNotFoundError`。定义在 `packages/protocol/src/groups/automation.ts`。
2. `POST /api/experimental/generate/speech`（`experimental.generate.speech`）：用服务端基础配置调语音模型，流式返回音频字节（响应 `content-type` 为格式对应的媒体类型，如 `audio/mpeg`，`cache-control: no-store`）。请求 `Generate.SpeechRequest`：`model`、`text`（非空）、`voice?`、`format?`（mp3/wav/pcm/opus 等）、`speed?`（>0）、`language?`、`instructions?`。无状态、不落库。错误走统一生成错误映射（ModelNotFound/UnsupportedModel/InvalidRequest/ProviderRequest/ServiceUnavailable）。
3. `POST /api/experimental/generate/transcription`（`experimental.generate.transcription`）：转写 base64 音频，无状态。请求 `Generate.TranscriptionRequest`：`model`、`audio`（File）、`language?`、`prompt?`、`timestamps?: "segment" | "word"`；响应 `{ data: Generate.TranscriptionResult }`：`text`、`language?`、`duration?`、`segments?`、`words?`、`cost?`、`tokens?`、`native?`。新 schema：`Generate.TranscriptionRequest`、`Generate.TranscriptionTiming`、`Generate.TranscriptionResult`、`GenerateTranscriptionResponse`。
4. `POST /api/experimental/location/scratch`（`experimental.location.scratch`）：为没有项目的会话创建持久工作目录，返回 `Location.PublicRef`。受 `no_project` flag 门控，flag 关闭时 `ForbiddenError`（`"No project is disabled"`）；还有 `LocationNotFoundError`、`ServiceUnavailableError`。
5. `GET /api/experimental/session/{sessionID}/asset`（`experimental.session.asset`）：列出会话展示的图片、视频、音频、文档资产。查询参数：`type`（可重复，`image|video|audio|document`）、`order`（`asc|desc`，默认旧到新）、`counts`（是否返回各类数量）、`source`（`user|tool|generated|reply|written`）、`messageID`、`distinct`（按 key 去重）、`limit`（默认 100）、`cursor`；返回 `{ data: SessionAsset.Info[], cursor: { next? }, counts?: SessionAsset.Counts }`。受 `session_asset` flag 门控，关闭时 503（`"Session assets are off. Turn on the session_asset flag."`）。`SessionAsset.Info` 含稳定 `id`、`source`、`type`、`mime`、`name?`、`key`、`blobID?`、`path?`、`environmentID?`、`bytes?`、`size?`、`durationMs?`、`text?`、`time`。配套事件 `session.asset.added`、`session.asset.updated`、`session.asset.removed`（ephemeral）。注意 revert staged/cleared 不会发资产事件，需要重新列表。

### 新增 schema / 变更的 schema（顶层属性与源码补充）

- **新增 schema（21 个）**：`Automation.UpdatePayload`；`Config.Provider.DiscoveryFormat`；`Generate.SpeechRequest`、`Generate.TranscriptionRequest`、`Generate.TranscriptionResult`、`Generate.TranscriptionTiming`、`GenerateTranscriptionResponse`；`Job.Progress`；`Model.Realtime`、`Model.RealtimeAuth`；`SessionAsset.Counts/Info/ListCursor/ListResponse/Order/Source/Time/Type`；事件 `session.asset.added/updated/removed`。
- **Config / 模型 / provider**：
  - `Config.ProviderEncoded` + `discovery`；`Config.ModelEncoded` + `realtime`；`Model.Info` + `realtime`；`Model.Realtime = { protocol, transports? ("webrtc"|"websocket"), auth? ("ephemeral"|"none"|"direct") }`。
  - `Model.Type` 增加 `"speech"`；`/api/model` 默认仍只返回 chat（`types` 默认 `chat`），不会把语音/图像/视频/嵌入模型混进聊天模型选择器。
  - `Model.Info.experimental` 内新增可选 `defaultVariant`（provider 的默认 effort，匹配模型 variants 之一时给出；openapi 顶层对比看不到这一层）。
  - `Config.Provider.Discovery = { format: "openai"|"openrouter"|"litellm", path? }`，`Config.Provider.Info` 新增 `discovery`；自定义 provider 可自动发现模型。
  - `Config.Provider.Identity` / `Mcp.RemoteConfig.identity` 的“Requires the identities flag”说明移除（flag 默认开启）。
- **生成媒体**：`Generate.ImageResult` + `warnings?: string[]`。
- **集成 / OAuth**：`Integration.AttemptEncoded` + `notice?: string`（服务商在登录中展示条款等提示）；`Integration.Info` + `experimental?: { status? }`（identity 尚无人登录等集成级状态）。
- **Job / shell**：`Job.CodeMode/Image/Shell/Subagent/Video` 都加 `progress?: Job.Progress`（`progress?`、`total?`、`message?`、`phase?`、`etaSeconds?`、`previews?`）；`Job.Shell` 加 `persistent?: boolean`（新 schema `ShellPersistent` 定义字段与文案）。
- **自动化**：`Automation.CreatePayload` + `state`、`timeout`；`Automation.Info` + `timeout`；`Automation.PromptActionInput.to` 在 openapi 里的类型从 `$ref` 变成 inline complex（只是 optional 注解位置变化，形状仍是可选的 `Automation.Target`）。
- **会话消息 / 事件**：`Session.Message.Assistant` 与 `Session.Message.Compaction.Completed` 加 `credentialID?`（实际服务该 step/compaction 的存储凭据；环境变量 key 或 identity token 时不设）。对应地，事件 `session.step.started` 与 `session.compaction.ended` 的 payload 也加入 `credentialID`（`packages/schema/src/session-event.ts` 两行变化）。
- **插件**：**破坏性** `Plugin.GuiBundle`：删除 `code`，改为 `directory`（插件目录绝对路径）、`manifest`（`plugin.toml` 绝对路径）、`revision`、`options`；`plugin.gui` 的 summary/description 从“读取 CommonJS bundle”改为“读取 Psychoscript manifest 描述符”。协议文件 `packages/protocol/src/groups/plugin.ts` 同步改说明。
- **Go 拒绝信息**（schema 源码变化，非顶层属性）：`GoRefusal.ActionKind` + `"add_balance"`；新增 `FundingSource = "go_balance" | "balance"` 与 `source` 解析；`planName()` 辅助区分 Go/Go Plus/Go Teams。
- **其它**：`DELETE /api/experimental/blob/{blobID}` 增加 `409 Conflict`（仍被会话引用的 blob 不能删）；`POST /api/session/{sessionID}/generate` 请求加可选 `files`、`skills`，错误加 `InvalidRequestError`、`SkillLoadError`。
- **Config.experimental flags**（`packages/schema/src/config/flag.ts`）：
  - 新增：`session_asset`、`codemode_wait`、`subagent_join`、`codemode_shell_timeout`、`idle_compaction`、`portkey`、`bifrost`、`identity_status`、`no_project`、`sidebar_multi_select`；删除：`mcp_skills`、`litellm`、`identities`（后三者改为默认开启，不再需要 flag）。
  - 默认语义：`optInOnly` 为 `todo`、`codemode_wait`、`env_secrets`、`model_speeds`、`idle_compaction`（任何构建默认关）；`localOnly` 仍只有 `opencode_api`；普通 flag 在 local/dev 构建默认开、release 构建默认关。`GET /api/experimental/flag` 对客户端暴露的 UI flag 列表为 `full_codemode`、`mcp_apps`、`env_secrets`、`sidebar_multi_select`、`no_project`；`session_asset` 不在这个列表里（需读配置或单独处理）。
  - `Config.experimental.subagent_depth` 默认值说明从 1 改为 2；`generate.video.duration` 新增默认时长；`experimental.session_tools` 标为 deprecated（本地会话创建/消息工具默认开启）。

### 没有破坏性变更 / 有破坏性变更

- 路径与 schema 无删除；`SessionError` 结构未变（`packages/schema/src/session-error.ts` 逐字节相同），没有新增会话错误 `type`，`retryAfterMs` 仍在。2.5.1 已处理的 `provider.quota` / `provider.go-access` 继续适用。
- 破坏性变更集中在三类，不属于“删字段”但会让旧客户端/旧插件坏掉：
  1. **认证**：`opencode_session` cookie 不再签发也不再接受；`GET /auth/connect/:code` 对浏览器请求重定向到 `/#pair=<code>` 且不设 cookie，API 客户端要用 `Accept: application/json` 兑换 token，再以 `Authorization: Basic` 发送（用户名固定 `opencode`，2.6.3 现在严格校验 `config.username`）。这正是本机自有 Web UI 升级后连不上托管服务的原因（见四.1）。
  2. **界面代码包机制**：旧 Electron/SolidJS 的 `./gui-experimental` CommonJS 入口不再受支持；服务端遇到 legacy `.cjs`/`.js` 会告警、不提供 `features.gui`、`GET /api/plugin/gui` 返回 404；npm `@opencode/plugin` 用 `gui-experimental/*` Psychoscript 类型替换 `gui/*`，`Host.Entrypoints.gui` 变为 `{ format: "psychoscript", manifest } | { format: "legacy-cjs", file }`（见四.2）。
  3. **SDK**：`@opencode/ai` 的破坏性变更（仅库消费者；见一）；`@opencode/plugin` 的 `gui*` 导出变化。
- 迁移注意：SQLite 迁移是单向的（forward-only）；从 2.6.3 回到更老版本不保证数据兼容；官方的桌面端环境变量移除项（`OPENCODE_DESKTOP_*` 等）与我们的 UI 无关；官方内嵌 Web UI 需要支持 WebAssembly JSPI 的较新浏览器，自有 Web UI 是独立的 SolidJS 应用，不受这条限制。

### 顺手确认：一部分“上游新功能”的服务器能力我们早就有

- `AutomationInfo.running`、`AutomationTarget.model`、自动化“运行中”状态在 2.5.1 已进入本仓库；本轮新增的是 `automation.update` 与 `timeout`/`state`。
- `session.model.selected` / `session.agent.selected` 在 2.5.1 已有并已被 composer 选择器消费；本轮事件形状没有变化。
- `/api/model` 的 `types` 参数与“默认只给 chat”在 2.5.1 就有；`Model.Type` 新增的 `speech` 不会污染聊天模型列表。
- `@opencode/client` 2.6.3 的生成客户端已直接提供 `experimental.generate.speech/transcription`、`experimental.automation.update`、`experimental.location.scratch`、`experimental.session.asset` 的方法与类型；升级依赖后不需要自己写 HTTP 封装（若类型/generated 方法覆盖不足再补）。

## 三、升级 note（非 API 形状）

- **浏览器会话重新配对 / 认证**：见二.1。我们的 `servers/connect/pairing.ts` 走的是 `OpenCode.client.server.connect()`（JSON 响应）并把返回 token 当 password 用 Basic，方向与 2.6.3 兼容；但 UI 托管进程此前只转发浏览器 cookie，没有给托管服务带 Basic 凭据，升级后所有 `/api/*` 都变 401。本轮修好了 UI 托管进程、Vite 开发服务器代理和发布版 Node 服务（见四.1）。
- **界面代码包运行时改为 Psychoscript**：官方桌面端和 Rune Web 都切到 Psychoscript（`plugin.toml` + 零构建 `.js`，本地 sidecar 加载，`GET /api/plugin/gui` 只返回目录和 manifest 路径）。旧 SolidJS 界面代码包没有官方服务端代码可取；本轮把我们自己的 `staged-goals` 界面包改为构建期打进自有 Web UI（见四.2），第三方旧界面代码包在 2.6.3 托管服务下不会再显示（除非也打进自有 Web UI或另做 Psychoscript 运行时）。
- **核心默认行为**：Claude 长上下文上限 432k、自动压缩约 367.2k；OpenAI API key 的 GPT-6.1+ Sol/Terra 输入上限 500k；可用 `"-opencode.provider.claude-context-caps"` / `"-opencode.provider.openai-context-caps"` 或 `limit.context` 关闭。Code 自动化默认 30 秒上限取消（必须显式 `timeout`）；前台 `shell` 工具 10 分钟后转后台。默认 subagent 嵌套深度 1 → 2（`general` 可以再开子 agent）；本地会话默认允许 `opencode.session.create` / `opencode.session.prompt`，`session_tools` flag 废弃。
- **Provider 与连接**：`identities`、`litellm`、`mcp_skills` 默认开启并移除 flag；新增 `portkey`、`bifrost`（实验性）、`identity_status`；自定义 provider 支持 `providers.<id>.discovery`（openai/openrouter/litellm 网关模型发现）；MCP 服务器自带技能默认开启（`<server>:<skill>`）；新增 `Perplexity` web search provider。
- **配置与输入**：`providers.<id>.models.<id>.realtime`、`Model.Realtime`；内联音频/视频输入扩展到 OpenAI/Chat Completions/Mistral/Meta/Bedrock/Cohere；`generate_image` 参考图从 8 张增到 16 张，支持 `aspect`/`resolution`；视频生成有实时进度。Windows 托管配置增加 Group Policy（`HKLM\SOFTWARE\Policies\opencode`）。
- **安全与平台**：带凭据媒体下载跨源重定向时剥离自定义头（#70088）；`plugin.use` 策略是 2.5.0 变化（已评审）；安装器拒绝缺 SSE4.2+POPCNT 的 Linux x64 / 缺 AVX 的 Intel Mac；默认 `@opencode/pty` 升到 0.6.1；`tools.shell()` 返回不再带 `shellID`/`pid`（Code Mode 内部）；Code Mode 目录变化导致活跃会话有一次 prompt-cache miss。
- **官方桌面端变化**（对自有 Web UI 仅作了解，不直接照搬）：Rune 重写、侧栏/顶栏导航与 Home 回归、legacy 导航/Inbox 移除、桌面主题目录、内置浏览器沙箱与静音、六张图片/视频时间线展示等。

## 四、先修：适配缺口

### 1. ✅ 已修：UI 托管进程连不上托管服务（认证从 cookie 改成 HTTP Basic）

- 缺口与根因：2.6.0 起托管服务不再签发/接受 `opencode_session` cookie，但 UI 托管进程（`scripts/host.ts`）、开发服务器 Vite 代理（`apps/app/vite.config.ts`）和发布版 Node 服务（`scripts/release/server.ts`）转发 `/api`、`/auth` 时没有为托管服务加 `Authorization`。浏览器本地 5173 转发 `/api/info`、`/api/event`、`/api/plugin` 全部 401，页面看起来就是“连不上”。
- 证据：升级后直接访问本机托管服务 `http://127.0.0.1:28894/api/info` 返回 401；通过原 UI 托管进程 `http://127.0.0.1:5173/api/info` 同样 401；服务日志显示 401；托管服务 2.6.3 `packages/server/src/middleware/authorization.ts` 不再读 cookie，只认 password/session token，且 `server/src/process.ts` 给托管服务自启动时一定生成并持久化 password。
- 本人修复：
  - `scripts/service-url.ts`：新增 `basicAuthorization()` 与 `managedServiceAuthorization()`，通过公开 CLI `opencode service get password` 取密码（不直接读官方状态文件），拼 `Basic base64("opencode:<password>")`；旧版 CLI 无该命令或失败时返回 undefined，不阻断转发。
  - `scripts/host.ts`：启动时取得凭据；HTTP 转发在浏览器未自带 `Authorization` 时注入；上游 WebSocket（终端）握手也带上 `Authorization`；启动探测 `/api/info` 带上凭据以显示 200。
  - `apps/app/vite.config.ts`：开发服务器 `/api`、`/auth` 代理的 `headers` 同时带 `origin` 和 `authorization`（HTTP 与 ws）。
  - `scripts/release/opencode-service.ts` / `scripts/release/server.ts`：发布版 Node 服务用同一个公开命令取凭据，HTTP 转发和 WebSocket 上游连接都带上。
  - 测试：`scripts/service-url.test.ts` 覆盖凭据编码、CLI 取值、CLI 不支持时回退；`scripts/release/opencode-service.test.ts` 覆盖发布版取密码。
- 实测：新起临时 UI 托管进程（端口 5174，避开原进程）后 `/api/info` 返回 200，`/api/session?limit=1`、`/api/experimental/flag` 返回 200，浏览器打开页面能看到会话列表；Vite 开发服务器代理 `/api/info` 也返回 200；版本提示消失（app 版本已对齐 2.6.3）。

### 2. ✅ 已修：`GET /api/plugin/gui` 形状变化与 legacy 界面代码包消失

- 缺口与根因：2.6.0 把插件界面运行时切到 Psychoscript，`Plugin.GuiBundle` 的 `code` 被删成 `{directory, manifest, revision, options}`；托管服务扫描到 legacy `./gui-experimental` `.cjs` 时只打 warn 并丢掉 `gui` 特性。我们的 `apps/app/src/runtime/plugin/web-bridge.tsx` 仍向 `GET /api/plugin/gui` 要 `code`，且只对 `features.gui` 为真的插件取包，于是 `staged-goals` 的侧栏「设置阶段目标」页签、输入框阶段胶囊和 `/stages` 相关界面全部不再加载；升级 `@opencode/client` 后 `.code` 还会直接 typecheck 失败。
- 证据：2.6.3 `/api/plugin` 返回的 `staged-goals` 只有 `features: { server: true }`，没有 `gui`；`/api/plugin/gui?id=staged-goals` 返回 404；服务日志 `legacy Electron .cjs GUI bundle is no longer supported; migrate to Psychoscript plugin.toml`；`packages/schema/src/plugin.ts` 与 `packages/protocol/src/groups/plugin.ts` diff；`packages/core/src/plugin/module.ts` 的 `loadGui` 对 legacy-cjs 直接返回 undefined。
- 本轮修复：
  - 新增 `apps/app/src/runtime/plugin/bundled-guis.ts`：把仓库自带 `plugins/staged-goals/dist/gui-experimental.cjs` 以 Vite `?raw` 动态块打入自有 Web UI。
  - `apps/app/src/runtime/plugin/web-bridge.tsx`：插件在服务端正常 active 且 id 命中自带界面包时直接用打包的代码（revision 用内容哈希），不再依赖托管服务给 code；对服务端仍返回旧 `code` 形状的兼容；对服务端返回 Psychoscript manifest 描述符时生成明确的“不支持 legacy 以外的 Psychoscript 界面”失败条目而不是把 `undefined` 当 `code` 传下去。
  - `scripts/build.ts` 在 Vite 构建前执行 `ensureBundledPluginsOrExplain()`（保证插件 dist 存在且最新）；`scripts/release.ts` 把 `buildPlugins()` 提前到 `buildWeb()` 之前（否则发布构建时 `?raw` 找不到插件 dist）。
  - 测试：`apps/app/src/runtime/plugin/web-bridge.test.ts` 覆盖“服务端 Psychoscript 描述符不再当 undefined code”和“旧 code bundle 仍透传”。
- 实测：重新构建后打开页面，命令面板仍能搜到 `打开阶段目标`（证明 `staged-goals` 界面包已加载注册）；扩展插件列表仍列出自定义插件。
- 仍存在的边界：第三方本地插件如果只有 legacy CommonJS 界面包、没有被打进自有 Web UI，在 2.6.3 托管服务下不会加载；要支持 Psychoscript 界面需要另做一套运行时（不在本次适配范围）。

### 3. ✅ 已修：版本对齐与 `apps/plugin` 类型形状

- 缺口：catalog/app 2.5.1 对服务端 2.6.3；`@opencode/client` 2.6.3 的 `ExperimentalGenerateApi` 新增 `speech`/`transcription`，`apps/plugin` 的适配器缺字段导致 typecheck 失败；`PluginInfo` 相关类型变化影响 `web-bridge`。
- 修复：版本统一升到 2.6.3（根 catalog、6 个工作区包、`bun.lock`）；`apps/plugin` 按官方 2.6.3 的最小改动把 `speech` 从插件上下文 `Omit` 掉并补 `transcription` 适配；README 版本说明从 2.4.6 更正到 2.6.3。

### 4. 其余兼容审计结论

- **错误类型与召回**：`SessionError` 逐字节未变，没有新错误 `type`；`provider.quota` / `provider.go-access` 已在 2.5.1 评审后落地（`apps/session-ui/src/timeline/projection.ts`、`timeline-next/errors.ts` 已识别 `provider.quota`）。`GoRefusal` 新增 `add_balance`/`balance` 目前本仓库未消费 Go refusal 结构（没有相关 UI 路径），不构成破坏；以后做 Go 余量 UI 时需补。
- **严格解码器与枚举**：Code Mode 子调用状态解码（`apps/session-ui/src/message/current-tool-state.ts`）仍只认 `running/completed/error/interrupted`，服务端没有新增状态；`Session.Message.Assistant.credentialID` 与 `Compaction.Completed.credentialID` 是可选字段，旧解码不受影响；`Model.Type` 新增 `speech` 但 `/api/model` 默认仅返回 chat，本仓库没有按 type 的严格拒绝路径。
- **事件形状**：`session.step.started`、`session.compaction.ended` 新增可选 `credentialID`（客户端 2.6.3 solid 数据层已会写入消息；本仓库自有代码不读该字段）；新 `session.asset.added/updated/removed` 为 ephemeral 且只在 `session_asset` 开启时发出，现有事件监听按类型订阅、未知事件忽略，不会崩；`session.compaction.started` / `step.*` 其它字段未变。事件消费点主要是 `apps/app/src/runtime/server`（数据层来自 `@opencode/client/solid`）和侧栏/tab 的 `event.on` 订阅，没有第三方严格事件解码器。
- **flag**：本仓库只从 `/api/experimental/flag` 读 `full_codemode`（`apps/session-ui/src/...` 多处），该 flag 仍存在且语义未变；没有引用已移除的 `identities`、`litellm`、`mcp_skills`；`sidebar_multi_select`、`no_project` 是对 UI 新增的 flag，目前未消费；`session_asset` 不在 UI flag 响应里，后续接入需读配置/直接处理 503。
- **插件 SDK**：`apps/plugin` 自己的 `.d.ts` 形状检查已做（见 3）；legacy `gui/*` 保留给自有 Web UI，官方新 Psychoscript `gui-experimental/*` 未拷贝（不需要，除非将来重做插件运行时）。
- **本机实测**：见四.1、四.2；托管服务始终保持运行，未重启/停止，未修改官方安装目录。新代码验证用临时 5174 端口上的 UI 托管进程完成（验证后已关闭），Vite 代理验证用临时 3011 端口完成。

## 五、上游 Web UI 新功能，按“值不值得搬”排序

说明：2.5.1 之后官方 Web UI 已不在我们拷贝的 SolidJS 层（`packages/app` 等），而是 Rune/Rust 的 `packages/desktop` 与 WASM Rune Web。以下按“服务端能力是否现成、对自有 Web UI 的价值、成本”排序；涉及“我们拷贝的层”时以自有仓库对应模块为准，不假装上游还有同名 TS 文件。

### 1. 自动化原地编辑 + timeout / state（#69833、#69595、#70829，2.6.0；#72214 权限展示，2.6.3）

- 做了什么：服务端新增 `PATCH /api/experimental/automation/:id`，可原地改 trigger/action/expires/timeout/state，不丢 id、会话、运行次数、历史与已存 state；Code 自动化不再有固定 30 秒上限，可设显式 `timeout`；创建时支持 `state` 初始值，`run` 可带 progress/详情；上游 Rune 还做了 Automations 全宽工作台、详情侧栏会话自动化列表和权限弹窗完整命令/脚本/提示词/参数/资源展示。
- 涉及：自有 `apps/app/src/automations/{edit.ts,edit-dialog.tsx,edit-machine.ts,model.ts,view.tsx,format.ts}`；权限渲染在 `apps/app/src/session/requests/` 与 `apps/session-ui` 的权限/工具行（需按实际 UI 核对 #72214 的展示面）。协议与 generated client 已随依赖升级到位。
- 价值：高。当前 `automations/edit.ts` 的注释与实现还在“HTTP 无 update，保存=create 再 delete”，会重置运行次数/state，且只能编辑 prompt 自动化；原地编辑是明显升级。
- 成本：中。要把 replace 流程改成 `automation.update`，扩展 `EditDraft` 支持 timeout/state（可选 code/shell 编辑需核对权限与 UI 约束），补 i18n 与测试；#72214 的权限展示另算小到中。

### 2. Job 实时进度展示（#69772、#71648、#71654、#71061，2.6.0）

- 做了什么：`Job.*` 统一新增 `progress?: Job.Progress`（完成比例/总数、message、phase、etaSeconds、preview URLs）；`Job.Shell` 加 `persistent` 标记；图片/视频生成在 TUI 与 Desktop 活动胶囊显示实时进度，视频支持取消。
- 涉及：自有 `apps/app/src/session/requests/model.ts`（已在处理 `experimental.job.updated` 与 job 列表）、`apps/app/src/session/composer/region.tsx`、`activity-chips.tsx` 与 `session/requests/background.ts`；`session-ui` 若要在工具行显示进度，可看 `tools/`/timeline 行。
- 价值：中高（长视频/图片生成不再只有旋转 spinner，能看到阶段和 ETA；持久 shell 也能提示）。
- 成本：小到中，无新端点、无 flag 前提，只是消费新增可选字段。

### 3. 会话资产 / Media 面板（#71654、#72312 等，2.6.0/2.6.3；需 `session_asset`）

- 做了什么：服务端新增会话资产索引与 `GET /api/experimental/session/:sessionID/asset`（类型/来源/去重/计数/游标过滤）以及 `session.asset.*` 事件；上游 Rune 在时间线每轮显示最多 6 张图/视频，`+N` 打开 Media 面板，`/media` 命令与视频全屏（与 `session_asset` 同时开）。
- 涉及：自有 `apps/app/src/session/` 或 `insights/trajectory` 侧可新增 Media 面板；需要客户端方法 `experimental.session.asset`（依赖已升 2.6.3 后有类型/方法）；消费 asset 事件更新列表，注意 revert staged/cleared 需重拉。
- 价值：中高（本仓库有很多媒体/文档会话，做只读画廊/资产清单有价值，也能与现有轨迹/上下文洞察结合）。
- 成本：中到大。前提：`session_asset` 是普通 flag（local/dev 默认开、release 默认关，且不在 `/api/experimental/flag` UI 列表里）；要真正用需用户明确在全局配置里开 `experimental.session_asset: true` 或 `OPENCODE_FLAGS=session_asset`（当前本机 release 服务为关，实测返回 503 未验证）。本轮未做。

### 4. Provider 连接体验与自定义 provider 发现（#69536、#70003、#70099、#71655，2.6.0）

- 做了什么：`Integration.AttemptEncoded.notice` 让 OAuth 登录过程展示服务商条款（Google AI Ultra 的 Unpaid Services Terms）；`Integration.Info.experimental.status` 在 identity 无人登录时把集成标记为需要登录（`identity_status` flag）；`identities`、LiteLLM、Kong AI Gateway 默认开启；`portkey`、`bifrost` 为新的实验性网关 flag；`Config.Provider.discovery` 支持从网关模型列表自动发现模型（openai/openrouter/litellm 格式，支持客户端证书与增量更新）。
- 涉及：自有 `apps/app/src/providers/connect/{machine.ts,controller.ts,dialog.tsx}`（当前 `IntegrationInfo`/`Attempt` 新字段未展示）、`providers/catalog/{providers.ts,integrations.ts}`，以及 provider 设置/新增表单如果要编辑 `discovery`。
- 价值：中。OAuth notice 与 identity_status 是小的可见性改进；Portkey/Bifrost/discovery 的 UI 面较新，且 `identities` 已是默认能力，若用户用公司登录需要展示状态。
- 成本：notice/identity_status 小到中；provider discovery 表单中。flag 前提：`identity_status` 普通 flag（release 默认关），`portkey`/`bifrost` 普通 flag（release 默认关）；`identities`/`litellm`/`mcp_skills` 已默认开无需配置。

### 5. Provider 默认 variant / effort（`Model.Info.experimental.defaultVariant`，2.6.0）

- 做了什么：模型信息在 `experimental.defaultVariant` 给出 provider 指定的默认 effort（若匹配模型 variants 之一）；Rune 的 Model favorites 也改了 effort 展示与快捷键。
- 涉及：自有 `apps/app/src/runtime/server/global-sync/utils.ts` 的 `normalizeProviderList` 目前丢弃 `model.experimental`，需要把默认 variant 带进 `Provider` 模型形状；`providers/models/{variant.ts,selection.tsx}` 与 picker 显示默认/继承。已在 2.5.1 落地的 `normalizeVariant()` 仍是基础。
- 价值：中（用户不手动选 variant 时能与官方/其他客户端语义一致）。
- 成本：小。可选字段，不构成兼容缺口；没有新的 flag。

### 6. MCP Apps 查看器（2.5.1 遗留；2.6.3 #72076 恢复 Desktop 支持）

- 做了什么：`mcp_apps` flag 下，MCP App 工具结果带 `metadata.mcpApp`，时间线工具行下方/侧面板用 sandbox iframe 渲染 `ui://` 资源并通过 JSON-RPC postMessage 桥接；2.6.0 一度未迁到 Rune，2.6.3 恢复 Desktop 的 Psychoscript 实现在 `packages/desktop/plugins/...`。浏览器的 CSP 问题（srcdoc 继承父页 CSP，需 `data:`/`blob:` URL 方案）仍未在本机验证。
- 价值：高（如果重度用 MCP Apps），但前提是 `mcp_apps` flag 在 release 默认关，要在全局配置里显式开启，且必须先在浏览器验证 CSP 解法。
- 成本：大；代码上可参考我们拷贝层中 2.5.1 已见过的 `session-ui/src/tools/mcp-app*.ts(x)` 与上游 2.5.1/2.6.3 行为，但上游已改写为 Rune，需要自己重做。本轮未动。

### 7. 侧栏多选与无项目会话（`sidebar_multi_select`、`no_project`，2.6.0）

- 做了什么：`sidebar_multi_select` 允许在侧栏多选会话/标签后批量归档、删除、置顶、静音、标已读、重命名、关闭；`no_project` 允许桌面会话不选项目、在独立持久工作目录启动，配套 `POST /api/experimental/location/scratch`。两者都在 `/api/experimental/flag` 的可适配 flag 列表中（release 默认关，local/dev 默认开）。
- 涉及：自有 `apps/app/src/shell/navigation/`、`shell/tabs/`、`new-session/`、`runtime/server/`；`location.scratch` 客户端方法已随 2.6.3 到位。
- 价值：中；但我们的导航/工作区已有自己的多选相关交互和目标目录模型，需要评估与现有交互的冲突。
- 成本：中到大。前提是显式开 `no_project` / `sidebar_multi_select`（全局配置）；本轮未做。

### 2.5.1 遗留（上次评审未做、仍然成立）

- 环境密钥管理界面（2.5.1 新增服务端 API 与 flag `env_secrets`，opt-in only，release/local 都默认关；上游 2.6 已切 Rune，需按公开 HTTP API 重做）。
- MCP Apps 查看器（见上）。
- 标题栏 tab strip 性能重构（#69411；2.6 的 Rune 重写已不提供可直接照搬的 TS 文件，如需要要在自有 Solid 层自己做）。
- 2.4.6 遗留的新版导航视图菜单/Custom 布局、Go 用量进设置（未在 git log 中看到落地）。

## 六、自研机会与仅服务端 note

- 自研机会（服务端已有能力、上游没给现成 Solid UI 或官方 UI 仅是 Rune 版）：
  - 基于 `session.asset` 的独立「媒体/文档资产」面板，可与现有轨迹、上下文洞察并联；注意 `session_asset` flag 和 503 回退。
  - 把 `Job.Progress` 接入活动胶囊和工具行，显示 phase/message/ETA/preview；纯前端。
  - 用 `automation.update` 重做自动化编辑器，顺带支持 code/shell 自动化的 timeout/state 展示（是否允许编辑 event watch 要遵守权限提示）。
  - 用 `Model.Info.experimental.defaultVariant` 在模型 picker 标出“默认 effort”；用 `Integration.Attempt.notice` 展示 OAuth 条款。
- Flag 前提提醒（需要用户明确在全局配置里开启才能实机验证/使用）：
  - `session_asset`、`no_project`、`sidebar_multi_select`、`identity_status`、`portkey`、`bifrost`、`model_promotions` 等普通 flag 在 release 构建默认关（本机 `opencode` 为 `channel=latest, local=false`）；`local/dev` 构建默认开。
  - `env_secrets`、`model_speeds`、`idle_compaction`、`codemode_wait`、`todo` 为 opt-in only，任何构建默认关。
  - 开启方式为全局配置 `experimental.<flag>: true` 或环境 `OPENCODE_FLAGS=<flag>`；不要为了评审偷偷改用户全局配置。
- 仅服务端/TUI/桌面端 note（记录备查，不涉及自有 Web UI 必做改动）：
  - Code Mode 升级（TS 注解剥离、ArrayBuffer/TypedArrays、`tools.<name>()`、`sessionID` 暴露、REPL 持久化可选）；`tools.shell()` 不再暴露 shellID/pid。
  - 图片生成 16 参考图、aspect/resolution、warnings、多图保存；视频生成实时进度/取消；Meta Muse Video 2、Google Interactions/DeepInfra 图片、内联音视频输入；生成 speech/transcription 端点；OpenAI/Anthropic prompt cache 改进与缓存统计（TUI）。
  - 新 provider 默认/实验：LiteLLM/Kong/identities 默认开启；`providers.<id>.discovery`、Perplexity web search；MCP server skills 默认开启、MCP 资源读失败重试。
  - 自动压缩上限、subagent 默认深度 2、本地会话 create/message 默认开启、Code 自动化 timeout、foreground shell 10 分钟转后台、Console workspace 配置自动应用、Windows Group Policy。
  - 官方桌面端 Rune 重写、Psychoscript GUI 插件、Theme JSON、内置浏览器引擎/静音/视频、Wayland/Linux 修复、Home 回归、Desktop-only 文件预览等：属于官方桌面端/WASM 行为，自有 Web UI 不跟随。
  - 安全修复：带凭据媒体下载跨源重定向剥离自定义头（#70088）。

## 七、建议顺序

1. **先修（本轮已完成）**：UI 认证注入（HTTP Basic）+ 界面代码包本地打包 + 版本/类型对齐；否则升级后界面直接不可用或 `staged-goals` 消失。
2. **零依赖纯 UI 小件**：Job 进度展示、`Integration.Attempt.notice` / `defaultVariant` 小改动、`automation.update` 原地编辑（服务端 API 已可用，无 flag 前置）。
3. **需要先开 flag 的调研项**：`session_asset` Media 面板、`identity_status`、`portkey`/`bifrost`、`sidebar_multi_select`/`no_project`；先在全局配置显式开启并实机验证值不值得做。
4. **大件立项**：MCP Apps 查看器（`mcp_apps` + 浏览器 CSP 方案先实测）；环境密钥管理界面（`env_secrets`）；若确实需要第三方 Psychoscript 界面插件，另做运行时适配（旧 SolidJS 界面包运行时只保留给自带的 `staged-goals`）。
5. **文档**：更新 README/版本说明，并把 UI 托管进程/开发代理的认证方式（`opencode service get password`）和 legacy 界面包限制写进相关说明。

## 八、验证状态

- 已完成：openapi 结构化对比、`packages/schema` / `packages/protocol` 源码与事件定义 diff、三个 release notes 抓取、官方源码树 v2.5.1/v2.6.3 对照；版本对齐与 `bun.lock` 更新；`bun run typecheck`、`bun run lint`、`bun run build`、`bun run test` 全部通过；UI 托管进程 HTTP/浏览器实测、Vite 代理实测；脚本测试与 web-bridge 回归测试。
- 未验证：
  - `session_asset`、`no_project`、`sidebar_multi_select`、`identity_status`、`portkey`、`bifrost`、`env_secrets`、`mcp_apps` 等 flag 门控能力，本机 release 服务默认关闭，未改全局配置做实测；`session.asset` 端点仅从源码/协议确认 503 语义。
  - `GET /api/plugin/gui` 对 Psychoscript 插件在自有 Web UI 里只验证了“不会把无 code 的响应当正常 bundle 传下去”，没有真实 Psychoscript 插件样本。
  - 官方 Web UI（Rune）新导航/Home/主题/内置浏览器等仅阅读 release notes 与源码树，没有在官方桌面端实机操作（本仓库不跟随桌面 UI，只作为参考）。
  - 发布版 `bun run release` 的 Node 服务端到端未单独跑；只验证了其共享认证 helper 的单元测试与 `bun run build` 产物（含 `gui-experimental` 动态块）。`install`/Windows/macOS 安装脚本未改。
  - `automation.update` / 权限弹窗完整文本展示 / OAuth notice / `Job.Progress` / `defaultVariant` 尚未在自有 Web UI 实测（属于后续候选，不在本轮）。
