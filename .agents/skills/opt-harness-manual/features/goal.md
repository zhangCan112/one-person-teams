# 目标（`/goal`、目标胶囊、模型自设目标）

会话可以带一个目标：设了之后，会话空闲时由评审模型对照会话里的证据判断是否达成，未达成就自动再发一轮续行。用户用 `/goal <objective>` 设，输入框上方的目标胶囊显示状态并能暂停、恢复、清除；模型也能用 `create_goal` 工具自己设。目标因意外中断被官方暂停后，会话重新跑起来时由自定义插件 `plugins/goal-tool` 的自动恢复立刻替用户执行 `/goal resume`，不等这次执行成功收尾；用户主动暂停的不恢复。业务逻辑全在官方 goal 插件里，我们只有入口、界面和 harness 层的自动恢复。决定见 ADR 0005、ADR 0009。

## 入口

- 命令：`/goal <objective>` 设定并立即开工；`/goal pause`、`/goal resume`、`/goal clear`；空的 `/goal` 回显当前目标
- 目标胶囊：输入框上方的活动胶囊行，有目标时出现；点开是目标、已用轮数、最近的原因和操作按钮
- 工具：`create_goal`，由自定义插件 `plugins/goal-tool` 向模型注册（Code Mode，命名空间 `goal`，权限动作仍是 `create_goal`，目录短描述见 `plugins/goal-tool/goal.ts` 的 `CREATE_SHORT_DESCRIPTION`）
- 自动恢复：意外暂停的目标在会话重新跑起来时立刻回到进行中（同一个 `plugins/goal-tool` 插件，无界面入口）
- 时间线：设定目标的消息显示成带 `/goal` 徽章的用户消息；每轮续行显示成一行 “Continuing goal · 评审意见”

## 代码地图

- `apps/gui-plugins/src/goal/renderer.tsx` — 胶囊与弹出面板：订阅目标、取快照、发命令
- `apps/gui-plugins/src/goal/machine.ts` — 胶囊的纯状态机：每个会话一条目标、快照失败后的重试、命令去重
- `plugins/goal-tool/index.ts` — 插件入口：注册 `create_goal`，订阅会话执行事件并接到自动恢复逻辑上
- `plugins/goal-tool/goal.ts` — 四步检查与给模型的说明，纯逻辑
- `plugins/goal-tool/resume.ts` — 自动恢复判定与调度：暂停原因分类、会话重新开始时立即执行 `/goal resume`、失败后的收尾宽限期、成功收尾核对
- `plugins/goal-tool/state.ts` — 官方目标状态的收窄，`create_goal` 和自动恢复共用
- `plugins/goal-tool/rpc.ts` — 官方 goal 插件 RPC 的调用契约，只调用 `get`
- `apps/session-ui/src/timeline/place.ts` — 判定目标消息、续行消息，取评审意见；两套时间线共用
- `apps/session-ui/src/timeline/session-timeline-row.tsx`、`apps/session-ui/src/timeline-next/row.tsx` — 目标消息与续行消息在各自时间线里的渲染
- `scripts/bundled-plugins.ts` — `goal-tool` 随启动同步到全局插件目录

## 数据

- 官方 goal 插件（id `opencode.goal`）拥有目标：状态是 `{ id, objective, status, reason?, rounds, maxRounds, stalls?, boot, updatedAt }`，`status` 取 `active`、`paused`、`complete`
- RPC `opencode.goal` 只有一个方法 `get`（返回目标或 null）和一个事件 `changed`。改目标只能走 `/goal` 命令：界面用 `client.session.command({ name: "goal", text })`
- 胶囊读快照带 15 秒超时，失败后按 1、2、4 秒重试三次，仍失败就不显示胶囊
- `rounds` 是已发出的续行数，上限 `maxRounds` 是 50；恢复目标时计数回到 1，并注入一条续行消息
- 目标是会话私有的：子会话和分叉不继承；托管服务重启后，进行中的目标变成已暂停
- `goal-tool` 不存数据，`create_goal` 和自动恢复每次现读官方目标；自动恢复在会话开始时记进程内的暂停快照并立即执行 `/goal resume`，成功收尾补恢复时核对同一条（`id`、原因、`updatedAt`）
- 用户主动暂停的两种官方原因：`Paused by the user`（暂停按钮 / `/goal pause`）与 `Stopped by the user`（停止按钮）；其他暂停原因都算意外

