# 模式（极简模式、创造模式）

One Person Teams 自带两个模式，在 Agent 选择器里和官方的 `build`、`plan` 并列。它们是真正的 Agent，由自定义插件 `plugins/harness-modes` 向官方托管服务注册，所以 CLI 和 TUI 里也能选到。安装方式见 ADR 0004。

- **极简模式**：对照测试的基线。默认只有终端（`shell`）和读文件（`read`，含读图）两种工具，其余全部拒绝；系统提示词换成固定的一段。新会话发送第一条消息前可在输入区为这个会话额外开放工具或技能（会话级 `permissions` + `metadata["harness-modes.minimal"]`），追加能力时提示词换成不枚举工具的扩展版，默认基线不变。
- **创造模式**：帮用户扩展 One Person Teams。工具和权限与 `build` 相同，另外带一份说明和参考文件；说明和参考文件是英文，开头要求 Agent 用用户写消息的语言回答。

## 入口

- 界面：Agent 选择器（输入区的模式切换处），和官方 Agent 在同一个列表里
- 选中极简模式时，输入区控制栏多一个 `Minimal tools`／`Custom tools` 胶囊：只有点击胶囊才打开右侧边栏（草稿页和已有会话共用，默认宽度 546px，可拖动调宽，X 或 Escape 关闭）。边栏按官方工具、插件工具、MCP 服务器（整台服务器开关）、技能分组；技能行在名称后显示单行灰色走马灯式原文描述（超出宽度才缓慢滚动，悬停暂停），并带链接图标打开只读原文对话框；可按名称简单搜索，有“全部放开”预设；高风险能力启用时弹确认框。新会话草稿可编辑，会话创建后打开边栏为只读配置
- 选中一个模式后，输入框空着时的占位文字换成这个模式的说明：自带的两个模式用本地化的标签与说明，其他带说明的模式用托管服务给出的描述；官方的 `build`、`plan` 不受影响。规则在 `apps/app/src/composer/placeholder.ts`，见 [composer](composer.md)
- 安装：UI 托管进程和开发服务器启动时自动同步（见 [hosting](hosting.md)）

## 代码地图

- `plugins/harness-modes/index.ts` — 插件入口：读说明文件，用 `ctx.agent.transform` 注册两个模式；注册 `listTools` RPC、`session.context` 提示词替换和 `permission.evaluate` 技能白名单钩子
- `plugins/harness-modes/modes.ts` — 两个模式的定义，纯数据；权限规则、系统提示词、扩展版固定提示词与替换函数、说明模板的渲染
- `plugins/harness-modes/minimal-config.ts` — 会话配置的规范化、metadata 编解码、会话权限生成、技能白名单判断
- `plugins/harness-modes/rpc.ts` — `harness-modes` RPC 契约（`listTools` 返回工具名、权限动作、来源及 MCP 服务器信息）
- `plugins/harness-modes/tools.ts` — 工具来源分类与权限动作计算：官方/插件/MCP 归类、`options.permission ?? id`、`ctx.mcp.list()` 服务器匹配
- `plugins/harness-modes/references/instructions.md` — 创造模式的说明模板，`{{dir}}` 在注册时换成插件目录
- `plugins/harness-modes/references/means.md`、`references/gui-rules.md` — 扩展手段清单、带界面的插件的写作规则
- `plugins/harness-modes/templates/page-plugin/` — 带页面的插件的起点模板
- `scripts/bundled-plugins.ts` — 启动时同步、指纹比对、手动重新同步

界面上的联动：

- `apps/app/src/composer/placeholder.ts` — 本地化两个自带模式的标签与说明（`modeLabel`、`agentDescription`；文案键 `mode.minimal.*`、`mode.creator.*`，在 `apps/app/src/runtime/i18n/en.ts`、`zh.ts`），其他模式取托管服务给出的描述
- `apps/app/src/composer/model.ts` — 模式选择器用本地化标签显示，发出的是真实的 Agent 名字（= id）；极简模式时经 RPC 取工具清单并把会话配置和技能原文（`path`、`content`）接进输入区
- `apps/app/src/composer/minimal-control.tsx`、`minimal-control.css`、`minimal-setup.ts` — 极简模式的胶囊与右侧边栏（搜索、分组、技能描述走马灯与原文对话框、MCP 服务器开关、风险确认、只读会话视图）和纯操作函数（`apps/app/src/composer/editor/editor.tsx` 在模式选择器旁渲染胶囊）
- `apps/app/src/composer/schema.ts`、`state.ts`、`machine.ts`、`submit.ts`、`apps/app/src/new-session/composer-adapter.ts` — 草稿里暂存配置，首条消息创建会话时写入 `session.create` 的 `permissions` 和 `metadata`

