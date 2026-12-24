# 上游 Web UI v2.6.6 → v2.6.7 适配检查与新功能清单

- 检查日期：2026-12-23
- 本机官方服务：`opencode v2.6.3`（`opencode --version` 确认；未鉴权时 `/api/info` 返回 401，浏览器侧由 UI 托管进程观察）
- 上游范围：标签 [`v2.6.6`](https://github.com/anomalyco/opencode/tree/v2.6.6) → [`v2.6.7`](https://github.com/anomalyco/opencode/tree/v2.6.7)。区间内只有 v2.6.7（2026-12-22 发布）一个 release；同日的 `cli-rs-v0.1.0-preview.7/8` 是另一条产品线的预发布，不进门比较。更早的部分已在 [upstream-2.6.6-review.md](upstream-2.6.6-review.md) 评审，本篇不重复
- 本仓库策略不变：不合并上游代码，只按 [ADR 0001](adr/0001-hard-fork-web-ui-public-api-only.md) 重做有价值的部分
- 拷贝基线不变：`THIRD_PARTY_NOTICES.md` 仍为 `v2.4.5`；本轮未改根 catalog、各工作区 `version`、`bun.lock` 和任何源码
- 调研方法：release notes 原文保存在 `%TEMP%\opencode\release-v2.6.7.md`；`openapi-diff.ts v2.6.6 v2.6.7` 做结构化对比，再用临时脚本做**全量深比较**（所有共有 schema / 路径的枚举、嵌套、required 逐项 diff）补顶层对比的盲区；本机 git 协议不通，源码取证用 `codeload` tarball（v2.6.6，缓存在 `%TEMP%\opencode\src-v2.6.6`）加 GitHub git trees API（v2.6.7，`tree-v2.6.7.json`，20661 个条目、未截断、逐文件 blob SHA），对 `packages/{schema,plugin,protocol,client,ui}` 做**逐字节等价**的文件对照；15 个候选 PR 的 diff 从 `patch-diff.githubusercontent.com` 拉到 `%TEMP%\opencode\pr-<号>.diff`

## 一、依赖与版本

- 7 个 `@opencode/*` 包（`ai`、`client`、`plugin`、`protocol`、`schema`、`theme`、`util`）在 npm 上都已发布 `2.6.7`，`latest` 为 `2.6.7`。
- 对齐状态：根 `package.json` catalog 与 6 个工作区包 `version`（`apps/app|ui|session-ui|gui-plugins|plugin|patchmark`）都是 `2.6.3`，本机托管服务也是 `2.6.3`，三者一致、不会触发 `scripts/host.ts` 的 `noteVersion` 告警。**异常标注：本机 server（2.6.3）低于上次评审到的版本（2.6.6）**，评审已领先服务器三个版本；按流程照常继续，版本号本身不作为"上游无更新"的依据。
- 若升级到 `2.6.7`：把 7 个 catalog 版本与 6 个工作区包 `version` 一起升并更新 `bun.lock`；`@opencode/plugin` 在依赖里继续保持 `workspace:*`（改回 `catalog:` 会让 `gui/*` 子路径解析失败）。这属于例行适配，不需要另行决策，但建议与本机托管服务升级同步。升级前已核对本机全局配置（`~/.config/opencode/opencode.json{,c}` 与 `OPENCODE_FLAGS`）：**没有**本区间被删除的四个 flag 的残留，无迁移风险。
- 这次区间 npm 包会带来的变化（逐文件 SHA 对照得出）：
  - `@opencode/schema`：改 `config/flag.ts`、`event-manifest.ts`、`identifier.ts`、`config.ts`、`index.ts`，删 `env-secret.ts`（另有 `package.json` 版本号与新增的 `test/identifier.test.ts`）；**`session-error.ts`、`session-event.ts` 与其余所有事件定义文件逐字节未变**。
  - `@opencode/protocol`：只删 `groups/env-secret.ts`、改 `groups/experimental.ts` 与 `openapi.json`。
  - `@opencode/client`：`src/solid/data.ts` 大幅重写（#74465，见三）+ 生成类型删除（见二）。
  - `@opencode/ai`、`theme`、`util`：未逐文件核对（不在本次对照范围），升级后靠 `bun run typecheck` 兜底。
  - `@opencode/plugin`：上游 `packages/plugin/` 80 个文件里 79 个逐字节相同，只有 `package.json` 改了版本号（`2.6.6` → `2.6.7`）；自 2.6.3 起 `packages/plugin/src` 一直未变，`apps/plugin` 预计无需适配（未实际升级，未验证）。
- **同名不同源的提醒**：`THIRD_PARTY_NOTICES.md` 映射表里的 `packages/ui`、`packages/plugin` 指的是拷贝基线 v2.4.5 时的目录，而**基线树里这两个目录只是空的发布占位（各只有一个 `.gitignore`）**，我们的 `apps/ui`、`apps/plugin` 实际源自 v2.4.5 的 `packages/app` 源码树。v2.6.7 上游的 `packages/ui`（1810 个文件，独立发布的 npm 包 `@opencode/ui`，不在我们的 catalog 里）和 `packages/plugin`（Psychoscript 插件 SDK）是 Rune 时代新建的包，**不能当作"我们拷贝的层有更新"**。我们拷贝的源目录 `packages/app|session-ui|gui-plugins|patchmark` 自 v2.6.0 起已不在上游树里（v2.6.7 树里 ABSENT），官方 Web UI 的界面改动全在 `packages/desktop`（5129 个文件）。

## 二、服务端 API 差异（openapi v2.6.6 → v2.6.7 结构化比较）

方法与局限：`openapi-diff.ts` 只比路径/方法集合与 schema 顶层属性，看不见枚举、嵌套与查询参数。本次另用临时脚本对**所有两边都有的 schema 与路径做深比较**，所以下面第三、四块是顶层报告看不到的。

校准点：operationId 217 → 214，component schemas 634 → 628。

### 新增端点（0 个）

- 没有新增路径，也没有既有路径的方法集合变化。
- 新增的唯一服务端能力是一个配置项：`Config.experimental.litellm_gateways`（普通 flag，非 `optInOnly`；release 构建默认关、local/dev 默认开）。语义："Connect named LiteLLM gateways separately, each with its own browser sign-in and model catalog."（#71623、#74424）

### 删除（本区间的主旋律：上游在收缩实验面）

1. **`/api/experimental/secret` 整个路径删除**（#74135、#74413、#74716、#74736），三个 operation 一起没了：`GET experimental.secret.list`、`PUT experimental.secret.set`、`DELETE experimental.secret.remove`。
2. **6 个 schema 删除**：`EnvSecret.ID`、`EnvSecret.Name`、`EnvSecret.Scope`、`EnvSecret.SetInput`、`EnvSecret.Summary`、`env_secret.updated`；`V2Event.anyOf` 少了它；`/api/event` 的 `types` 查询参数枚举从 105 个事件类型减为 104 个。v2.6.7 的 openapi 全文里已无任何 `env_secret` / `EnvSecret` 残留。
3. **`Config.experimental` flags**（`Config.InfoEncoded.experimental`，同样进了 `flag.ts`）：
   - 删除 `env_secrets`（环境密钥，opt-in only）、`idle_compaction`（opt-in only）、`codemode_wait`（即 notes 里的 "`wait` 实验"，opt-in only）、`identity_status`（毕业为默认能力，见六）。
   - 新增 `litellm_gateways`。
   - `flag.ts` 里 `GET /api/experimental/flag` 上报给调用方的 `ui` 列表从 `["full_codemode","mcp_apps","env_secrets","sidebar_multi_select","no_project"]` 减为 `["full_codemode","mcp_apps","sidebar_multi_select","no_project"]`；`optInOnly` 从 `{todo, codemode_wait, env_secrets, model_speeds, idle_compaction}` 减为 `{todo, model_speeds}`。
4. `Config.Patch.experimental` 删除 `env_secrets`；`packages/client` 生成类型删除 `EnvSecretName/Scope/ID/Summary`、`EnvSecretUpdated` 与 `Config.Experimental` 的 `codemode_wait`、`idle_compaction`、`identity_status`。

### 没有破坏性变更 / 有破坏性变更

- **对自有 Web UI 没有破坏性变更**：被删的端点、事件、flag、类型在 `apps/`、`packages/` 里零引用（全部命中都在 `docs/` 的历史评审里），`full_codemode`（我们唯一消费的 flag）仍在。
- **对上游自身是破坏性变更**：notes 明说升级时"stored values on upgrade"会被清掉，`Settings → Secrets` 与 `/secret` 一并移除。服务端升到 2.6.7 后，任何仍在调 `/api/experimental/secret` 或依赖 `env_secret.updated` 的第三方调用方会 404 / 收不到事件。

### 顺手确认：一部分"上游新功能"的服务器能力我们早就有

两版 openapi 逐项相同、v2.6.6 就已存在，所以下列候选都是**纯 UI 活**：

- `GET /api/experimental/session/{sessionID}/export`（`experimental.session.export`，`sanitize=true|false`，回 `SessionTransfer.Data`）——但上游的 Markdown 导出**并不用它**（见五.1）。
- `POST /api/experimental/mcp/{server}/disconnect`、`GET /api/integration/{id}`、`DELETE /api/credential/{id}`——MCP "Sign out" 用的三条（见五.2）。公开 API 里**没有**专门的"清除 MCP OAuth 凭据"端点。
- `GET /api/session` 的 `search`（标题包含）、`archived`、`directory`、`project`、`limit`、`order`、`cursor`——统一搜索用的。
- `Model.Variant`（`{ id, settings?, headers?, body? }）形状未变，`Persistent` 变体只是多出现在一些模型上（见六）。
- `terminal.copy` 的 `primary`/`both` 与 `thinking.display` 的 `"titles"`/`"updates"` 都不在 openapi 里（TUI / 模型配置项），Web UI 无涉及。读屏模式在 openapi 两版里都没有任何字段，是纯界面侧设置。

## 三、升级 note（非 API 形状）

### v2.6.7（Core 部分，与我们相关的）

- **`@opencode/client` 的 `solid/data.ts` 重写**（#74465）：会话实时更新与重放/并发刷新的合并逻辑整个换了（新增 `mergeAssistant`、按会话的 `MessageRead`、`message.missed()` 触发重同步、compaction 事件去序、会话移动的读取合并、表单 hydration 合并、eviction 修复），附带 4 个测试文件。这是 npm 依赖层，升级 catalog 即得；`apps/app/AGENTS.md` 的 "Transcript reads" 一节描述的正是这个文件的行为，**升级后需要按新版行为复核该节与 `apps/app/test-browser/timeline-cache.test.ts`**。
- **`identity_status` 毕业**（#74415）：`packages/core/src/config/plugin/identity.ts` 把 `required` 写死为 `true`，不再读 `Flag.Service`；OIDC 无人登录时"需要登录"的状态从此始终上报。
- **ID 生成修复**（#74399）：`packages/schema/src/identifier.ts` 在同一毫秒超过 4095 个 ID 时让 `lastTime++`，保证 ID 有序。自有代码里 ID 只作并列兜底（`runtime/server/sync.tsx:137`、`home/sessions/index.ts:50`、`session/requests/background.ts:286` 等，主键都是时间），此修复只会让顺序更稳，无需改动。
- `Persistent` 变体（#74258）全在 `packages/core`（22 MB 的 diff 主要是 `models-dev/snapshot.txt`），没有改 schema / protocol / client。
- 其它（无需自有 Web UI 改动，备查）：`decision()`/`decisions` 支持 Azure 与 Vertex；LiteLLM 内置模型从 `models.dev` 补全 + `experimental.litellm_gateways`；Code Mode `tools.shell` 输出上限 1 MiB 并去掉行数上限；Claude `thinking.display` 加 `"titles"`/`"updates"`；`models.dev` catalog 刷新；MCP OAuth 刷新修复；Bedrock `apiKey: false`；`opencode run` 不再挂在未唤醒的提示上；Code Mode 签名里空枚举渲染为 `never` 等。

### v2.6.7（TUI）

- `terminal.copy` 增加 `primary`/`both`；`opencode mini` 输出修复。均与 Web UI 无关。

### 官方桌面端 / 官方 Web 的本区间产品变化（仅了解；全部在 `packages/desktop` 的 Rune 实现，没有一个 PR 落在我们拷贝的层）

- Highlights：会话导出为 Markdown/JSON；Files 面板内联预览本地 `.html`/`.htm`（桌面端实时、官方 Web 静态），保留 Open in browser；`Settings → Appearance → Screen reader`（Auto/On/Off）；`Persistent` 变体。
- 改进：更清晰的权限提示（MCP 参数摘要、artifact 标题/目标/可见性、自动化 scope 置于可展开的 Script 区之上）；模型详情卡（Provider/Context/capabilities，hover 或方向键高亮时出现）、输入框/Favorites/Recent 显示 serving provider、搜索名与版本任意顺序；opt-in 的 `Settings → Experimental → Unified search`（All/Sessions/Commands/All projects/Archived）；实验性 Media 标签内联播放音视频、去掉输入框 media pill；已登录 MCP 服务器的 `Sign out`（带确认）；63 个 locale 的侧栏文案；大量性能优化（启动、渲染、体积、搜索）。
- 修复：远程来源的界面代码包按来源服务器隔离、特权命令只给特权插件；远程/官方 Web 插件 `Store` 持久化；侧栏/标签拖拽/Worktree 设置一致性/终端/MCP 列表自动刷新/待发提示 outbox 等一批；CJK 与全角文本在官方 Web 上不再过粗、自定义字体在官方 Web 上先解析再回退（#74352、#74641——是 Rune Web 自身字体管线的修复，与我们的实现不同，**未验证**我们是否有同类现象）。

## 四、先修：适配缺口

**结论：未发现适配缺口。** 本区间是纯删除 + 一个新 flag，没有新增形状；逐条审计如下：

1. **版本对齐**：仓库 catalog 与 6 个工作区包、本机托管服务都是 `2.6.3`，一致。评审领先服务器三个版本（2.6.3 < 2.6.6 < 2.6.7）属正常，升级时按一、的步骤做。
2. **错误类型与召回**：`packages/schema/src/session-error.ts` 逐字节未变（git tree SHA 对照），没有新错误 `type`，`retryAfterMs` / `response.body` 仍在。`apps/session-ui/src/timeline-next/errors.ts` 的 `usageLimit()` 不受影响。
3. **严格解码器与枚举**：深比较没有发现任何状态枚举变化；`apps/session-ui/src/message/current-tool-state.ts:80` 的 `Schema.Literals(["running","completed","error","interrupted"])` 继续有效。唯一的枚举变化是 `Config.experimental` 的键与 `/api/event` 的事件类型列表（都是删除，且我们未消费）。
4. **事件形状**：`session-event.ts` 与所有 `*event*.ts` 逐字节未变；`event-manifest.ts` 只是去掉了 `...EnvSecret.Event.Definitions`。事件类型 105 → 104，删的是 `env_secret.updated`，我们从未订阅。`@opencode/client` 2.6.7 的 `solid/data.ts` 重写属升级项（见三、七）。
5. **flag 与实验能力**：`flag.ts` 的增删见二；`optInOnly` 现为 `{todo, model_speeds}`。我们只从 `/api/experimental/flag` 读 `full_codemode`，仍在。本机全局配置无被删 flag 的残留。2.6.6 评审列出的 `session_asset`、`no_project`、`sidebar_multi_select`、`portkey`、`bifrost` 等普通 flag "release 默认关" 的提醒继续有效；`identity_status` 已不再是 flag。
6. **插件 SDK 与宿主契约**：上游 `packages/plugin/src` 逐字节未变，`apps/plugin` 无需适配（升级后以 `typecheck` 为准）。`packages/ui` 上游删了 17 个 `ui.secret.*` 文案，我们的拷贝里从未有过这些键（`grep` 零命中），无需处理。
7. **UI 托管进程与代理**：本区间没有 HTTP 传输层变化（ETag/gzip/keep-alive 是 2.6.4 的事，见上一份评审），`scripts/host.ts`、Vite 代理、发布版 Node 服务无需改。
8. **本机实测**：本机托管服务是 2.6.3 且不能重启/替换，2.6.7 的行为（删除端点后的 404、`litellm_gateways`、`identity_status` 常开、`solid/data.ts` 新合并逻辑）**均未在真实 2.6.7 服务上实测**；以上结论来自 openapi、git tree 逐字节对照与 PR diff。

## 五、上游 Web UI 新功能，按"值不值得搬"排序

说明：本区间所有 UI 类 PR 的文件**全部在 `packages/desktop`**（逐个核对 15 个 PR 的 `diff --git` 清单），没有一个能直接照搬；以下按"公开 API 是否现成、对自有 Web UI 的价值、在自有 Solid 层重做的成本"排序，落点写自有仓库文件。

### 1. 会话导出为 Markdown（#74448，2.6.7）

- 做了什么：命令面板新增 `Export session as Markdown`，会话菜单 `Export` 分成 `JSON` / `Markdown` 两项（侧栏行操作、置顶区、分区菜单同享）；`/export` 保持 JSON。Markdown 匹配 cli-rs TUI 的完整格式：头部 `# {title}` + Session ID / Created / Updated，每条消息以 `---` 分隔，`## User`（原文）、`## Shell`（围栏命令与输出）、`## Assistant`（文本原样、`_Thinking:_` 块、每个工具 `**Tool: {name}**` + `**Input:**` JSON 围栏 + 输出文本，出错给 error message、流式中给空）。
- 数据来源：上游 `export_payload` 走 `GET /api/session/{id}` + 按页取 `/api/session/{id}/message`（每页 200、最旧在前），**与自有 `fetchSessionExport` 完全同一路径**（`apps/app/src/session/commands/export.ts:13`、`apps/gui-plugins/src/context/export.ts:11`），两边的载荷都是 `{ info, messages }`。不用 `session.export` 端点，无 API / flag 前提。
- 涉及（自有）：`apps/app/src/session/commands/` 的 `export-machine.ts`（`export.requested` 事件带格式）、`export.ts`（`saveSessionExport` / `downloadSessionExport` 按格式给 MIME `text/markdown;charset=utf-8` 与 `.md`，文件名复用 `sessionExportFilename` 改扩展名）、新增纯函数 `export-markdown.ts`（序列化器，按 AGENTS.md 用单测护住格式契约）；命令与菜单入口在 `apps/app/src/shell/commands/`、`shell/titlebar/` 的会话菜单；Context 面板的导出按钮 `apps/gui-plugins/src/context/usage-view.tsx:212` 可一并加格式；文案只加英文源 `command.session.exportMarkdown`（其它 locale 走英文回退，不改现有 `command.session.export.description`）。
- 价值：中高（可读的会话归档、贴进文档/Issue）。成本：小到中（序列化器 + 状态机加一个格式维度 + 入口与测试）。差异点：上游时间用 TUI 的 `M/D/YYYY, H:MM:SS AM/PM` 硬格式，我们应走应用自己的日期格式化与 i18n；上游对截图密集页有 `200→50→10→1` 的缩页策略，我们用 `mediaRefs: false` 已规避，不必照搬。

### 2. 已登录 MCP 服务器的 "Sign out"（#74812，2.6.7）

- 做了什么：对 OAuth 型且已有存储凭据的 MCP 服务器，行菜单提供 `Sign out`，先弹确认（"Sign out of {{name}}?" / "{{name}} stops working until you sign in again."）。实现是纯公开 API：`Mcp.Server.integrationID` → `GET /api/integration/{id}` 取 `connections[]` 里 `credential: true` 的 id → 逐个 `DELETE /api/credential/{id}` → 重新 `GET /api/mcp`。不重连、不 `disconnect`。
- 涉及（自有）：`apps/app/src/providers/connect/mcp.tsx:224`（现在只有"启用/停用"开关，调 `mcp.disconnect` / `mcp.connect`）、`apps/app/src/settings/providers/extensions.tsx`（状态标签与 `mcp.status.changed` 同步）、`apps/gui-plugins/src/details/server-panel.tsx:1388`。需要：行菜单项 + 确认对话框 + 一个小的状态机（进行中 / 失败 / 完成），凭据类型 `Integration` 的 `connections` 已在生成的 `@opencode/client` 类型里。
- 价值：中（切换账号、清理失效授权；现在只能停用，凭据仍留着）。成本：小。前提：无 flag；端点自 v2.6.6 起未变（2.6.3 服务上是否已有 `integrationID` 字段**未验证**）。

### 3. Files 内联 HTML 预览：`.htm` 与"惰性 / 显式打开浏览器"的安全姿态（#72714，2.6.7）

- 做了什么：本地 `.html`/`.htm` 默认在 Files 查看器里**内联**预览，不再整块换成浏览器面板；查看器保留显式的 Open in browser。桌面端宿主可提供实时嵌入式浏览器（CSS/JS/资源/链接都活），官方 Web 没有，回落到**惰性静态预览**（不跑脚本）；只有显式动作才启动会跑脚本的预览。
- 自有现状：在浏览器里运行时（`!desktop`）已经内联预览 `.html`（`apps/gui-plugins/src/file/artifact-view.tsx:724` 的 `ArtifactFrame`，沙箱 `allow-scripts allow-popups allow-forms allow-modals`，源是 `findableHtml` 生成的媒体源，所以**会跑脚本、相对资源不解析**）；桌面端把 HTML 路由到浏览器面板（`renderer.tsx:302`、`:978`）。`.htm` 不识别（`apps/gui-plugins/src/file` 里没有 `htm` 字面量）。
- 可做面：① 把 `.htm` 加进 `artifactKind` 路由（小，纯逻辑）。② 安全姿态对齐：默认惰性（去掉 `allow-scripts`）+ 工具栏一个"运行脚本 / 在浏览器打开"的显式动作，`artifact-toolbar.tsx` 已有 `html` 开关可挂。②是产品决策，不是缺陷。
- 价值：①中低（正确性）；②取决于是否在意预览本地 HTML 时执行脚本。成本：①小；②小到中。无 API / flag 前提。

### 4. 权限提示细化（#73635、#74251，2.6.7）

- 做了什么：权限 dock 显示 `Details` / `Request details for {{action}}`，MCP 工具给参数摘要，artifact 发布显示标题、目标与可见性（"Publish "{{title}}"?"），自动化权限把 scope 列在可展开的 `Script` 区之上，并显示 "All files (*)"、"Still requires approval: {{patterns}}"。全部基于现有 `PermissionAsk` 载荷，无 API 变化。
- 涉及（自有）：`apps/app/src/session/requests/session-permission-dock.tsx`（现在完整滚动展示参数）、权限行渲染与文案 `en.ts`。
- 价值：中低（减少误批准）。成本：中（要按工具类型分派摘要逻辑，且 `always` / `patterns` 的语义要对准 schema）。无前提。

### 5. 模型详情卡改为 hover / 方向键高亮时出现（#73848、#73888、#73900，2.6.7）

- 做了什么：Rune 的 presets 选择器在 hover 或方向键高亮时显示 Provider / Context / capabilities 卡片，输入框、Favorites、Recent 显示 serving provider，预设菜单加宽，搜索名与版本任意顺序，去掉 `Fast and Flex` 提示。数据来自 `Model.Info`（未变）。
- 自有现状：已有 `model.details.*` 文案（"{{provider}} · {{context}} context"、输入/工具能力）与 `apps/app/src/providers/models/{models,picker-header}.tsx`，详情已展示，只是形式不同。
- 价值：低（已有同等信息）。成本：小到中。不建议单独立项。

### 6. 统一搜索（#73672、#74357，2.6.7）

- 做了什么：opt-in 的 `Settings → Experimental → Unified search`——一个带标签页的搜索对话框（All / Sessions / Commands / All projects / Archived）、按项目过滤；会话搜索默认标题匹配优先。它是**桌面端本地设置**（`unifiedSearch`，dev 构建默认开、stable/beta 默认关），**不是**服务端 `Config.experimental` flag；上游代码注释直接引用了老 TS 版 `palette.ts:435-441`，即我们这一脉的演进。
- 自有现状：`apps/app/src/shell/commands/palette.ts:453` 已把命令与 `session.list({ search })` 混在一起。缺的只是 Archived / 跨项目维度。
- 价值：低到中。成本：中。可只挑"Archived 切换"做。

### 7. 读屏模式（#74793、#74804，2.6.7）——不适用

- 做了什么：`Settings → Appearance → Screen reader`（Auto/On/Off），"Announce chat status and enable screen reader support"。核心是**原生桌面**能力：用 `tx.system_screen_reader()` / `tx.assistive_technology()` 做操作系统级检测，`speech` 模块口头播报状态，`OPENCODE_ACCESSIBILITY` 覆盖"native only; None on wasm32"；"native browse mode"指系统读屏器激活时不再拦截单键快速导航——这是 Rune 自绘引擎才有的问题。78 个文件里 64 个是 locale。
- 结论：浏览器原生无障碍树的 Solid Web UI 不存在这个问题，**不建议搬**。可借鉴的只有"思考/停止状态用 live region 播报"这一点，而自有代码已有分散的 `aria-live` 用法，是否成体系未评估。

### 2.6.3 / 2.6.6 遗留（上次评审未做、仍然成立）

上一份 `upstream-2.6.6-review.md` 没有"落地状态"节；`git log` 在其后只有 shadow-clone、proactive-compaction、trajectory、insights、host 等自有功能提交，没有搬运记录。逐项核对自有文件确认**全部未落地**：CSV/TSV 的 `\r` 与引号空行 bug 仍在 `apps/gui-plugins/src/file/artifact.ts:33,74`；`usageLimit()` 仍只读 `retryAfterMs`（`timeline-next/errors.ts:46`）；预览仍 `max-width: 768px`（`artifact-view.css:276`）；Prompt 发送键仍硬编码（`composer/editor/editor.tsx:453`）；`automations/edit.ts:19` 仍写"HTTP 无 update"。详见该文档第五节与 2.6.3 评审第五节，本篇不重复展开。

**本区间让两个遗留候选发生变化**：

- **环境密钥管理界面（`env_secrets`）已过时**：上游把端点、flag、`Settings → Secrets`、`/secret` 整个删了。从 2.6.3 / 2.6.5.1 / 2.6.6 的候选清单里划掉，不要再立项。
- **`identity_status` 展示的 flag 前提消失**：2.6.7 起该能力常开，`Integration.Info.experimental.status` 始终上报；若要做"需要登录"提示，不再需要先在全局配置开 flag（但本机 2.6.3 服务仍需 flag）。

## 六、自研机会与仅服务端 note

- **`Persistent` 变体**（#74258）：服务端开始在声明 `disabled` effort 的 Responses API 模型上提供 `Persistent`，按 API 各自的 effort 列表，子代理不继承。`Model.Variant` 形状未变，若我们的选择器泛化渲染 `variants`，新变体自动出现，无需改动（**未验证**自有选择器对 `variants` 的渲染深度）。
- **`experimental.litellm_gateways`**：普通 flag（release 默认关）。UI 面是 `/connect` 里按名字连接多个 LiteLLM 网关、各自登录与目录。只有确实在用 LiteLLM 网关时才值得立项，且需用户先在全局配置显式开启。
- **Psychoscript 插件的安全边界**（#73809、#73856、#73886、#73901）：远程来源的界面代码包按来源服务器隔离，特权命令与 `Console` 检查、`eval`、`clear` 只给特权插件；远程/官方 Web 的插件 `Store` 持久化修复（#73904、#73971）。我们的 `apps/app/src/runtime/plugin/web-bridge.tsx` 仍只跑打包的 legacy CommonJS 包（`staged-goals`），现在不受影响；将来若立项 Psychoscript 运行时，这两组 PR 是设计输入。
- **官方 Web 的字体修复**（#74352、#74641）：Rune Web 自身管线的修复。我们用 Inter + OpenMono + 系统 CJK 回退（`apps/app/AGENTS.md` Fonts 节），实现不同，CJK 是否过粗**未验证**。
- **仅官方桌面端 / 官方 Web（了解即可）**：Media 标签内联音视频（依赖我们尚未立项的 `session_asset` Media 面板）；侧栏文案 63 语言（我们是自己的 i18n）；Worktree 设置一致性、终端、睡眠/日志脱敏、上游 UI 引擎修复等。
- **仅服务端 / TUI**：见三、"其它"。`GET /api/experimental/flag` 现在只上报 4 个 flag，响应形状（`Record<string, boolean>`）未变。

## 七、建议顺序

1. **先修缺口**：无。本区间不需要为适配改任何代码。
2. **零依赖纯 UI（若做）**：导出 Markdown（复用现有导出状态机与数据路径，性价比最高）；MCP Sign out（三条公开 API 都现成）；`.htm` 路由（几行）。2.6.6 遗留里 CSV/TSV 解析修正仍是已定位的自有 bug，建议一并处理。
3. **依赖升级**：升到 2.6.7 时把 7 个 catalog + 6 个工作区 `version` + `bun.lock` 一起做，跑 `typecheck`/`test`/`build`，并按 #74465 复核 `apps/app/AGENTS.md` 的 "Transcript reads" 与 `apps/app/test-browser/timeline-cache.test.ts`；`@opencode/plugin` 保持 `workspace:*`。最好与本机托管服务升级同步，服务端升到 2.6.7 后顺手验证 `/api/experimental/flag` 不再含 `env_secrets`。
4. **需产品决策**：权限提示细化、HTML 预览的惰性/显式姿态、统一搜索的 Archived 维度、`identity_status` 需要登录提示（前提已放宽）。
5. **不建议**：读屏模式（解决的是 Rune 自绘引擎的问题）；环境密钥管理界面（上游已删）。
6. **文档**：若升级，更新 README/版本说明；若搬运，按 `references/porting.md` 开独立 worktree 并在本评审文档追加"落地状态"。

## 八、验证状态

- 已完成：抓取 v2.6.7 release notes 原文；`openapi-diff.ts v2.6.6 v2.6.7`（217→214 operationId、634→628 schema）与全量深比较（`Config.InfoEncoded.experimental`、`Config.Patch`、`V2Event`、`/api/event` 的 `types`）；顺手确认导出/MCP/`/api/session` 搜索端点与 `Model.Variant` 在两版相同；GitHub git trees v2.6.7（未截断）对本地 v2.6.6 树做 `packages/{schema,plugin,protocol,client,ui}` 逐文件 blob SHA 对照，并对 9 个变化文件做精确 diff；15 个候选 PR 的 diff 逐个核对文件归属（全部在 `packages/desktop`，#74258 在 `packages/core`，#74415 在 schema/protocol/core/client，#74465 在 client）；npm registry 确认 7 个包 2.6.7 已发布；核对自有仓库对应文件（导出两处实现、MCP 开关、HTML 预览、命令面板、模型详情、严格解码器、flag 消费点、2.6.6 候选的落地状态）；核对基线 v2.4.5 树确认上游 `packages/ui`/`packages/plugin` 同名不同源；只读核对本机全局配置无被删 flag 残留。
- 未验证：
  - 按流程未改仓库任何代码/版本，未在 2.6.7 依赖上跑 `bun run typecheck`/`test`/`build`；`apps/plugin` 预计无需适配但未实测。
  - 本机托管服务仍是 2.6.3 且不能重启/替换，2.6.7 的删除行为、`litellm_gateways`、`identity_status` 常开、`solid/data.ts` 新合并逻辑均未在真实 2.6.7 服务上实测；`Integration.connections` / `Mcp.Server.integrationID` 在 2.6.3 服务上是否已有未查（MCP Sign out 候选依赖它们）。
  - 官方桌面端/官方 Web 的新交互只从 release notes 与 PR diff 了解，没有实机操作；候选 2/3/4 的界面改动未做原型。
  - `@opencode/ai`、`theme`、`util` 三个包的区间变化未逐文件对照；`packages/client` 的 `effect` 生成代码的变化未细看（我们用 `promise`/`solid`）。
  - v2.6.7 的 `codeload` tarball 在本会话里下载超时未完成（只到约 104 MB、未解压），残留的部分文件已删除，以免下次评审的 tarball 流程误把它当成完整缓存；源码取证改用 git trees API 完成，结论不受影响。下次评审若要 `src-v2.6.7` 本地树，需重新下载。

## 九、落地状态（2026-12-24）

按 Pinpoint 批准清单完成 `2.6.3 → 2.6.7` 版本对齐与 11 项能力搬运，在独立 worktree 分支 `upstream-2.6.7-port` 上落地。落地时托管服务已是 `opencode v2.6.7`（评审时仍为 2.6.3），仓库 catalog 与 6 个工作区包已对齐到 2.6.7，版本不一致提示消失。

### 已搬入（按提交）

| 能力 | 来源 | 提交 |
| --- | --- | --- |
| 版本对齐 2.6.7（catalog、6 个工作区包、`bun.lock`、README 版本说明） | 例行适配 | `cf2195e` |
| CSV/TSV 预览解析修正（CR-only、带引号单列空行） | 2.6.4 #72622 | `adbab10` |
| 渲染 Markdown/HTML 预览全宽切换（`view.fullWidth` 插件 Store 持久化） | 2.6.5 #72826 | `ddff149` |
| `.htm` 内联预览回归测试（`@opencode/util` 2.6.7 已映射，无本地分支） | 2.6.7 #72714 | `31997f2` |
| Claude `provider.quota` 结构化用量窗口展示（`timeline/usage-limit.ts` 共享） | 2.6.4 #72241 | `7363b29` |
| Prompt 发送/换行快捷键可配置（`settings.keybinds` 的 `prompt.*` 五行） | 2.6.5 #73023 | `b4094af` |
| 会话导出 Markdown（JSON/Markdown 双格式；命令面板、会话头、Home 行、标签、置顶、侧栏、Inbox、Context 面板） | 2.6.7 #74448 | `f994ade` |
| MCP Sign out（`integration.get` → 逐个 `credential.remove` → 刷新列表，app 与 details 插件两侧状态机） | 2.6.7 #74812 | `8004b35` |
| 集成登录提示（`Attempt.notice`、`Integration.Info.experimental.status`） | 2.6.3 | `a441831` |
| 模型默认变体（`Model.Info.experimental.defaultVariant` 归一化与展示） | 2.6.3 | `18b8b82` |
| 自动化原地编辑（`automation.update`，只发变化字段，检查器展示 `timeout`/`state`） | 2.6.3 | `e5c476f` |
| Job 实时进度展示（`JobInfo.progress` 接入活动菜单行，补 image/video 行与取消） | 2.6.3 | `6c6ede8` |

功能手册同步提交：`b5eb1d5`、`8be8504`、`2279eb0`、`621a51e`（`workspaces-files`、`timeline`、`composer`、`settings`、`session`、`context-panel`、`home`、`providers-models`、`automations`、`requests`）。

### 未搬 / 不立项（按 Pinpoint 约定）

- 读屏模式（#74793/#74804）：Rune 自绘引擎专属问题，不适用浏览器原生无障碍树的自有 Web UI。
- 环境密钥管理界面：官方 OpenCode 2.6.7 已删除相关端点、flag 与设置页。
- Sidebar 整体重做、模型详情卡改版、统一搜索整体重做、需显式全局 flag 的能力（`session_asset` Media 面板、`mcp_apps` 查看器、`sidebar_multi_select`/`no_project`、`portkey`/`bifrost`）、Psychoscript 界面代码包运行时：本轮不做。
- 已知遗留：权限提示细化（#73635/#74251）、HTML 预览默认惰性 + 显式运行脚本的安全姿态、统一搜索 Archived 维度、`settings.permissions.tool.automation_update.description` 文案、`timeout`/`state` 编辑入口、MCP Sign out 浏览器级用例。

### 验证（最终提交 `621a51e`）

- `bun run typecheck` 通过。
- `bun run lint` 通过（oxlint、`lint-styles` 0 new violations、`check-text` 0 problems）。
- `bun run test` 通过：scripts 49、app unit 3404、app browser 391、ui 696、session-ui 771（3 skip）、gui-plugins 980、plugin 43、patchmark 23，各插件全过。
- `bun run build` 通过（先构建 `plugins/staged-goals` 的 `dist/gui-experimental.cjs`，产物 git 忽略）。
- 功能手册校验通过（32 个条目、968 处路径引用）。
- 未验证：未在浏览器中人工点击验收各 UI 新交互；未对真实 2.6.7 服务实测 MCP Sign out、`automation.update` 过期 `expires` 与 done 重新激活行为、真实 `previews` URL 形式。
