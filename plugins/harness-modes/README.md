# harness-modes

One Person Teams 自带的两个模式，在 Agent 选择器里和官方的 build、plan 并列。它们是真正的 Agent：由官方 OpenCode 托管服务加载的一个插件注册，所以 CLI 和 TUI 里也能选到。

- **极简模式**（id：`minimal`）：对照测试的基线。只有终端（`shell`）和读文件（`read`，含读图）两种工具，其余全部拒绝；系统提示词换成固定的一段，不带官方默认提示词里的工作方式说明。
- **创造模式**（id：`creator`）：帮用户扩展 One Person Teams。工具和权限与 build 相同，另外带一份说明，告诉 Agent 有哪些扩展手段、放在哪、怎样查事实、哪些事要先征得用户同意、做完怎样验证。

## 行为

- 两个模式的 id 都是英文标识符（`minimal`、`creator`），Agent 的名字（`agent.name`）等于 id，界面选择模式时发出的就是这个名字，官方按 id 精确匹配。自有 Web UI 的模式选择器按语言显示标签（`Minimal`／`极简模式`、`Creator`／`创造模式`，见 `apps/app/src/composer/placeholder.ts`），CLI 和 TUI 显示的是插件里的英文说明；官方读取 Markdown 模式文件时也是文件名既是 id 又是显示名。
- 换 id 之后，之前选中「极简模式」「创造模式」的旧会话不做兼容（用户决定不迁移）：那些会话记着的 Agent 名指向一个已不存在的模式，重新选一次模式即可；新会话不受影响。
- 极简模式的权限是“先全部拒绝，再放开 shell 和 read”。官方的规则是后匹配的覆盖先匹配的，所以顺序不能反。终端是直接放行的，不会弹权限确认。
- 创造模式不改权限，沿用官方给新 Agent 的默认权限。
- 创造模式的说明在 `references/instructions.md`，里面用 `{{dir}}` 指向本插件目录；注册时换成实际路径，所以 Agent 在任何项目里都能读到参考文件。
- 托管服务给每个位置各加载一份本插件，每份给自己位置上的会话注册这两个模式。
- 创造模式的说明和参考文件（`references/`）是英文，开头就要求 Agent 用用户写消息的语言回答，与界面语言无关。
- 两个模式的描述会显示在界面上：自有 Web UI 里，选中后输入框空着时的占位文字就是这个模式的说明（按语言显示，文案键 `mode.minimal.*`、`mode.creator.*`）；CLI 和 TUI 显示插件里的英文描述。描述要写成一句话，别放用法细节。

## 文件

| 文件                         | 作用                                                  |
| ---------------------------- | ----------------------------------------------------- |
| `index.ts`                   | 插件入口：读说明文件，注册两个模式                    |
| `modes.ts`                   | 两个模式的定义，纯数据                                |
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

`modes.ts` 是纯数据，`modes.test.ts` 检查说明模板能正确渲染，以及说明里点名的每个参考文件都在插件目录里。
