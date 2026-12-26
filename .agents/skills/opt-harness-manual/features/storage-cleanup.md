# 存储清理（Storage cleanup）

设置里按天数删除旧会话，并让自带服务端插件在 `session.deleted` 时清掉这些会话的每会话 storage 记录；运行中的会话及其子树始终保留。官方 OpenCode 的快照、日志与 SQLite 文件压缩不在此功能范围内，原理和实测见 `docs/storage-cleanup-research.md`。

## 入口

- 设置页：`/settings?tab=storage`（`apps/app/src/settings/shell.tsx`、`apps/app/src/settings/pages.ts`、`apps/app/src/settings/route.ts`）
- 设置搜索：`apps/app/src/settings/search-catalog.ts`
- 清理按钮与确认弹窗：`apps/app/src/settings/storage/storage.tsx`
- 服务端插件清理入口：`plugins/token-meter/index.ts`、`plugins/staged-goals/index.ts`、`plugins/glm-quota-wakeup/index.ts`、`plugins/decision-review/index.ts`、`plugins/skill-trail/index.ts`（`shadow-clone` 与官方 goal 插件原本已处理）
- 本地会话数据清理入口：`apps/app/src/shell/state/session-cleanup.ts`、`apps/app/src/shell/state/layout.tsx`、`apps/app/src/shell/state/helpers.ts`、`apps/app/src/shell/tabs/tabs.tsx`、`apps/app/src/shell/titlebar/session-events.ts`、`apps/app/src/shell/titlebar/titlebar.tsx`、`apps/app/src/settings/storage/storage.tsx`、`apps/app/src/runtime/server/runtime.tsx`

## 代码地图

- `apps/app/src/settings/storage/storage.tsx` — 设置页组件与驱动：按方案 C（原生设置列表式）组织页面——顶部三项统计摘要条，清理设置里用下拉选保留天数、在「待删除会话」行展示预览与清理按钮，清理范围用项目符号说明；确认弹窗与串行删除驱动
- `apps/app/src/settings/storage/machine.ts` — 纯状态机与选树规则：`planCleanup` 按根会话整棵子树判断截止时间与活跃状态，`transitionStorageCleanup` 管扫描 / 不可用 / 就绪 / 删除进度与本机占用（清理结束后的重扫带 `refreshUsage`）；`estimateStorage`（可复用会话数据与清理后磁盘占用）、`readStorageUsage`、`formatBytes` 负责估算、响应校验与格式化
- `apps/app/src/settings/storage/storage.css` — 设置页样式（三项统计摘要条与清理范围列表）
- `apps/app/src/settings/storage/machine.test.ts` — 选树规则、状态机、估算与格式化测试
- `apps/app/storage-usage.ts` — 本机数据目录占用统计（只读文件系统元数据；公开 CLI `opencode debug paths` 找 `data` 目录；结果缓存 30 秒，`refresh` 参数绕过缓存重新测量；不读官方数据库或状态文件内容）
- `scripts/host.ts`、`apps/app/vite.config.ts`、`scripts/release/server.ts` — 为 UI 托管进程、开发服务器与发布版提供 `/local/storage-usage`（按路径后缀匹配，兼容部署 base；`?refresh=1` 触发重新测量）
- `plugins/token-meter/store.ts`、`plugins/token-meter/index.ts` — `session.deleted` 时 `forgetSession` 删 `meter:<sessionID>` 与挂起计量，保留终身桶
- `plugins/staged-goals/src/driver.ts`、`plugins/staged-goals/index.ts` — `session.deleted` 时 `forgetSession` 删 `queue/<sessionID>` 与 `transfer/<sessionID>` 并通知界面
- `plugins/glm-quota-wakeup/wakeup.ts`、`plugins/glm-quota-wakeup/index.ts` — `session.deleted` 时 `forget` 删唤醒任务与 `wake/<sessionID>`
- `plugins/decision-review/src/driver.ts`、`plugins/decision-review/index.ts` — `session.deleted` 时 `forgetSession` 中止该会话的活动运行、删 `review/<sessionID>` 与记录的分支会话，并拒绝已删除会话上的后续 `start`
- `plugins/skill-trail/store.ts`、`plugins/skill-trail/index.ts` — `session.deleted` 时 `forgetSessionReferences` 从各技能累计的最近会话列表移除该会话 ID，计数与按日分桶不变
- `apps/app/src/shell/state/session-cleanup.ts` — 页面内会话删除广播：服务端 `session.deleted` 与设置页清理完成后的整树成员都发到这里，Layout、Tabs 等本地数据持有者各自订阅
- `apps/app/src/shell/state/layout.tsx` — `onSessionsDeleted` 清掉该会话在 `layout` 的 `sessionTabs`/`sessionView` 与 `session:<sessionID>:<name>` 持久键（`prompt` 走 draftStore，`comments`、按原始目录写入的 `file-view` 与 `layout.scoped` 记录的插件 session store）；删除前先 `flushPersisted()`。`prune` 走同一清理函数但保留未发送的 `prompt` 与 `comments`
- `apps/app/src/shell/state/helpers.ts` — `sessionDeletionKeys` 按服务器作用域与目录选 layout 键（无目录时按会话 ID 扫描已有键），`sessionStateTargets` 生成每会话持久键的清理目标
- `apps/app/src/shell/tabs/tabs.tsx` — `onSessionsDeleted` 调 `removeSessions` 清掉窗口标签、最近关闭、标签信息与面板区域（`removeSessions` 现在也删 `tabs.panes` 的条目）
- `apps/app/src/shell/titlebar/session-events.ts`、`apps/app/src/shell/titlebar/titlebar.tsx` — 删除流程调 `notifySessionTabsRemoved` 时带 `deleted: true` 与已知目录；titlebar 把这类事件转成 `notifySessionsDeleted`，归档仍只移除标签
- `apps/app/src/runtime/server/runtime.tsx` — 服务端 `session.deleted` 时保留 `sessionPreferences.forget`，并只用会话 ID 广播本地清理；事件信封的 `location.directory` 是请求目录，不是会话目录，不能拿来做持久键

