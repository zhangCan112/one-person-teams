# DSH Agent Team 业务逻辑与实现研究

> 调研日期：2026-12-18。来源：DeepSeek Harness（DSH）本地仓库 `E:\deepseek-harness`（HEAD `5cbf6b8d61`）及 GitHub `master` 的官方文档与源码；本地背景见 [Agent Team 调研](agent-teams-research.md) 与 [上下文分叉编排](context-fork-orchestration.md)。
>
> 主要来源：
> - [Agent Teams 子系统文档](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/subsystems/agent-team.md)
> - [`dsh-agent-team` 包说明](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/team/agent-team/README.md)
> - [`dsh-tool-agent-team` 包说明](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/team/tool-agent-team/README.md)
> - [`dsh-subagent` 包说明](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/subagent/subagent/README.md)
> - [`dsh-tool-subagent`](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/subagent/tool-subagent/README.md)、[`dsh-tool-subagent-control`](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/subagent/tool-subagent-control/README.md)
> - [Agent Teams 复用子 Agent 的升级说明](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/upgrade-guide/v0.2.1-rc.2/agent-team-subagents/guide.md)、[按会话选择 Team 的升级说明](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/upgrade-guide/v0.2.1-rc.2/session-team-mode/guide.md)
> - 源码：[`agent-team/src/index.ts`](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/team/agent-team/src/index.ts)、[`task-board.ts`](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/team/agent-team/src/task-board.ts)、[`journal.ts`](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/team/agent-team/src/journal.ts)、[`tool-agent-team/src/index.ts`](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/team/tool-agent-team/src/index.ts)

## 0. 结论先行

1. **DSH 的 Agent Team 不是另一套 Agent runtime，而是架在已有 subagent 树上的一层「持久共享任务板 + 策略 + 四个任务工具」。** 队友就是普通子 Agent；Team 不另建成员名册、邮箱、生命周期或创建工具。
2. **它明确不切 worktree。** 官方反复写明：全体成员共享同一个工作目录与 checkout；`writeScopes` 只是建议性提示，不是锁；不提供 worktree、远程成员、合并或文件系统锁；worktree 隔离被列为「尚未决定、未承诺」的未来方向。你的记忆是对的。
3. **它最值得抄的是四件事**：正交复用子 Agent 运行时、根会话日志 + 投影的持久任务板、显式授权与 CAS 状态机、把缓存/KV cache 影响写进提示词和工具契约。
4. **它不解决「合并」**：Team 只跟踪谁在做什么、依赖关系与完成状态；共享 checkout 上的最终 diff review 和测试由集成者（Lead）负责。事实/决策日志合并、证据核验仍是空白，正好留给我们的上下文分叉设计补。
5. **DSH 的代价与边界很诚实**：单进程、共享目录、无自动释放 owner、任务变化不唤醒成员、只靠 `send_message` 驱动协作、Team 模式开关会改变系统提示词和工具列表从而打断缓存前缀。

## 1. 分层架构：Subagent Runtime 与 Team 的分工

DSH 把「成员如何存在」和「成员如何协作」拆成两层：

| 层 | 负责 | 不负责 |
| --- | --- | --- |
| **Subagent runtime**（`dsh-subagent` + `tool-subagent` + `tool-subagent-control`） | 创建与生命周期、spawn/fork 上下文继承、持久会话、冷恢复、容量槽位（默认每棵树 8，不含 root）、深度上限（默认 `maxDepth = 1`）、命名与目录投影、消息 inbox/Steer、完成通知、中断、`list_agents`/`wait_agent` | 共享任务、依赖、owner 状态 |
| **Agent Team**（`dsh-agent-team` + `tool-agent-team`） | 持久共享任务板、任务 DAG、CAS revision、owner 与 reassign 权限、建议性 writeScopes、根会话级 Team 模式、`team:policy` 与四个任务工具 | 创建成员、发消息、中断、成员生命周期、工作目录隔离、合并 |

关键推论：

