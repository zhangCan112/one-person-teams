# 上游 Web UI v2.4.6 → v2.5.1 适配检查与新功能清单

- 检查日期：2026-12-10
- 本机官方服务：`opencode v2.5.1`（`opencode --version` 确认；未鉴权时 `/api/info` 返回 401，浏览器侧由 UI 托管进程观察）
- 上游范围：标签 [`v2.4.6`](https://github.com/anomalyco/opencode/tree/v2.4.6) → [`v2.5.1`](https://github.com/anomalyco/opencode/tree/v2.5.1)，中间是 v2.5.0、v2.5.1 两个功能版；v2.4.5 → v2.4.6 已在 [upstream-2.4.6-review.md](upstream-2.4.6-review.md) 评审且大部分落地，本篇不重复
- 本仓库策略不变：不合并上游代码，只按 [ADR 0001](adr/0001-hard-fork-web-ui-public-api-only.md) 重做有价值的部分
- 调研方法：本机 `packages/protocol/openapi.json` 两版结构化对比（文件留在 `%TEMP%\opencode\openapi-2*.json`）；上游 v2.4.6 / v2.5.1 两份完整源码树本地对照（`%TEMP%\opencode\src-*`）+ 相关 PR 的 diff。注意：本机到 github.com 的 git 协议不通（clone 失败），codeload 与 patch-diff 可用，下次调研直接沿用

## 一、依赖与版本

npm 上 7 个 `@opencode/*` 包（`ai`、`client`、`plugin`、`protocol`、`schema`、`theme`、`util`）都已发布 2.5.1。本仓库 catalog 还钉在 2.4.6：

- 服务器已是 2.5.1，`apps/app` 版本还是 2.4.6，host 进程的版本不一致提示会再次出现（`scripts/host.ts` 的 `noteVersion`）。
- 升级本身很小：catalog 版本号 + 各工作区包 `version` 字段。`@opencode/plugin` 保持 `workspace:*`，不要改回 `catalog:`（2.4.6 的教训）。
- 升级会顺带带来两处我们不用自己写的修复：`@opencode/client` 的 `session.model.selected` 改用 `reconcile()` 整体替换 model（避免残留旧 variant，#69482 的客户端一半），以及 schema/protocol 的全部新形状。

## 二、服务端 API 差异（openapi v2.4.6 → v2.5.1）

operationId 207 → 212，component schemas 598 → 612。事件 payload 文件 `session-event.ts` 两版逐字节相同——**没有面向 Web UI 的事件形状变化**。

### 新增端点（5 个 operationId，3 条路径，全部 experimental）

1. `POST /api/experimental/mcp/{server}/app/resource`（`experimental.mcp.app.resource`）：读取 MCP App 视图的资源（如视图自己的 `ui://` 文档）。`ui://` 免费读；其他资源按 `read_mcp_resource` 工具的同一权限询问。请求 `{sessionID, uri}` → `{location, data: Mcp.ResourceContent}`。
2. `POST /api/experimental/mcp/{server}/app/call`（`experimental.mcp.app.call`）：MCP App 视图代用户调用该服务器的工具，与模型调用走同一 permission action；只允许 `_meta.ui.visibility` 含 `"app"` 的工具；拒绝以 `isError` 结果返回给视图而不是终止 step。请求 `{sessionID, name, arguments?}` → `Mcp.AppCallResult`。
3. `/api/experimental/secret`：`GET` 列表（只回元数据，值永不返回）、`PUT` 新建/轮换（写只入，`value` ≤ 64KB，`scope: global | project`，可带 `projectID`）、`DELETE` 按 `name` + `scope`。事件 `env_secret.updated`。

两个能力各有 flag：`mcp_apps`、`env_secrets`，都在 `Config.experimental` 里；server 通过 `GET /api/experimental/flag` 把 flag 报给客户端（上游 app 用 `data.flag("mcp_apps")` 判断）。

### 新增 schema

`EnvSecret.*`（`ID` 为 `sec_` 前缀）、事件 `env_secret.updated`；`Mcp.AppCallResult`、`Mcp.ResourceContent(+Part)`；`Model.Promotion`（`{factor, until}`）、`Model.Speed`（`{base, id, faster}`）；`Config.Identity.CommandEncoded / OidcEncoded / Token`。

### 变更（顶层属性）

- `Mcp.RemoteConfigEncoded`：`+pool`、`+identity`。
- `Model.Info`：`+experimental`（`{speed, promotion}`）；`Provider.Info`、`Connection.CredentialInfo`、`Config.Patch`、`Config.InfoEncoded`（`+identities`）同理。
- `Config.experimental` flags：`+mcp_apps`、`+env_secrets`、`+model_speeds`、`+model_promotions`、`+identities`、`+litellm`，`−google_ai_plan`。

### 没有破坏性变更

没有删除的路径、schema 或顶层属性（`Model.Speed` 是 2.4.6 删掉后以 experimental 形式回归，属新增）。2.5.0 的 `plugin.use` 策略收紧是配置语义变化，不是 API 形状变化（见三）。

### 顺手确认：一部分"上游新功能"的服务器能力我们早就有

- `GET /api/session` 的 `search`（按标题、忽略大小写）、`order`、`limit`、`cursor`、`archived`、`parentID` 参数 **2.4.6 就有**；我们装的 client（2.4.6）的 `SessionListInput` 类型齐全。上游 #68892「Home 跨 server 搜会话」是纯 UI 改动。
- 事件 `session.model.selected` / `session.agent.selected`（durable SSE，带 `location.directory` 跨 workspace 路由）在 2.4.6 client 里就有，我们的数据层已在消费。#69482 是 composer 消费端工作。
- `AutomationTarget` 的 `{ subagent, model? }` 形状 2.4.6 已有。#68503 是我们的 automations UI 没消费。
- 我们的 2.4.6 schema 里 `SessionError` 已有 `retryAfterMs` 字段，`type` 是自由字符串——所以 2.5.1 新错误类型 `provider.quota` 我们**能解码**，缺的只是 UI 处理（见四.2）。

## 三、升级 note：`plugin.use` 策略收紧（#69172）

策略检查对象改为"npm 实际会装什么"：registry 包按包名；别名 `x@npm:pkg` 按 `pkg`；`file:`/目录源按解析后的绝对路径（`..` 先 resolve）；Git/URL 源按 npm 记录形式（`github:acme/plugin`、`git+https://…`）。deny 同时匹配 target 和 config 里写的原始 spec。

**对本地文件插件也有影响**：自动发现的 `.opencode/plugin|plugins` 目录里的插件以 `{type: "add", target: <绝对路径>}` 走同一条检查。没有任何 `plugin.use` 规则时一切照旧；但 `deny *` 之下本地插件同样被挡，除非 allow 规则匹配它的路径——路径通配的 allow 仍然有效（如 `*`、`/opt/plugins/*` 这种形式），而 `allow acme-*` 这类通配只对 Git/URL 源失效。本仓库的自带插件走全局插件目录安装，若用户配置过 deny 规则需在文档里写清 allow 怎么写。

## 四、先修：服务器已是 2.5.1，我们的 UI 还停在 2.4.6 时代的两个缺口

这两项与"要不要搬新功能"无关，是升级已经造成的现实差异，优先做。

### 1. Code Mode 中断的子调用被静默丢掉（#68000，2.5.1）

服务器现在把被中断打断的兄弟子调用记为 `status: "interrupted"`（真正的失败仍是 `"error"`）。我们的 `apps/session-ui/src/message/current-tool-state.ts:80` 解码器只认 `Schema.Literals(["running", "completed", "error"])`，`decodeUnknownOption` 解码失败返回 `Option.none`，`executeToolCalls` 用 `flatMap(Option.toArray)` 把它**静默丢弃**——展开的工具行里看不到被打断的调用，副标题（取最后一条）也可能落到 undefined。

上游补丁四处，都落在我们的拷贝层（packages/session-ui），函数名与我们现有代码一致，可直接对照：

- `message/current-tool-state.ts`：解码器 Literals 加 `"interrupted"`，`executeToolSubtitle` 保留 interrupted 在折叠标题里；
- `timeline-next/codemode.ts`：`collapseExecuteCalls`（interrupted 不覆盖已折叠的 error 状态）、`flattenExecuteParts`（`errorOwner` 找最后一个非 interrupted 的 error；interrupted 合成 part → `status: "error", error: {type: "aborted", message: "Tool execution interrupted"}`）；
- `timeline/facts.ts`：interrupted 记 `status: "error", failed: false, stopped: true`（"stopped" 语义扩展为"被中止"）；
- `components/message-part.css`：`[data-status="interrupted"]` 的 name/args 用 faint 色。

配套回归测试：把"中断时子调用 mixed completed/interrupted/error"的事件序列做成快照。

### 2. `provider.quota` 错误没有 UI 处理（#69369，2.5.1）

Claude 订阅计划限额（rejected 且有 `resetsAt`）现在报成 `AIError{reason: QuotaExceededError{message, retryAfterMs}}` → 会话错误类型 **`provider.quota`**（`retryAfterMs = resetsAt*1000 - now`，钳 ≥0），不再自动重试。我们的 2.4.6 schema 能解码它，但 UI 只认识 `provider.free-limit` / `provider.go-limit` / `provider.go-access`：

- 上游也没有为 `provider.quota` 加专门渲染（reset 时间只存在于错误消息文本里），通用错误卡片兜底。
- 我们想显示重置时间，是自研小改：把 `provider.quota` 纳入 `usageLimit()`（`session-ui/timeline/projection.ts`、`timeline-next/errors.ts`）与 `usage-exceeded-dialogs` 的现有 `retryAfterMs` 路径。

## 五、上游 Web UI 新功能，按"值不值得搬"排序

### 1. Home 跨 server 搜索会话（#68892 + #69099，2.5.0）

搜索框输入非 ID 文本时，150ms 防抖后按标题向服务器搜全量会话：`session.list({parentID: null, search, archived, limit: 50})`，活跃 + 归档各一页，失败的页只丢自己的结果；选中某 project 时按它的每个 directory 各发一页（带 `directory` 参数），未选中则全 server。#69099 是一行修复：查询 pending 时读 `remote.data` 会 suspend 导致 Home 重挂载、清空输入。

- 涉及：`app/src/home/sessions/queries.ts`（新逻辑）、`search-machine.ts`（+remote 字段）、`search.ts`、`controller.tsx`、`home.standalone.lab.tsx`。全在 packages/app。
- 价值：高。我们的 Home 目前只过滤已加载记录 + 按会话 ID 精确查。
- 成本：中小，纯前端。

### 2. Composer 的 model/agent picker 跟随其他客户端（#69482，2.5.1）

另一端切换会话模型/agent 后，本端 picker 立即跟随；显式手动选择不再被无关 `session.updated` 打断；服务器把 Default 变体记为 `"default"` 时能正确对齐（`normalizeVariant()` 当作无命名变体）。机制：消费已有 durable 事件 `session.model.selected` / `session.agent.selected`，向选择状态机 dispatch `commit.reconciled`，外部切换释放本地 override、`clearSwitchedModel()` 清掉 submit 里的"本端切过"记录。

- 涉及：`app/src/providers/models/{selection.tsx, selection-machine.ts, variant.ts}`、`app/src/composer/submit.ts`；client 侧的 `reconcile()` 修复随依赖升级自动获得。
- 价值：中高（多窗口/多端并用时）。
- 成本：中。

### 3. 自动化子代理指定模型（#68503，2.4.6 遗留）

`AutomationTarget` 的 subagent 分支带 `model?: string`，格式 `providerID/modelID` 或 `providerID/modelID#variant`；解析顺序 `to.model > agent.model > 创建会话的 model`；模型失效时自动化**暂停**而不是再开子会话。

- 涉及：automations 的编辑/展示 UI（我们的 `apps/app/src/automations/`）。
- 注意：#68521 的"运行中"状态已落地，不要重复做。
- 价值：中高；类型已就绪，纯 UI。
- 成本：小到中。

### 4. 触屏 composer 操作栏（#69175，2.5.0）

移动端（pointer coarse、hover none）打开会话时 editor 只聚焦不弹操作栏；只有真正"开始写"才显示 touch bar；焦点离开 composer 后收起；**`stopping()` 时操作栏始终显示**（触屏设备只有这里是 Stop 入口）。`restoreFocus`（用户操作回焦）与 `focusDraft`（草稿加载聚焦，不算写作）分开。

- 涉及：`composer/editor/editor.tsx`、`composer/editor/interaction.ts`、`session/composer/controller.ts`、`new-session/screen.tsx` + e2e。
- 价值：中高（我们手机 PWA 直接受益）。
- 成本：中。

### 5. 设置 → Workspaces 关闭项目（#69108 + #69113，2.5.0）

项目行的"…"菜单新增 Edit / Close。Close = 关掉该项目在该 server 的所有 tab（保留一个非项目 tab 作落点）+ 从"已用项目"移除并记入持久化 `closedProjectIDs`；已关项目的会话从侧栏/导航隐藏，但屏幕上正开着的那个例外；再次 touch/use 即恢复。#69113 另修 Settings 的返回逻辑：来源 tab 已被关闭时改 `restoreTab` 或回 Home。

- 涉及：`runtime/server/{persistence.ts, registry.tsx, runtime.tsx}`、`settings/workspaces/project-options.tsx`、`shell/navigation/{list.tsx, sidebar.tsx, source.ts}`、`shell/tabs/project-sessions.ts`、`shell/titlebar/sidebar-customized.tsx`、`home/projects/actions.tsx`、`settings/surface.tsx`。
- 价值：中（多项目时导航干净）。
- 成本：中，牵涉面广（持久化 + 导航 + tabs）。

### 6. 标题栏 tab strip 性能（#69411，2.5.1）

每个 tab 的响应式状态收敛到一个 `createTabStripModel`（新文件 + 469 行测试）：tab key 只算一次缓存成 Map；每个 session tab 的 load snapshot / view 变成独立 memo 并带自定义等价比较（`tab-load-machine.ts` 新增 `sameSessionTabSnapshot/View`）；可见位置共享 Map；更新一个会话不再重跑其他几十个 tab 的 observer（测试断言 0 次重跑）。配套 `project-avatar-state.ts` 改 O(1) 扇出（用 `session.family()` 而非扫 `session.list()`）、`auto-tab-sections.tsx` 只对折叠分组算每 tab 状态。

- 涉及：`app/src/shell/**`（titlebar、tabs、layout），签名有变化（`sessionRequests/sessionStatus` 去掉 `root` 参数）。
- 价值：中高（多 tab 时明显）；注意我们的 `apps/session-ui` 也按 AGENTS.md 的 perf 要求跑 strobe 对比。
- 成本：中大（整体重构）。

### 7. 环境密钥管理 UI（release notes 只字未提）

上游 app v2.5.1 有完整 Web UI：`app/src/secrets/{inline-secret-bar.tsx, composer-secret-state.ts, enabled.ts}`、`app/src/settings/secrets/secrets.tsx`、composer/settings 命令。需要 `env_secrets` flag（release 默认关）。按"搬运"立项而不是自研。

### 2.4.6 遗留（上次评审未做）

- 新版导航的视图菜单/第三行/Custom 布局（#68891、#68927、#68241）——维持单独排期。
- Go 用量进设置（#68413）。

## 六、自研/大件机会与服务端 note

### MCP Apps 查看器（#68890，2.5.0）——大件

- 开关：`mcp_apps` flag **local/dev 构建默认开，release 默认关**；显式开法是 config 里 `experimental.mcp_apps: true` 或环境 `OPENCODE_FLAGS=mcp_apps`。
- 服务端：MCP initialize 时声明 `io.modelcontextprotocol/ui` 扩展；工具结果带 `metadata.mcpApp = {server, tool, resourceUri, content(过滤), structuredContent?, meta?}`；app-only 工具对模型隐藏；`ui://` 资源从模型可见目录里过滤（#69443）。
- 上游 UI：**有，但仅桌面**。`session-ui/src/tools/mcp-app*.ts(x)` 读 `ui://` 资源 → `<iframe srcdoc sandbox="allow-scripts allow-forms">`，CSP 从资源 `_meta.ui.csp` 生成，JSON-RPC postMessage 桥接（`createMcpAppBridge`），显示在工具行下方并可移到侧面板；由 `data.flag("mcp_apps")` 与工具结果的 `metadata.mcpApp` 驱动。桌面限定的原因写在注释里：**web app 的 CSP 会拦 srcdoc frame 的内联脚本**（srcdoc 文档继承父页 CSP）。TUI 不渲染。
- 对我们：session-ui 的查看器代码在我们可以重做的拷贝层里，可直接对照；但浏览器端要自己解决 CSP——候选思路是把资源 HTML 落成 `data:`/`blob:` URL 给 iframe 加载（srcdoc 才继承 CSP，`data:`/`blob:` 不继承；**未验证**，实现时要实测）。立项前先在本机 config 里开 `mcp_apps` 拿一个真实 MCP App 验证链路。

### Model speed / promotion 回归（2.5.1，查证结论）

- 数据来自 models.dev 快照：speed = 模型的服务档列表（`{base: 标准模型id, id: 档名如 priority/flex, faster}`）；promotion = 日期区间价格的比值 `{factor, until}`。赋值点在服务端 `core/src/models-dev.ts`，由 flag 门控。
- flags：`model_speeds` **opt-in only**（任何构建默认关，须显式 `experimental.model_speeds: true`）；`model_promotions` 是普通 flag（local/dev 默认开，release 默认关）。
- 上游 Web UI v2.5.1 重新消费了两者（composer 速度选择器、`model.speed.fast`/`model.speed.cycle` 命令、preset 菜单把 speed 的 promotion 当 offer 显示）。是"数据驱动重建"，不再每档一条模型记录。
- 对我们：2.4.6 移除的速度 UI 不必恢复；除非想要这个特性（那要先在服务器 config 里 opt-in `model_speeds`，属于全局配置改动，需要用户明确要求）。

### 仅服务端 / 不涉及 Web UI 的（记录备查）

- 远程 MCP 连接池（#68977）：`pool` 默认翻成 true（仅 2026-07-28 协议版本共享；`protocol: "legacy"` 永不共享；本地 stdio 默认仍每目录一份）。关法 `pool: false`。
- Code Mode `classify` 工具 + decision 模型（#68644）：输入 `{input, questions[{type: "predicate"|"choice"|"score", ...}], model?}`，输出按 question 名键控的概率；只在目录里有 `type: "decision"` 模型时注册；Web UI 不消费（composer 不显示 decision 模型）。`session.interrupt` 不再要求 `full_codemode`（#68976），UI 无需改。
- 配对会话保持登录（#69039）：会话 token 从 30 天 TTL 改为 400 天 cookie 上限，只验 HMAC 签名；改服务器密码仍全体登出；端点与 cookie 名不变，我们的 host 原样转发 `/auth/*`，无 UI 改动。副作用：旧格式 30 天 token 也变成永不过期。
- `provider` 设置字符串只发给声明 `idFromSettings` 的通用 host（openai-compatible、openai-compatible-responses、anthropic-compatible），其余情况从设置剥掉不再进 native options（#69248）。
- OpenAI 结构化拒绝收尾为 `content-filter`（#69281）：我们已有 `provider.content-filter` 的错误卡片渲染，无需适配；效果是这类 step 不再看起来"正常结束"。
- Code Mode 顶层调用输入 schema 修复（#69414）：纯服务端。
- identities（OIDC）与 `litellm` flag 在 app v2.5.1 里有引用（/connect 新登录方式），深度未逐一验证，暂不立项。

## 七、建议顺序

1. **兼容性修补（先做，与升级无关）**：session-ui 的 interrupted 四处补丁 + `provider.quota` 纳入用量路径（自研小改）。
2. **零依赖纯 UI 一批**：Home 跨 server 搜索、自动化指定模型、触屏 composer、picker 跟随、关闭项目。按各自成本排；picker 跟随的 client 侧修复等依赖升级到位再合入。
3. **依赖升级**：catalog → 2.5.1，工作区版本号对齐，跑全量 typecheck / test / build（2.4.6 那次的验证清单照用）。
4. **大件立项**：env secrets 设置页（上游有现成 UI 可对照，需 `env_secrets` flag）；MCP Apps 查看器（需 `mcp_apps` flag + 自行解决浏览器 CSP，先做链路验证）。
5. **文档**：`plugin.use` 收紧对本地插件的影响写进 harness-modes 的插件说明。
6. **可选**：model speed/promotion（须服务器 opt-in，默认不做）；tab strip 性能重构单独排期。

## 八、验证状态

- openapi 对比、npm 版本、本机版本、本地代码缺口检查：已完成。
- PR 级细节：全部经上游 PR diff 或 v2.4.6/v2.5.1 源码树对照确认。
- 未验证/部分未验证：浏览器端 MCP App 的 CSP 解法（候选思路未实测）；`identities` 与 `litellm` 在 app 里的引用深度；`provider.quota` 错误在本机的实际复现（需要 Claude 订阅触发）。
