# 存储清理（Storage cleanup）

设置里按天数删除旧会话，并让自带服务端插件在 `session.deleted` 时清掉这些会话的每会话 storage 记录；运行中的会话及其子树始终保留。官方 OpenCode 的快照、日志与 SQLite 文件压缩不在此功能范围内，原理和实测见 `docs/storage-cleanup-research.md`。

## 入口

- 设置页：`/settings?tab=storage`（`apps/app/src/settings/shell.tsx`、`apps/app/src/settings/pages.ts`、`apps/app/src/settings/route.ts`）
- 设置搜索：`apps/app/src/settings/search-catalog.ts`
- 清理按钮与确认弹窗：`apps/app/src/settings/storage/storage.tsx`
- 服务端插件清理入口：`plugins/token-meter/index.ts`、`plugins/staged-goals/index.ts`、`plugins/glm-quota-wakeup/index.ts`（`shadow-clone` 与官方 goal 插件原本已处理）

## 代码地图

- `apps/app/src/settings/storage/storage.tsx` — 设置页组件与驱动：按方案 C（原生设置列表式）组织页面——顶部三项统计摘要条，清理设置里用下拉选保留天数、在「待删除会话」行展示预览与清理按钮，清理范围用项目符号说明；确认弹窗与串行删除驱动
- `apps/app/src/settings/storage/machine.ts` — 纯状态机与选树规则：`planCleanup` 按根会话整棵子树判断截止时间与活跃状态，`transitionStorageCleanup` 管扫描 / 不可用 / 就绪 / 删除进度与本机占用；`estimateStorage`、`readStorageUsage`、`formatBytes` 负责估算、响应校验与格式化
- `apps/app/src/settings/storage/storage.css` — 设置页样式（三项统计摘要条与清理范围列表）
- `apps/app/src/settings/storage/machine.test.ts` — 选树规则、状态机、估算与格式化测试
- `apps/app/storage-usage.ts` — 本机数据目录占用统计（只读文件系统元数据；公开 CLI `opencode debug paths` 找 `data` 目录；结果缓存 30 秒；不读官方数据库或状态文件内容）
- `scripts/host.ts`、`apps/app/vite.config.ts`、`scripts/release/server.ts` — 为 UI 托管进程、开发服务器与发布版提供 `/local/storage-usage`（按路径后缀匹配，兼容部署 base）
- `plugins/token-meter/store.ts`、`plugins/token-meter/index.ts` — `session.deleted` 时 `forgetSession` 删 `meter:<sessionID>` 与挂起计量，保留终身桶
- `plugins/staged-goals/src/driver.ts`、`plugins/staged-goals/index.ts` — `session.deleted` 时 `forgetSession` 删 `queue/<sessionID>` 与 `transfer/<sessionID>` 并通知界面
- `plugins/glm-quota-wakeup/wakeup.ts`、`plugins/glm-quota-wakeup/index.ts` — `session.deleted` 时 `forget` 删唤醒任务与 `wake/<sessionID>`

## 数据

- 公开 HTTP API：`GET /api/session`（`listAllSessions` 分页取全量，含子会话）、`GET /api/session/active`、`DELETE /api/session/:sessionID`
- 删除判定采用 `time.updated` 的最大值：根会话及其所有后代都早于 `now - days` 才进入计划；任一成员在 `session.active` 中则整棵树跳过并计入 `skippedActiveRoots`
- 插件 storage：清理动作本身不直接写 storage，只用公开事件 `session.deleted` 通知各插件删自己的键；`skill-trail` 没有每会话键，`proactive-compaction` 只有全局配置，官方 goal 插件会删 `session:<sessionID>`
- 本机占用：`GET /local/storage-usage`（UI 托管进程/开发服务器/发布版提供，非官方 API）返回 OpenCode 数据目录的实际字节数（数据库、快照、其他）；前端只在 `server.isLocal` 时请求
- 三项数字口径：当前占用 = 数据目录实际大小；预计可清除 = `会话数据库大小 × 待清理会话数 / 全部会话数` 的估算；预计剩余 = 当前 − 预计可清除（逻辑占用；插件副本与缓存不计入当前占用）
- 不碰：官方 `snapshot/`、`log/`、旧版 `storage/` 目录与旧版 `session`/`message`/`part` 表、`opencode.db` 的 `VACUUM`（没有公开 API；`auto_vacuum=0`，删行只释放页给新会话复用）

## 状态机

- `apps/app/src/settings/storage/machine.ts` — 扫描（加载 / 超时 / 失败 / 重试 / 切换服务器或天数作废旧结果）与串行删除（确认后逐个删除、记录失败、结束后自动重新扫描并保留结果横幅）

## 规则

- 改动前必读 `AGENTS.md`、ADR 0001（只走公开 HTTP API 与公开插件 SDK；本机占用统计只读文件系统元数据，不打开官方数据库或状态文件内容，入口放在自有 UI 托管进程）与 `docs/storage-cleanup-research.md`。
- 只能通过 `ctx.storage` 改本插件的命名空间；不能写一个「统一清理插件」去删其他插件的键。
- 删除请求按根会话发；不要单独删子会话，也不要删包含活跃成员的树。扫描与单条删除都要有超时和 attempt 丢弃过期结果。
- 本机占用只能在 `server.isLocal` 时请求；估算必须标成估算（按待清理会话占比），不能把数据库文件说成会立即缩小；远程服务器显示不可用。
- 删除上限、默认天数、超时常量在 `machine.ts`；改文案或结构时同步本条目与索引。

## 官方对应

- 无官方对应页面。官方 OpenCode 只有 `DELETE /api/session/:sessionID` 与 `GET /api/session` 公开接口，没有按时间批量清理或 storage 管理接口。

## 测试

- `apps/app/src/settings/storage/machine.test.ts` — 整棵子树选树、活跃树跳过、未知时间保护、分页外的扫描重试/切服务器/改天数作废旧结果、串行删除成功/失败与结束重扫保留结果、比例估算、响应校验与字节格式化
- `plugins/token-meter/store.test.ts` — 删除会话只删该会话累计与挂起计量，保留终身桶和其他会话
- `plugins/staged-goals/src/driver.test.ts` — 删除会话清掉队列与交接计划草稿并通知界面，重复调用不重复通知
- `plugins/glm-quota-wakeup/wakeup.test.ts` — 删除会话删掉唤醒任务（含暂停的）与存储记录
