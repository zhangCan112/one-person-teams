# Agent Team 调研：DSH、主流编码 Agent 与 OPT Harness 的组织方式

> 调研日期：2026-12-10
> 范围：DSH 官方内置 Agent Teams（不是社区插件 `dsh-agent-teams`）、Claude Code Agent Teams、OpenCode 2.5.1 主子 Agent、Cursor / Codex 的并行 Agent、CrewAI / AutoGen / LangGraph 的团队模式，以及 A2A 协议。
>
> 结论先行：
>
> 1. **DSH 的 Agent Teams 不是“另一种 Agent”，而是在现有子 Agent 树上加的一层协调能力**：共享任务板、成员消息、按会话开关。它仍然是实验性的，默认关闭。
> 2. **开关确实会改提示词，而且改的不止一处**：增加 `team:policy` 系统提示段、增加四个任务工具、移除子 Agent“完成后向父 Agent 汇报”的指令，并在下一次请求追加一份运行时上下文快照。这是“能力门控”，不是纯 UI 开关。
> 3. **主流做法分两派**：Claude Code / DSH 走“持久队友 + 共享任务/邮箱”；OpenCode / Cursor / Codex 主要走“并行子 Agent + 隔离工作区”，协调交给主 Agent 或人。
> 4. **研究结论并不支持“到处都上多 Agent”**：多 Agent 适合可并行、读多写少、结果可验证的任务；写代码这种共享上下文、隐式决策多的任务，单线程主线通常更稳。Anthropic 的实测是多 Agent 约 15 倍 token；Cognition 明确反对朴素多 Agent；MAST 归纳了 14 种多 Agent 失败模式。
> 5. **OPT Harness 不需要照搬 DSH 的完整 Team runtime**。更合适的是做一层轻量“Team Lite”：先只读评审/调研，写入用 worktree 隔离，扁平团队、Lead 唯一主写手、共享轻量任务账本，并让提示词/工具变化对用户可见。
> 6. **OpenCode 2.5.1 已经给了主子 Agent 不少能力**：子 Agent 默认后台运行、空闲回报、可配置嵌套深度、按 Agent 配权限和模型、UI 有子 Agent 树和活动胶囊。但它没有共享任务板、没有模型可用的成员邮箱、没有按会话的 Team 模式。

---

## 0. 先把需求复述一遍

你要的不是“再多开几个子 Agent”，而是**一套组织方式**：谁负责定目标、谁负责拆任务、谁和谁说话、任务在哪里记账、失败了怎么收场、什么时候必须等人拍板。

用这个领域的说法：

- 你现在有 **primary agent（主 Agent）** 和 **subagent（子 Agent）** 两层；
- 你想评估是否要再加一层 **team coordination（团队协调层）**，包括 **shared task board（共享任务板）**、**mailbox（成员邮箱）**、**team mode（团队模式）**；
- 你特别注意到 DSH 的 Team 开关会改变提示词，想搞清楚“为什么一个开关会改提示词”，以及我们该不该也这么做；
- 最终目标是给 OPT Harness 设计一个适合我们实际工作的 **agent team topology（团队拓扑）** 和 **communication protocol（通信协议）**，而不是复制某个产品的界面。

本文先按“单人 + 多个 Agent、在同一个代码仓库里协作”这个假设来写；如果你们其实是多人共享一台 OPT Harness，结论里的权限、任务归属和并发控制要另外加一层。

---

## 1. 术语表：先把词说清楚

| 术语 | 中文 | 在本文里的意思 |
| --- | --- | --- |
| Agent | 智能体 | 一个带提示词、工具、权限和模型的执行单元。 |
| Harness | 运行壳 | 把模型、工具、会话、权限、UI 串起来的产品，比如 OpenCode、DSH、Claude Code。 |
| Primary agent | 主 Agent | 用户直接对话的那个 Agent，负责理解目标、拆任务、汇总结果。 |
| Subagent | 子 Agent | 由主 Agent 派生的子会话，通常有独立上下文，干完活把结果报给父 Agent。 |
| Teammate | 队友 | 比“一次性子 Agent”更持久、可被点名、可被消息唤醒的 Agent。DSH 和 Claude Code 的 Team 都用这个概念。 |
| Lead | 队长 | 团队的主 Agent，负责计划、分配、整合和最终答复。 |
| Orchestrator-worker | 编排者-工作者 | 最常见的多 Agent 结构：一个 Lead 拆任务，多个 Worker 并行做，结果回到 Lead。 |
| Supervisor | 主管 | 中心化协调者，Worker 通常作为工具被调用，所有结果都回到 Supervisor。 |
| Swarm | 蜂群 | 去中心化协调，Agent 之间可以直接 handoff，没有固定队长。 |
| Handoff | 交接 | 把控制权和上下文转给另一个 Agent，常见于客服分流和 LangGraph / AutoGen。 |
| Mailbox | 邮箱 | 点对点的持久消息队列，支持“发件人、收件人、消息 ID、已投递/未投递”。 |
| Shared task board | 共享任务板 | 多个 Agent 都能读写的任务清单，通常带 owner、状态、依赖和 revision。 |
| Task DAG | 任务有向无环图 | 任务之间有 `blockedBy` 依赖，必须无环；用来表达“先做 A 才能做 B”。 |
| CAS / revision | 比较并交换 / 版本号 | 更新任务时带上期望版本，版本对不上就拒绝，避免两个 Agent 互相覆盖。 |
| Write scope | 写入范围 | 任务声明自己打算改哪些文件或目录。DSH 里它是“建议”，不是锁。 |
| Worktree | 工作树 | Git 的隔离工作副本，每个 Agent 在自己的目录和分支里改，最后合并。 |
| Context window | 上下文窗口 | 模型一次能看到的 token 上限。 |
| Context rot | 上下文腐化 | 上下文越长、越杂，模型越容易忽略关键信息或做出错误关联。 |
| Compaction | 压缩 | 把长历史摘要成更短的上下文，腾出窗口。 |
| KV cache | 键值缓存 | 模型服务端对提示词前缀的缓存；前缀一变，缓存就可能失效。 |
| Token amplification | token 放大 | 多 Agent 并行后，总 token 往往是单 Agent 的数倍。 |
| Durable | 持久的 | 崩溃或重启后状态还在，消息不会凭空消失。 |
| Idempotency | 幂等 | 同一条消息/任务重复投递，不会产生重复副作用。 |
| Observability | 可观测性 | 能看到每个 Agent 在做什么、花了多少 token、改了哪些文件、为什么失败。 |

---

## 2. DSH 的 Agent Teams 到底是什么

### 2.1 版本与定位

DSH（DeepSeek Harness）的官方 Team 不是社区插件。社区里另有一个 `dsh-agent-teams`（NanmiCoder 等），和官方 `@deepseek-ai/dsh-agent-team` 不是同一套东西，本文只讨论官方内置版。

时间线（以官方仓库和 release note 为准）：

