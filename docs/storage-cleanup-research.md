# Harness 存储占用调查与清理口径

结论先说：现在占硬盘的不是插件 `ctx.storage`，而是官方 OpenCode 的会话库（`opencode.db`）和文件快照（`snapshot/`）；会话库里的 `kv` 表只存插件 storage，合计约 17 MB，其中真正属于本仓库插件的每会话记录约 0.3 MB。设置页「存储清理」清理的是官方会话记录及其对应的插件每会话记录；它不能删除官方快照、日志，也不能压缩 SQLite 文件。

以下为 2026-12-24 本机实测。数字是那一刻的快照，用来说明量级和关系，不是固定值。

## 实测占用（Windows，`C:` 总 500 GB，已用 312.3 GB，剩余 187.7 GB / 37.5%）

`%USERPROFILE%\.local\share\opencode` 共约 5.17 GB：

| 路径 | 大小 | 说明 |
| --- | ---: | --- |
| `opencode.db` + `-wal` | 2.90 GB | 官方 OpenCode 的 SQLite 主库（WAL 日志另约 18 MB） |
| `snapshot/` | 1.88 GB | 每个项目一个 git 对象库，工作区快照，最大单项目约 768 MB |
| `shell/` | 167 MB | shell 输出文件；官方每小时按 7 天保留期清理，当前都是近 7 天产生 |
| `bin/` | 105 MB | 下载的工具/LSP 依赖，其中 `vscode-eslint` 约 86 MB |
| `log/` | 42 MB | 日志文件，其中当天 `opencode.log` 约 37 MB |
| `worktree/` | 41 MB | 官方 worktree 管理目录（设置 › Worktrees 有自己的删除入口） |
| `tool-output/` | 32 MB | 超过 50 KiB / 2000 行的工具输出落盘文件，官方按 7 天保留期清理 |
| `storage/` | 1.7 MB | 旧版 v1 文件式存储，迁移后遗留的冷数据 |
| 其他 | < 1 MB | `plans/`、`auth.json`、`repos/` 等 |

其他 OpenCode 目录：

- `%USERPROFILE%\.config\opencode\plugins` 约 1.38 GB：9 个自带插件的全局副本，每个副本都装了完整的 `@opencode/plugin` 依赖（`effect`、`typescript` 等），每份约 136–197 MB。这是固定安装成本，不随会话增长。
- `%USERPROFILE%\.config\opencode\node_modules` 约 131 MB。
- `%USERPROFILE%\.cache\opencode` 约 332 MB：运行中的服务副本 exe 约 259 MB、下载的 `bin`、`node_modules` 等。
- `%USERPROFILE%\.local\state\opencode` 约 0.02 MB。

合计约 6.85 GB。当前硬盘并未满；如果之后被填满，优先看 `opencode.db` 和 `snapshot/` 的增长。

## 会话数据和 storage 是什么关系

### 1. 官方会话记录在 SQLite，不在 `storage/` 目录

官方 OpenCode 2.6.3 的主库是 `opencode.db`（WAL 模式）。表结构里同时有旧版表（`session` / `message` / `part`）和现行 v2 表（`session_v2` / `session_message` / `session_part`）：

- `session_v2` 有 2,758 行（1,052 个根会话 + 1,706 个子会话），其中 `session_message` 201,698 行、`session_part` 200,506 行。
- 按表内数据长度统计（不含索引页）：`session_message.data` 约 869 MB、`session_part.data` 约 1,290 MB；旧版 `message.data` 22.7 MB、`part.data` 66.9 MB。索引与 B-tree 页再占约 0.6 GB，合计接近 2.9 GB。
- 按时间看，2026-10 之后增长最快：10 月会话数据约 222 MB、11 月约 730 MB、12 月约 1,148 MB（按根会话子树汇总）。
- `opencode.db` 的 `PRAGMA auto_vacuum = 0`，官方没有 `VACUUM` 入口；删除行只会把页放进空闲表（freelist）供以后复用，**数据库文件不会立刻变小**。

### 2. 插件 `ctx.storage` 在主库的 `kv` 表，按插件命名空间隔离

- 插件 SDK 的 `ctx.storage` 写入 `opencode.db` 的 `kv` 表，键前缀是 `plugin:<插件 id 的 UTF-16 十六进制>:<键>`，每个插件只能读写自己的命名空间（`scan` / `remove` 都只覆盖该前缀）。
- `kv` 表总共 1,168 行、约 17 MB；最大头是官方 MCP 工具缓存 `mcp/tools/*` 约 15.6 MB、`models-dev:v9:catalog` 约 0.86 MB。本仓库自带插件的 storage 合计只有约 0.3 MB：
  - `token-meter`：`meter:<sessionID>`（每会话约 160 字节）与 `meter:scope:<目录>`（终身桶）。
  - `staged-goals`：`queue/<sessionID>`、`transfer/<sessionID>`。
  - `shadow-clone`：`shadow-clone/<rootSessionID>/...`。
  - `glm-quota-wakeup`：`wake/<sessionID>`。
  - `decision-review`：`review/<源会话ID>`（每会话一条决策复盘快照，含报告与决策记录，体积随内容增长）。
  - `skill-trail`：按技能聚合的计数与最近 300 个会话 ID（会话删除时从该列表移除被删 ID，计数不变）；旧版逐会话 `trail:*` 在插件启动清理时删除。
  - `proactive-compaction`：只有一份全局 `config`。
  - 官方 goal 插件：`session:<sessionID>`。
- 历史上被删除会话留下的旧插件键仍有少量留存（如 `handoff-compaction`、旧 `team-mode` 等第三方/旧插件命名空间），它们不在本仓库任何插件的命名空间内，插件 SDK 无法跨命名空间清理。

