---
status: accepted
date: 2026-12-08
---

# 自定义插件放在 `plugins/`，只依赖官方公开的插件 SDK

我们自己写的插件，源码放在仓库根目录的 `plugins/<插件名>/`，每个目录是一个工作区包；用的时候用目录里的 `scripts/sync-global.ts` 拷到全局插件目录 `~/.config/opencode/plugins/<插件名>`，由官方 OpenCode 自动发现，对所有项目的会话生效。插件只依赖 npm 上与托管服务同版本的 `@opencode/plugin`，只用它公开的接口（钩子、事件流、会话、Automations、插件存储），不引入任何官方内部模块。第一个是 `glm-quota-wakeup`。

## 背景

会话因智谱 Coding Plan 额度耗尽而中断后，最长要等 5 小时才能恢复，希望到点自动把会话唤醒。需要的几样东西都在托管服务那一侧：知道会话最终为什么失败、建持久化的定时任务、往会话发消息。自有 Web UI 的内置 GUI 插件运行在窗口里，做不了这些。

## Considered Options

- **写成内置 GUI 插件（`apps/gui-plugins`）。** 被否决：窗口里的插件拿不到会话失败的事件，也调不了 Automations；而且它需要随界面构建发布，这类插件和界面无关。
- **放进 `.opencode/plugins/` 让官方自动发现。** 被否决：`.opencode/` 在本仓库的 `.gitignore` 里，是每个人本机的工具状态，不是仓库的一部分。
- **在全局配置里用绝对路径引用仓库里的源码。** 被否决：那样全局插件依赖仓库留在某个盘符路径上，仓库挪走或删除插件就加载失败。拷贝之后全局目录自成一体的，和其他几个全局插件一样。
- **做成自有后端。** 被否决：ADR 0001 已经定了只用官方公开接口；插件 SDK 和 Automations 已经够用，不需要再起一个进程。

## Consequences

- 插件是普通的工作区包，有自己的 `bun test` 和 `tsc --noEmit`，都挂在根 `package.json` 的 `test` 和 `typecheck` 上。它不进界面构建产物。
- 插件对本机所有项目的会话生效。要关掉就在全局配置的 `plugins` 里加 `-glm-quota-wakeup`。
- 全局那份是副本，以仓库为准：改了代码要重新拷一次，脚本一条命令完成，不要直接改副本。拷贝时 `catalog:` 版本换成仓库目录里的固定版本，并在目标目录单独装依赖。
- 升级官方 OpenCode 时，`plugins/` 下的插件和 `apps/` 一样要对着新版本的 SDK 再跑一遍类型检查；Automations 的接口在 SDK 里标为 experimental，是最可能变的地方。
- 任务对用户可见、可暂停、可删除，靠的是已有的自动化任务页面，插件自己不做界面。

## 修订（2026-12-09）：`session-tracker` 是 harness 自带的服务端插件

`session-tracker` 只为「轨迹」页签服务，而轨迹页签是 harness 默认就有的能力，所以它也应当默认就有：任何项目的会话打开轨迹页都有请求圆点，不用哪个项目单独配置。做法是在「全局目录是副本」这条上加一步自动化——`scripts/bundled-plugins.ts` 列出 harness 自带的服务端插件，`bun dev` 和 `bun run host` 启动时先确保它们的副本和仓库源码一致（比对指纹，没变就跳过；变了用插件自己的 `scripts/sync-global.ts` 重新拷贝并装依赖），失败只告警不挡界面。

没有选「仓库根目录 `opencode.jsonc` 引用源码」：那是项目配置，只对本仓库的会话生效，别的项目打开轨迹页就没有请求圆点，和「默认就有」不符。服务端插件只有项目配置和全局插件目录两种官方加载方式，要对所有项目生效只能走全局。

`glm-quota-wakeup` 不变，仍然手动拷到全局。

## 修订（2026-12-09，稍后）：`session-tracker` 退役

官方 OpenCode 2.4.6 的公开接口 `experimental.session.contextUsage` 能给出「轨迹」页签要的全部数据——带来源的系统提示词全文、工具定义、带变体的模型和上下文窗口——而且不限于装了插件的会话，「上下文」页签已经在用它。上一条修订为 `session-tracker` 做的自动化（`scripts/bundled-plugins.ts` 和两个启动脚本里的调用）连同插件一起删除，`plugins/` 下只剩 `glm-quota-wakeup`，正文的做法恢复为唯一做法。

这样也更贴合 ADR 0001：自定义插件跑在托管服务里、往官方数据库写自己的记录，是在公开 HTTP API 之外多出的一条数据通路。界面要的数据官方接口给得了，就不该自己再记一份。代价是三样边角数据没有了：每一步请求发出的消息条数和哈希、不起助手消息的旁路请求（比如生成标题）、请求的原始选项（比如 `maxTokens`）。

