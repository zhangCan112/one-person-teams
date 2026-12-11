# 自动化任务

列出与管理定时任务：查看下次运行时间与目标会话、立即运行、暂停/恢复、编辑计划与提示词、删除，并显示服务端报告的“运行中”状态。

## 入口

- 路由 `/automations`：`apps/app/src/shell/routes/routes.tsx`
- 页面：`apps/app/src/automations/route.tsx`（`AutomationsScreen`）
- 首页、侧栏与命令面板都通过 `layout`/`tabs` 打开该路由
- 检查器头部的 Edit 打开编辑对话框（只对定时触发 + prompt 动作的任务出现）

## 代码地图

- `apps/app/src/automations/source.ts` — 决定向哪些 server/location 取任务
- `apps/app/src/automations/model.ts` — 列表控制器：搜索、运行、删除、暂停、编辑（`saveEdit`）、轮询
- `apps/app/src/automations/view.tsx` — 列表与检查器
- `apps/app/src/automations/edit.ts` — 编辑草稿、校验、`create` 请求的纯函数（时间换算、时区、到期时间）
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
- **公开 API 没有 update**（`experimental.automation` 只有 create/list/get/pause/resume/run/delete）：编辑 = 用新草稿 `create` 一条，再把旧任务 `delete`。除触发方式与 prompt 外的字段（name、directory、创建会话、`expires`、prompt 的 target）从旧行复制
- 旧任务处于 paused 时，新任务创建后立刻 pause，避免编辑让已暂停的计划重新开始；pause 失败就删掉新任务并报错
- 创建会话已不存在时，服务端返回 `SessionNotFoundError`；`model.ts` 去掉 `sessionID` 重试一次（任务仍留在原 folder）。已过期的 `expires` 不复制，否则新的首次运行必然晚于到期时间，永远保存失败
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
- 只有定时触发（`at`/`every`/`cron`）+ prompt 动作可编辑：事件监听没有时间可改，且 HTTP 不能创建事件任务；code 动作的 `state` 与工具授权属于被替换的任务，shell/code 的创建直接走 HTTP 时还会落在 unattended 权限上。见 `edit.ts` 的 `editable`。
- 校验镜像服务端：`at` 必须晚于当前时间（两边都按任务时区的墙钟字符串比较）、`every` 走 `@opencode/schema/automation` 的 `durationMillis` 且 ≥1 分钟、cron 用 `effect` 的 `Cron.parse` 且秒位只能命中一次。不要放宽，否则只能等服务器报错。
- 2.4.6 的运行中状态是已搬功能：新增字段来自服务端，不要在前端猜运行状态。见 `docs/upstream-2.4.6-review.md` 第四节第 2 项。
- 文案走 i18n；时间显示沿用 `format.ts`，不要在各组件里各写一套相对时间。

## 官方对应

- 官方 `packages/app/src/automations/`（初始快照 v2.4.5），没有编辑 UI
- 2.4.6 的运行中状态（#68521）已搬入，是官方与本仓库目前最接近的一处
- 编辑 / 重建成对是本仓库自研：官方服务端至今没有 automation update 端点，差异与取舍见上

## 测试

- `apps/app/src/automations/edit.test.ts` — 墙钟/时区换算、校验、`create` 请求的字段复制与丢弃
- `apps/app/src/automations/edit-machine.test.ts` — 保存状态机：失败回到编辑、超时、迟到结果
- `apps/app/src/automations/format.test.ts` — 时间、触发方式、状态文案
- `apps/app/test-browser/` 中的页面级用例（如新建/运行流程）