- 队友是 `subagent`（fresh）或 `subagent_fork`（继承已完成 turn）创建出来的子 Agent。**升级说明明确移除了旧的 `spawn_teammate` / Team 专属消息 / 名单工具**：描述只用来标注职责，Session ID 才是身份与授权依据。
- 「一棵 subagent 树」就是「一个 Team」：`TeamId` 就是根会话的 `SessionId`；任何普通 Session fork 会开启一棵新的 subagent 树，不继承原 Team。
- Team 自己不拥有 Agent；卸载 Team 服务不会停掉队友，队友仍由 subagent runtime 负责容量、结算与清理。

## 2. 业务逻辑

### 2.1 开启与作用域

- **按根会话显式开启**：新会话默认 Team 模式关闭；根会话的模型/推理菜单里有 `Use Agent Teams`；不存在 `/team on|off` 命令。也可配置 `defaultEnabled: true`，但默认关闭。
- **根会话唯一有开关权**：`setEnabled` 必须由 live root 调用；所有后代共享 live root 的模式。根不可用时，Team 工具和提示词消失。
- **模式是持久事件**：追加 `team/mode` 事件；保存失败时追加的选择仍生效，重试保存；
- **关闭不销毁**：关闭 Team 只隐藏任务工具与指引、拒绝排队中的任务操作；任务、子 Agent 保留。已开始的任务操作会完成。重新开启恢复同一块任务板。
- 历史任务板如果没有 `team/mode` 记录，视为启用；投影里保存模式和任务视图，浏览器/任务工具读同一份 projection。

### 2.2 身份、命名与授权

- 根叫 `lead`；后代全名是从根开始的斜杠路径（`reviewer`、`reviewer/checker`），每段在同一个创建者下唯一；没有名字的条目及其后代用 Session ID 作名字。
- **名字是给模型看的，Session ID 是执行身份**：路由、授权、持久化、任务 owner 都以 Session ID 为准。`resolveName` 只是查找，不授予权限；真正操作时校验 owner/lead/祖先关系。
- 任务 owner 同时保存 `ownerId`（Session ID）和 `ownerName`（分配时的全名快照）。历史 roster 记录可读但不再有分配权或授权力。
- 中断只允许祖先对后代；消息只允许同一棵树内的 root 或 continuable 成员；`interrupt` 不自动唤醒/消耗任务。

### 2.3 共享任务板

任务模型（完整版本化快照）：

| 字段 | 语义 |
| --- | --- |
| `id` | `task-<n>`，单调递增，安全整数范围 |
| `revision` | 每次变更 +1，作为 CAS 期望值 |
| `subject` / `description` | 标题（≤200 字符）与详情（≤16384 字符），创建时必填 |
| `status` | `pending` / `in_progress` / `completed` / `deleted` |
| `ownerId` / `ownerName?` | 当前 owner；只有 pending/in_progress 可 reassign；release/reopen/unassign 清空 |
| `blockedBy` | 依赖任务 ID 列表，必须指向未删除任务且无环 |
| `writeScopes` | 工作区相对路径前缀（归一化、去重、禁止绝对路径和 `..`），只是建议 |
| `ready` / `writeScopeWarnings` | 投影派生的只读状态 |

- 每个 Team 最多 `maxTasks = 256` 个**未删除**任务；已删除任务是保留的 tombstone，可按 ID 读取但不能出现在 `listTasks()`，也不占上限。
- 任务只能从 `pending` 且全部依赖完成后被 `claim`（`TEAM_TASK_BLOCKED` 否则）；complete 仅 `in_progress`；reopen 仅 `completed` 且清空 owner；delete 若仍阻塞其他任务则拒绝；edit 需要至少一个字段变更。
- **权限规则**：owner 或 Lead 可 claim/release/edit/set_dependencies/complete/reopen/delete；**只有 Lead 能 reassign**（给自己或任何可达、continuable 后代；被分配任务必须 ready）；非 owner 不能改别人的任务。
- **CAS**：所有更新必须带 `expectedRevision`；不匹配返回 `TEAM_TASK_STALE_REVISION`。并发更新因此不会静默覆盖。
- **重叠警告**：pending/in_progress 任务的 writeScopes 若与另一个 in_progress 任务重叠，返回 `writeScopeWarnings`；完成或删除的任务不产生警告；警告不阻止任何操作。
- 工具面固定四个：`team_task_create`、`team_task_list`、`team_task_get`、`team_task_update`（动作枚举 `claim`/`release`/`edit`/`set_dependencies`/`complete`/`reopen`/`reassign`/`delete`）。`team_task_list` 支持 status/owner/unowned/ready 过滤与 cursor 分页（每页最多 100，默认 50）；`list/get` 并发安全。

