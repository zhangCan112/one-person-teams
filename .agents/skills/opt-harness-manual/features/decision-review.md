# 决策复盘（Decision review）

「轨迹」页签内的第二个视图（「过程｜决策复盘」）。用户点击后，自定义插件 `plugins/decision-review` 在一条旁路分支会话里先跑复制进功能的 show-me-your-work 提示词写决策记录，再把复制进功能的 reflect 提示词发回同一条分支会话生成复盘报告；两步都成功才保存结果。结果页可基于最终报告打开一个全新的主会话讨论改进。两步分析内容与讨论回复跟随窗口当前界面语言：`start` 的 `locale` 决定决策记录与复盘报告的语言，`discuss` 的 `locale` 决定新会话标题与讨论回复语言。

## 入口

- 「轨迹」页签 › 顶部二级视图「过程｜决策复盘」：`apps/gui-plugins/src/trajectory/review.tsx`（`ViewSwitch`、`DecisionReviewView`）、`apps/gui-plugins/src/trajectory/tab.tsx` 持有 `subview`（默认 `process`）。
- 页签与动作：`ViewSwitch`；空状态/运行中/失败/结果各状态卡片；结果页的「重新分析」（带当前界面 locale）、「取消」、「在新会话讨论改进」（带当前界面 locale）、阶段筛选、留意项⇄记录行跳转、证据复制。
- 模型工具：`read_decision_review`（命名空间 `review`），讨论会话用它读原会话的最终合并报告。
- 装配位置：轨迹插件 `renderer.tsx` 注入 `review.css`；服务端插件入口 `plugins/decision-review/index.ts`；bundled 同步 `scripts/bundled-plugins.ts`。

## 代码地图

- `apps/gui-plugins/src/trajectory/review.tsx` — 决策复盘视图：加载/订阅 `DecisionReviewRpc`、状态卡片、流程条、复盘报告（摘要/建议采纳/待办/暂不采纳）、第 1 步决策记录（需要留意 + 筛选后的记录行）、动作调用（`start`/`discuss` 带当前界面 locale）与错误处理
- `apps/gui-plugins/src/trajectory/review.css` — `.rv-` 作用域样式，窄屏容器查询
- `apps/gui-plugins/src/trajectory/review-model.ts`、`review-codec.ts` — 视图选择器（状态、分轮、筛选、计数、时间/时长格式）与 RPC/事件载荷解码
- `apps/gui-plugins/src/trajectory/tab.tsx`、`renderer.tsx`、`i18n/*.ts` — 二级视图切换、空会话仍显示切换、轨迹视图样式/文案
- `plugins/decision-review/index.ts` — 服务端插件入口：注册 RPC、`read_decision_review` 工具、启动清理、订阅 `session.deleted`；插件卸载/热重载时 `driver.dispose()` 中止活动运行并中断分支会话
- `plugins/decision-review/src/driver.ts` — 两步驱动与串行落盘：fork 分支、校验后归档分支（失败只记录日志）、同会话发 show-me-your-work 提示词、等待回合结束、解析决策记录、发 reflect 提示词、解析最终报告、取消/失败/旧结果保留、失败时写入 code/step/branchSessionID、讨论会话创建（metadata + locale 标题与讨论提示词）、`forgetSession` 清理被删源会话的快照、中止其活动运行并删除记录的分支会话；`start` 与 `discuss` 都通过 `localeOf` 读取一次 locale 并传入提示词
- `plugins/decision-review/src/prompts.ts` — 三段自包含提示词：show-me-your-work 复制版、reflect 复制版、讨论会话开场（只带任务与最终报告/原始会话引用）；`showMeYourWorkPrompt(locale?)`、`reflectPrompt(locale?)`、`discussionPrompt(sourceSessionID, locale?)` 在 locale 可用时追加界面语言规则
- `plugins/decision-review/src/parse.ts`、`store.ts`、`fork.ts`、`tool.ts`、`types.ts`、`rpc.ts` — 严格解析与长度上限、storage 读写与过期回收、公开 HTTP `session.fork` 适配器、`read_decision_review` 工具、共享形状与 RPC 契约
- `plugins/decision-review/README.md`、`docs/adr/0013-decision-review-two-step-branch.md` — 说明与决定

