# 提问、权限与审批浮层

会话运行中需要用户回答或授权时，在输入区上方出现的浮层：权限请求、问题卡片、计划审批、自动批准设置、elicitation 和网页搜索授权。

## 入口

- 会话页输入区上方：`apps/app/src/session/screen.tsx` 挂载的 `session/requests/` 组件
- 问题卡片：`session-question-dock.tsx`（新版）与 `session-question-dock-classic.tsx`
- 权限卡片：`session-permission-dock.tsx`
- 自动批准：`auto-approve.ts`，设置入口在命令面板和浮层菜单里

## 代码地图

- `apps/app/src/session/requests/permission-machine.ts` — 权限请求的等待、批准、拒绝、超时
- `apps/app/src/session/requests/question-machine.ts`、`question-state.ts`、`question-submit.ts` — 问题卡片与提交
- `apps/app/src/session/requests/question-keys.ts` — 问题卡片的键盘选择
- `apps/app/src/session/requests/auto-approve-machine.ts` — 自动批准策略
- `apps/app/src/session/requests/elicitation-machine.ts`、`elicitation-controller.ts` — elicitation
- `apps/app/src/session/requests/websearch-machine.ts`、`websearch.ts` — 网页搜索授权
- `apps/app/src/session/requests/session-request-tree.ts` — 一个会话里的请求树与顺序
- `apps/app/src/session/requests/background.ts`、`job-list.ts`、`steer-background.ts` — 后台任务、`JobProgress` 清洗与插入
- `apps/app/src/session/requests/model.ts` — 把服务端请求投影成浮层

## 数据

- 请求来自 `runtime/server/data.ts` 的会话请求集合，事件流在 `runtime/server/client.tsx` 接收；回答通过公开 HTTP API 提交
- 自动批准与问题状态存在 `runtime/persistence`；不要只放组件 signal，否则刷新后请求会重复出现
- 请求树决定先显示哪一个；同一会话可能有多个请求，回答一个后要推进到下一个
- 后台 job 列表与 `JobInfo.progress` 来自公开 HTTP API 与 `experimental.job.updated` 事件（`session/requests/model.ts` 的 `runningJobs`）；`background.ts` 按 `childSessionID` / `shellID` / 脚本映射把进度挂到活动项，image/video job 以 `media` 活动项展示

## 状态机

- `permission-machine.ts` — 权限请求
- `question-machine.ts` — 问题卡片（含多问题、切换、提交中、失败）
- `auto-approve-machine.ts` — 自动批准
- `elicitation-machine.ts` — elicitation
- `websearch-machine.ts` — 网页搜索
- `apps/app/src/session/composer/queue-machine.ts` — 请求期间排队的消息

## 规则

- 读 `apps/app/AGENTS.md` 的「State Machines」：请求生命周期必须是单一 union，响应迟到要按 attempt 丢弃；不能让浮层停在“提交中”。
- 2.4.6 搬入了问题卡片折叠与切换高度弹簧（#68559）；动画要处理 `prefers-reduced-motion`，焦点不能丢。
- 自动批准是安全边界：覆盖范围来自客户端设置（全局默认 + 项目覆盖），只对覆盖的 server/项目自动回复；回复带超时和重试，迟到的回复按 `runId`/`attempt` 丢弃。不要在前端扩大覆盖范围。
- 事件流不会重放断线期间的请求，所以设置开启和每次重连时都会 sweep 已存在的请求；改自动批准时保留这条。
- 文案走 i18n；问题卡片的按钮与快捷键要能被键盘完整操作。

## 官方对应

- 官方 `packages/app/src/session/requests/`（初始快照 v2.4.5）；2.4.6 的折叠卡片来自 `packages/app/src/session/requests/session-question-dock-classic.tsx` 与 `question-answer-composer.css`。
- `provider.go-access` 失败类型在 2.4.6 加入，本仓库已把它并入失败召回，见 `docs/upstream-2.4.6-review.md`。
- 2.6.3 遗留的 Job 实时进度展示（`Job.Progress`）已接入活动胶囊与后台任务行，见 [composer](composer.md) 与 `docs/upstream-2.6.3-review.md`。

## 测试

- `apps/app/src/session/requests/*.test.ts` — 权限、问题、自动批准、请求树
- `apps/app/test-browser/elicitation-dock.test.ts` — 浮层在浏览器里的行为