### 2.4 沟通、等待与唤醒

- **标准 subagent 控制工具就是 Team 的沟通工具**：`send_message`、`list_agents`、`wait_agent`、`interrupt_agent`；Team 不再自带消息或成员名册。
- 消息语义：运行中的目标在下一步收到 Steer；空闲目标启动一个回合；**只有被唤醒的冷目标会恢复**，创建祖先不跟着上线；发送者身份保留并重新校验；消息只在同一棵树内路由。
- **任务变化不会唤醒任何人**：不结束 `wait_agent`、不写 inbox、不启动 idle Agent。需要别人响应时必须显式 `send_message`。反过来 `wait_agent` 只等调用者自己的下一步 inbox（消息、完成通知、用户 steer），Task 状态不算。
- 完成通知由 subagent runtime 自动发给仍在线的直接父 Agent：包含子 Agent 最终文本、结构化输出（若请求了 `outputSchema`）与安全诊断；如果子 Agent 最后一步刚给父发过消息，则省略最终文本避免重复；空结果有专门文案；**通知是 append-only 的用户角色消息**，到空闲父会触发一次独立模型请求。
- 深度上限：工具保持可见，到上限时追加 runtime context 告诉模型直接做、不要委派；尝试调用由 provider 拒绝。容量槽位按整棵 subagent 树共享，根不占槽；满时创建/冷恢复返回 `ACTIVATION_LIMIT_REACHED`，不排队。

### 2.5 协作契约（`team:policy`）

每个 Team 成员的 system prompt 都包含同一段固定 `team:policy`，要点：

- Lead 和所有队友**共享同一工作目录与文件系统**，改动彼此立即可见；
- 把写入工作拆成不相交的范围，在共享任务上记录 `writeScopes`，有顺序要求时用任务依赖；
- `writeScopes` 重叠只是建议，不是锁；
- 用 `subagent` / `subagent_fork` / `list_agents` 返回的名字作为任务 owner；根可以 reassign，其他 Agent 自己 claim ready 任务；
- 流程是 `list → get → claim（带当前 revision）→ 干活 → complete`；
- 任务 ready 不会启动 owner；根必须等所需队友完成再给最终答复；
- 任务变化不会结束 `wait_agent` 或唤醒 Agent，需要行动就 `send_message`。

并附一条关键工程约束：Bash、格式化器、代码生成器、脚本可能绕过冲突检测覆盖并发修改；**集成者必须审查最终 diff 并运行相关测试**。这就是 DSH 对「事实推进与合并」的务实兜底：不做自动合并，把最终核验明确交给 Lead。

## 3. 实现要点

### 3.1 持久日志与投影

- **权威状态在根会话日志**：`TeamJournal` 维护每个 root Session 的串行 Promise 事务队列，每个任务修改在事务里读当前投影状态 → 校验权限/状态/CAS/任务图 → 向根 Session 追加完整快照事件 `team/task`（version 2，带 `teamId` 和完整 `task`）→ `ctx.sessions.flush(root.session)`。
- **可见与持久分离**：如果 append 后 flush 失败或没有持久化监听者，抛 `TEAM_TASK_PERSISTENCE_UNCONFIRMED`（带 task id 和 revision），提示「任务已可见但持久性未确认，重试前先读」。取消只对 append 前有效，append 后不能撤回。
- **派生状态**：`agentTeam` projection 从根 Session 日志重放 `team/task` 与 `team/mode`，发布非删除任务视图与 failure；投影检查点版本不兼容时从不变日志重建；`TEAM_STATE_CORRUPT` 时拒绝任务读写但不阻止关闭 Team；浏览器每次任务变化收到完整任务板广播（`Whole-view broadcasts` 是目前已知限制）。
- **Team 不重写历史**：任务记录是 log-only；`team/task` / `team/mode` 不进入模型上下文；任务工具结果 append 在可复用前缀之后。
- **组件依赖**：TeamService 依赖 `agents`、`sessions`、`sessionPersistence`、`sessionProjections`、`subagents`；没有持久化就不激活。`TeamService` 只暴露任务与模式 API，Team 不拥有 Agent。