全局插件目录里已经装好的 `session-tracker` 副本和它写进官方数据库的记录不会随这次删除消失：副本删掉之前它还会继续记录，只是不再有人读。这两样在用户的机器上，由用户决定删不删。

## 修订（2026-12-09，晚）：服务端插件按 location 各建一套实例，状态只能放 storage

洞察页的会话环（`token-meter` 的按会话明细）一直时有时无：同一个 RPC，前一刻报 1 个会话、157 步，插件 storage 里却有 13 个会话、跨四个目录、264 步。查下来采集没断，是托管服务的实例模型和插件原先的假设对不上：

- 托管服务为一个工作目录（location）建一套服务端插件实例，按需启动、闲置后回收（日志里每个 location 各有一条 `loading plugin`，另有 `location services booted` / `evicted`）。每个实例各跑一遍 `setup`，`Plugin.Context.location` 是它自己的目录；会话只由所在目录的实例计量。
- 所有实例共用同一份插件 storage（键里没有 location），插件的 RPC 却可能落在任意一个实例上。
- 全局目录落盘后的热装载，是把所有 location 的实例重做一遍，新实例接着记账，不需要重启托管服务。

`token-meter` 把明细窗和累计层当成本实例的内存态，RPC 只读内存：应答的实例没经手别的目录的会话，就报不出它们；累计层按内存态整份覆盖，后写的实例会抹掉先写的实例记的步数；多实例共写的会话单也互覆。

决定：自定义插件的状态只能放 storage，并且按「每个键只有一个写者」分键——读走 `ctx.storage.scan`，写只叠自己的增量；RPC 处理器不得依赖「调用落在哪个实例上」。`skill-trail` 的读路径本来就这样；`glm-quota-wakeup` 按会话分键、每次读 storage，并在建完任务后对账并发实例建的那一条；`token-meter` 按手册条目的读写纪律改齐。

没有选「同步插件后重启托管服务」：实例本来就会随 location 的启动和回收不断重建，问题不在哪一次装载，而在把内存当事实。

## 修订（2026-12-10）：记录什么由消费方倒推；事件送到全部实例，同一条数据只记一次

上一条修订解决了「应答的实例报不出别的目录的会话」，但两个插件仍在存储里留着一整份逐步明细，读的时候扫出来现算。洞察页要的只是合计：每个会话的用途构成，每个技能加载了多少次、出现在哪些会话。逐步明细没有谁读，却带来了两头的上限——每个会话最多留 128 步、最多留最近 64 个会话。超过 128 步的会话，环只代表尾段。

决定：合计在写入时累加，存储里只留消费方要的数。`token-meter` 每个会话存 9 个数（七类 prompt、思考、回复），不再随步数增长；`skill-trail` 每个技能在每个 location 存次数、失败数、首末时间和最近 300 个会话。读的时候只取现成的数。`/skill-trail` 报告连同只为它存的逐次调用明细（触发情境摘录、agent、触发方）一并退役。

动手前实测了官方托管服务的多实例行为（官方 OpenCode 2.4.2）：

- 事件订阅送到全部 location 的实例：同一个 `session.step.ended`，7 个实例在同一毫秒收到。钩子只在会话所属的实例触发。
- 事件自带 `location`；所有实例共用同一个 JS realm（`globalThis` 上的计数器跨实例、跨热装载代际递增）。
- 热装载时每个 location 都是旧实例先销毁、新实例 0–1 毫秒后建立，同一目录的新旧实例不重叠。
- 别的 location 的实例也能读到会话记录。

所以靠事件采集的插件必须自己保证同一条数据只记一次，否则多个实例各记一遍，数据虚假膨胀。两个插件各有一份同样的协调器（`plugins/token-meter/coord.ts`、`plugins/skill-trail/coord.ts`）：

- 只处理事件自带的 `location` 与本实例一致的事件；
- 每条数据带天然身份（用户输入的消息 ID、工具调用 ID、步结束的消息 ID），按身份在进程级去重表里只放行一次；`token-meter` 的挂起计量取走即删，是同一条纪律的另一种写法；
- 同一个存储键上的读-改-写全进程串行；累计按 (数据, location) 分键，每个键只有一个写者。

用户在输入里 @ 技能时，宿主会发 `session.inbox.enqueued`，载荷带技能清单和这条输入的消息 ID。旧实现靠回合结束扫会话记录来补这条盲区，7 个实例同时扫、同时读-改-写同一个键，结果取决于时序；现在直接按这条事件记。

## 修订（2026-12-10，晚）：context 钩子的载荷是「模型消息」，不是会话记录——token-meter 的分桶按真实形状重写

