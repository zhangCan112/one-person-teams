# 会话时间线

把会话消息投影成可滚动的行：用户消息、助手文本与推理、工具调用与结果、文件改动、错误、分组、压缩摘要和状态行。默认时间线与「New timeline」是两套投影，共用数据层。

## 入口

- 会话主区域：`apps/app/src/session/screen.tsx` 里的 `MessageTimeline`
- 应用侧装配：`apps/app/src/session/timeline/message-timeline.tsx`
- 投影与行渲染：`apps/session-ui/src/timeline/`（默认）与 `apps/session-ui/src/timeline-next/`（New timeline）
- 实验开关：`settings.general.newTimeline()`、`settings.general.newCodeModeTimeline()`

## 代码地图

应用侧：

- `apps/app/src/session/timeline/controller.tsx` — 选择默认或 New 投影，汇总历史、状态、推理模式
- `apps/app/src/session/timeline/message-timeline.tsx` — 行渲染器、折叠、状态行
- `apps/app/src/session/timeline/virtualizer.tsx` — 虚拟列表、滚动修正、焦点保护
- `apps/app/src/session/timeline/projection.ts` — 应用侧投影输入
- `apps/app/src/session/timeline/history-machine.ts`、`cursor-machine.ts` — 历史分页与游标
- `apps/app/src/session/timeline/search-bar.tsx`、`apps/app/src/session/timeline/search-controller.ts`、`apps/app/src/session/timeline/search-machine.ts` — 时间线内搜索
- `apps/app/src/session/timeline/quote.tsx`、`apps/app/src/session/timeline/quote-machine.ts`、`apps/app/src/session/timeline/quote-highlight.ts` — 引用消息到输入区
- `apps/app/src/session/timeline/interaction.ts`、`follow.ts` — 交互与自动跟随

渲染侧：

- `apps/session-ui/src/timeline/projection.ts`、`session-timeline.tsx`、`timeline-row.ts` — 默认投影与行
- `apps/session-ui/src/timeline/usage-limit.ts` — 用量上限与配额窗口解析（`provider.quota` 的 `response.body`）
- `apps/session-ui/src/timeline/facts.ts`、`user-runs.ts`、`steer-arrival-machine.ts` — 行所需事实
- `apps/session-ui/src/timeline-next/projection.ts`、`row.tsx`、`spacing.ts`、`status.ts` — New timeline
- `apps/session-ui/src/tools/` — 工具调用渲染（shell、read、subagent、file runs）
- `apps/session-ui/src/components/` — Markdown、代码块、图片预览、文件、diff、错误卡
- `apps/session-ui/src/message/` — 消息级组件与文件引用

## 数据

- 消息来自 `useData()` 的会话历史，分页由 `runtime/server/data.ts` 与客户端 `session.message.sync` 管理；见 `apps/session-ui/AGENTS.md` 的「Timeline stability」
- 事件增量（流式文本、工具更新、步骤状态）在 `runtime/server/client.tsx` 进入，写入同一份 data store
- 文件与图片通过 `runtime/server/media.ts`、`runtime/server/tool-file.ts` 和 `workspaces/files/` 读取
- 流式 Markdown 由 `apps/patchmark` 解析，`session-ui` 的 Markdown 组件消费

## 状态机

- `apps/app/src/session/timeline/machine.ts` — 时间线控制器状态
- `apps/app/src/session/timeline/history-machine.ts`、`cursor-machine.ts` — 加载历史页
- `apps/app/src/session/timeline/search-machine.ts` — 搜索与高亮
- `apps/app/src/session/timeline/quote-machine.ts` — 引用选择
- `apps/app/src/session/timeline/reconnect-machine.ts` — 事件流重连后的历史修复
- `apps/session-ui/src/timeline/turn-phase-machine.ts`、`steer-arrival-machine.ts` — 轮次与插入时机
- `apps/session-ui/src/components/disclosure-machine.ts`、`markdown-*-machine.ts` — 折叠与 Markdown 加载阶段

## 规则

改动前必读三处，都是回归换来的：

- `apps/app/AGENTS.md` 的「Timeline stability」：行高、滚动写入、焦点、`:has()`、转写读取
- `apps/app/AGENTS.md` 的「Loading Indicators」「Scrolling」：Spinner 只表示 AI 在工作；菜单用 `MenuScroll`
- `apps/session-ui/AGENTS.md` 的「Timeline stability」「State」「Typography」

## 官方对应

- 默认时间线：官方 `packages/session-ui/src/timeline/` 与 `packages/app/src/session/timeline/`（初始快照 v2.4.5）
- New timeline（`timeline-next/`）也在初始快照中；本仓库随 2.4.6 适配继续维护，并把 Code Mode 展平做成独立实验
- 本仓库还搬入了 2.4.6 的图片预览左右方向键（#68452）和列表滚动时不再连续弹 tooltip 的修复，见 `docs/upstream-2.4.6-review.md`
- 2.6.4 的 Claude `provider.quota` 结构化用量窗口展示（#72241）：默认与 New 两条时间线共用 `timeline/usage-limit.ts`，窗口文案键在 `apps/ui/src/i18n/en.ts`

## 测试

- `apps/app/src/session/timeline/**/*.test.ts` — 投影、历史、搜索、滚动、缓存
- `apps/session-ui/src/timeline/**/*.test.ts`、`apps/session-ui/src/timeline-next/**/*.test.ts` — 行结构、间距、状态、放置
- `apps/app/test-browser/` — 自动滚动、消息分页、时间线可见性
