# 技能轨迹（skill-trail 插件）

harness 自带的服务端自定义插件：把每个技能（skill）的激活记成带触发情境的明细账，供 `/skill-trail` 报告和洞察页的技能排行取数。上游是外部仓库 `E:\opencode-plugins-v2`（包名 `opencode-skill-trail`），本仓库 `plugins/skill-trail/` 是权威副本，启动时随 `scripts/bundled-plugins.ts` 自动同步到全局插件目录（见 [modes](modes.md) 的同步机制）。技能激活不落成 `type=skill` 消息（实测为空），官方统计接口只有 skill 工具的总数——所以按技能名的细分只能插件自记录。

## 入口

- 命令 `/skill-trail`：聚合双层数据 → HTML+JSON 落 tmpdir → 开浏览器 → synthetic 回报。
- RPC `skill-trail` 的 `summary` 方法（契约 `plugins/skill-trail/rpc.ts`，两端共用）：洞察页「技能加载」卡的排行取数路，见 [insights](insights.md)。
- TUI 侧栏时间线：`tui.tsx`（`opencode-skill-trail/tui`），harness 未装载，仅上游仓库使用。

## 代码地图

- `plugins/skill-trail/index.ts` — 接线层：`tool.execute.before/after`（`tool === "skill"`，主信号，带 agent 归属与成败）、`session.skill.activated` 订阅（只兜 deprecated API 路）、`session.execution.*` 回合终态触发 transcript 扫描对账（补 @mention 盲区）、报告与 RPC 两个出口。
- `plugins/skill-trail/rpc.ts` — RPC 契约（JSON Schema）：server 端 `ctx.rpc.register` 注册，GUI 端 `client.rpc(SkillTrail)` 调用；改字段两端一起改。
- `plugins/skill-trail/trail.ts` — 纯函数：采集 apply*、transcript 对账、双层聚合 `summarizeTrails`、报告 HTML 渲染。
- `plugins/skill-trail/store.ts` — TrailStore 状态机：LRU 逐出、按会话串行落盘、增量落账闸（明细 durable 才计数）、累计层读-改-写、扫频限流。

## 数据

- 双层存储在 `ctx.storage`（server 插件 durable storage）：明细层 `trail:<sessionID>`（滚动窗口，最近 64 会话 × 64 条）+ 累计层 `stats:totals`（终身计数，永不清算）。RPC `summary` 返回两层聚合，`skills[].lifetimeTotal` 是排行依据，`sessionIDs` 供洞察页点选筛会话。
- 只有插件装载**之后**的技能调用才有记录；更早的历史只有官方统计接口的总数。洞察页因此把统计起点（`lifetimeCoverage.from`）标注在卡片上，并与统计总数并列显示。
- 聚合读时做 `healTotals` 单向对账（终身 ≥ 窗口）；探针 `SKILL_TRAIL_PROBE=1` 写 tmpdir JSONL。
- 多 location 实例并存（见 [plugins](plugins.md)）：`summary` 与报告每次扫 storage 取明细窗（`scanTrail`），累计层取 storage 最新态再叠本实例未落账的增量；`stats:totals` 仍是各实例读-改-写的同一个键，同一瞬间并发落账有毫秒级的互覆窗口（已在 `plugins/skill-trail/store.ts` 注明并接受）。

## 状态机

- 采集全链 try/catch 降级，失败绝不反噬会话；持久化状态机在 `store.ts`（`TrailStoreIO` 注入 storage 与 session 接口，`store.test.ts` 用内存 fake 直测）。
- RPC 注册失败只少聚合出口，插件照常装载；洞察页侧 RPC 失败/畸形回落到统计口径的技能卡。

## 规则

- 全局插件目录的 `skill-trail/` 目录归捆绑同步管：改动以仓库副本为准，同步后不用重启托管服务（落盘即热装载，新实例接着记账；机制见 [plugins](plugins.md)）。上游仓库的 robocopy 同步会与本同步竞争同一目录，以仓库为准。
- 副本里的依赖被 `scripts/bundled-plugins.ts` 的 `pinned()` 钉死版本：`package.json` 写 `workspace:*` / `catalog:`，同步脚本换成仓库 catalog 的固定版本再 `bun install`。
- 上一轮实测：插件装载不影响官方托管服务的既有行为；官方统计接口照常工作，本插件只做旁路记录。

## 官方对应

- 无官方实现。官方公开面只到：`GET /api/experimental/session/stats` 的 skill 工具总数、插件 RPC 机制（官方文档 build/plugins/rpc）。

## 测试

- `plugins/skill-trail/trail.test.ts`、`store.test.ts` — 纯函数与 TrailStore 状态机（70 例，`bun test` 直跑）。
- `apps/app/src/insights/data.test.ts` — RPC 载荷收窄（畸形丢弃、缺字段补默认值）。
- RPC 通路与排行交互无单测，在真实页面人工验收（同步后刷新洞察页）。