### 3.2 工具与提示词的动态注册

- `tool-agent-team` 用 `AgentToolRegistry` 按 Agent 的根会话模式动态挂载四个任务工具：
  - 监听 `agent/created`、`subagent/start`、全局 `session/event`（`team/mode` 变化时同步整棵树）、`agent/disposed`；
  - 关闭模式或根不可用 → 移除任务工具；运行中已撤销的工具调用报 `UNKNOWN_TOOL`；
  - `team:policy` 是动态 system prompt section，由 `enabled(agent)` 决定文本；关闭时追加撤回通知，卸载插件时追加 retirement notice；
  - 任务操作在执行时再校验一次当前模式，已开始的操作可完成，排队中的被拒。
- 所有工具参数、输出 schema 固定且与 Lead/后代一致；结果直接渲染紧凑 JSON，减少 token。

### 3.3 缓存与上下文管理（最值得借鉴的部分）

DSH 在每个包的「Model Experience」里显式写 Token effect 与 KV Cache effect，把缓存当作契约的一部分：

- **fork 只继承已完成的 turn**：工具描述分两种措辞——fresh 子 Agent「does not see this conversation」，fork 子 Agent「does not see the current in-flight turn」。manager 把父日志截至最后一个已完成 turn 作为子会话历史，再追加初始任务和子 Agent 自己的 descriptor/model 选择。
- **保住共享前缀**：父与 continuable 子 Agent 拥有相同工具定义；`subagent_fork` 工具刻意不暴露模型选择参数，官方原因就是为了复用继承前缀（自定义 fork 工具换路由可能失配）。Team 的 `team:policy` 文本和四个任务工具 schema 对所有成员完全相同，所以父子的 system prompt + tool 列表一致。
- **身份与协作说明追加在历史之后**：子 Agent 身份（`You are a subagent delegated by agent "lead"...`）、委派作用域声明、深度上限提醒、Team 开关导致的「完成时向委派者汇报」指令变化，全部作为 runtime-context 快照追加在继承历史之后，不改共享 system prompt / 工具列表；快照变化才追加，不变不重复；需要时恢复，压缩后仍可用。
- **append-only**：完成通知、消息、wait 结果、任务结果都追加在可复用前缀后，不能破坏已有 KV cache；任务记录本身不进模型历史。
- **诚实的缓存代价**：加载/卸载 `tool-agent-team` 会改每个成员的系统提示词/工具列表并使缓存前缀失效；模式切换也会改变工具可见性；DSH 明确记录了这个成本，而不是假装没有。

### 3.4 持久化、恢复与边界

- 单进程：不跨进程，Activation inbox 与所有权图不协调两个 harness 进程；并发访问同一持久化存储需要 durable mailbox / lease（未实现）。
- 成员需要 live root；中间创建者可以离线；root 不在则成员失去 active Team、工具/指引消失。
- 冷成员不会被任务变化或完成通知自动恢复；只有 `send_message` 会恢复目标本身。
- 没有自动 owner 释放：不活跃、被中断、进程退出、工作失败都不会释放任务 owner；需要显式 release/reassign。
- 有运行的 fork 子 Agent 不能继续嵌套超过 `maxDepth`（默认 1），但有根 Team 意味着团队可以扁平地挂多个子 Agent。
- 代码里对 `tasks` 的写事务串行化只保证单进程内的顺序与 CAS；task-board 本身不依赖文件锁。

## 4. 优点总结：哪些值得直接学