- **0.1.0-rc.8（2026-08-19）**：引入实验性 Team runtime。当时是 profile 级补丁，带一组 Team 专用工具，强调“durable（持久）”：消息先落盘再确认，任务每次变更存完整快照。
- **0.2.1-rc.2（2026-10）**：改成**按会话选择**。模型/推理菜单里出现 **Use Agent Teams**，`/team on`、`/team off` 命令被移除；新会话默认关闭，选择会持久化；插件页不再有单独的 Team 开关。
- **0.2.2-rc.2（2026-11）**：SubAgent 支持具名与多层协作，AgentTeam 可按会话开启，成员和任务面板共用。
- **0.2.3-alpha.4（2026-12-05）**：当前 release 列表里的最新版；Team 仍是实验性能力。

DSH 官方对它的定位很克制：

> “Choose it when delegated agents must divide and track shared work. Plain subagents suffice when no shared board is needed. Team does not create isolated working directories, coordinate across processes, or automatically release task owners.”

翻成大白话：**只有当“多个被委派的 Agent 需要分担并跟踪同一批工作”时才值得开 Team；普通子 Agent 够用就别开。Team 不提供隔离工作目录，不跨进程，也不会自动释放任务负责人。**

### 2.2 组织结构：没有第二套成员表

DSH 的关键设计是：**队友就是子 Agent，不另建 roster（成员名册）**。

- `TeamId` 就是根会话的 `SessionId`；
- Lead 就是根 Agent；
- 每个 teammate 是一个子 Agent，保留自己的 Session ID；
- 任务 owner 用 Session ID 授权，名字只用于模型和 UI 展示；
- 根 Agent 和它的所有后代构成一棵树，后代可以在任意深度；
- 普通 Session fork 会开一棵新树，不继承原 Team。

这样做的好处是：身份、创建、恢复、容量、销毁都复用子 Agent runtime，不用维护第二套生命周期。代价是：**Team 的边界就是子 Agent 树的边界**，不能跨树组队，也不能把不相关的会话拉进同一个 Team。

任务板是这棵树共享的：

- 任务有 `subject`、`description`、`status`、`ownerId`、`blockedBy`、`writeScopes`；
- 每次变更都是一个完整快照，`revision` 每次加一，更新时必须带期望 revision（CAS）；
- `blockedBy` 必须指向未删除的任务，且不能成环；
- `writeScopes` 是工作区相对路径前缀，只是“建议”，不是文件锁；
- 任务上限默认 256；
- 删除是 tombstone（保留墓碑），不占 active 列表。

这其实是一个**事件溯源（event sourcing）**的小型实现：根会话日志是 durable log，任务状态是从日志重放出来的投影（projection）。浏览器看到的是 `agentTeam` projection，任务面板和工具读同一份状态。

### 2.3 消息通信：复用子 Agent 工具，不另造一套

当前 DSH Team 不在 Team 包里自带消息工具，而是复用标准子 Agent 控制工具：

- `subagent`：新建一个 fresh 子 Agent；
- `subagent_fork`：从 Lead 的已完成上下文 fork 一个子 Agent；
- `send_message`：按名字给树内成员发消息；
- `list_agents`：列出树内成员和名字；
- `wait_agent`：等自己下一步的 inbox；
- `interrupt_agent`：祖先中断后代当前回合（需要子 Agent 控制插件开启）。

Team 只额外加四个任务工具：

- `team_task_create`
- `team_task_list`
- `team_task_get`
- `team_task_update`

消息语义有几个很重要的细节：

- **运行中的目标**在下一步收到消息；**空闲的目标**会因此开始一个新回合；**冷目标**可以恢复，但不会恢复它的创建祖先。
- **任务变化不会结束 `wait_agent`、不会往 inbox 加消息、不会唤醒空闲 Agent。** 如果某个成员需要因为任务更新而行动，必须显式 `send_message`。
- 消息只在同一棵根树内路由；不能给无关 Team 发消息。
- 历史 mailbox 记录可以解码，但当前实现不再投递那些旧记录；现在的消息走子 Agent runtime 的 inbox。
- DSH 的 durable 设计是“已排队减去已投递 = 恢复邮箱”：先存完整队列，再确认目标收件；目标侧的 pending inbox 或已记录用户消息落盘后才 ack。重复投递用消息身份 + 发送者归属去重。

这套设计的优点是**少一套身份和恢复逻辑**；缺点是**消息能力受子 Agent runtime 约束**，而且任务变化和消息是两条通道，模型容易误以为“任务完成会自动通知我”。

### 2.4 开关与提示词：你看到的变化是设计使然

这是本次调研的重点。DSH 的 Team 开关不是“只改 UI”，它在三个层面同时改模型看到的东西：

| 层面 | Team 关闭 | Team 开启 |
| --- | --- | --- |
| 系统提示 | 没有 `team:policy` 段（provider 返回空字符串） | 注入一段固定的 `team:policy` |
| 工具目录 | 没有四个 `team_task_*` 工具 | 四个任务工具对根和所有后代可见 |
| 子 Agent 身份上下文 | 子 Agent 被告知“完成后用 `send_message` 把自包含结果发给委派你的 Agent” | 这段“完成后汇报”的指令被移除；只保留 `send_message` 用法和 `list_agents` 用法 |
| 缓存 | 前缀稳定 | 下一次请求追加一份 runtime-context 快照；系统提示/工具列表变化会使缓存前缀失效 |
| 行为契约 | 子 Agent 对父 Agent 负责，父 Agent 汇总 | 成员通过共享任务板协调；根 Agent 必须等必要的队友完成才能给最终答案；写范围只是建议 |

`team:policy` 的原文（当前 master）是：

```markdown
Agent Teams is available in this session.

The Team Lead and all teammates share the same working directory and filesystem. Edits are immediately visible to every member. Split write work into disjoint scopes, record expected write scopes on shared tasks, and use task dependencies when work must be ordered. Write-scope overlap is advisory, not a lock.

Use the names returned by subagent, subagent_fork, or list_agents as owner when assigning or filtering shared tasks. The root can reassign tasks to itself or any continuable descendant; other agents claim ready tasks themselves. Shared-task workflow is list, get, claim with the current revision, perform the work, then complete. Task readiness never starts an owner. The root agent must wait for required teammates before giving the final answer.

Task changes do not end wait_agent calls, add inbox messages, or start idle agents. Use send_message when another agent needs to act on a task.
```

子 Agent 身份上下文的变化更直接。Team 关闭时，子 Agent 会看到：

```markdown
When you finish, use send_message to send a self-contained result to the agent that delegated you. Message any agent as soon as a finding changes what it should do next; sending a message does not end your turn.
```

Team 开启时，这一整段被移除。源码里的注释写得很清楚：

> “Team mode coordinates results through shared tasks, so only plain delegation asks for a report.”

也就是说：**Team 模式认为“结果通过共享任务板协调”，所以不再要求子 Agent 额外发一份“完成汇报”。** 这不是提示词写错，而是两种协作契约的切换。