## 数据

- 两个模式的 id 是 `minimal`、`creator`，`agent.name` 等于 id；界面选择时发出的是这个名字，只把显示的标签本地化（`Minimal`／`极简模式`、`Creator`／`创造模式`）
- 换 id 之后，之前选中「极简模式」「创造模式」的旧会话不做兼容（用户决定不迁移）：那些会话记着的 Agent 名指向一个已不存在的模式，重新选一次模式即可；新会话不受影响
- 极简模式的权限顺序是先全部拒绝、再放开 `shell` 和 `read`；官方后匹配的规则覆盖先匹配的。会话级 `permissions` 在其后评估（`Session.Info.permissions` 的类型注释），扩展配置只追加额外工具的 `allow` 规则和 `skill` 的 `allow` 规则
- 极简会话配置存在 `metadata["harness-modes.minimal"]`（`{ version: 2, tools, skills?, mcpServers? }`）：`tools` 是额外工具权限动作名（MCP 工具的权限动作也在其中），`skills` 缺省关闭、`"all"` 全开、或 `{ ids, names }` 指定名单（名单由 `permission.evaluate` 钩子拦截名单外技能），`mcpServers` 记录按整台服务器启用的 MCP 服务器名；旧版没有 `mcpServers` 的配置仍可读。会话创建后边栏只读显示该配置；默认基线不写 metadata
- 扩展配置的提示词由 `session.context` 钩子替换为 `minimalExtendedSystem`，固定不随勾选的工具变化；基线会话不替换
- 创造模式不改权限，沿用官方给新 Agent 的默认权限
- 全局副本 `~/.config/opencode/plugins/harness-modes` 带 `.source-hash`，记录仓库源码的指纹
- `AGENTS.md` 由官方托管服务注入，极简模式关不掉；会话级配置也不去掉它

## 状态机

无。插件只在加载和重载时运行一次注册；输入区的工具清单用 Solid `createResource` 读取，失败时边栏显示重试；边栏的开关、搜索词、宽度是组件内 `createStore` 状态，风险确认走应用对话框，Escape 监听在边栏打开时挂载。

## 规则

- 参考文件和模板随插件一起同步，说明里点名的路径必须存在；`modes.test.ts` 检查这一点，改了文件名要同步改 `references/instructions.md`。
- 改 `plugins/harness-modes` 后跑 `bun run plugins:sync`，托管服务会自动重新加载，不需要重启。插件包导出 `./rpc` 与 `./minimal-config` 给自有 Web UI 共用，改导出名要同步改 `apps/app/package.json` 的依赖与导入。
- 全局副本以仓库为准，不要直接改副本。要关掉：在全局配置的 `plugins` 里加 `-harness-modes`。
- 说明的篇幅只在创造模式选中时进入提示词，参考文件由 Agent 按需读；不要把大段内容写进 `instructions.md`。
- 极简会话配置只追加会话权限，不能靠提示词授予工具；指定技能名单由权限钩子收窄。本版边栏不提供 `subagent`/`task` 代理；手工写入配置时子会话是否继承会话级权限未实测。
- 极简模式默认直接放行 `shell`、不弹确认（对照测试不被打断）；想改成询问，把 `plugins/harness-modes/modes.ts` 里的 `shell` 规则改成 `ask`。
- 若全局配置的 `permissions` 在本插件之后应用，其中放行规则会重新打开极简模式关掉的工具。
- 发布后 One Person Teams 本身不可修改，创造模式只走官方 OpenCode 公开扩展机制；带界面的插件在窗口里直接运行，和内置插件用同一套 SDK（见 [plugins](plugins.md)）。

## 官方对应

- 无官方对应。官方的 `build`、`explore` 由官方核心的插件用同一种方式注册（对还不存在的 id 调 `editor.update`）。
- 公开 HTTP API 和插件 SDK 都没有“新建 Agent”的接口，这是模式必须来自服务端插件的原因；会话级扩展配置用公开 HTTP API 的 `session.create` 的 `permissions` 与 `metadata`，以及插件 SDK 的 `session.context`、`permission.evaluate` 钩子。

## 测试

- `plugins/harness-modes/modes.test.ts` — 说明模板的渲染、占位符校验、点名的路径都存在、扩展版提示词替换
- `plugins/harness-modes/minimal-config.test.ts` — 配置规范化与编解码（含 `mcpServers`）、会话权限、技能白名单判断
- `plugins/harness-modes/tools.test.ts` — 工具来源分类、权限动作与 MCP 服务器归组
- `apps/app/src/composer/minimal-setup.test.ts` — 边栏目录分组、搜索、工具/技能/MCP 服务器选择、预设与风险新增判断
