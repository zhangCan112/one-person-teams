# 输入区（Composer）

会话与草稿共用的提示词输入区：富文本编辑器、附件与上传、`@` 提及文件/附件、`/` 斜杠命令、引用与行内评论、历史、发送与队列，以及运行中的活动胶囊、todo 和子代理栏。

## 入口

- 会话输入区：`apps/app/src/session/composer/region.tsx`，由 `session/screen.tsx` 挂载
- 草稿输入区：`apps/app/src/new-session/composer-adapter.ts`
- 通用模型：`apps/app/src/composer/model.ts`（`createComposerModel`）
- 命令：`apps/app/src/composer/commands.tsx` 注册 `/` 命令与附件动作

## 代码地图

输入与提交：

- `apps/app/src/composer/composer.tsx` — 组件外壳
- `apps/app/src/composer/machine.ts` — 输入区生命周期（空闲、聚焦、提交、失败）
- `apps/app/src/composer/editor/` — 富文本编辑器、DOM 操作、mention 搜索、交互
- `apps/app/src/composer/prompt.ts`、`prompt-parts.ts`、`schema.ts` — 提示词与附件引用结构、序列化
- `apps/app/src/composer/request.ts`、`submit.ts` — 组装请求、发送、重试
- `apps/app/src/composer/prompt-shortcuts.ts` — 发送/换行快捷键的五种动作、默认键位与按键意图解析（覆盖值存在 `settings.keybinds` 的 `prompt.submit` 等 id）
- `apps/app/src/composer/adapter.ts` — 会话与草稿两种宿主的适配层
- `apps/app/src/composer/placeholder.ts` — 输入框空着时的占位文字：自带的两个模式用本地化的标签与说明，其他带说明的非官方模式用托管服务给出的描述（见 [modes](modes.md)）
- `apps/app/src/composer/minimal-control.tsx`、`minimal-control.css`、`minimal-setup.ts` — 极简模式的胶囊与右侧边栏配置界面（Portal 挂到页面右侧、`data-floating-overlay`、可拖动宽度、Escape/X 关闭、技能描述走马灯和原文对话框）与目录/选择/风险纯函数（见 [modes](modes.md)）

附件、引用与历史：

- `apps/app/src/composer/attachments/` — 拖放、上传、目标目录、上传状态机
- `apps/app/src/composer/comments.tsx`、`comment-note.ts`、`quote-comment*.ts` — 行内评论与引用
- `apps/app/src/composer/quote-source.ts`、`quote-position.ts` — 从时间线引用到输入区
- `apps/app/src/composer/history/` — 发送历史与草稿历史
- `apps/app/src/composer/persistence.tsx`、`apps/app/src/runtime/persistence/drafts*.ts` — 草稿持久化

命令与状态：

- `apps/app/src/composer/commands.tsx`、`client-slash-command.ts` — 斜杠命令
- `apps/app/src/composer/suggestions/machine.ts` — `@` 与 `/` 建议
- `apps/app/src/composer/model-chip-machine.ts`、`prompt-status-machine.ts`、`comment-focus-machine.ts`、`model-chip-machine.ts`、`retry.ts` — 输入区各处小状态

会话侧：

- `apps/app/src/session/composer/region.tsx`、`session-composer-region.tsx` — 会话输入区装配
- `apps/app/src/session/composer/queue-machine.ts`、`queue-panel.tsx` — 排队消息与编辑
- `apps/app/src/session/composer/activity-chips.tsx`、`activity-chips.css`、`subagent-bar.tsx`、`todo-pill.tsx` — 运行中状态与后台任务进度（subagent/shell/script/image/video：phase、message、百分比、ETA、进度条、持久 shell 标记、受限预览缩略图）
- `apps/app/src/session/composer/selection.ts`、`focus.tsx` — 模型/代理选择与焦点

## 数据