1. **正交复用，不造第二套身份**：队友就是子 Agent，Team 只新增任务板与策略；消息、命名、生命周期、容量、恢复全复用 subagent runtime。旧版 Team 自带的 `spawn_teammate`、专属消息、roster 在 v0.2.1 被移除，是一次很好的减法示范。
2. **根会话日志 + 投影**：一个所有者（root session）串行写完整快照事件，所有视图从日志重放；CAS revision；持久性未确认有专门错误；失败大声、边界明确。
3. **授权收口**：owner 或 Lead 改任务，只有 Lead reassign；名字只做展示，Session ID 做授权；历史 roster 不再授权；根才可切换模式。
4. **明确区分「任务状态变化」与「唤醒」**：任务变更不触发模型，需要行动就发消息；避免隐式循环和刷屏，也让成本可预测。
5. **诚实的建议式协调**：共享 checkout + writeScopes 警告 + 「集成者必须 review diff 并跑测试」；没有把建议包装成锁，也没有假装解决了合并冲突。
6. **把 KV cache 当一等约束**：固定 schema/策略、runtime context 追加、fork 工具不暴露模型选择、每个工具文档写 Token/KV 影响。
7. **按会话 opt-in、可逆关闭**：默认关，按 root Session 持久化，关闭保留任务和子 Agent；任务板与子 Agent 导航分开；历史任务可保留。
8. **文档包含 Model Experience 章节**：每个包直接说明模型看到什么、工具 schema、token 效果、KV cache 效果和已知限制，实现、提示词和 UI 契约保持同源。

## 5. 局限与空白（包括 worktree 问题）

- **共享工作目录，无隔离**：官方明确「Team does not create isolated working directories, coordinate across processes, or automatically release task owners」；限制清单写「no worktree, remote member, merge, or filesystem lock」；Dev Note 把「filesystem isolation via worktrees」列为未定未来方向。因此并行写文件只能靠分工、writeScopes 建议和 Lead 人工审查，Bash/脚本/格式化器可绕过检查。
- **不解决事实/决策合并**：Team 任务完成不等于事实已核验；没有结构化 handoff、证据链、决策日志、冲突语义。最终 diff 与测试由 Lead 审查，这是它的合并边界。
- **模式切换破坏缓存前缀**：Team 工具开关与 system prompt 改动会影响整个成员树；DSH 用 runtime-context 追加和固定提示词/工具 schema 尽量保护 fork 子 Agent 的首请求缓存，但无法消除开关本身的失效。
- **单进程与恢复限制**：跨进程协作未实现；accepted-but-unlogged 消息在崩溃时可能丢失；冷成员不自动唤醒。
- **无自动 owner 回收**：坏掉的成员会留下 in_progress 任务，需要 Lead 介入。
- **共享任务板只覆盖工作协调**：不能阻止多个成员基于不同假设各写各的，也不能替代 git 合并与测试验证。

## 6. 如果要「先抄 DSH Agent Team」：对 OPT 的借鉴清单

结合 [Agent Team 调研](agent-teams-research.md) 里对官方 OpenCode 2.5.1 的判断（有子 Agent、worktree 能力但没有共享任务板/模型邮箱/Team 模式），建议分层抄：

### 6.1 先原样抄的业务语义

- 一棵会话树 = 一个 Team；root = `lead`；队友用 `subagent`（fresh）或 `subagent_fork`（继承）。
- 根会话级别 `team/mode`（默认关、可持久化、可逆、关闭保留任务）；根独有开关权，后代共享 live root 模式。
- 任务模型：`task-<n>`、`revision` CAS、`pending/in_progress/completed/deleted`、`blockedBy` DAG、`ownerId/ownerName`、建议性 `writeScopes`、`maxTasks`、tombstone。
- 四个任务工具 + 复用标准 subagent 控制工具（send/list/wait/interrupt）；任务变化不唤醒，行动靠 `send_message`。
- 权限：owner 或 Lead 改任务，Lead 独有 reassign；Session ID 权威；`writeScopes` 只警告不阻塞。
- `team:policy` 文本内容照搬其要点（共享工作区、写范围建议、流程、等待语义、集成者审 diff/跑测试）。