### 3. 会话删除在官方服务里做什么、不做什么

`DELETE /api/session/:sessionID` 走官方 `Session.remove`：

- 中断并等待该会话空闲、取消它的后台任务；发布 `session.deleted`；递归删除它的所有子会话。
- 数据库通过外键级联删除 `session_message`、`session_part`、`session_inbox`、`session_asset`、`instruction_*` 等；释放会话引用的媒体 blob。
- **不删除**：文件快照（`snapshot/` 是每个项目独立、无 ref 的 git 对象库，只打包不回收）、`shell/` 与 `tool-output/` 文件（它们另有 7 天保留期清理，不按会话删）、旧版 v1 表（`session`/`message`/`part` 及旧 `storage/` 目录）、以及插件 storage（需要插件自己监听 `session.deleted` 清理）。
- 也不执行 SQLite 压缩，所以文件大小不会立即下降；删除后新会话可以复用这些页。

### 4. 实际影响

- 用了一段时间后硬盘吃紧，主要是 **会话库 + 快照**：两者都随使用单调增长，且都没有自动清理入口。插件 storage 本身目前不是问题（几十 KB 级），但每会话一个键的设计确实会随会话数线性增加，所以删除会话时一并清掉是对的。
- 设置页「存储清理」通过公开 HTTP API `session.list` 列出所有会话（含子会话，分页取全），用 `session.active` 排除正在运行的会话；只选「整棵子树最后更新时间都早于截止时间」的根会话，避免拆散父子关系或动到活跃树。删除时逐个调用 `session.remove`，再重新扫描刷新预览。
- 每会话插件数据由各插件监听 `session.deleted` 清理：`token-meter` 删 `meter:<sessionID>` 但保留 `meter:scope:*` 终身桶；`staged-goals` 删 `queue/<sessionID>` 与 `transfer/<sessionID>`；`glm-quota-wakeup` 删 `wake/<sessionID>` 并取消该会话的唤醒任务；`decision-review` 删 `review/<sessionID>`、中止活动复盘并尽力删除其归档分支会话；`skill-trail` 从技能累计的最近会话列表移除该 ID；`shadow-clone` 与官方 goal 插件原本就会清理。
- 自有 Web UI 的本地持久化也在会话删除时清理：服务端 `session.deleted` 只按会话 ID 经页面内广播触发 Layout 与 Tabs 清理（事件信封的 `location.directory` 是请求目录而不是会话目录）；窗口内删除入口在 `notifySessionTabsRemoved` 里带 `deleted: true` 与已知目录，titlebar 转发到同一广播；设置页删除成功后按启动该次删除时捕获的清理计划整树成员广播一次（含子会话）并逐个调 `sessionPreferences.forget`。清的是会话作用域键 `session:<sessionID>:<name>`（`prompt` 在 draftStore 并带 `Persist.prompt` 目标标记，`comments`、按原始目录写入的 `file-view`、按 base64 目录写入的插件 session store 在 workspace 存储）、全局 layout 的 `sessionTabs`/`sessionView`、窗口 tabs 的标签/最近关闭/信息/面板状态，以及会话偏好；workspace 级数据、其他会话与全局统计不动。LRU 修剪仍保留未发送输入与批注。
- 不能通过公开 API/插件 SDK 清的部分：快照、日志、旧版 `storage/`、旧版表、`opencode.db` 文件压缩。需要释放这几块时只能由官方 OpenCode 以后提供维护入口，或停机后人工处理官方数据目录（不属于本工具自动清理范围）。`shell/` 和 `tool-output/` 由官方按 7 天保留期自动处理；worktree 在 设置 › Worktrees 清理。

## 设置页展示的数字与口径

设置页顶部显示三项数字，全部是**本机**口径（连接的服务器不是本机时显示不可用）：

- **当前占用**：UI 托管进程用公开 CLI `opencode debug paths` 找到 OpenCode 数据目录，只读取文件系统元数据统计 `data` 目录大小（不打开数据库或状态文件内容）。子项拆为数据库（`opencode.db*`）、快照（`snapshot/`）和其他。插件副本与缓存不在这个数字里，避免把固定安装成本和可清理的会话数据混在一起。
- **待清除会话数据（估算）**：官方公开 API 不提供每个会话的字节数，所以这是一个估算：`当前数据目录的会话数据库大小 × (待清理会话数 / 全部会话数)`。待清理会话按整棵根会话子树计入，运行中的会话树不计入。它表示删除后可在数据库文件内部复用的数据量，不是立即从磁盘释放的空间。
- **清理后磁盘占用**：等于当前占用。SQLite 删除行后只把页放进 freelist 供新会话复用，`auto_vacuum=0` 的数据库文件不会缩小；快照与日志也不会被这次清理删掉。

统计数据由 UI 托管进程的 `/local/storage-usage` 提供（开发服务器由 Vite 中间件提供同一路径，发布版由 Node 服务提供），模块在 `apps/app/storage-usage.ts`；结果缓存 30 秒，清理结束后的重扫带 `?refresh=1` 绕过缓存重新测量。估算函数与展示在 `apps/app/src/settings/storage/machine.ts` 与 `storage.tsx`，单测覆盖比例估算、清理后磁盘占用不下降、清理后强制刷新、响应校验和字节格式化。页面布局采用方案 C（原生设置列表式）：顶部一条三项统计摘要，下面用设置列表行放下拉选天数和「待删除会话」预览/按钮，清理范围以项目符号列出；原型对比见 `docs/prototypes/storage-cleanup/index.html`。
