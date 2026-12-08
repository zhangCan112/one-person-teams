---
status: accepted
date: 2026-12-08
---

# 自定义插件放在 `plugins/`，只依赖官方公开的插件 SDK

我们自己写的插件，源码放在仓库根目录的 `plugins/<插件名>/`，每个目录是一个工作区包；用的时候用目录里的 `scripts/sync-global.ts` 拷到全局插件目录 `~/.config/opencode/plugins/<插件名>`，由官方 OpenCode 自动发现，对所有项目的会话生效。插件只依赖 npm 上与托管服务同版本的 `@opencode/plugin`，只用它公开的接口（钩子、事件流、会话、Automations、插件存储），不引入任何官方内部模块。第一个是 `glm-quota-wakeup`。

## 背景

会话因智谱 Coding Plan 额度耗尽而中断后，最长要等 5 小时才能恢复，希望到点自动把会话唤醒。需要的几样东西都在托管服务那一侧：知道会话最终为什么失败、建持久化的定时任务、往会话发消息。自有 Web UI 的内置 GUI 插件运行在窗口里，做不了这些。

## Considered Options

- **写成内置 GUI 插件（`apps/gui-plugins`）。** 被否决：窗口里的插件拿不到会话失败的事件，也调不了 Automations；而且它需要随界面构建发布，这类插件和界面无关。
- **放进 `.opencode/plugins/` 让官方自动发现。** 被否决：`.opencode/` 在本仓库的 `.gitignore` 里，是每个人本机的工具状态，不是仓库的一部分。
- **在全局配置里用绝对路径引用仓库里的源码。** 被否决：那样全局插件依赖仓库留在某个盘符路径上，仓库挪走或删除插件就加载失败。拷贝之后全局目录自成一体的，和其他几个全局插件一样。
- **做成自有后端。** 被否决：ADR 0001 已经定了只用官方公开接口；插件 SDK 和 Automations 已经够用，不需要再起一个进程。

## Consequences

- 插件是普通的工作区包，有自己的 `bun test` 和 `tsc --noEmit`，都挂在根 `package.json` 的 `test` 和 `typecheck` 上。它不进界面构建产物。
- 插件对本机所有项目的会话生效。要关掉就在全局配置的 `plugins` 里加 `-glm-quota-wakeup`。
- 全局那份是副本，以仓库为准：改了代码要重新拷一次，脚本一条命令完成，不要直接改副本。拷贝时 `catalog:` 版本换成仓库目录里的固定版本，并在目标目录单独装依赖。
- 升级官方 OpenCode 时，`plugins/` 下的插件和 `apps/` 一样要对着新版本的 SDK 再跑一遍类型检查；Automations 的接口在 SDK 里标为 experimental，是最可能变的地方。
- 任务对用户可见、可暂停、可删除，靠的是已有的自动化任务页面，插件自己不做界面。

## 修订（2026-12-09）：`session-tracker` 是 harness 自带的服务端插件

`session-tracker` 只为「轨迹」页签服务，而轨迹页签是 harness 默认就有的能力，所以它也应当默认就有：任何项目的会话打开轨迹页都有请求圆点，不用哪个项目单独配置。做法是在「全局目录是副本」这条上加一步自动化——`scripts/bundled-plugins.ts` 列出 harness 自带的服务端插件，`bun dev` 和 `bun run host` 启动时先确保它们的副本和仓库源码一致（比对指纹，没变就跳过；变了用插件自己的 `scripts/sync-global.ts` 重新拷贝并装依赖），失败只告警不挡界面。

没有选「仓库根目录 `opencode.jsonc` 引用源码」：那是项目配置，只对本仓库的会话生效，别的项目打开轨迹页就没有请求圆点，和「默认就有」不符。服务端插件只有项目配置和全局插件目录两种官方加载方式，要对所有项目生效只能走全局。

`glm-quota-wakeup` 不变，仍然手动拷到全局。