## 数据

- RPC `decision-review`（`@opt-harness/plugin-decision-review/rpc`）：`get({ sessionID })`、`start({ sessionID, locale? })`、`cancel({ sessionID })`、`discuss({ sessionID, locale? })` 和 `changed({ sessionID, snapshot })` 事件；调用带 `{ location: { directory }, signal }`。`start.locale` 选择生成的决策记录与复盘报告语言；`discuss.locale` 选择新会话标题与讨论回复语言。RPC 与事件按会话目录落在对应 location 实例。
- 快照：`{ sessionID, directory?, updatedAt, result?, run?: { attempt, step: 0|1, startedAt, branchSessionID }, error?: { code, step?: 0|1, branchSessionID?, message, detail? } }`；`code` 为 `fork` / `step-failed` / `timeout` / `no-text` / `parse` / `stale` / `unknown`。`result` 包含 `analyzedAt`（毫秒）、`durationSeconds`、`branchSessionID`、`reviewedBy`、`audit{checkedRows,summary}`、`attention[{rowId,note}]`、`rows[{id,ts,phase,decision,why,evidence,result,outcome}]`、`report{summary,accepted,backlog,rejected}`。
- 服务端存储：插件 storage 键 `review/<原会话 id>`（所有实例共用），存 `{ snapshot }`；每个会话串行读改写，所有提交按 attempt 校验迟到结果；store 读取会拒绝快照 `result.sessionID` 不匹配、`checkedRows` 超行数或 `attention.rowId` 不存在的损坏条目。源会话删除时 `session.deleted` 触发 `forgetSession`：按快照 `directory` 只让归属目录的实例删该键，中止该会话在实例内的活动运行、尽力中断并删除快照记录的分支会话（结果、运行与失败里的分支 id），并记住已删除会话 ID 拒绝之后的 `start`；重复调用幂等。
- 分支会话：公开 HTTP API `POST /api/session/{sessionID}/fork`（body `{}`，整个会话 fork，校验返回平级 fork）；校验通过后、落盘 run 快照前用插件 SDK `ctx.session.update({ sessionID, archived: true })`（带运行 signal）归档新分支，使其不出现在用户的会话列表；归档尽力而为，失败只记日志不阻断分析，源会话和非法 fork 结果不归档。已归档分支仍可完成两步分析并被界面链接打开；同一分支会话依次收到 show-me-your-work 与 reflect 两条用户消息；等待回合结束靠轮询 `session.get`（`time.idle` 超过基线且 outcome 结束），读回复用 `session.context`，取消用 `session.interrupt`。
- 讨论会话：`session.create`（顶层，无 parentID，metadata `{ source: "decision-review", kind: "discuss", sourceSessionID }`，标题按 `locale` 本地化为 `决策复盘讨论` / `決策復盤討論` / `Decision review discussion`）后 `session.prompt` 只发任务（讨论哪些改进建议值得做、先做哪一项）与最终报告、原始会话引用，并按 `locale` 要求模型用当前界面语言回复，提示模型用 `read_decision_review` 工具读取；工具返回 `{ sourceSessionID, analyzedAt, decisionRecord, reviewReport }`，不含分支会话 id。
- 插件不读取安装好的 skill 目录；两段分析提示词复制在 `plugins/decision-review/src/prompts.ts`。第 1 步当前由同一模型核对记录并标出需要留意的地方，不调用工具、也不强制跨厂商模型复查。三段提示词按可选 `locale` 生成：只接受短 BCP 47 形态标签，经 `Intl.getCanonicalLocales` 规范化与 `Intl.DisplayNames(["en"], { type: "language" })` 得到英文语言名后追加语言规则，要求可读文字用该界面语言，JSON 键名、枚举值（`verified` / `open` / `info`）、id、时间戳、文件路径、代码标识、阶段字面量 `start` 与 `reviewedBy` 保持不变，英文示例文字只是占位；缺失或非法 locale 不追加规则，保持基础提示词原文。