- 发送消息调用公开 HTTP API（`@opencode/client`），请求结构在 `composer/request.ts` 组装；不要绕过它直接 fetch
- 占位文字的优先级（`composer/model.ts` 的 `placeholder`）：shell 模式 → 运行中或排队时的追问提示 → 当前模式的说明（自带的两个模式用本地化文案，其他带描述的非官方模式用托管服务给的描述）→ 默认提示
- 附件上传与引用：本地草稿里存引用，发送时上传或带上 media ref；见 `composer/attachments/` 与 `composer/prompt-parts.ts`
- 草稿持久化在 `runtime/persistence/drafts.ts`；模型选择、最近使用等偏好走 `persisted(...)`；极简模式的会话配置暂存在草稿 `ComposerStore.minimal`（见 [modes](modes.md)）
- 模型、代理、变体列表来自 [providers-models](providers-models.md)
- 后台任务进度来自 `JobInfo.progress`（`runtime/server/data.ts` 的 job 列表与 `experimental.job.updated` 事件），在 `session/requests/background.ts` 边界清洗成活动项的可选 `progress`；进度变化才替换对应行，未变化时保持引用稳定

## 状态机

- `apps/app/src/composer/machine.ts`、`apps/app/src/composer/editor/machine.ts` — 编辑与提交
- `apps/app/src/composer/attachments/upload-machine.ts` — 上传
- `apps/app/src/composer/suggestions/machine.ts` — 提及/命令建议
- `apps/app/src/session/composer/queue-machine.ts`、`queue-panel-machine.ts` — 排队与编辑队列
- `apps/app/src/session/composer/focus-machine.ts`、`spring-height-machine.ts`、`shell-panel-machine.ts` — 布局与焦点

## 规则

- 读 `apps/app/AGENTS.md` 的「Localization」（所有可见文案走 i18n，不硬编码英文）、「Insecure Origins」（窗口代码用 `@opencode/util/uuid`，不用 `crypto.randomUUID`）、「Suspense」。
- 附件 mention 是 2.4.6 搬入的功能：发送时写入 `PromptAttachmentReference.mentions`，回显和队列编辑都要保留；改这部分时同时看 `apps/session-ui/src/components/message-file.ts` 与 `apps/session-ui/src/message/message-content.tsx`。
- 输入区与时间线的引用/评论是双向的：时间线一侧在 `apps/app/src/session/timeline/quote.tsx`、`apps/app/src/session/timeline/quote-machine.ts`，输入区一侧在 `apps/app/src/composer/comment-note.ts`、`apps/app/src/composer/comments.tsx`、`apps/app/src/composer/quote-comment-machine.ts`，改一处要跑另一侧测试。
- 编辑器不要直接读字体设置；字体角色见 `apps/ui/AGENTS.md` 与 `apps/app/AGENTS.md` 的「Fonts」。

## 官方对应

- 官方 `packages/app/src/composer/` 与 `packages/app/src/session/composer/`（初始快照 v2.4.5）
- 2.4.6 搬入：`@` 提及已附加的附件（#68157）、子代理活动胶囊的供应商图标与模型提示（#68460）；见 `docs/upstream-2.4.6-review.md`
- 2.6.5 搬入：Prompt 发送/换行快捷键可配置（#73023），五种动作 `send`、`alternate-send`、`queue-first`、`send-in-place`、`newline` 按自有编辑器与 `settings.keybinds` 体系重做，见 `docs/upstream-2.6.6-review.md`
- 2.6.3 遗留搬入：Job 实时进度展示（`JobInfo.progress` 接入后台活动菜单行，补 image/video 行与取消），见 `docs/upstream-2.6.3-review.md`

## 测试

- `apps/app/src/composer/**/*.test.ts` — 提交、请求、附件、评论、提示词结构
- `apps/app/src/session/composer/*.test.ts` — 队列、焦点、选择、todo
- `apps/app/test-browser/composer-*.test.ts`、`apps/app/test-browser/composer-*.test.tsx` — 输入区在真实浏览器里的行为
