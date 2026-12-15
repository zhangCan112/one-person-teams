# harness-modes

One Person Teams 自带的两个模式，在 Agent 选择器里和官方的 build、plan 并列。它们是真正的 Agent：由官方 OpenCode 托管服务加载的一个插件注册，所以 CLI 和 TUI 里也能选到。

- **极简模式**（id：`minimal`）：对照测试的基线。只有终端（`shell`）和读文件（`read`，含读图）两种工具，其余全部拒绝；系统提示词换成固定的一段，不带官方默认提示词里的工作方式说明。输入区的极简工具胶囊只在点击时打开右侧边栏（新会话草稿和已有会话共用同一个边栏，默认宽度 546px，可拖动调宽，点 X 或按 Escape 关闭），按官方工具、插件工具、MCP 服务器（整台服务器开关，不选内部单个工具）、技能分组：技能行用单行灰色走马灯显示未翻译的原文描述，并带链接图标查看技能原文；可按工具名/技能名简单搜索，有“全部放开”预设（全部可选工具、全部 MCP 服务器和全部技能），高风险能力带标记并在启用时弹确认框。新会话第一条消息发送前可编辑；创建后边栏仍可打开但只读，配置记在会话 `metadata` 的 `harness-modes.minimal` 下（含启用的 MCP 服务器名单）。追加的权限规则挂在会话上（`session.create` 的 `permissions`，官方在当前 Agent 规则之后评估）；追加了能力时 `session.context` 钩子把固定提示词换成不枚举工具的扩展版，指定技能名单时 `permission.evaluate` 钩子拒绝名单外的技能。默认不追加任何规则，基线不变；本版不提供子代理和 `task` 代理。
- **创造模式**（id：`creator`）：帮用户扩展 One Person Teams。工具和权限与 build 相同，另外带一份说明，告诉 Agent 有哪些扩展手段、放在哪、怎样查事实、哪些事要先征得用户同意、做完怎样验证。

## 行为

- 两个模式的 id 都是英文标识符（`minimal`、`creator`），Agent 的名字（`agent.name`）等于 id，界面选择模式时发出的就是这个名字，官方按 id 精确匹配。自有 Web UI 的模式选择器按语言显示标签（`Minimal`／`极简模式`、`Creator`／`创造模式`，见 `apps/app/src/composer/placeholder.ts`），CLI 和 TUI 显示的是插件里的英文说明；官方读取 Markdown 模式文件时也是文件名既是 id 又是显示名。
- 换 id 之后，之前选中「极简模式」「创造模式」的旧会话不做兼容（用户决定不迁移）：那些会话记着的 Agent 名指向一个已不存在的模式，重新选一次模式即可；新会话不受影响。
- 极简模式的权限是“先全部拒绝，再放开 shell 和 read”。官方的规则是后匹配的覆盖先匹配的，所以顺序不能反。终端是直接放行的，不会弹权限确认。
- 额外工具的权限动作按官方规则计算：`tool.options.permission`，没有时用工具的 `id`（带命名空间时为 `${namespace.replaceAll(".", "_")}_${name}`，例如 MCP 工具 `godot-ai_animation_create`）。MCP 工具按 `options.namespace` 对应到 `ctx.mcp.list()` 里的服务器，界面按整台服务器勾选，勾选时把它当前全部工具的动作名写进配置的 `tools`。
- 风险标记：插件工具、MCP 服务器，以及官方的 `edit`、`webfetch`、`websearch`、`browser`、`automation_*` 写操作、工作区创建/删除、会话移动/中断等会改文件、联网或改变外部状态的工具。启用这些能力（含“全部放开”预设）会先弹确认框；禁用不需要确认。
- 极简模式会话级配置不包含子代理/`task` 代理清单：`listTools` 仍返回全部工具，由 Web UI 过滤掉 `subagent`/`task`。
- 创造模式不改权限，沿用官方给新 Agent 的默认权限。
- 创造模式的说明在 `references/instructions.md`，里面用 `{{dir}}` 指向本插件目录；注册时换成实际路径，所以 Agent 在任何项目里都能读到参考文件。
- 托管服务给每个位置各加载一份本插件，每份给自己位置上的会话注册这两个模式。
- 创造模式的说明和参考文件（`references/`）是英文，开头就要求 Agent 用用户写消息的语言回答，与界面语言无关。
- 两个模式的描述会显示在界面上：自有 Web UI 里，选中后输入框空着时的占位文字就是这个模式的说明（按语言显示，文案键 `mode.minimal.*`、`mode.creator.*`）；CLI 和 TUI 显示插件里的英文描述。描述要写成一句话，别放用法细节。

## 文件

| 文件                         | 作用                                                  |
| ---------------------------- | ----------------------------------------------------- |
| `index.ts`                   | 插件入口：读说明文件，注册两个模式、扩展提示词/技能权限钩子和工具清单 RPC（`./rpc`） |
| `modes.ts`                   | 两个模式的定义，纯数据；扩展版固定提示词与替换函数 |
| `minimal-config.ts`          | 极简模式会话配置的规范化、会话 metadata 编解码、会话权限生成与技能白名单判断（`./minimal-config`），含 `mcpServers` 字段 |
| `rpc.ts`                     | `harness-modes` RPC 契约：`listTools` 返回工具名、权限动作名、来源（`official`/`plugin`/`mcp`）及 MCP 服务器信息 |
| `tools.ts`                   | 工具来源分类与权限动作计算（纯函数）：官方/插件/MCP 归类、MCP 服务器匹配 |
| `references/instructions.md` | 创造模式的说明模板                                    |
| `references/means.md`        | 扩展手段清单                                          |
| `references/gui-rules.md`    | 写带界面的插件的规则和限制                            |
| `templates/page-plugin/`     | 带页面的插件的起点模板，已验证能在 One Person Teams 里出现 |

## 安装

不用手动安装：UI 托管进程和开发服务器启动时会确保本插件装在全局插件目录 `~/.config/opencode/plugins/harness-modes`，并且和仓库源码一致（见 `scripts/bundled-plugins.ts`）。源码变了会重新拷贝并在那里装依赖；装不上只告警，下次启动再试。

要手动重新同步：`bun run plugins:sync`。

要关掉：在全局配置的 `plugins` 里加 `-harness-modes`。

## 和 DSH 的差别

两个模式参照 DeepSeek Harness 的「极简模式」和「创造模式」设计，思路照搬，细节按官方 OpenCode 的能力调整。调研结论在 `docs/harness-modes.md`。

## 开发

```
bun run --cwd plugins/harness-modes test
bun run --cwd plugins/harness-modes typecheck
```

`modes.ts` 是纯数据，`modes.test.ts` 检查说明模板能正确渲染、说明里点名的每个参考文件都在插件目录里，以及扩展版提示词能替换基线提示词；`minimal-config.test.ts` 检查配置编解码、会话权限规则和技能白名单判断；`tools.test.ts` 检查工具来源分类、权限动作与 MCP 服务器归组。
