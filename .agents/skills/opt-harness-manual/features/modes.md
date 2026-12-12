# 模式（极简模式、创造模式）

One Person Teams 自带两个模式，在 Agent 选择器里和官方的 `build`、`plan` 并列。它们是真正的 Agent，由自定义插件 `plugins/harness-modes` 向官方托管服务注册，所以 CLI 和 TUI 里也能选到。设计与调研结论在 `docs/harness-modes.md`，安装方式见 ADR 0004。

- **极简模式**：对照测试的基线。只有终端（`shell`）和读文件（`read`，含读图）两种工具，其余全部拒绝；系统提示词换成固定的一段。
- **创造模式**：帮用户扩展 One Person Teams。工具和权限与 `build` 相同，另外带一份说明和参考文件；说明和参考文件是英文，开头要求 Agent 用用户写消息的语言回答。

## 入口

- 界面：Agent 选择器（输入区的模式切换处），和官方 Agent 在同一个列表里
- 选中一个模式后，输入框空着时的占位文字换成这个模式的说明：自带的两个模式用本地化的标签与说明，其他带说明的模式用托管服务给出的描述；官方的 `build`、`plan` 不受影响。规则在 `apps/app/src/composer/placeholder.ts`，见 [composer](composer.md)
- 安装：UI 托管进程和开发服务器启动时自动同步（见 [hosting](hosting.md)）

## 代码地图

- `plugins/harness-modes/index.ts` — 插件入口：读说明文件，用 `ctx.agent.transform` 注册两个模式
- `plugins/harness-modes/modes.ts` — 两个模式的定义，纯数据；权限规则、系统提示词、说明模板的渲染
- `plugins/harness-modes/references/instructions.md` — 创造模式的说明模板，`{{dir}}` 在注册时换成插件目录
- `plugins/harness-modes/references/means.md`、`references/gui-rules.md` — 扩展手段清单、带界面的插件的写作规则
- `plugins/harness-modes/templates/page-plugin/` — 带页面的插件的起点模板
- `scripts/bundled-plugins.ts` — 启动时同步、指纹比对、手动重新同步

界面上的联动：

- `apps/app/src/composer/placeholder.ts` — 本地化两个自带模式的标签与说明（`modeLabel`、`agentDescription`；文案键 `mode.minimal.*`、`mode.creator.*`，在 `apps/app/src/runtime/i18n/en.ts`、`zh.ts`），其他模式取托管服务给出的描述
- `apps/app/src/composer/model.ts` — 模式选择器用本地化标签显示，发出的是真实的 Agent 名字（= id）

## 数据

- 两个模式的 id 是 `minimal`、`creator`，`agent.name` 等于 id；界面选择时发出的是这个名字，只把显示的标签本地化（`Minimal`／`极简模式`、`Creator`／`创造模式`）
- 换 id 之后，之前选中「极简模式」「创造模式」的旧会话不做兼容（用户决定不迁移）：那些会话记着的 Agent 名指向一个已不存在的模式，重新选一次模式即可；新会话不受影响
- 极简模式的权限顺序是先全部拒绝、再放开 `shell` 和 `read`；官方后匹配的规则覆盖先匹配的
- 创造模式不改权限，沿用官方给新 Agent 的默认权限
- 全局副本 `~/.config/opencode/plugins/harness-modes` 带 `.source-hash`，记录仓库源码的指纹
- `AGENTS.md` 由官方托管服务注入，极简模式关不掉

## 状态机

无。插件只在加载和重载时运行一次注册。

## 规则

- 参考文件和模板随插件一起同步，说明里点名的路径必须存在；`modes.test.ts` 检查这一点，改了文件名要同步改 `references/instructions.md`。
- 改 `plugins/harness-modes` 后跑 `bun run plugins:sync`，托管服务会自动重新加载，不需要重启。
- 全局副本以仓库为准，不要直接改副本。要关掉：在全局配置的 `plugins` 里加 `-harness-modes`。
- 说明的篇幅只在创造模式选中时进入提示词，参考文件由 Agent 按需读；不要把大段内容写进 `instructions.md`。

## 官方对应

- 无官方对应。官方的 `build`、`explore` 由官方核心的插件用同一种方式注册（对还不存在的 id 调 `editor.update`）。
- 公开 HTTP API 和插件 SDK 都没有“新建 Agent”的接口，这是模式必须来自服务端插件的原因。

## 测试

- `plugins/harness-modes/modes.test.ts` — 说明模板的渲染、占位符校验、点名的路径都存在
- 实测记录在 `docs/harness-modes.md` 的「四、实测记录」