## 数据

- 公开 HTTP API：`GET /api/session`（`listAllSessions` 分页取全量，含子会话）、`GET /api/session/active`、`DELETE /api/session/:sessionID`
- 删除判定采用 `time.updated` 的最大值：根会话及其所有后代都早于 `now - days` 才进入计划；任一成员在 `session.active` 中则整棵树跳过并计入 `skippedActiveRoots`
- 插件 storage：清理动作本身不直接写 storage，只用公开事件 `session.deleted` 通知各插件删自己的键；`skill-trail` 没有每会话键，但会在会话删除时从技能累计的最近会话列表去掉该会话 ID；`decision-review` 删 `review/<sessionID>`；`proactive-compaction` 只有全局配置，官方 goal 插件会删 `session:<sessionID>`
- 本地持久化：会话作用域键是 workspace 存储里的 `session:<sessionID>:<name>`（`prompt` 在 draftStore，`comments`、按原始目录写入的 `file-view`、按 base64 目录写入的插件 session store 在 workspace 存储），全局 layout 存 `sessionTabs`/`sessionView`（键是带服务器作用域的 `SessionStateKey`），窗口 tabs 存 `tabs`/`tabs.closed`/`tabs.info`/`tabs.panes`。设置页删除根会话后按启动该次删除时捕获的计划成员发本地清理广播并逐个调 `sessionPreferences.forget`；窗口内删除入口带目录走 `notifySessionTabsRemoved` 的 `deleted` 标记；服务端 `session.deleted` 事件按会话 ID 广播。只删被删会话的键，不动 workspace 级数据、其他会话与全局统计；LRU 修剪不删未发送输入与批注
- 本机占用：`GET /local/storage-usage`（UI 托管进程/开发服务器/发布版提供，非官方 API）返回 OpenCode 数据目录的实际字节数（数据库、快照、其他）；默认缓存 30 秒，`?refresh=1` 强制重新测量，清理结束后的重扫会带上它；前端只在 `server.isLocal` 时请求
- 三项数字口径：当前占用 = 数据目录实际大小；待清除会话数据（估算）= `会话数据库大小 × 待清理会话数 / 全部会话数`，表示删除后可在数据库文件内复用的数据量；清理后磁盘占用 = 当前占用（数据库文件不会因删行缩小，快照与日志不删；插件副本与缓存不计入当前占用）
- 不碰：官方 `snapshot/`、`log/`、旧版 `storage/` 目录与旧版 `session`/`message`/`part` 表、`opencode.db` 的 `VACUUM`（没有公开 API；`auto_vacuum=0`，删行只释放页给新会话复用）

