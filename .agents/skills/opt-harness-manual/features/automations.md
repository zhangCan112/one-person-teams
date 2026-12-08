# 自动化任务

列出与管理定时任务：查看下次运行时间与目标会话、立即运行、暂停/恢复、删除，并显示服务端报告的“运行中”状态。

## 入口

- 路由 `/automations`：`apps/app/src/shell/routes/routes.tsx`
- 页面：`apps/app/src/automations/route.tsx`（`AutomationsScreen`）
- 首页、侧栏与命令面板都通过 `layout`/`tabs` 打开该路由

## 代码地图

- `apps/app/src/automations/source.ts` — 决定向哪些 server/location 取任务
- `apps/app/src/automations/model.ts` — 列表控制器：搜索、运行、删除、暂停、轮询
- `apps/app/src/automations/view.tsx` — 列表与检查器
- `apps/app/src/automations/format.ts` — 触发方式、时间、状态的显示
- `apps/app/src/automations/code-block.tsx` — 任务提示词展示
- `apps/app/src/automations/route.tsx` — 页面外壳与删除确认
- `plugins/glm-quota-wakeup/` — 会创建任务的第一个自定义插件，见 [plugins](plugins.md)

## 数据

- 任务类型是 `AutomationInfo`（`@opencode/client/promise`），通过公开 HTTP API 读取；没有单独的本地 store
- 任务跨 server、跨 location：`source.ts` 合并当前会话、首页选中项目、最近标签和已打开任务页的目录
- 运行/暂停/恢复/删除是 mutation，成功后刷新相关 server 的任务查询
- 服务端 2.4.6 起提供 `AutomationInfo.running`；运行中页面按 1 秒间隔轮询，直到结束

## 状态机

- 该页没有单独的 `machine.ts`；列表/搜索/运行状态在 `model.ts` 的 store 中，按任务 id 记录进行中的 mutation
- 运行状态以服务端 `running` 为准；点击 Run now 后先乐观显示运行中，轮询结果覆盖

## 规则

- 任务属于某个 server 的某个 location；切换会话或项目时不要复用上一个 location 的任务列表。
- 删除、暂停等操作要按任务 id 合并并发结果；一个任务失败不能清空整张列表。
- 2.4.6 的运行中状态是已搬功能：新增字段来自服务端，不要在前端猜运行状态。见 `docs/upstream-2.4.6-review.md` 第四节第 2 项。
- 文案走 i18n；时间显示沿用 `format.ts`，不要在各组件里各写一套相对时间。

## 官方对应

- 官方 `packages/app/src/automations/`（初始快照 v2.4.5）
- 2.4.6 的运行中状态（#68521）已搬入，是官方与本仓库目前最接近的一处

## 测试

- `apps/app/src/automations/format.test.ts` — 时间、触发方式、状态文案
- `apps/app/test-browser/` 中的页面级用例（如新建/运行流程）