### 6.2 需要适配的地方

| DSH 做法 | OPT 适配问题 | 建议 |
| --- | --- | --- |
| 任务事件写入 root Session 日志并流式投影 | 官方 OpenCode 是外部依赖，Web UI 只走公开 HTTP API，不能往官方 session log 追加自定义事件 | 用自有后端或持久化文件做任务账本：`task` 快照 + revision CAS + 串行事务即可；若要保留「日志+投影」模型，可自己做 append-only JSONL + 内存投影；需评估与官方会话 ID 的绑定和重启恢复 |
| Team 复用 `send_message`/`wait_agent`/冷恢复 | 官方 OpenCode 2.5.1 没有模型可用的成员邮箱/点对点消息；社区插件曾替换内置 `subagent` 工具来补 | 先做最小控制层（至少异步完成通知 + 任务板）；如果要跨分支/续聊再补 `send_message`/`wait_agent`，注意公开 API 边界和升级成本 |
| 共享 checkout、`writeScopes` 建议 | 用户担心并行写冲突；Claude Code 的 subagent `isolation: "worktree"` 是可选隔离方向；官方 OpenCode 本身也有 worktree 能力 | **持久任务板先按 DSH 抄；写类 teammate 默认仍共享 checkout，但接口/方法从一开始就支持按需分配独立 worktree**（见第 8 节）；`writeScopes` 保留为任务意图与冲突预警，不承担隔离职责 |
| DSH 的 Team 工具开关会改提示词/工具列表 | 前缀缓存敏感，尤其我们强调 fork 上下文连续性 | 若在意切换缓存，可评估「工具 schema 始终可见、仅用 runtime-context/policy 控制行为」或首次启用时接受一次缓存重建；`team:policy` 与工具 schema 保持对 Lead/fork 子 Agent 完全一致 |
| 任务完成 ≠ 事实验证 | 我们尚未想清楚合并 | 保持 DSH 的诚实边界：任务板只做工作协调；Lead 验收靠读 diff/测试与事实核验；后续再把 handoff/决策日志作为独立层接到「Lead 集成」这一步，不塞进任务快照字段 |

### 6.3 先不做的事

- 不做外层 Team 专属 teammate 创建/消息/名单工具（DSH 已经证明应复用 subagent 工具）。
- 不做自动 owner 释放、自动任务唤醒、跨进程 lease、自动 worktree 分隔、自动合并（DSH 自己都没做或有明确限制）。
- 不把「Team 模式」做成全局开关；保持按 root Session opt-in、默认关闭、可逆。
- 不把任务板当事实源或决策日志；它只回答「谁在做什么、依赖什么、完成到哪」。

## 7. 一句话

**DSH Agent Team 给我们的答案不是「怎么合并」，而是「一套克制、可恢复、缓存友好的多 Agent 工作协调协议」：复用 subagent 树做身份与通信，根会话日志做持久任务板，CAS/授权/依赖做状态机，共享 checkout 加建议性写范围，Lead 负责最终 diff 与测试验收。** 这套语义可以直接照抄；worktree 隔离、事实核验与决策日志合并则是我们在此之上要补的第二层。

## 8. 追加设计决定：worktree 子 Agent 与 team:policy 注入

### 8.1 团队模式的 policy 注入必须一起抄

本地 `packages/team/tool-agent-team/src/index.ts` 的核心机制：