为什么一个开关要动这么多东西？因为在 Agent 系统里，**工具和提示词共同定义 Agent 的动作空间**。你给它任务板工具，它就会学着用任务板；你不给它，它只能靠消息和回报。你告诉它“你是团队的一员”，它就需要知道任务怎么认领、写范围怎么声明、什么时候等队友。只改 UI 不改提示词，模型行为不会跟着变。

代价是缓存和可解释性：

- DSH 文档明确说，加载/卸载 Team 插件会改变每个成员的系统提示和工具列表，**使缓存前缀失效**；
- 切换 Team 会在下一次请求追加一份 runtime-context 快照，而不是重写历史；
- DSH 的轨迹视图后来增加了“按来源显示系统指令更新，并可查看当时生效的提示词和工具增删”（0.2.3-alpha.3 release note）。这说明连 DSH 自己也认为：**这种开关必须可观测，否则用户不知道行为为什么变了。**

### 2.5 DSH Team 的优点、缺点和边界

**优点：**

- 持久任务板：任务、依赖、owner、revision 都在根会话日志里，崩溃后可重放。
- 复用子 Agent 身份：不另建成员表，减少恢复和销毁的重复逻辑。
- 按会话开关：一个会话开 Team，不会影响另一个会话；默认关闭，符合“简单优先”。
- 提示词/工具门控做得细：固定 policy、按 root 选择、runtime-context 追加而不是重写历史，尽量保护缓存前缀。
- 任务所有权用 Session ID，名字只做展示，权限边界清楚。
- 写入范围是“建议”而不是“锁”，至少让模型先声明意图，UI 可以提示重叠。

**缺点与限制（官方文档自己列的）：**

- **一个进程**：不支持跨进程、远程成员、worktree、合并或文件系统锁。
- **共享一个 checkout**：所有成员看到同一个工作目录；Bash、格式化器、代码生成器可以绕过写入范围检查。
- **写入范围只是建议**：不能阻止冲突，Lead 必须自己协调 ownership 并 review 最终 diff。
- **任务不会自动释放 owner**：不活跃、被中断、进程退出、工作失败，都不会自动释放任务。
- **任务变化不会唤醒成员**：需要显式消息；冷成员不会被恢复。
- **成员只能在一棵树内通信**：不能和不相关的 Team 说话；只有祖先能中断后代。
- **成员需要一个 live root**：中间创建者结束没关系，但根不在，成员就没有 active Team。
- **实验性**：包名、工具名、配置面都可能变；官方明说 contracts can change，没有支持承诺。

一句话总结：**DSH 的 Team 是“在子 Agent 树上加一块持久任务板 + 一套消息纪律”，不是“多 Agent 操作系统”。** 它的复杂度主要花在 durable 和权限边界上，而不是花在“让 Agent 自由聊天”上。

---

## 3. 主流 Agent Team 都在怎么做

### 3.1 Claude Code Agent Teams：最接近 DSH 的“持久队友 + 邮箱”

Claude Code 的 Agent Teams 是实验性功能，默认关闭，需要通过环境变量开启：

```json
{
  "env": {
    "CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS": "1"
  }
}
```

它的组织结构：

- **Team lead**：主 Claude Code 会话，负责拆任务、分配、汇总；
- **Teammates**：独立的 Claude Code 实例，每个有自己的上下文窗口；
- **Task list**：共享任务列表，队友可以认领、完成；
- **Mailbox**：每个 Agent 一个 JSON 邮箱文件，路径类似 `~/.claude/teams/{team-name}/inboxes/{agent-name}.json`；
- 任务列表在 `~/.claude/tasks/{team-name}/`，用文件锁避免同时认领同一任务；
- 队友可以按名字直接给彼此发消息，也可以由用户直接进入某个队友的会话；
- 支持 plan approval（计划审批）、`TeammateIdle` / `TaskCreated` / `TaskCompleted` 钩子做质量门；
- 一个会话只能有一个 Team，不能嵌套 Team，Lead 固定，不能中途换队长。

一个很重要的行为变化：**开启 Agent Teams 后，Claude 命名的普通子 Agent 会变成 teammate。** 也就是说，开关不仅加了 Team 工具，还改变了“命名子 Agent”的语义。这和 DSH 的“开关改变提示词/工具”是同一类设计。

Claude Code 官方对适用场景说得很直白：

- 适合：研究/评审、新模块、竞争性假设调试、跨层协调；
- 不适合：顺序任务、同一文件编辑、依赖很多的任务；
- 团队规模建议 3-5 人；15 个独立任务可以从 3 个队友开始；
- 每个队友 5-6 个任务比较合适；
- 两个队友改同一个文件会导致覆盖，必须按文件集分工；
- token 成本显著高于单会话，每个队友都是独立实例。

限制也很现实：

- 没有 session resumption 时，in-process 队友不能恢复；
- 任务状态可能滞后，队友忘了标记完成会阻塞依赖任务；
- 关闭队友可能很慢；
- 一个会话一个 Team，不能嵌套；
- 队友不能开 background 子 Agent；
- 不能按队友设置 spawn 时的权限模式；
- split pane 依赖 tmux / iTerm2。

**优点**：产品化程度高，任务板、邮箱、计划审批、hooks、UI 面板都齐；队友是完整会话，能直接和用户对话。
**缺点**：token 贵、协调开销大、文件冲突和任务状态滞后是常见问题；实验性，限制多。

### 3.2 OpenCode 2.5.1：把“子 Agent”做扎实，但没有 Team 层

截至 2026-12-10，OpenCode 最新 release 是 **v2.5.1（2026-12-09）**；本仓库也已经是 2.5.1。它给主子 Agent 的能力比很多人印象中多：

- **模式**：`primary`、`subagent`、`all`；子 Agent 只能在子会话里通过 `subagent` 工具启动（V2 的工具名是 `subagent`，旧资料里的 `task` 是 1.x 叫法；命令里的 `subtask` 是废弃别名）。
- **独立上下文**：子 Agent 用 fresh context，不继承父会话历史；干完把结果报给父 Agent。
- **默认后台**：从 v2.3.0 起，子 Agent 立即返回、后台运行，空闲时向父会话报告；父 Agent 可以继续工作。
- **嵌套深度**：`experimental.subagent_depth` 默认 `1`，也就是子 Agent 不能再开子 Agent；可以调大，但仍是实验性。内置 `general` 明确不能继续开子 Agent；自定义 Agent 在深度允许时可以。
- **按 Agent 配权限**：`action: "subagent"` 可以控制某个主 Agent 能启动哪些子 Agent；子 Agent 用自己的权限。
- **按 Agent 配模型**：子 Agent 可以用自己配置的模型，没配就继承父会话模型。
- **UI**：子 Agent 会话可以出现在侧栏/时间线/活动胶囊里；v2.4.6 还给活动胶囊加了供应商 logo、模型名和 effort 提示。
- **自动化**：automation 的 subagent 目标可以带 `model`，模型失效时暂停而不是乱开子会话。

但它**没有**：

