---
status: accepted
date: 2026-12-09
---

# 内置模式随 UI 托管进程同步到全局插件目录

One Person Teams 自带的模式（极简模式、创造模式）定义在自定义插件 `plugins/harness-modes` 里。UI 托管进程和开发服务器启动时，先确保这个插件装在官方托管服务的全局插件目录 `~/.config/opencode/plugins/harness-modes` 里，并且和仓库源码一致：比对源码指纹，没变就跳过，变了重新拷贝并在副本里装依赖；失败只告警，不挡界面启动，下次启动再试。`bun run plugins:sync` 可以手动重新同步。

## 背景

用户希望 Agent 选择器里有和 `build`、`plan` 同级的内置模式，又不用改全局配置。模式就是 Agent，Agent 只能由官方托管服务创建，而自有 Web UI 和托管服务之间只有公开 HTTP API。公开 API 里没有新建 Agent 的接口：`agent` 只有读取，配置修改接口只能改 `shell` 和 `agents.title.model`，插件 SDK 的 Agent 编辑器也只有 `list`、`get`、`default`、`update`、`remove`。

官方核心的 `build`、`explore` 自己就是用插件注册的：在 `ctx.agent.transform` 里对还不存在的 id 调 `editor.update` 就是新建。所以“和内置同级”的模式只能来自一个跑在托管服务里的插件。背景和调研结论见 [harness-modes](../harness-modes.md)。

## Considered Options

- **做成自有 Web UI 自带的插件（`apps/gui-plugins`）。** 被否决：这类插件只在窗口里运行，上下文是界面用的那套，没有注册 Agent 的入口。
- **只在界面上做“预设模式”，提交时仍是 `build`，由界面在消息前拼一段说明。** 被否决：不是真正的 Agent，不能限制工具权限，CLI 和 TUI 里看不到。
- **让用户手动把插件拷到全局插件目录。** 被否决：模式是 harness 的一部分，应当启动就有，对所有项目的会话生效，不该让谁记得去同步。ADR 0003 里 `glm-quota-wakeup` 的做法适用于可选的插件，不适用于自带的模式。
- **往全局配置 `opencode.jsonc` 里登记插件。** 被否决：要改用户的配置文件，还要处理合并和冲突；官方本来就会自动发现全局插件目录，不需要登记。
- **项目级配置引用仓库源码。** 被否决：只对本仓库的会话生效，和“自带”不符。ADR 0003 的修订里为 `session-tracker` 否决过同一个做法。

## Consequences

- 启动 UI 托管进程或开发服务器时，会往用户的全局插件目录 `~/.config/opencode/plugins/` 写入（或更新）一个目录，第一次会在那里运行 `bun install`。这超出了 ADR 0001 里“只通过公开 HTTP API 对话”的字面范围，但没有越出它的精神：不修改官方 OpenCode 的任何一行，用的是官方公开的插件 SDK 和官方自己的插件发现机制。ADR 0003 已经为自定义插件开了这个口子，这里只是把“手动拷”变成“启动时自动保持一致”。
- 这两个模式在 CLI 和 TUI 里也会出现，因为它们是托管服务加载的真正 Agent。
- 要关掉：在全局配置的 `plugins` 里加 `-harness-modes`。副本以仓库为准，不要直接改副本。
- 只有自带的模式走这条自动化。`glm-quota-wakeup` 不变，仍然手动拷。
- 同步逻辑只有一份（`scripts/bundled-plugins.ts`），插件不再各带一个同步脚本。以后再有自带的插件，加进 `BUNDLED_PLUGINS` 即可。
- `session-tracker` 退役时（ADR 0003 的第二条修订）删掉过一份同样用途的 `scripts/bundled-plugins.ts`。这次按当时的做法重做，并把拷贝和装依赖并进了同一个文件。