- `TEAM_POLICY` 是固定文本；通过 `ctx.systemPrompt.section({ name: 'team:policy', retirement: ..., order: ctx.systemPrompt.getSectionOrder('TEAM_POLICY'), text: ({ agent }) => enabled(agent) ? TEAM_POLICY : '' })` 注册为动态 system prompt 段落。
- `enabled(agent)` 用 `ctx.agentTeams.isEnabled(agent)` 解析到 live root 的 Team 模式。**Team 开启后，Lead 和每个后代在各自第一次请求里就直接看到这段 policy，不需要等对话里临时提醒**；根不可用或模式关闭时文本为空。关闭后如果此前已经注入过 policy，会追加一条撤回通知；插件卸载时追加 retirement notice。
- 同一插件还负责**工具门控**：按根 Session 模式给整棵树的成员挂/撤四个任务工具（监听 `agent/created`、`subagent/start`、全局 `team/mode` 事件、`agent/disposed`）；运行中撤掉的工具调用报 `UNKNOWN_TOOL`。
- **subagent 的汇报指引也联动**：普通模式（Team 关闭）下，子 Agent 的身份 runtime context 要求「完成时用 `send_message` 把自包含结果发给委派者」；Team 开启后，这条汇报要求被移除，因为协作改由共享任务板协调（最终结果仍由 subagent runtime 自动投递）。抄 Team 时要连同这个联动一起抄，否则子 Agent 会收到两套互相冲突的协作指令。
- 缓存设计：`team:policy` 对 Lead 和所有后代**文本完全相同**，四个任务工具 schema 也完全相同，因此 fork 子 Agent 的 system prompt + tool 列表与父一致，继承前缀仍可复用。代价是加载/卸载 Team 插件或切换 Team 模式会改系统提示词/工具列表，导致一次缓存前缀失效；DSH 明确记录并接受这个代价。

**结论：要抄。** 只抄任务板和四个工具、不抄 policy 注入和工具/汇报联动，模型不会在第一时间形成团队协作契约，等于只抄了半个 Team 模式。内容需要按我们的 worktree 规则改写（见下），机制原样保留。

### 8.2 Worktree：DSH 有积木，但 Team 没有接

- Team 包本身仍然声明「共享 checkout、无 worktree、无合并、无文件锁」，worktree 只是 Dev Note 里的未定未来方向。
- 但本地 DSH 仓库已经有实验性的 worktree 服务（`packages/experimental/worktree`、`packages/experimental/tool-worktree`）：`ctx.worktrees.create/enter/exit/restore`，模型工具 `enter_worktree` / `exit_worktree`；创建新的 branch + checkout，返回 `path`、`branch`、`baseCommit`、`repositoryRoot`，离开时保留分支和文件，归档时可按规则清理；**不提供 merge / 列表 / 检查工具**。
- subagent runtime 本身支持 Host 为每次启动指定 `cwd`：子 Agent 通过 `ctx.workingDirectory.set` 进入该目录，这个目录记录在继承历史之后、独立于父之后的目录变化、续跑和重启后保留；fork 子 Agent 继承父的 cwd 和 fork 前缀里的 worktree 记录（`owned: false`）。`workflow-ptc` 的 `isolation: 'worktree'` 目前还是 deferred。
- Claude Code 的对应做法是 Agent 工具传 `isolation: "worktree"`：文件修改写到独立 git worktree；也不自动合并回主 checkout。**我们的取舍：默认照 DSH 共享 checkout，但接口/方法从开始就支持按需分配独立 worktree；worktree 分配后的合并流程后续再研究。**

### 8.3 我们要预留的 worktree 能力（默认不分配，接口先支持）