- 共享任务板；
- 模型可用的成员邮箱 / 点对点消息；
- 按会话的 Team 模式；
- Team 级提示词 / 工具门控；
- 自动 worktree 隔离（有 worktree 能力，但子 Agent 默认共享父目录）；
- 团队面板（只有子 Agent 树/会话导航）。

所以答案是：**OpenCode 2.5.1 给“主子 Agent”补了很多执行层能力，但没有给你“Agent Team”这层组织能力。** 它更像“一个主 Agent + 很多能后台干活的子 Agent”，而不是“一个队长 + 一个有任务板和邮箱的团队”。

社区在补这块：

- `opencode-smart-subagents`：替换内置 `subagent` 工具，增加父子双向消息、`ask_parent`、`list_peers`、`message_peer`、批量启动、上下文 fork、worktree 隔离、`subagent_apply` 合并/丢弃。它明确列出自己依赖的 OpenCode 内部路径，升级时要逐项复查。
- `opencode-agent-tree`：把模型变成 orchestrator，强制拆任务并委派给子 Agent。

这些插件证明“在 OpenCode 上做 Team 层”是可行的，但也说明它要贴着内部实现走，维护成本不低。

### 3.3 Cursor / Codex：并行 + 隔离，协调交给人

Cursor 2.0（2025-10）的做法是：**一次提示最多跑 8 个 Agent，用 git worktree 或远程机器隔离，每个 Agent 在自己的代码副本里工作。** 这解决的是“并行写代码不互相踩”，不是“Agent 之间开会”。

Codex 的做法类似：subagent workflow 可以并行 spawn 专用 Agent，最后把结果收回到一个响应；Codex app 管理多个 Agent，worktree 让不同聊天在同一项目里互不干扰；云端 Agent 进一步把隔离放到远程。

这类方案的特点是：

- **优点**：写冲突靠 worktree/云隔离，天然适合并行实现；用户是总调度，心智负担低。
- **缺点**：没有共享任务 DAG / 邮箱；合并、review、冲突解决仍然要人来做；Agent 之间不协商，容易做出风格不一致的改动。

### 3.4 框架层：CrewAI、AutoGen、LangGraph 在教什么

**CrewAI**：把团队建模成 `agents + tasks + process`。

- 每个 Agent 有 role / goal / backstory；
- Task 有 description、expected_output、context（依赖前序任务输出）；
- Process 可以是 `sequential`（流水线）或 `hierarchical`（经理 Agent 分配和验收）；
- 有 memory、cache、checkpoint、replay。

它教的是 **SOP 化**：先把角色和任务写清楚，再谈自治。缺点是流程偏预设，经理容易成为瓶颈。

**AutoGen**：AgentChat 提供多种团队模式：

- **Selector Group Chat**：共享上下文 + 中心化 selector 决定下一个发言者；
- **Swarm**：本地化、工具化的 handoff，Agent 之间直接交接；
- **Magentic-One**：Orchestrator 维护 Task Ledger（任务账本）和 Progress Ledger（进度账本），动态改计划；
- **GraphFlow**：用有向图描述工作流。

它教的是 **协调模式可组合**：共享上下文、handoff、编排者账本，各有适用场景。缺点是概念多、调试复杂。

**LangGraph**：把多 Agent 建模成显式状态图。

- **Subagents**：主 Agent 把子 Agent 当工具调用，所有路由经过主 Agent；
- **Handoffs**：Agent 之间通过工具调用转移控制权；
- **Skills**：单 Agent 按需加载专门提示词/知识，保持控制权；
- **Router**：先分类，再路由到一个或多个专门 Agent；
- **Custom workflow**：用图把确定性逻辑和 Agent 混起来。

它教的是 **拓扑要显式**：谁是节点、谁是边、状态在哪、失败怎么回退。缺点是工程量大，图复杂了不好维护。

### 3.5 A2A：跨厂商 Agent 的“外交协议”，不是内部团队运行时

A2A（Agent2Agent）解决的是“不同厂商/不同进程的 Agent 怎么互相调用”：

- **Agent Card**：描述身份、能力、端点、技能、认证要求；
- **Task**：有状态的工作单元，有生命周期；
- **Message**：一轮通信，带 role 和 messageId；
- **Part**：文本、文件、结构化数据；
- **Artifact**：任务产物；
- **contextId**：把相关 Task 串起来；
- 传输是 HTTP(S) + JSON-RPC 2.0，支持轮询、SSE 流式、push 通知。

它适合“跨组织/跨机器”的互操作，不适合作为 OPT 内部团队的第一版。内部团队用进程内工具 + 共享状态更简单；等真的要跨机器、跨产品，再考虑 A2A。

### 3.6 设计争论：多 Agent 到底是不是好主意？

**Anthropic 的正面证据（研究型任务）**：

- Orchestrator-worker 架构，Lead 拆研究问题，多个 Subagent 并行搜索，最后汇总；
- 内部研究 eval 上，多 Agent 比单 Agent Claude Opus 4 高 90.2%；
- token 用量解释 80% 的性能方差；Agent 约 4× chat token，多 Agent 约 15× chat token；
- 多 Agent 适合“广度优先、可并行、信息超过单上下文、工具多”的任务；
- **大多数 coding 任务真正可并行的部分比研究少，LLM Agent 实时协调和委派的能力还不够强**；
- 同步执行会造成瓶颈：Lead 等一批 Subagent 完成才能继续，期间不能 steer，Subagent 之间也不能协调。

**Cognition 的反面证据（生产型 Agent）**：

- 两个原则：**共享上下文，共享完整 Agent 轨迹，而不只是单条消息**；**动作携带隐式决策，冲突的隐式决策会带来坏结果**；
- 反例：把“做一个 Flappy Bird 克隆”拆成“背景”和“小鸟”两个子任务，两个子 Agent 看不到彼此的决策，最后风格和物理都不一致；
- 结论：默认应该排除不满足这两条原则的多 Agent 架构；最简单可靠的是**单线程线性 Agent**；
- 子 Agent 适合“只回答一个定义良好的问题”，不适合并行写代码；Claude Code 早期的子 Agent 就是这种用法。

**MAST 的失败模式研究**：

- 分析了 1600+ 条 trace、7 个主流多 Agent 框架；
- 归纳出 14 种失败模式，三大类：**系统设计问题、Agent 间错位、任务验证**；
- 这说明多 Agent 的失败不只是“模型不够聪明”，很多是协调协议、角色规范、验证机制的设计问题。

**把三者放在一起，比较稳的结论是**：

- 多 Agent 不是“更高级”，而是一种**用 token 和协调复杂度换并行度/上下文容量**的手段；
- 适合：研究、评审、竞争性假设、独立模块、跨层但低耦合的任务；
- 不适合：强顺序、共享上下文、同一文件编辑、隐式决策多的任务；
- 如果要用，必须补上：清晰的任务边界、共享的决策记录、独立的验证、可观测性、人工门禁。

---

## 4. 横向对比