## 状态机

- `apps/app/src/settings/storage/machine.ts` — 扫描（加载 / 超时 / 失败 / 重试 / 切换服务器或天数作废旧结果）与串行删除（确认后逐个删除、记录失败、结束后自动重新扫描并保留结果横幅）

## 规则

- 改动前必读 `AGENTS.md`、ADR 0001（只走公开 HTTP API 与公开插件 SDK；本机占用统计只读文件系统元数据，不打开官方数据库或状态文件内容，入口放在自有 UI 托管进程）与 `docs/storage-cleanup-research.md`。
- 只能通过 `ctx.storage` 改本插件的命名空间；不能写一个「统一清理插件」去删其他插件的键。
- 删除请求按根会话发；不要单独删子会话，也不要删包含活跃成员的树。扫描与单条删除都要有超时和 attempt 丢弃过期结果。
- 本机占用只能在 `server.isLocal` 时请求；估算必须标成估算（按待清理会话占比），不能把数据库文件说成会立即缩小，清理后磁盘占用必须与当前占用一致；远程服务器显示不可用。
- 删除上限、默认天数、超时常量在 `machine.ts`；改文案或结构时同步本条目与索引。
- `session.deleted` 无回放；离线期间漏掉的删除只在下次加载/修剪时清。服务端事件不带会话目录，窗口外删除只按已有 layout 键回退，不保证清掉没有 layout 状态的会话草稿；窗口内删除和设置页清理显式带目录。

## 官方对应

- 无官方对应页面。官方 OpenCode 只有 `DELETE /api/session/:sessionID` 与 `GET /api/session` 公开接口，没有按时间批量清理或 storage 管理接口。

## 测试

- `apps/app/src/settings/storage/machine.test.ts` — 整棵子树选树（目标带整树成员与目录）、活跃树跳过、未知时间保护、分页外的扫描重试/切服务器/改天数作废旧结果、串行删除成功/失败与结束重扫保留结果并强制刷新本机占用、比例估算且清理后磁盘占用不下降、响应校验与字节格式化
- `apps/app/src/shell/state/layout.test.ts` — 删除键按作用域/目录选择、无目录回退已有 layout 键、各会话 store 的清理目标（`file-view` 原始目录、`prompt` draft 标记、修剪不动精简语义）
- `apps/app/src/shell/state/session-cleanup.test.ts` — 广播监听隔离与退订
- `apps/app/src/shell/titlebar/session-events.test.ts` — 删除标记的载荷解码
- `plugins/token-meter/store.test.ts` — 删除会话只删该会话累计与挂起计量，保留终身桶和其他会话
- `plugins/staged-goals/src/driver.test.ts` — 删除会话清掉队列与交接计划草稿并通知界面，重复调用不重复通知
- `plugins/glm-quota-wakeup/wakeup.test.ts` — 删除会话删掉唤醒任务（含暂停的）与存储记录
- `plugins/decision-review/src/driver.test.ts`、`plugins/decision-review/index.test.ts` — 删除会话删 `review/<sessionID>` 与记录的分支会话、不碰其他目录、中止活动运行、拒绝删除后新开复盘、重复调用幂等、入口事件接线
- `plugins/skill-trail/store.test.ts` — 删除会话只从技能累计的最近会话列表移除该 ID，计数与旧账不变