1. **默认行为**：照 DSH，Lead 和写类 teammate 默认共享 Lead 的 checkout，用 `writeScopes` 拆分写入范围并预警重叠；只读 Scout/Reviewer 也共享 checkout（只读权限）。不强制任何 teammate 进 worktree。
2. **按需分配独立 worktree**：接口/方法层从一开始就提供 worktree 分配或切换能力（例如 subagent 启动/派生参数支持 `isolation: "worktree"` 或显式 worktree 分配方法），Lead 或用户在需要并行写、试验性改动、隔离风险任务时决定是否把某个 teammate 切到独立 worktree；默认关闭。Host/编排层创建 branch + checkout，返回 `path`、`branch`、`baseCommit`、`repositoryRoot`，并把 worktree 路径作为该子 Agent 的 `cwd` 传入；子 Agent 自己的目录记录放在继承历史之后（fork 场景也不破坏前缀缓存），独立于父之后的目录变化，续跑/重启后保留。
3. **Base 与创建方式**：接口预留 `from`/base 选择；默认建议从父当前 `HEAD` 建（避免丢掉当前工作分支上下文，不学 Claude Code 默认从仓库默认分支建的坑），但具体策略后续再定。由 Host 自动创建（体验和权限边界更好）还是暴露成 Lead 可调用的工具，后续定；接口先把两种路径都留出来。
4. **切进/切出与隔离**：接口支持给子 Agent 分配独立 worktree，必要时支持后续切换到另一个已存在的 worktree；worktree 记录按 DSH 的 `owned` 语义区分本会话创建与 fork 继承。worktree 隔离后，冲突从「同时写共享 checkout」变成「稍后合并分支」，因此后续需要 Lead 验收与集成；**具体怎么合并、评审、冲突处理与清理，按你的意见后面再研究，本阶段只保证接口和方法能分配独立 worktree**。
5. **任务板配合**：持久任务板先按 DSH 抄；`writeScopes` 保留为任务意图、并行调度和合并冲突预警（即使各自有 worktree，重叠 scopes 仍可能造成合并冲突），不承担隔离职责。任务是否显式记录 worktree/branch，或由 owner Session 的 worktree 记录派生，后续再定。
6. **生命周期（先留接口）**：worktree 退出/归档后的保留、干净 worktree 清理、缺失恢复可参考 DSH worktree 的 `restore`/归档规则，但不阻塞第一阶段；失败/停止时保留现场供排查。

### 8.4 改写后的 worktree 版 `team:policy` 草案

机制沿用 DSH：固定文本、Lead 与所有后代完全一致、按根会话模式动态注入、关闭时追加撤回通知、fork 子 Agent 与父共享同一前缀。文本内容需要体现「**默认共享 checkout，可以按需决定是否切到 worktree**」：

```markdown
Agent Teams is available in this session.

By default the Team Lead and all teammates share the same working directory and filesystem; edits are immediately visible to every member. The Lead may assign a teammate an isolated Git worktree when isolation is useful. A teammate assigned a worktree must stay inside that working directory and report its worktree path, branch, and changes. Write scopes on tasks describe intended files and warn about overlap; they are advisory, not locks. Split write work into disjoint scopes, record expected write scopes on shared tasks, and use task dependencies when work must be ordered.

Use the names returned by subagent, subagent_fork, or list_agents as owner when assigning or filtering shared tasks. The root can reassign tasks to itself or any continuable descendant; other agents claim ready tasks themselves. Shared-task workflow is list, get, claim with the current revision, perform the work, then complete. Task readiness never starts an owner. The root agent must wait for required teammates before giving the final answer.

Task changes do not end wait_agent calls, add inbox messages, or start idle agents. Use send_message when another agent needs to act on a task.
```

注意：worktree 路径、分支名等动态信息不要写进这段固定 system prompt（否则不同成员的前缀不同或频繁失效）；应放在子 Agent 的 runtime context / 初始任务消息里，追加在继承历史之后。policy 只说明「Lead 可按需决定是否分配/切换 worktree」这一稳定规则。

### 8.5 还需决定的问题

- worktree 接口的具体形态：`subagent`/`subagent_fork` 参数、Team 服务方法还是独立工具；如何表达「分配 / 切换 / 退出」。
- worktree 默认 base 用父 `HEAD` 还是可配置的目标分支；是否允许同一次委派显式指定 `from`。
- worktree 创建由 Host 在 spawn 时自动做还是暴露成 Lead 可调用的工具；默认不分配的判定由谁做（Lead 判断还是配置策略）。
- 是否允许 teammate 在共享 checkout 与 worktree 之间切换，以及切换时如何记录和保留现场。
- 任务快照是否显式记录 worktree/branch，还是由 owner Session 的 worktree 记录派生；二者影响任务板 API 与恢复语义。
- 模式切换/policy 注入的缓存失效是否接受（DSH 接受一次重建），还是用「工具 schema 常驻 + 动态 runtime-context」减轻影响。
- worktree 的交付与合并流程（merge commit / cherry-pick / rebase、冲突归属、验收与清理）留待下一阶段研究，不在本轮抄 DSH 的范围内。