## 状态机

- `apps/gui-plugins/src/goal/machine.ts` — 窗口对每个会话目标的认知：取快照、重试、订阅、切换会话、命令在途
- 目标本身的状态在官方 goal 插件里：评审判定达成即完成；用户暂停、用户停止、会话失败、轮数用完、连续 3 轮没有进展、等待后台工作超时都会暂停
- `plugins/goal-tool/resume.ts` 的 `AutoResumer` 按会话串行处理 `session.execution.started/succeeded/failed/interrupted` 与 `session.deleted`：开始时目标已意外暂停就记快照并立刻执行 `/goal resume`；失败或被打断后的 1 秒收尾宽限期里紧接着起来的执行不立刻恢复（避开失败后补发的后继执行与尾随 `succeeded`），它若实际跑够时间并成功收尾，仍是同一条暂停快照才补恢复；失败或中断收尾丢快照。会话进行中才被停下的不在同一轮结束后立刻恢复；下一次会话跑起来再处理

## 规则

- 改内置 GUI 插件前读 `apps/gui-plugins/AGENTS.md`；改时间线前读 `apps/app/AGENTS.md` 的「Timeline stability」和 `apps/session-ui/AGENTS.md`
- 官方命令把暂停、恢复的原因写死成“用户操作”。不要让模型调用这两个命令，界面上会错误归因。
- `create_goal` 在已有进行中或已暂停的目标时拒绝：官方命令会直接覆盖并重置轮数预算。工具描述授权模型自行判断长期目标，它可能主动启动评审循环并消耗额度；想更保守改 `plugins/goal-tool/goal.ts` 的 `CREATE_DESCRIPTION`。
- 续行消息没有 `description`，设定目标的消息有。时间线靠这一点区分两者；评审意见靠官方续行提示词里的两处标记取出来，标记变了只是不再显示意见。
- 全局副本以仓库为准，不要直接改副本。改了 `plugins/goal-tool` 跑 `bun run plugins:sync`。要关掉：在全局配置的 `plugins` 里加 `-goal-tool`（模型自设目标和自动恢复一起关掉）。
- 自动恢复必须走 harness 插件，不靠提示词或模型；只处理本实例 location 的会话事件，避免多实例重复发 `/goal resume`。升级官方 OpenCode 后要复核几处不在类型里的依赖：`/goal` 命令名和参数、`opencode.goal` RPC 的 `get`、用户暂停原因字符串、续行消息没有 `description`、续行提示词的两处标记。自动恢复是 `goal-tool` 内部模块（`resume.ts`），和 `create_goal` 共用 `state.ts`、`rpc.ts`，不要另开插件。

## 官方对应

- 官方 `packages/core/src/plugin/goal.ts`（v2.4.5 与 v2.5.1 相同）：`/goal`、评审、续行、上限、存储。我们不修改它，只调用它的命令和 RPC。
- 官方 `packages/gui-plugins/src/goal/`（初始快照）：胶囊。本仓库差异：弹出面板多一行已用轮数；续行消息在时间线里有了自己的标签。
- 模型自设目标无官方对应：官方没有面向模型的目标工具，`create_goal` 的思路来自 DSH。

## 测试

- `plugins/goal-tool/goal.test.ts` — 四步检查的放行与拒绝、给模型的说明
- `plugins/goal-tool/resume.test.ts` — 暂停原因分类、开始时立即恢复、失败后的尾随事件与宽限期、成功收尾核对、用户暂停不恢复、事件串行与失败降级
- `plugins/goal-tool/state.test.ts` — 官方应答的收窄
- `apps/gui-plugins/src/goal/machine.test.ts` — 胶囊状态机的快照、重试、订阅、命令
- `apps/session-ui/src/timeline/place.test.ts` — 续行消息的判定与评审意见的提取