| 方案 | 协调单位 | 组织结构 | 通信方式 | 隔离 | 持久化 | 最适合 | 主要代价 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| OpenCode 2.5.1 子 Agent | 子会话 | 主 Agent → 子 Agent，扁平或有限嵌套 | 一次性任务 + 空闲回报 | 默认共享目录；worktree 要自己做 | 会话日志 | 只读调研、代码搜索、独立小任务 | 没有任务板/邮箱；并行写会冲突 |
| DSH Agent Teams | 根会话 + 子 Agent 树 | Lead → 任意深度后代 | 标准子 Agent 消息 + 共享任务 DAG | 共享 checkout；写入范围只是建议 | 根会话日志 + 任务快照/CAS | 需要共享任务跟踪的委派工作 | 实验性；共享目录；无自动释放/冷唤醒 |
| Claude Code Agent Teams | 独立 Claude Code 会话 | Lead + 队友；一个会话一个 Team，不嵌套 | 文件邮箱 + 共享任务列表 + 直接消息 | 共享工作目录；worktree 需自己管 | 文件 + 任务目录 | 研究/评审、新模块、竞争性假设 | token 贵；任务状态滞后；实验性限制多 |
| Cursor / Codex 并行 Agent | 独立 Agent/任务 | 人 → 多个隔离 Agent | 结果回收；无队内邮箱 | worktree / 远程机器 / 云 | 平台任务状态 | 并行实现、独立模块、云端长任务 | 合并/review 成本；Agent 间不协商 |
| CrewAI Crew | Agent + Task | sequential 或 hierarchical manager | 任务输出作为 context；manager 验收 | 由工具/环境决定 | checkpoint/replay | SOP 明确、角色固定的流程 | 流程偏 rigid；manager 瓶颈 |
| AutoGen AgentChat | Agent + Team | GroupChat / Selector / Swarm / Magentic-One / GraphFlow | 共享消息上下文或 handoff | 由工具/环境决定 | 可序列化状态 | 研究型多 Agent、复杂编排 | 概念多、调试难、共享上下文易膨胀 |
| LangGraph | 图节点 | Supervisor / Swarm / Router / 自定义图 | 状态图 + handoff + 工具 | 由节点实现决定 | 图状态/checkpoint | 需要显式控制和可观测性的生产流程 | 工程量大；图复杂后难维护 |
| A2A | 跨进程 Agent | Client Agent ↔ Remote Agent | Task / Message / Artifact，HTTP JSON-RPC | 远程黑盒 | Task 生命周期 | 跨厂商/跨机器互操作 | 不是内部团队运行时；协议开销 |

---

## 5. “Agent 现象”：为什么团队不是免费午餐

这一节解释多 Agent 系统里反复出现的现象，也是我们设计时要对抗的东西。

### 5.1 上下文是稀缺资源，不是越大越好

- 每个子 Agent 都有独立上下文，能并行处理更多信息；但子 Agent 看不到彼此的隐式决策，容易做出不一致的选择。
- 共享上下文能保持一致，但会让每个 Agent 都背着越来越长的历史，context rot、成本、延迟都会上升。
- 压缩（compaction）是必要手段，但压缩本身会丢信息；Cognition 甚至建议专门训练一个“压缩历史”的模型。

**设计含义**：不要默认“把所有上下文复制给所有 Agent”。要么共享关键决策记录（任务板/artifact），要么让子 Agent 只做定义良好的只读任务。

### 5.2 token 放大是结构性的

Anthropic 的数据：Agent 约 4× chat，多 Agent 约 15× chat。Claude Code 也明确说 Agent Teams 显著更贵，每个队友都是独立实例。

**设计含义**：团队规模不是越大越好；3-5 个通常比 10 个更划算。模型要分层：Lead 用强模型，Scout 用便宜模型，Reviewer 用强模型，Implementer 用 coding 模型。

### 5.3 错误会复合，验证必须独立

Agent 是有状态的，跑很多轮；一个小失败可能让整条轨迹跑偏。Anthropic 的经验是需要 durable execution、checkpoint、retry、trace。Claude Code 的实践是任务状态可能滞后，队友可能忘了标记完成；MAST 把“任务验证”单列为一类失败。

**设计含义**：不要让实现者自己宣布“完成”；要有独立的 Verifier / 测试 / diff review。任务板上的 `completed` 只是声明，不是证据。

### 5.4 动作携带隐式决策

Cognition 的核心论点：一个 Agent 改了命名、错误处理、视觉风格，这些决策如果没被另一个 Agent 看到，另一个 Agent 就会做出冲突的选择。人类可以靠开会解决，Agent 目前的长上下文主动协商能力还不够。

**设计含义**：写代码的并行度要低；如果并行，必须把“关键决策”写进共享 artifact（ADR、接口契约、风格指南、任务描述），并在合并前 review。

### 5.5 协调开销会吃掉并行收益

Claude Code 的实践：更多队友意味着更多消息、任务协调、冲突和 token；超过某个点，收益递减。DSH 也把 Team 定位为“需要共享任务跟踪时才用”，普通子 Agent 够用就别开。

**设计含义**：先问“这个任务真的能并行吗？”不能并行就用单 Agent；能并行但写冲突大，就用 worktree 或干脆串行。

### 5.6 持久化很难，但很重要

DSH 花了很多篇幅在 durable：消息先落盘、任务快照、revision、恢复邮箱、投影重放。Claude Code 用文件邮箱和任务目录，也遇到 session resumption、任务状态滞后、关闭慢等问题。

**设计含义**：如果只是短任务，别一上来做 exactly-once 消息系统；先把任务账本和 artifact 持久化，运行中的 Agent 视为可中断、可重试。等真的需要跨重启长团队，再补 mailbox 的 durability。

### 5.7 提示词/工具门控会破坏缓存

DSH 文档明确说 Team 插件加载/卸载会改系统提示和工具列表，使缓存前缀失效；切换 Team 会追加 runtime-context 快照。Claude Code 开启 Team 也会改变“命名子 Agent”的行为。

**设计含义**：任何 Team 开关都要当成“prompt schema 变更”处理：固定 policy 文本、把动态任务放进工具结果而不是系统提示、切换时追加一条可见的上下文快照、在轨迹里记录 prompt/tool 增删。

### 5.8 安全边界：队友消息是不可信输入

Claude Code 文档明确说：Agent 之间的消息不能代替用户回答权限提示；auto mode 会把“另一个 Agent 转述的批准”当成不可信输入，并对 `SendMessage` 做审查。

**设计含义**：不要让消息拥有权限；权限只来自用户/配置。队友消息可以建议，但不能授权。写操作、删除、push、发布这些高风险动作仍然要人拍板。

### 5.9 可观测性是刚需

Anthropic 提到，多 Agent 的调试需要 full production tracing，监控决策模式和交互结构；DSH 后来在轨迹里显示系统指令更新和工具增删；Claude Code 有 agent panel、task list、transcript。

**设计含义**：Team 模式必须能看到：谁在跑、任务状态、token、改了哪些文件、消息记录、提示词/工具变化。没有这些，用户只会觉得“它怎么突然变笨了”。

---

## 6. OPT Harness 的现状与差距