洞察页的「词元去向」构成明显不对：终身账里只有系统提示词（97.9M）和工具定义（55.3M）两类非零，其余五类恰好为 0。对照 DSH 的「Token 统计」（工具调用应占六成、模型思考次之），一眼可见摊分全错。诊断插件记形状（只记 role、部件类型与长度，不记内容）后确认：`ctx.session.hook("context")` 载荷里的 `messages` 是**模型消息**（AI SDK 形状：`role` + `content` 部件数组），不是会话记录（transcript）的 `type`/`text` 形状——而 `meter.ts` 的 `measureContext` 按 `m.type === "user" | "synthetic" | "skill" | "assistant"` 分桶，每条消息都落不进任何桶，于是整份 prompt 都摊进了「系统提示词」和「工具定义」（长会话里对话才是大头）。

实测形状（官方 2.4.6，证据在 `Temp\opencode\shape-diag-evidence.jsonl`，取自本仓库会话）：

- `messages` 的 role 只有 `user | assistant | tool`（另见 role `system`，防御性记入系统侧）。
- user 消息：content 部件是 text/media；**真实输入与指令文件注入靠 `metadata` 区分**——带 `metadata.instruction` 标记的是子目录指令文件（实测 `obj{paths}`，单条可达 3 万字符），其余按用户消息记。会话记录里的 `synthetic` / `skill` 专型在模型消息里没有对应形状（见下面的盲区）。
- assistant 消息：content 部件有 reasoning（**思考回放确实在 prompt 里**，长 agent 会话约占一成六的字符）、text（回显）、tool-call（调用输入）、tool-result（部分厂商把结果嵌回 assistant）、compaction、effort。
- tool 消息：content 部件是 tool-result，带工具名——工具名为 `skill` 的结果就是技能注入的技能正文。
- `system` 分段：其中一段的 `metadata.experimental.instructions` 是**数组**，带 `core/*` 六个来源（codemode/mcp-guidance/skill-guidance/instructions/date/environment）的 `{ key, text }`；整体仍按系统提示词记，不按来源拆。

决定：

- `measureContext` 按 role + 部件类型重写：user 文本→用户消息、`metadata.instruction`→注入内容、assistant 的 reasoning→模型思考（回放）、text→会话历史、tool-call 输入与工具结果→工具调用、工具名 skill 的结果→技能注入。未知 role/部件跳过不记（宁缺毋错），份额在剩余字符上归一。
- **「模型思考」是两股账**：回放摊分（估算，随 prompt 计费）与生成真值（usage.reasoning）。存储分两键（`reasoningReplay` / `reasoningGen`）保证 `promptTotal` 始终是计费的 prompt 真值；RPC `summary` 展示时合并成一项（`purposes` 里仍是枚举里的 `reasoning`），旧数据（`reasoning` 单键=生成真值）读回兼容。界面逐项百分比的分母改为全部用途之和（原公式会把回放摊分重复计入分母）。
- RPC 契约不变（键集、方法、形状都一样）：两端只改语义与注释。

已知盲区（按当时证据，留待观察到再补）：媒体部件没有字符可量（图片会话的份额会被其余类别摊走）；会话记录的 `synthetic` 专型（唤醒、系统通知）在模型消息里没观测到对应标记，暂按用户消息记，太小不值得猜。

没有选「换数据源用官方 `experimental.session.contextUsage`」：它给的是**当前**上下文的桶（compaction/files/shell/…十五桶），要变成终身按用途累计得逐会话逐步快照做差，压缩时还会变负；而插件侧拿不到调用它的 client。至少它校准了「字符占比」这个估算的方向——官方对 system/tools 也是按字符估的。

## 修订（2026-12-10，晚）：洞察页技能排行要时间范围——skill-trail 按日分桶

洞察页的时间范围（今天/近 7 天/近 30 天）管不到技能排行：summary 报的是终身合计，存储里也没有按时间细分的数（上一条修订刚把逐次明细退役，谁都不读它）。逐次明细依旧没有谁整份要——页面要的是「范围内每个技能加载了几次」。决定：按日分桶补上这个维度——每个技能在每个 location 存最近 40 个本地日的 `{次数, 失败数}`（写入时累加、写入时清窗口外的旧桶，存储有界），RPC `summary` 加可选 `from`（范围起点，Unix 毫秒），给了就按桶求和报范围内口径。旧版终身账（`stats:totals`）没有按天数据，范围口径不计入它，终身口径（不给 `from`）照常相加；统计起点、「从未加载」的判定与出现过的会话保持终身口径。前端把范围起点放进查询键，换范围走新键重读。没有选「存最近 N 次加载的时间戳」：热门技能 30 天几百次，N 装不下就是暗数；也没有选「返回逐日明细让页面现算」：把聚合推给每个调用方，违背本 ADR 的「读的时候只取现成的数」。
