# 技能加载（skill-trail 插件）

harness 自带的服务端自定义插件：记每个技能加载了多少次、失败几次、出现在哪些会话，供洞察页「技能加载」卡的排行与点行筛会话，以及「从未触发的技能」卡。上游是外部仓库 `E:\opencode-plugins-v2`（包名 `opencode-skill-trail`），本仓库 `plugins/skill-trail/` 是权威副本，启动时随 `scripts/bundled-plugins.ts` 自动同步到全局插件目录（见 [modes](modes.md) 的同步机制）。官方统计接口只有 skill 工具的总数——按技能名的细分只能插件自记录。`/skill-trail` 报告和它需要的逐次调用明细于 2026-12-10 退役。

## 入口

- RPC `skill-trail` 的 `summary` 方法（契约 `plugins/skill-trail/rpc.ts`，两端共用）：洞察页「技能加载」卡的取数路，见 [insights](insights.md)。输入可选 `from`（时间范围起点，Unix 毫秒）：给了报范围内口径，缺省终身口径。
- TUI 侧栏时间线：`tui.tsx`（`opencode-skill-trail/tui`），harness 未装载，仅上游仓库使用；只读会话记录，不读插件 storage。
- 探针 `SKILL_TRAIL_PROBE=1` 写 tmpdir JSONL。

## 代码地图

- `plugins/skill-trail/index.ts` — 接线层：skill 工具的 `tool.execute.before/after` 钩子；`session.inbox.enqueued`、`session.inbox.delivered`、`session.skill.activated`、`session.execution.*` 事件（只处理 location 与本实例一致的）；`session.deleted` 时调 `store.forgetSessionReferences`；RPC 注册；可见技能清单。
- `plugins/skill-trail/track.ts` — `SkillTracker`：三条来源各自的加载身份、按身份只记一次、同一回合「@ 之后模型又调用」合并。头注有各事件载荷的实测说明。
- `plugins/skill-trail/store.ts` — `TrailStore`：按 (技能, location) 分键的累计、跨 location 合并的 summary、启动清理（旧账定型 + 删旧明细）、`forgetSessionReferences`（从最近会话列表移除被删会话 ID）。
- `plugins/skill-trail/coord.ts` — 进程内协调器：`serial`（同键读-改-写串行）、`once`（按身份去重）。
- `plugins/skill-trail/rpc.ts` — RPC 契约（JSON Schema）：server 端 `ctx.rpc.register` 注册，GUI 端 `client.rpc(SkillTrail)` 调用；改字段两端一起改。
- `plugins/skill-trail/trail.ts` — TUI 视图的纯函数：从会话记录取激活时间线、行格式、触发情境摘录。
- `plugins/skill-trail/GLOSSARY.md` — 插件自己的术语（技能加载、加载身份、加载合计……）。

## 数据

- 加载的来源有三条：① 用户在输入里 @（`session.inbox.enqueued`，载荷带 `skills[]` 和这条输入的消息 ID）；② 模型调用 skill 工具（钩子，带调用 ID 与 status）；③ `session.skill.activated`（已废弃的显式装载接口才会发，兜底）。
- 只记一次：事件只处理属于本 location 的；每个加载身份经进程级去重表只放行一次；同一回合里用户 @ 过、模型随即又调用的同一技能算一次。
- 存储（`ctx.storage`）：`skill:<技能 id>@<目录>` 该技能在该 location 的累计（次数、失败数、首末时间、最近 300 个会话、最近 40 个本地日的按日分桶）；`stats:totals` 旧版的终身账，只读保留、汇总时相加（没有按天数据，范围口径不计入它）。逐次明细不存。会话被删除时 `forgetSessionReferences` 从各技能累计的 `sessions` 列表移除该会话 ID，次数、失败数、首末时间与按日分桶不变；`stats:totals` 也不动。
- RPC `summary`：每个技能的 `total`、`errors`（不给 `from` 是终身口径——含旧版账；给了 `from` 是范围内口径——只数按日分桶，旧版账不计入）、`sessionIDs`（最近在前，跨 location 合并后仍最多 300 个，终身口径——会话卡自己已按范围筛过，交集即范围内出现过的）、`since`（统计起点，终身口径），以及 `unused` / `availableCount`。名称从可见技能清单现查。可见技能取决于应答实例所在的 location（全局技能一致，项目技能随目录）。

## 状态机

- 采集全链 try/catch 降级，失败绝不反噬会话；写失败静默，那一次加载不记。
- RPC 注册失败只少聚合出口，插件照常装载；洞察页侧 RPC 失败/畸形回落到统计口径的技能卡。

## 规则

- 全局插件目录的 `skill-trail/` 目录归捆绑同步管：改动以仓库副本为准，同步后不用重启托管服务（落盘即热装载；机制见 [plugins](plugins.md)）。上游仓库的 robocopy 同步会与本同步竞争同一目录，以仓库为准。
- 副本里的依赖被 `scripts/bundled-plugins.ts` 的 `pinned()` 钉死版本：`package.json` 写 `workspace:*` / `catalog:`，同步脚本换成仓库 catalog 的固定版本再 `bun install`。
- 采集到的每条数据都要有天然身份。新增来源时先确认载荷里拿得到身份（消息 ID / 调用 ID / 事件 ID），再接进 `SkillTracker`；拿不到身份的来源不接——那是虚增的入口。

## 官方对应

- 无官方实现。官方公开面只到：`GET /api/experimental/session/stats` 的 skill 工具总数、插件 RPC 机制（官方文档 build/plugins/rpc）。

## 测试

- `plugins/skill-trail/trail.test.ts`、`store.test.ts`、`track.test.ts`、`coord.test.ts` — TUI 取数与格式、累计与跨 location 合并（含范围口径与按日分桶）、启动清理、会话删除只清最近会话引用、按身份只记一次（重复投递、多实例、同回合合并、交付前后、窗口过期）、协调器契约；关键行为逐个做过变异验证。
- `apps/app/src/insights/data.test.ts` — RPC 载荷收窄（畸形丢弃、缺字段补默认值）。
- RPC 通路与排行交互无单测，在真实页面人工验收（同步后刷新洞察页）。