### 6.1 现状

- OPT Harness 是官方 OpenCode 之上的自有 Web UI；按 ADR 0001，只通过公开 HTTP API 交互，不修改官方 Server。
- 本仓库已对齐 OpenCode **2.5.1**（2026-12-09 的最新 release）。
- 官方 OpenCode 提供：primary/subagent 模式、后台子 Agent、空闲回报、`experimental.subagent_depth`、按 Agent 配权限/模型、子会话树。
- 我们的 UI 已经消费子 Agent 会话：侧栏导航、时间线子 Agent 卡片、活动胶囊、模型/供应商提示等。
- 我们的自定义插件 `plugins/harness-modes` 注册了“极简模式”“创造模式”两个 primary agent；没有 Team 相关插件。
- 没有共享任务板、没有模型可用的成员邮箱、没有按会话的 Team 模式、没有 Team 面板。

### 6.2 差距表

| 能力 | OpenCode 2.5.1 | DSH Team | OPT 现状 |
| --- | --- | --- | --- |
| 主子 Agent | 有 | 有（Team 复用） | 有（官方能力 + UI） |
| 子 Agent 后台运行 | 有（v2.3.0 起默认） | 有 | 有 |
| 子 Agent 嵌套 | `subagent_depth` 实验性，默认 1 | 任意深度 | 默认 1，可配置 |
| 共享任务板 | 无 | 有（DAG + CAS） | 无 |
| 成员邮箱 | 无 | 有（子 Agent 消息） | 无 |
| 按会话 Team 开关 | 无 | 有 | 无 |
| Team 提示词/工具门控 | 无 | 有 | 无 |
| Worktree 隔离 | 有 worktree 能力，子 Agent 默认共享 | 无（共享 checkout） | 有基础，未用于子 Agent |
| Team UI | 只有子 Agent 树 | 成员 + 任务面板 | 只有子 Agent 树 |
| 轨迹显示 prompt/tool 变化 | 有轨迹，未必有 Team 维度 | 有（0.2.3-alpha.3） | 有轨迹，可扩展 |

### 6.3 OpenCode 最新版到底多了什么

一句话：**多了“更好用的子 Agent”，没多“Agent Team”。**

具体：

- v2.3.0：子 Agent 默认后台，空闲回报；父 Agent 可以继续工作。
- v2.3.1：子 Agent 的权限提示、嵌套权限元数据等修复。
- v2.4.2：移动会话会带着子 Agent 一起移动；子 Agent 会话显示父会话的侧栏。
- v2.4.6：自动化子 Agent 可指定模型；活动胶囊显示供应商/模型/effort。
- v2.5.1：模型/Agent picker 跟随其他客户端；这是最新版。
- `experimental.subagent_depth`：默认 1；要嵌套就调大，但仍是实验性。
- `action: "subagent"`：可以限制某个主 Agent 能启动哪些子 Agent。

所以，如果你问“OpenCode 最新版是否为这样的主子 Agent 提供了额外能力”，答案是：**执行层能力有显著增强，协调层能力没有。** 它把“子 Agent 作为后台工人”做扎实了，但没有“团队任务板/邮箱/Team 模式”。

---

## 7. 我们需不需要做？先看任务形状

### 7.1 一个简单的判断矩阵

| 任务形状 | 推荐 | 理由 |
| --- | --- | --- |
| 可并行、读多写少、结果可验证（调研、PR 评审、测试补充、日志排查） | **Team / 并行子 Agent** | 上下文隔离收益大，写冲突小，验证容易。 |
| 可并行、但要写同一仓库（多模块重构、批量迁移） | **Worktree 隔离 + 有限并行** | 并行有收益，但必须隔离和合并；Lead 做集成。 |
| 强顺序、共享上下文（修一个 bug、改一个函数、调一个交互） | **单 Agent + 只读子 Agent** | 多 Agent 会制造隐式决策冲突，协调开销大于收益。 |
| 高风险、不可逆（发布、删除、迁移生产数据） | **单 Agent + 人工门禁** | 不能让队友消息代替审批。 |

### 7.2 四个选项

**A. 保持现状：只用官方主子 Agent。**
- 成本：0。
- 适合：大多数日常编码；只读调研/评审也能用子 Agent。
- 缺点：没有共享任务板/邮箱；多 Agent 协作靠 Lead 自己记，复杂任务容易漏。

**B. 采用 `opencode-smart-subagents`。**
- 成本：1-3 天兼容性验证 + 包装。
- 收益：父子双向消息、`ask_parent`、peer 消息、批量、worktree 隔离、apply/merge。
- 风险：它替换内置 `subagent` 工具，依赖 OpenCode 内部路径；升级 2.5.x/2.6 时要逐项复查。它也没有共享任务板/Team UI。

**C. 自研轻量 Team Lite。**
- 成本：约 2-4 周做 v0（取决于 UI 和持久化），后续维护。
- 收益：完全贴合 OPT 的 UI/交互；任务板、提示词门控、轨迹可视化可以做得很清楚；不替换官方 runtime。
- 风险：需要设计协议、持久化、权限；做大了会变成 DSH 那套复杂度。

**D. 完整克隆 DSH Team。**
- 成本：6-10+ 周，持续维护。
- 收益：durable 任务板、邮箱、任意深度、成熟设计。
- 风险：DSH 自己还是实验性；共享 checkout/无 worktree/无自动释放等限制会一起继承；和官方 OpenCode 的子 Agent 生命周期打架；不符合“最省事”的原则。

### 7.3 我的建议

**选 C，但把范围压到“Team Lite”，并且先做只读场景。** 具体：

1. **不替换官方 `subagent` 工具**。继续用官方子 Agent 做执行；插件只加“协调层”（任务、消息、状态、UI）。
2. **第一版只做只读团队**：Scout（调研）+ Reviewer（评审）+ Lead（汇总）。不写代码，所以没有合并冲突，能快速验证“团队是否真的提升质量/速度”。
3. **第二版再加 worktree 写手**：Implementer 在独立 worktree 里改，Lead 合并；仍然保持“一个写手一个文件集”。
4. **不做到任意深度**：扁平团队，Lead + 3-5 个 specialist；嵌套深度保持 1。Claude Code 也明确不嵌套 Team，DSH 的任意深度是能力，不是建议。
5. **不做完整邮箱**：先用官方后台回报 + 一个 `ask_lead` 阻塞问题工具；等出现“必须中途 steer”的真实需求，再加 `send_message`。
6. **任务板先用文件，不上数据库**：`.opt/team/<rootSessionID>/tasks.json` + 文件锁 + revision；单机单人足够，透明可调试。等多人/多进程再换 SQLite。
7. **提示词变更必须可见**：Team 开关只改三样——`team:policy` 固定段、任务工具、子 Agent 的汇报指令；在 UI 里显示“本次切换改了什么”，并在轨迹里记一行。不要静默改提示词。
8. **先做兼容性验证**：如果 `opencode-smart-subagents` 在 2.5.1 上稳定，可以直接复用它的消息/worktree 能力，把我们的精力放在任务板和 UI 上；如果不稳定，再自研最小子集。