## 状态机

- 服务端生命周期：`idle`（无 run）/ `running`（`run.step` 0=决策记录、1=复盘报告，`attempt` + AbortController 守卫）/ `failed`（`error` 带 code/step/branchSessionID，保留旧 `result`）；`start` 校验 fork 后先归档新分支再落盘进入 `running`，归档失败只记日志继续；`cancel` 中止并从 running 回 idle 保留旧结果；源会话删除时 `forgetSession` 中止活动运行、移除快照并尽力删除分支会话，已删除会话上的后续 `start` 直接返回失败（迟到提交不会写回）；服务重载时本目录下遗留的 `run` 被回收为 `failed`（`code: "stale"`）；卸载时 `dispose()` 中止活动运行并尽力中断分支会话。失败任务的 `error.branchSessionID` 让冷加载的失败卡片也能打开分支会话。
- 窗口侧 `reviewView(snapshot)`：`loading` / `empty` / `running` / `failed` / `ready` / `updating` / `update-failed`；`review.tsx` 订阅 `changed`，动作与讨论请求互斥，失败文案按 `error.code` 走 i18n（`review.fail.*`）并把技术细节放 `detail`，动作失败回读快照，运行中才走本地 elapsed 定时器，卸载时清理订阅、动作 AbortController 与定时器。`run.step` 解码严格限定 0/1，不合法快照整份拒绝。

## 规则

- 改界面前读 `apps/gui-plugins/AGENTS.md` 与 `apps/app/AGENTS.md` 的 SolidJS、Localization、Performance 节；窗口代码无模块级状态、无 `createEffect`；文案全走 i18n 三语键集；失败主文案用 `review.fail.*`，不要把服务端英文错误直接当主文案。
- 改服务端插件前读 `docs/adr/0003-custom-plugins-under-plugins.md` 与 `docs/adr/0013-decision-review-two-step-branch.md`；只用官方公开插件 SDK 与公开 HTTP API，不读官方内部文件；状态只放 storage，按原会话目录找 RPC 实例，启动清理只动本目录的遗留运行。
- 改 `plugins/decision-review` 后跑 `bun run plugins:sync decision-review`，托管服务会自动重载全局副本；`bun dev` 与 `bun run host` 只在启动时同步，只改仓库源码不跑同步时运行中的服务仍用旧提示词和旧逻辑。
- 「决策复盘」是轨迹页内视图，不能新增顶层 `BuiltinPanel`；二级切换在 `rows().length === 0` 的空状态之上一律显示。
- 新主会话只带最终报告与原始会话的引用；不能内联报告内容、不能把旁路分支会话交给讨论会话；讨论会话只提案，不直接编辑技能或文件。

## 官方对应

- 无官方对应。界面是 One Person Teams 自研的轨迹页内视图；服务端是自定义插件 `plugins/decision-review`（只用官方公开接口与插件 SDK）。公开 HTTP API 部分引用官方 `session.fork` / `session.prompt` / `session.context` / `session.interrupt`。

## 测试

- `apps/gui-plugins/src/trajectory/review-model.test.ts` — 视图派生、分轮、筛选计数、证据拆分、时间/时长格式
- `apps/gui-plugins/src/trajectory/review-codec.test.ts` — 快照/应答/changed 解码与畸形载荷拒绝
- `plugins/decision-review/src/*.test.ts`、`index.test.ts` — 两段提示词与 locale 语言规则、解析、storage 校验与过期回收、fork HTTP 适配器、两步驱动（成功/失败保留旧结果/取消/讨论只带引用/分析 locale 传递/分支归档先于提示词、非法 fork 不归档、归档失败只记日志继续）、会话删除清理与活动运行中止、插件入口的归档与 `session.deleted` 接线、工具输出与 RPC 入口
