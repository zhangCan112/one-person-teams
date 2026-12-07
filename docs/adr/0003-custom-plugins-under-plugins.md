---
status: accepted
date: 2026-12-08
---

# 自定义插件放在 `plugins/`，只依赖官方公开的插件 SDK

我们自己写的插件放在仓库根目录的 `plugins/<插件名>/`，每个目录是一个工作区包，用绝对路径登记在全局配置 `~/.config/opencode/opencode.jsonc` 的 `plugins` 里，由官方 OpenCode 托管服务加载，对所有项目的会话生效。插件只依赖 npm 上与托管服务同版本的 `@opencode/plugin`，只用它公开的接口（钩子、事件流、会话、Automations、插件存储），不引入任何官方内部模块。第一个是 `glm-quota-wakeup`。

## 背景

会话因智谱 Coding Plan 额度耗尽而中断后，最长要等 5 小时才能恢复，希望到点自动把会话唤醒。需要的几样东西都在托管服务那一侧：知道会话最终为什么失败、建持久化的定时任务、往会话发消息。自有 Web UI 的内置 GUI 插件运行在窗口里，做不了这些。

## Considered Options

- **写成内置 GUI 插件（`apps/gui-plugins`）。** 被否决：窗口里的插件拿不到会话失败的事件，也调不了 Automations；而且它需要随界面构建发布，这类插件和界面无关。
- **放进 `.opencode/plugins/` 让官方自动发现。** 被否决：`.opencode/` 在本仓库的 `.gitignore` 里，是每个人本机的工具状态，不是仓库的一部分。
- **拷贝一份到全局插件目录 `~/.config/opencode/plugins/`，和其余几个全局插件放在一起。** 被否决：那样会有两份代码，改了仓库里的还要再同步一次。全局配置直接写仓库里的绝对路径，只有一份源码。
- **做成自有后端。** 被否决：ADR 0001 已经定了只用官方公开接口；插件 SDK 和 Automations 已经够用，不需要再起一个进程。

## Consequences

- 插件是普通的工作区包，有自己的 `bun test` 和 `tsc --noEmit`，都挂在根 `package.json` 的 `test` 和 `typecheck` 上。它不进界面构建产物。
- 插件对本机所有项目的会话生效。要关掉就在全局配置的 `plugins` 里加 `-glm-quota-wakeup`。代价是它依赖仓库留在 `E:\one-person-teams` 这个位置：仓库挪走或删除，插件就加载失败，其余插件不受影响。
- 升级官方 OpenCode 时，`plugins/` 下的插件和 `apps/` 一样要对着新版本的 SDK 再跑一遍类型检查；Automations 的接口在 SDK 里标为 experimental，是最可能变的地方。
- 任务对用户可见、可暂停、可删除，靠的是已有的自动化任务页面，插件自己不做界面。