---

## 8. 建议的 OPT Team 组织方式（Team Lite）

### 8.1 角色：1 个 Lead + 3 类 Specialist + 1 个 Verifier

| 角色 | 类型 | 职责 | 写权限 | 输出 |
| --- | --- | --- | --- | --- |
| **Lead** | primary agent | 理解目标、拆任务、维护任务板、整合结果、和用户对话 | 唯一可以写主 checkout 的 Agent | 计划、任务、最终答复 |
| **Scout** | subagent（read-only） | 调研代码/文档/外部资料，回答具体问题 | 无 | findings + 证据（file:line / URL）+ 置信度 |
| **Reviewer** | subagent（read-only） | 按镜头评审 diff：正确性、安全、性能、测试 | 无 | 按严重度排序的 findings |
| **Implementer** | subagent（worktree） | 在独立 worktree 实现一个任务 | 只能写自己的 worktree | 分支/commit + 测试结果 + 变更说明 |
| **Verifier** | subagent（read-only 或独立 worktree） | 独立复现、跑测试、检查 acceptance | 无（或只读） | 通过/失败 + 证据 + 未覆盖风险 |

原则：

- **Lead 不实现**，至少不在等队友时实现；它的工作是计划、协调、集成、验收。
- **Scout/Reviewer 只读**，不要给它们写权限；只读任务最容易并行，也最安全。
- **Implementer 必须隔离**；一个 worktree 只归一个 Implementer。
- **Verifier 不能是实现者本人**；它要独立跑测试/复现。
- **一个人可以有多顶帽子，但同一任务不能既写又验**。

### 8.2 拓扑：星型，不是网状

第一版用**星型拓扑**：

```
User
  │
Lead（唯一主写手 / 唯一对用户）
  ├── Scout A（只读）
  ├── Scout B（只读）
  ├── Reviewer（只读）
  └── Implementer（worktree）── Verifier（独立）
```

不要一上来做 peer-to-peer mesh。原因：

- 星型把“隐式决策冲突”收敛到 Lead；
- 消息量可控，不会出现队友互相刷屏；
- 权限边界清楚：只有 Lead 能合并、能对用户；
- 失败时容易定位：是任务没拆好、Scout 证据不足、还是 Implementer 跑偏。

如果以后真的需要队友协商，再加“Reviewer 之间可以互相 challenge”的受控通道，而不是全联通。

### 8.3 任务契约：每个任务必须能独立验收

建议任务字段：

```json
{
  "id": "task-3",
  "subject": "检查 auth 中间件的 token 刷新路径",
  "description": "只读。确认 refresh token 过期时是否会无限重试。",
  "owner": "scout-auth",
  "status": "in_progress",
  "blockedBy": ["task-1"],
  "writeScopes": [],
  "acceptance": "给出 file:line 证据；明确结论；列出未验证的假设",
  "artifact": ".opt/team/<root>/artifacts/task-3.md",
  "revision": 2
}
```

规则：

- 每个任务必须有 **goal、inputs、output、acceptance、write scope**；
- 只读任务 `writeScopes` 为空；写任务必须声明路径前缀；
- 任务太大就拆；Claude Code 的建议是“一个函数、一个测试文件、一次评审”这种粒度；
- 任务板只放“需要跨 Agent 跟踪”的任务，不要把 Lead 的私人 TODO 全塞进去；
- 任务完成必须有 artifact/证据，不能只写 `completed`。

### 8.4 消息契约：少而结构化

第一版只允许三种消息：

1. **result（结果）**：子 Agent 正常结束，返回结构化结果；
2. **question（问题）**：子 Agent 遇到阻塞，向 Lead 提问，结束当前回合等回答；
3. **blocker（阻塞）**：子 Agent 发现无法继续，报告原因和建议。

结果建议包含：

```json
{
  "taskId": "task-3",
  "status": "completed",
  "summary": "refresh token 过期会重试 3 次后失败，不会无限重试。",
  "evidence": ["src/auth/refresh.ts:42-61", "test/auth/refresh.test.ts:18"],
  "confidence": "high",
  "openQuestions": ["生产环境的 retry 配置是否不同？"],
  "artifacts": [".opt/team/<root>/artifacts/task-3.md"]
}
```

不要第一版就做：

- 队友之间自由聊天；
- 广播；
- 大量进度更新；
- 让消息携带权限批准。

原因：消息越多，token 越贵，冲突越多，越难审计。DSH 也明确说“任务变化不会自动发消息/唤醒，需要显式 `send_message`”；Claude Code 的邮箱也是点对点，不是群聊。

### 8.5 提示词与开关：把“改了什么”做成产品能力

Team 模式按根会话开关，默认关闭，只有根会话能切。切换时：

- **增加** `team:policy` 固定段（角色、任务板、写范围、等待规则）；
- **增加** 任务工具（`team_task_create/list/get/update`）；
- **修改** 子 Agent 身份上下文：Team 开启时，不再要求“完成后发一份自包含结果”，改为“用任务板/结果契约”；
- **不把任务列表塞进系统提示**：任务通过工具结果返回，保持前缀稳定；
- **追加一条可见的 runtime-context 快照**：告诉模型“Team 模式已开启/关闭”；
- **在轨迹里记录**：`team mode on`、增加了哪些工具、提示词哪一段变了、缓存前缀是否失效。

这直接回应你注意到的 DSH 现象：**开关会改提示词，是因为它改的是 Agent 的能力边界和协作契约。** 我们能做得更好的一点是：不让用户猜，直接把 delta 展示出来。

### 8.6 UI：团队面板 + 提示词差异查看器

建议两个界面：

1. **Team 面板**（侧栏或会话内）：
   - 成员列表：名字、角色、状态（running/idle/inactive）、模型、token；
   - 任务板：按状态分组，显示 owner、依赖、写范围、acceptance；
   - 点击任务/成员跳到对应子会话；
   - 阻塞/失败高亮；
   - 预算条：并发数、token、wall clock。

2. **Prompt/Tool Delta 查看器**：
   - 切换 Team 时显示“本次变更”：新增 `team:policy`、新增 4 个工具、子 Agent 汇报指令移除；
   - 轨迹里可回看“当时生效的提示词和工具”；
   - 这既是对用户的解释，也是调试工具。

DSH 的轨迹已经在做类似的事；OPT 的轨迹视图是现成的，扩展成本不高。

### 8.7 护栏

- **并发上限**：默认 3，最多 5；超过就排队。
- **深度上限**：1；不允许队友再开队友。
- **写入隔离**：只读任务共享 checkout；写任务必须 worktree。
- **权限**：Scout/Reviewer 禁 edit/shell；Implementer 只能在自己的 worktree 写；Lead 才能合并。
- **人工门禁**：计划审批（高风险任务）、合并审批、删除/发布/push 等不可逆操作。
- **预算**：每个 Team 设 token/时间上限；超限暂停，不是静默继续。
- **停止开关**：一键停止所有队友，保留任务和 artifact。
- **安全**：队友消息视为不可信输入；消息不能授权权限；高风险工具仍然走用户审批。

