# 自动化任务

列出与管理定时任务：查看下次运行时间与目标会话、立即运行、暂停/恢复、编辑计划与提示词、删除，并显示服务端报告的“运行中”状态。

## 入口

- 路由 `/automations`：`apps/app/src/shell/routes/routes.tsx`
- 页面：`apps/app/src/automations/route.tsx`（`AutomationsScreen`）
- 首页、侧栏与命令面板都通过 `layout`/`tabs` 打开该路由
- 检查器头部的 Edit 打开编辑对话框（只对定时触发 + prompt 动作的任务出现）

## 代码地图

- `apps/app/src/automations/source.ts` — 决定向哪些 server/location 取任务
- `apps/app/src/automations/model.ts` — 列表控制器：搜索、运行、删除、暂停、编辑（`saveEdit` 原地 update）、轮询
- `apps/app/src/automations/view.tsx` — 列表与检查器（展示 `timeout` 与 JSON `state`）
- `apps/app/src/automations/edit.ts` — 编辑草稿、校验、`update` 请求的纯函数（时间换算、时区、到期时间、只发变化字段）
- `apps/app/src/automations/edit-machine.ts` — 编辑对话框的状态机（编辑/保存、attempt 去重、超时）
- `apps/app/src/automations/edit-dialog.tsx` — 编辑对话框：计划（Once/Repeat/Cron）+ Prompt
- `apps/app/src/automations/format.ts` — 触发方式、时间、状态的显示
- `apps/app/src/automations/code-block.tsx` — 任务提示词展示
- `apps/app/src/automations/route.tsx` — 页面外壳、删除确认、打开编辑对话框
- `plugins/glm-quota-wakeup/` — 会创建任务的第一个自定义插件，见 [plugins](plugins.md)

## 数据

- 任务类型是 `AutomationInfo`（`@opencode/client/promise`），通过公开 HTTP API 读取；没有单独的本地 store
- 任务跨 server、跨 location：`source.ts` 合并当前会话、首页选中项目、最近标签和已打开任务页的目录
- 运行/暂停/恢复/删除是 mutation，成功后刷新相关 server 的任务查询
- 编辑走公开 API `experimental.automation.update`（`PATCH /api/experimental/automation/{id}`，官方 2.6.0 起提供）：`updateInput` 只发送变化的 `trigger`/`action`，未提供字段由服务端保留，id、会话、运行次数、历史、`timeout`、`state` 都不丢；paused 保持 paused，新 trigger 会让 done 重新激活
- 改 schedule 且旧 `expires` 已过期时发送 `expires: false`，避免新计划的首跑被旧到期时间拦住；只改 prompt 时不发送 `expires`
- `timeout` 与 `state` 在检查器只读展示（含 code/shell 任务）；编辑范围仍只覆盖定时触发 + prompt 动作
- 服务端 2.4.6 起提供 `AutomationInfo.running`；运行中页面按 1 秒间隔轮询，直到结束

## 状态机

- 列表/搜索/运行状态在 `model.ts` 的 store 中，按任务 id 记录进行中的 mutation。页面没有单独的列表 `machine.ts`
- 编辑对话框有自己的 `edit-machine.ts`：`editing`（草稿）/ `saving`（带 attempt）/ `closed`，事件 `draft.changed`、`submitted`、`save.succeeded|failed|timed-out`、`disposed`；effect 负责发请求、清超时、关闭对话框、报错
- 保存结果带 attempt：超时后用户改了草稿再存，旧请求的迟到结果不能关闭对话框；关闭对话框后到达的结果直接丢弃（列表仍由 `model.ts` 刷新）
- 保存 30 秒无响应（`EDIT_SAVE_TIMEOUT`）退回 `editing` 并提示，草稿保留
- 运行状态以服务端 `running` 为准；点击 Run now 后先乐观显示运行中，轮询结果覆盖

## 规则

- 任务属于某个 server 的某个 location；切换会话或项目时不要复用上一个 location 的任务列表。
- 删除、暂停等操作要按任务 id 合并并发结果；一个任务失败不能清空整张列表。
- 只有定时触发（`at`/`every`/`cron`）+ prompt 动作可编辑：更新 MCP 事件监听需要本地会话的 `automation_update` 工具权限；code/shell 动作的 `state`、工具授权与 `timeout` 本对话框不管理，仍保持只读。见 `edit.ts` 的 `editable`。
- 校验镜像服务端：`at` 必须晚于当前时间（两边都按任务时区的墙钟字符串比较）、`every` 走 `@opencode/schema/automation` 的 `durationMillis` 且 ≥1 分钟、cron 用 `effect` 的 `Cron.parse` 且秒位只能命中一次。不要放宽，否则只能等服务器报错。
- 2.4.6 的运行中状态是已搬功能：新增字段来自服务端，不要在前端猜运行状态。见 `docs/upstream-2.4.6-review.md` 第四节第 2 项。
- 文案走 i18n；时间显示沿用 `format.ts`，不要在各组件里各写一套相对时间。

## 官方对应

- 官方 `packages/app/src/automations/`（初始快照 v2.4.5），没有编辑 UI
- 2.4.6 的运行中状态（#68521）已搬入，是官方与本仓库目前最接近的一处
- 2.6.3 起官方 OpenCode 提供 `automation.update`；本仓库对齐到 2.6.7 时把自研的 create+delete 编辑改为原地更新，见 `docs/upstream-2.6.3-review.md` 第五节第 1 项

## 测试

- `apps/app/src/automations/edit.test.ts` — 墙钟/时区换算、校验、`update` 请求的变化字段与过期 `expires` 处理
- `apps/app/src/automations/edit-machine.test.ts` — 保存状态机：失败回到编辑、超时、迟到结果
- `apps/app/src/automations/model.test.ts` — 原地保存成功、失败透传与迟到结果后的列表刷新
- `apps/app/src/automations/format.test.ts` — 时间、触发方式、状态文案
- `apps/app/test-browser/` 中的页面级用例（如新建/运行流程）