### 8.8 路线图

**Phase 0：基线测量（1-2 天）**
- 选 5 个真实任务：2 个 PR 评审、1 个 bug 假设调查、1 个跨模块调研、1 个小功能。
- 用现在的单 Agent + 子 Agent 做一遍，记录：时间、token、人工干预、返工、缺陷。
- 同时做 `opencode-smart-subagents` 在 2.5.1 的兼容性 spike。

**Phase 1：只读 Review Team（约 1 周）**
- 角色：Lead + 2-3 个 Reviewer/Scout。
- 任务板：文件 + revision；只读任务。
- UI：Team 面板 + Prompt Delta。
- 成功标准：在 PR 评审上，比单 Agent 多发现至少 1 个真实问题，且 token ≤ 2×；否则回退。

**Phase 2：并行调研 + 竞争性假设（1-2 周）**
- 多个 Scout 并行调查不同假设；Lead 汇总；Reviewer 互相 challenge。
- 仍然不写代码。
- 成功标准：调查时间下降 ≥ 30%，结论质量不降。

**Phase 3：Worktree Implementer（2-3 周）**
- 每个 Implementer 一个 worktree；Lead 合并；Verifier 独立验证。
- 只允许低耦合、文件集不重叠的任务。
- 成功标准：合并冲突率低、返工率不升、测试通过率不降。

**Phase 4：按需补消息/持久化**
- 只有出现“必须中途 steer”或“跨重启长团队”的真实需求，才加 mailbox/durable。
- 否则保持“官方后台回报 + 任务板 + ask_lead”就够了。

### 8.9 成功指标

- **速度**：任务 cycle time（从开始到可合并）。
- **成本**：每 accepted change 的 token；cache hit rate。
- **质量**：返工率、review 发现率、缺陷逃逸率、测试通过率。
- **协调**：人工干预次数、消息数、任务状态滞后次数、合并冲突数。
- **体验**：用户是否需要频繁查看队友；是否能理解“为什么它这么做”。

**Kill criteria（止损线）**：

- 同样质量下，token 超过单 Agent 的 3×；
- 10 个任务里没有可复现的速度/质量提升；
- 协调开销（消息、任务维护、人工干预）超过总时间的 30%；
- 合并冲突/返工明显上升。

达到任意两条，就退回“单 Agent + 只读子 Agent”。

---

## 9. 需要你确认的问题

这些问题会改变上面的设计，建议一个一个来：

1. **第一优先场景**：你要的 Team 是先解决“只读的调研/评审”，还是直接上“并行写代码”？我建议先只读，因为验证快、风险低。
2. **使用者形状**：是“你一个人指挥多个 Agent”，还是“多人共享同一台 OPT Harness / 同一个项目”？后者要加用户身份、任务归属和并发控制。
3. **第三方插件接受度**：能不能接受 `opencode-smart-subagents` 这种贴着 OpenCode 内部实现的插件？还是宁愿自研、只依赖公开插件 SDK？
4. **预算**：每个任务能接受多少 token 放大？2×、3× 还是 5×？这决定团队规模和模型分层。
5. **UI 优先级**：先做 Team 面板，还是先做 Prompt/Tool Delta 查看器？我倾向先做 Delta，因为它直接解释“开关为什么改行为”，也是调试基础。

---

## 10. 来源

**DSH**
- Agent Teams 子系统：<https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/subsystems/agent-team.md>
- Team 包说明：<https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/team/agent-team/README.md>
- Task 工具与 `team:policy`：<https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/team/tool-agent-team/README.md>
- 子 Agent 控制与身份上下文：<https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/subagent/tool-subagent-control/README.md>
- 身份上下文源码（Team 开关移除汇报指令）：<https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/subagent/tool-subagent-control/src/index.ts>
- 按会话选择 Team：<https://github.com/deepseek-ai/deepseek-harness/blob/master/.agents/notes/implemented/architecture/2026-10-20-session-team-mode.md>
- 升级指南（`/team on|off` 移除、菜单开关）：<https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/upgrade-guide/v0.2.1-rc.2/session-team-mode/guide.md>
- 子 Agent 子系统：<https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/subsystems/subagent.md>
- Release v0.2.2-rc.2（具名/多层 SubAgent、按会话 AgentTeam）：<https://github.com/deepseek-ai/deepseek-harness/releases>
- Release v0.2.3-alpha.3（轨迹显示系统指令/工具增删）：<https://github.com/deepseek-ai/deepseek-harness/releases>

**Claude Code**
- Agent Teams 官方文档：<https://code.claude.com/docs/en/agent-teams>
- Subagents 官方文档：<https://code.claude.com/docs/en/sub-agents>

**OpenCode**
- Agents 文档：<https://opencode.ai/docs/agents/>
- Config 文档（`experimental.subagent_depth`）：<https://opencode.ai/docs/config/>
- Release v2.3.0（后台子 Agent 默认）：<https://github.com/anomalyco/opencode/releases/tag/v2.3.0>
- Release v2.5.1（最新）：<https://github.com/anomalyco/opencode/releases/tag/v2.5.1>
- `opencode-smart-subagents`：<https://github.com/shariqriazz/opencode-smart-subagents>
- `opencode-agent-tree`：<https://github.com/beremaran/opencode-agent-tree>

**Cursor / Codex**
- Cursor 2.0 changelog（8 个并行 Agent、worktree/远程隔离）：<https://cursor.com/changelog/2-0>
- Cursor Agents Window：<https://cursor.com/docs/agent/agents-window>
- Cursor Subagents：<https://cursor.com/docs/agent/subagents>
- Codex Subagents 文档：<https://developers.openai.com/codex/multi-agent>
- Codex Worktrees：<https://developers.openai.com/codex/environments/git-worktrees>

**框架与协议**
- CrewAI Crews：<https://docs.crewai.com/en/concepts/crews>
- AutoGen AgentChat：<https://microsoft.github.io/autogen/stable/user-guide/agentchat-user-guide/index.html>
- AutoGen Magentic-One：<https://microsoft.github.io/autogen/stable/user-guide/agentchat-user-guide/magentic-one.html>
- LangGraph Multi-agent：<https://docs.langchain.com/oss/python/langchain/multi-agent>
- A2A Core Concepts：<https://a2a-protocol.org/latest/topics/key-concepts/>

**研究与观点**
- Anthropic, “How we built our multi-agent research system”（2025-06-13）：<https://www.anthropic.com/engineering/multi-agent-research-system>
- Anthropic, “Building effective agents”（2024-12-19）：<https://www.anthropic.com/engineering/building-effective-agents>
- Cognition, “Don’t Build Multi-Agents”（2025-06-12）：<https://cognition.com/blog/dont-build-multi-agents>
- Cemri et al., “Why Do Multi-Agent LLM Systems Fail?”（MAST, arXiv:2503.13657）：<https://arxiv.org/abs/2503.13657>
