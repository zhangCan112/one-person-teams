# 团队模式（Team Mode）架构设计 · 讨论稿

> 日期：2026-12-18。状态：P0 设计已确认；P1 服务端核心（`plugins/team-mode`）与 P2 最小 UI（`apps/gui-plugins/src/team-mode`，入口在 composer 底部控制行并覆盖新会话草稿）已实现，见 §5.1；Agent 团队工作台（原 Agent Team Tab 合并进 `team-mode`，看板 + 团队/会话树、仅团队模式会话显示）已实现，见 [UI 设计说明 §4](team-mode-ui-design.md)；P3 worktree 接口待后续。
> 背景与依据：[DSH Agent Team 业务逻辑与实现研究](dsh-agent-team-study.md)、[Agent Team 调研](agent-teams-research.md)、[上下文分叉编排](context-fork-orchestration.md)、[ADR 0001](adr/0001-hard-fork-web-ui-public-api-only.md)、[ADR 0003](adr/0003-custom-plugins-under-plugins.md)。
> 配套 UI 原型：[docs/prototypes/team-mode/index.html](prototypes/team-mode/index.html)（静态原型，直接浏览器打开）；[UI 设计说明](team-mode-ui-design.md)；[架构框架图 HTML](prototypes/team-mode/architecture.html) / [PNG](prototypes/team-mode/architecture.png)。

## 0. 第一版目标与边界

**目标：把 DSH Agent Team 的核心模式抄过来并走通，默认不分配 worktree，但接口/方法预留按需分配独立 worktree 的能力。**

v1 范围：

- **会话开始前选择的团队模式**：默认关闭；用户在根会话**开始前**手动决定是否开启（详见 §0.2）；会话开始后锁定只读，不能强行开启（同样不再改变已选模式）；选择持久化。
- **持久化共享任务板**：任务快照、revision CAS、任务 DAG、owner、reassign、删除 tombstone、建议性 writeScopes 与重叠提示。
- **四个任务工具**：`team_task_create` / `team_task_list` / `team_task_get` / `team_task_update`。
- **标准子 Agent 控制工具**：`subagent_fork`、`send_message`、`wait_agent` 也要做（属标准委派/控制能力，像 DSH 一样不随团队模式开关隐藏；详见 §0.1）。其中 `subagent_fork` 归 `TeamDelegation`，`send_message` / `wait_agent` 归 `TeamControl`。
- **`team:policy` 系统提示词注入**：固定文本、同树成员一致；仅对开始前选定团队模式的会话生效，从其第一条请求起就生效。
- **可选 worktree 分配接口**：默认不分配；领域方法、RPC、持久化字段与 UI 入口先留好，真正「分配后怎么合并」后续再研究。
- **Web UI**：当前阶段只做 composer 底部控制行（新建会话草稿与已有会话同位置）的团队模式开关与「查看提示词变更」入口（开关仅会话开始前可选，开始后只读）；具体 Tab 展示后续讨论，见 [UI 设计说明](team-mode-ui-design.md)。

v1 非目标：

- 不自动合并 worktree、不自动处理合并冲突、不做决策日志/事实核验合并。
- 不替换官方 OpenCode 子 Agent runtime；不修改官方 Server 或数据库。
- 不做跨进程 durable mailbox、自动 owner 释放、任务变化自动唤醒。
- 暂不做 `list_agents` / `interrupt_agent`（按需后续补）；不做任意深度团队，沿用官方子 Agent 深度/容量配置；团队默认扁平。

### 0.1 先说明：`wait_agent` 是做什么的

DSH 的 `wait_agent` **不是「等某个子 Agent 跑完」的阻塞式任务查询，也不是轮询 Agent 状态**。它等待的是**调用者自己的下一步 inbox 是否出现新输入**：

- **会结束等待的输入**：其他 Agent 通过 `send_message` 发来的消息、子 Agent 的完成通知、用户 steer/新消息。
- **不会结束等待的**：`team_task_*` 任务变化、其他 Agent 的状态变化、不相关的 inbox、排队到下一轮的普通消息（不触发当前 wait）。
- 若调用者已有 pending 输入，立即返回 `{ timedOut: false }`；否则阻塞到新输入到来或超时（默认 30 秒，可设 10 秒–1 小时），超时返回 `{ timedOut: true }`。
- 它**不消费输入、不启动任何 Agent**；返回后，输入由正常 Agent 循环在下一步交付给模型。
- 它解决的是「Lead 发完 `send_message` 后怎么等回复」：可以在一个工具调用里等到队友的下一封消息/完成通知，而不必结束回合、sleep 或反复轮询；任务板变化仍需显式 `send_message` 才会唤醒。

在 OPT v1 中，`TeamControl` 负责这套 inbox + waiter 机制：`send_message` 负责把消息写入目标 inbox 并通过官方会话接口投递/唤醒；`wait_agent` 只观察调用者自己的 inbox 并带超时等待。`subagent_fork` 属于 `TeamDelegation`，创建继承父已完成上下文的 fork 会话；**注意 `session.fork` 出来的是平级 fork（`parentID = null`、只有 `fork = { sessionID, boundary }`），不是官方子 Agent**，因此 fork 成员的深度/并发/生命周期、完成通知、成员归属都必须由 `TeamDelegation` / `TeamControl` 自己管理（详见 §2.7 与 §6）。

### 0.2 团队模式的生效时机：会话开始前选择，开始后冻结

按用户确认的约束，团队模式不是会话中的动态开关，而是**会话开始前的启动选项**：

- **默认关闭**；只有用户可以在根会话开始前手动选择开启或关闭。模型不能用提示词/工具自行打开。
- **会话开始后锁定只读**：一旦根会话开始（已有用户消息/首次模型请求/首次 turn，具体判定在实现时对齐官方会话状态），`setStartMode` 等写操作一律拒绝并返回 `TEAM_MODE_LOCKED`；不能强行打开，也不能中途关闭/切换。（本设计按「开始后完全冻结」处理；若以后只想禁止开启、允许关闭，再单独放宽。）
- **为什么**：团队模式决定 system prompt（`team:policy`）和工具集合；在会话开始前选定，能保证第一条请求就带着完整、稳定的前缀，避免会话中途切换导致的工具消失/出现、缓存重建与模型困惑。
- **会话尚未创建时的交接**：新会话草稿页没有会话头部，团队模式开关放在 composer 底部控制行（与 Build/模型/Max 同排）；选择保存在 GUI 插件的全局草稿存储中。首条消息提交时，内置 `BuiltinPromptGate` 在官方创建根会话后、首条 prompt 发出前调用 `TeamRpc.snapshot` 确认尚未选择/未锁定，再调用 `setStartMode` 落盘 `team/<rootSessionID>/mode`（gate 限时 1 秒，失败不阻塞发送，会话按关闭处理）。P1 已实现 `ctx.session.hook("prompt")` 接纳时锁定 + `context/compaction/generate` 首请求锁定 + `session.execution.started` 兜底三层，并在 prompt hook 里同步标记 started 关闭 root 解析 await 期间的 `setStartMode` 竞态。
- **没有中途撤回**：已开启的会话不会因为切换开关而移除 policy/工具（因为开关已不可写）；`team:policy` 从该会话第一条请求就在 system prompt 中，同树成员前缀一致。Prompt Delta 入口仍在开始前展示「开启团队模式会带来的变更」。

## 1. 架构约束

1. **官方 OpenCode 不改**：服务端能力只能来自自定义插件 `plugins/`（公开插件 SDK）或自有后端；Web UI 只通过公开 HTTP API 读会话数据、通过插件 RPC 读写团队数据。
2. **插件实例模型**：托管服务按 location 各建一套插件实例、共用 storage；RPC 可能落到任意实例（ADR 0003、`plugins/staged-goals/index.ts` 实测约定：RPC 带目录可落到会话所属实例）。因此团队状态必须放 storage，不能只放内存；每个键保持单写者纪律。
3. **插件 SDK 已核实的能力**（本地 `apps/plugin/src/effect/`）：
   - `ctx.session.hook("context")`：请求组装时可见/修改 `system`、`tools`、`messages`（已有 `harness-modes`、`proactive-compaction` 先例）。
   - `ctx.session.hook("fork")`、`session.get/create/prompt/synthetic/...`；`SessionDomain` **没有**暴露 `session.fork` 调用方法。
   - `ctx.tool.transform` / `ctx.tool.hook`：注册工具、按请求裁剪可见性。
   - `ctx.storage.get/set/remove/scan`、`ctx.rpc.register` + events、`ctx.event.subscribe`。
   - `ctx.worktree`：`create/remove/list`（来自 `WorktreeApi`）。
4. **`subagent_fork` / `send_message` / `wait_agent` 的 SDK 缺口**：
   - 官方公开 HTTP API 已有 `POST /api/session/{id}/fork`（本仓库 `apps/app/src/session/fork.ts` 已在使用），但插件 SDK 的 `SessionDomain` 没有 `fork` 调用方法；因此 `TeamDelegation` 需要通过适配层调用官方公开 HTTP API（优先由插件宿主/本地桥接完成；若插件进程无法直接访问官方 HTTP API，则按 ADR 0001 允许的路径在 UI 托管进程一侧加一个独立的小桥接/自有后端，只走官方公开 HTTP API）。这是 v1 必须先验证的技术风险。
   - `send_message` 可基于插件 SDK 的 `ctx.session.prompt` / `ctx.session.synthetic` / `ctx.session.interrupt` 与会话事件实现；`wait_agent` 需要一个插件进程内的 inbox + waiter 表与会话事件订阅。具体投递/唤醒细节需在目标版本上做兼容性 spike。
5. **前缀缓存敏感**：`team:policy` 与任务工具 schema 对同树成员保持一致；动态信息（任务列表、worktree 路径等）只走工具结果或追加在历史后的 runtime-context，不写进固定 system prompt 前缀。团队模式在会话开始前落定，不在会话中途改写前缀。
6. **模式写操作服务端强制**：`TeamDomain.setStartMode` 必须校验调用者是根会话且会话尚未开始；不能只依赖 UI 隐藏按钮，防止 RPC/插件调用绕过。

## 2. 总体框架图

```mermaid
flowchart TB
  subgraph OC["官方 OpenCode 托管服务（不改）"]
    LOOP["Agent Loop · Session · 官方子 Agent / Worktree 服务"]
    HOST["插件宿主<br/>context hook · tool transform · session/event<br/>storage · RPC · worktree"]
    HTTP["公开 HTTP API<br/>会话 / 消息 / 子会话树 / worktree"]
  end

  subgraph SRV["plugins/team-mode（自定义服务端插件，公开 SDK）"]
    RPC["TeamRpc<br/>snapshot · setStartMode（仅会话开始前）<br/>assignWorktree · changed 事件"]
    PROMPT["TeamPrompt<br/>根会话解析（成员表排除普通 fork）<br/>team:policy 注入 · 任务工具门控"]
    TOOLS["TeamTools<br/>team_task_create / list / get / update"]
    DELEG["TeamDelegation<br/>subagent_fork（session.fork + before: messageID）<br/>fork 成员记录 · 深度/并发/生命周期"]
    CONTROL["TeamControl<br/>send_message · wait_agent<br/>inbox · waiter · 完成通知"]
    DOMAIN["TeamDomain（深模块）<br/>模式校验（开始前锁定）· 任务状态机 · DAG<br/>CAS · 授权 · 派生视图"]
    STORE["TeamStore<br/>root 账本 · fork 成员索引 · inbox · revision"]
    WT["TeamWorktree（接口预留）<br/>默认关闭 · 只记录分配"]
    MEMBERS["TeamMembers<br/>根/后代 + 显式 fork 成员视图"]
  end

  subgraph UI["apps/gui-plugins/src/team-mode（内置 GUI 插件）"]
    PAGE["当前阶段：composer 底部控制行<br/>团队模式开关（仅开始前可选，开始后只读）<br/>查看提示词变更（具体 Tab 展示后续设计）"]
    TOPO["Agent 团队工作台（已合并进 team-mode，看板 + 会话树）"]
  end

  STORAGE[("插件 storage<br/>team/<rootSessionID>/mode · board · members<br/>team/<rootSessionID>/fork/<child> · inbox/<target> · worktree")]
  WTAPI["Worktree 服务"]

  PAGE -->|RPC 调用 + 事件订阅| RPC
  PAGE -->|只读会话 / 子会话数据| HTTP
  RPC --> DOMAIN
  TOOLS --> DOMAIN
  PROMPT --> MEMBERS
  PROMPT --> DOMAIN
  DELEG --> MEMBERS
  DELEG --> STORE
  CONTROL --> MEMBERS
  CONTROL --> STORE
  DOMAIN --> STORE
  DOMAIN --> MEMBERS
  DOMAIN -.->|可选能力| WT
  STORE --> STORAGE
  WT --> WTAPI
  HOST -.->|context hook / tool transform| PROMPT
  HOST -.-> TOOLS
  HOST -.->|工具执行 / 会话 API / 事件| DELEG
  HOST -.->|session API / 事件| CONTROL
  LOOP -.-> HOST
  HTTP -.-> UI
  TOPO -.-> HTTP
```

### 2.1 模块职责

| 模块 | 职责 | 不负责 |
| --- | --- | --- |
| **TeamDomain** | 唯一的业务规则入口：会话开始前模式锁定（`setStartMode` 仅根会话、仅未开始会话可写；开始后拒绝 `TEAM_MODE_LOCKED`）、任务创建/迁移、DAG 校验、CAS、owner/Lead 授权、reassign、派生 `ready` / `writeScopeWarnings`。所有调用者（工具、RPC）都过它。 | 不碰存储实现、不拼提示词、不懂 UI |
| **TeamStore** | 根会话级持久账本：统一读写 `team/<rootSessionID>/mode`、`board`、`members`、`fork/<child>`、`inbox/<target>`、`worktree`；按 root 串行化写操作；维护 revision；写失败给出「已生效但持久性未确认」语义 | 不决定状态能不能变 |
| **TeamPrompt** | 解析当前请求所属根会话（沿 `parentID` / fork 关系）；读取会话开始前锁定的模式：开启时在请求中注入固定 `team:policy`（metadata `source: "team:policy"`），关闭时从 `event.tools` 隐藏 4 个任务工具；`context`/`compaction`/`generate` 三个 hook 共用同一门控。会话开始后模式只读，不做中途切换 | 不放动态任务列表、worktree 路径等易变内容进固定前缀 |
| **TeamTools** | 注册 4 个任务工具（固定 schema、紧凑 JSON 结果）；执行前校验当前模式与调用者身份，委托 TeamDomain | 不重复实现授权/CAS |
| **TeamDelegation** | `subagent_fork`：调官方公开 `session.fork`（显式 `before: context.messageID`，切在发起工具调用的 assistant 消息之前）+ `prompt`；管理 fork 成员深度（v1 限 1 层）/并发/生命周期、显式成员记录与孤立会话清理；adapter 认证、超时、错误与失败降级 | 不把 fork 当作官方 `parentID` 子 Agent；不自动获得官方完成通知/Subagents 树归属；不改工具 schema |
| **TeamControl** | `send_message`（同树点对点消息，发送者写入正文，运行中/空闲/冷目标语义明确）、`wait_agent`（等调用者自己的下一步 inbox，带超时，不消费不启动）；维护自有 `team/<rootSessionID>/inbox/<target>` pending 与进程内 waiter 表；为 fork 成员自建完成通知并幂等去重 | 不碰任务板状态机；不负责 `subagent_fork` |
| **TeamMembers** | 解析 root 与官方 `parentID` 后代；**只有成员表中的 fork 才归入 Team**，普通用户 fork 绝不算 Team 成员也不是 Team root；派生成员视图（会话 ID、名称、角色、状态、模型、所属任务、可选 worktree 标记） | 不创建/替换官方子 Agent 工具；不靠 `parentID` 推断 fork 成员 |
| **TeamWorktree** | 预留接口：`assign(member, base?)`、`switch/clear`（后续）；v1 通过 `ctx.worktree` 创建/记录独立 worktree，默认不调用；只返回分配描述，不合并 | 不做合并、冲突解决、自动清理、默认分配 |
| **TeamRpc** | 面向 Web UI 的只读快照/事件 + 会前 `setStartMode`（会话开始后拒绝）+ 可选 worktree 分配；快照从 TeamDomain/storage 读，变更事件驱动 UI | 不承载模型任务状态机 |
| **Web UI（团队插件）** | 当前阶段只做 composer 底部控制行的团队模式开关（草稿与已有会话，开始后只读）与「查看提示词变更」；具体 Tab 展示（任务板/成员/拓扑等）后续讨论；复用现有公开 API 读会话数据 | 不直接写会话 storage、不直接调模型任务工具 |

### 2.2 关键数据模型

```text
TeamMode {
  rootSessionID: string          // 根会话 ID，同时是 teamId
  enabled: boolean               // 会话开始前由用户选定
  revision: number
  chosenAt: number               // 会话开始前写入时间
  lockedAt?: number              // 会话开始/首次请求时锁定；之后不可改写
  updatedAt: number
}

TeamTask {
  id: string                     // task-1, task-2 ...
  revision: number               // CAS 期望值
  subject: string                // ≤ 200
  description: string            // ≤ 16384（含验收标准）
  status: "pending" | "in_progress" | "completed" | "deleted"
  ownerSessionID?: string        // Session ID 是授权身份
  ownerName?: string             // 分配时的全名展示快照
  blockedBy: string[]            // DAG，无环、不能指向已删除任务
  writeScopes: string[]          // 工作区相对路径前缀，建议性
  updatedAt: number
}

MemberView {                     // 从官方会话数据 + Team 派生（P2/后续成员视图；P1 尚未进入 RPC 快照）
  sessionID, name, role, parentSessionID,
  status: "running" | "idle" | "inactive",
  model?, tokens?, currentTaskIDs: string[],
  workspace: { mode: "shared" | "worktree", path?, branch? }
}

WorktreeAssignment {             // v1 只存标记，后续接合并
  memberSessionID, path, branch, baseCommit?, repositoryRoot, assignedAt
}

InboxMessage {                   // send_message / 完成通知 / 用户 steer 的控制面记录
  id, rootSessionID, targetSessionID,
  senderSessionID?, senderName?, kind: "agent-message" | "completion" | "user",
  content, createdAt, deliveredAt?
}

ForkMemberRecord {               // fork 会话的显式归属，不能只靠派生
  childSessionID, rootSessionID, forkOfSessionID, boundaryMessageID,
  name, role?, depth: 1, executionGeneration, createdAt
}

TeamSnapshot {                   // P1 RPC 快照；members 视图待 P2/后续补充
  sessionID, rootSessionID, mode, tasks, worktrees, policyRevision, changedAt
}
```

> P1 实际持久化/视图类型定义在 `plugins/team-mode/src/types.ts`；任务视图额外派生 `ready` 与 `writeScopeWarnings`，`mode` 视图为 `{ enabled, locked, chosenAt?, lockedAt? }`。

### 2.7 Fork 成员语义与生命周期（关键差异）

- **平级 fork，不是官方子 Agent**：`session.fork` 产物 `parentID = null`，只有 `fork = { sessionID, boundary }`；没有官方子 Agent 的自动完成通知、`subagent_depth` 计数与官方 Subagents 树归属。`TeamDelegation` 必须自己管理深度（v1 限制 Team fork 深度为 1）/并发/生命周期，`TeamControl` 只从官方完成通知接收 fresh 子会话的通知；fork teammate 每次执行/续聊结束的完成通知要自己补（监听 idle/执行结束事件 → 读最后 assistant 结果 → 向父会话投递合成通知并唤醒；按执行周期/消息 ID 幂等去重；覆盖热重载、重启、多实例重复触发；父会话不存在时安全丢弃）。
- **切点显式**：工具执行上下文带 `messageID`，`subagent_fork` 显式传 `before: context.messageID`，避免复制当前 in-flight 响应或之后的父消息；boundary 不存在的错误要显式处理，不静默改变切点。adapter/桥接的认证、超时、错误和失败降级策略要定清楚；fork 成功但成员写入失败产生的孤立会话要清理。
- **显式成员表，不是“可重建派生映射”**：fork 会话不在 `parentID` 树里，必须写显式成员记录（`team/<rootSessionID>/fork/<childID>` 反向索引 + `team/<rootSessionID>/members`），且**在发送首条 prompt 之前**写入。`TeamPrompt` 只有成员表里的 fork 才解析回原 Team root；普通用户 fork 仍是独立根会话，不能继承 Team / 误判为 Team 成员。P1 已按此实现：`registerFork` 串行校验名称唯一/上限 8 后先写 fork 索引再写 members（失败回滚索引），HTTP fork 返回非平级或缺少官方 `fork` 指针时清理孤立会话并拒绝。
- **fork-notice**：官方会在复制历史之后注入 `<fork-notice>`，位置不破坏已复制前缀但内容可能与 teammate 角色冲突。策略二选一：保留并在任务 prompt 里补角色边界，或从子会话第一条请求起稳定过滤；**不要中途才过滤/改前缀**。
- **缓存复用是条件性的**：fork 首请求复用父前缀需要 `TeamPrompt` 把成员表内 fork 解析回原 Team root 并注入与父**完全相同**的 `team:policy` 和工具列表；agent/model（含 variant/effort）/permission 与父一致；不得把 fork 专属身份、角色说明、任务提示写进 system/tools 或复制历史之前，只追加在继承历史之后；不得因 fork 身份隐藏或改写工具 schema（能力限制放执行层）。v1 Team fork 深度限 1（二级 fork 的 affinity 会指向一级 fork，不再指原 root）。缓存命中按目标 provider 的 `cache.read/write` 指标验收，不写成保证。
- **`parentID = null` 的插件行为差异**：fork 会话会被 `pinpoint`、`goal`、`staged-goals`、`proactive-compaction` 当顶级会话处理（例如 fork teammate 能调这些原本只有根会话可用的能力）；要么接受，要么在执行层按成员身份拒绝，**不要用隐藏工具/改 schema 的方式**处理。反过来 `proactive-compaction` 对真正 `parentID` 子会话会隐藏 `compact_context`，所以 fork 成员不能依赖官方 `parentID` 语义。
- **存储与隐私**：fork 会复制完整历史（含附件），需要明确存储成本、清理策略与敏感内容边界。
- **上游迁移方向**：官方 PR #47576（`subagent(fork: true)` + `sessions.fork({ parentID })`）尚未合入 2.6.3；合入后 fork child 会重新变成带 `parentID` 的官方子 Agent，届时子会话相关插件差异与缓存问题需重新评估。

### 2.3 持久化布局（插件 storage）

插件 storage **不是按会话自动隔离的**，也不是官方会话删除时自动清理的：它是插件级、跨 location 实例共享的全局键值空间（ADR 0003）。因此 v1 统一使用 **root 前缀命名空间**，按根会话隔离并便于整树清理：

- `team/<rootSessionID>/mode`：`{ enabled, revision, chosenAt, lockedAt? }`（会话开始前写入，开始后锁定只读；写操作必须校验会话未开始）
- `team/<rootSessionID>/board`：`{ revision, nextTaskNumber, tasks }`（任务快照集；`maxTasks = 256` 不含 deleted）
- `team/<rootSessionID>/members`：显式成员记录（含 fork 成员；普通会话树成员可按官方数据刷新，**fork 成员不可靠派生**，必须在发送首条 prompt 之前写入）
- `team/<rootSessionID>/fork/<childSessionID>`：fork 成员反向索引 `{ rootSessionID, forkOfSessionID, boundaryMessageID, depth, executionGeneration }`，用于归属、depth=1 校验、完成通知去重与孤立会话清理
- `team/<rootSessionID>/inbox/<targetSessionID>`：按目标追加的消息/通知记录与 pending 标记（`send_message`、完成通知；支持 `wait_agent` 判断 pending）
- `team/<rootSessionID>/worktree`：按成员映射的 worktree 分配记录（v1 仅预留，不真正切换 cwd；因此 v1 的 `team:policy` 不写“分配 worktree 并在其中工作”的承诺）
- `team/<rootSessionID>/audit`（可选，P1 未实现）：最近 N 条模式/任务/分配变更，供 UI Delta/轨迹解释

**会话隔离与删除（明确实现契约）**：

- 所有键都必须带 `rootSessionID`（模型调用/UI RPC 先解析当前 session 所属 root，再读写对应前缀）；禁止使用无会话作用域的通用键。
- 插件订阅公开事件 `session.deleted`（参考 `plugins/goal-tool` 的用法），按 `location` 过滤与事件去重后：
  - 删除的是根会话：按 `storage.scan({ prefix: "team/<rootSessionID>/" })` 删除整个 Team 命名空间（mode/board/members/fork/inbox/worktree/audit），并取消该 Team 的进程内 waiter；
  - 删除的是成员子会话 / fork 子会话：删除它在 `members` 与 `fork` 的记录及对应 inbox 键，保留其余 Team 数据；
  - 删除失败或事件遗漏不阻塞官方会话删除；需要定期 housekeeping：扫描 `team/` 前缀，若根/成员会话已不存在则补清理。公开事件无回放，不能假设 `session.deleted` 必达。
- 插件 storage 的删除只清理 Team 元数据；真实 git worktree/分支、附件文件不在 store 内，按各自清理/保留策略另行处理（v1 worktree 只记录分配，不做自动删除）。
- 等待/调用在会话删除后收到取消或返回明确错误（如 `TEAM_SESSION_DELETED`），不要向已删除会话投递消息。

**关于「每个会话一个文件夹」**：

- 官方 OpenCode 的会话是服务端逻辑记录，没有对外承诺「每会话一个文件夹」；worktree 是代码 checkout 文件夹，不是会话目录。不要依赖或写入官方内部会话存储布局。
- Team 的关系状态（mode/board/members/fork/inbox/worktree/audit）天然按 **root 会话**聚合，映射成一个自己的文件夹是可行的：`<app-data>/teams/<rootSessionID>/...`（等价于当前 `team/<rootSessionID>/...` 前缀）。删除根会话 = 删整个文件夹，便于调试、备份和级联清理。
- 但**不建议放进项目 checkout 或任何 teammate 的 worktree**：checkout 会被 git 跟踪/清理、污染脏文件，多个 worktree 各有一份会分叉；Team 关系必须只有一份，位于 root 作用域。项目本地 `.opt/team/<rootID>/` 只在明确要求「仓库内可见」时考虑，并必须加入 `.gitignore`、接受仓库移动和隐私/清理成本。
- 若采用文件夹，需自建原子写（临时文件+rename）、per-root 单写者/锁、跨 location 实例可见性；它会替代 `ctx.storage` 账本（或作为自有后端/文件 adapter），需要重新评估 ADR 0003 的多实例与 RPC 路由约束。v1 默认仍用插件 storage 的 root 前缀；文件夹形态可作为自有后端/调试导出方案后续评估。

**存储膨胀与保留策略（防止无界增长）**：

- Team storage 只存协调元数据，**不存 fork 的完整 transcript / 工具输出 / 附件**（那些属于官方 OpenCode 会话存储）；但即使如此，若不做生命周期管理，`mode/board/members/fork/inbox/audit` 会随会话数、任务数、消息数单调增长。
- 上限：`maxTasks = 256`（不含 deleted）；`audit` 做环形缓冲（只留最近 N 条，如 200）；`inbox` 按目标限制消息数/字节数，已消费（delivered/acked）消息及时清理；`board` 的 tombstone 与历史 revision 在 checkpoint/归档时压缩，不无限保留每个旧快照。
- 清理三层：① `session.deleted` 事件按 root 前缀整树/成员删除；② 访问时/启动时 housekeeping：扫描 `team/` 前缀，对官方已不存在的 root/成员做孤儿清理（事件无回放兜底）；③ 卸载插件/长期不用时的数据保留策略需要用户可见（插件停用不会自动删数据，提供清理入口/说明）。
- 官方 `session.fork` 本身会复制完整历史（含附件），它带来的官方会话存储膨胀可能远大于 Team store；限制 Team fork 深度为 1、归档/清理旧会话，并实测官方存储增长（上游后续 PR 可能改善）。
- 验收：记录 Team storage 总键数/字节数、单个 Team 的 board/inbox/audit 大小，确认随会话删除与 housekeeping 能收敛，不超过设定上限。

**wait_agent / send_message 的 SDK 边界**：插件 SDK 没有 `inbox.list`；pending 只能由自有 `team/<rootSessionID>/inbox/<target>` 账本 + `prompt` hook + `session.inbox.enqueued/delivered` 事件维护。公开事件广播到全部 location 实例且无回放，需按 location 过滤并按事件/消息 ID 幂等去重。`send_message` 要把发送者写进消息正文（metadata 不进模型请求），并明确运行中/空闲/冷目标的 `steer` / `queue` 语义。文档/实现要写明保证边界：哪些输入能可靠唤醒、哪些可能因无回放/跨实例丢失。活跃 waiter 是插件进程内短期等待表，`wait_agent` 只观察调用者自己 inbox、不消费输入、不启动 Agent。

P1 已按上述边界实现 `TeamMailbox` + `TeamControl`：`send_message` 用 `ctx.session.prompt({ id, delivery: "steer", resume: true, text: "Message from <sender> (<sessionID>): ..." })` 写入目标并记 pending，失败回删；`wait_agent` 的 pending 来源是自有账本（消息/完成通知）与官方 `session.inbox.enqueued` 的 `user`/`synthetic` 项（进程内记到 `delivered/cancelled`）；等待者在内部串行登记后复查账本，避免 await 窗口漏事件。事件按 `(location, event.id)` 去重；事件缺 location 时按会话所在目录兜底，会话已读不到时放行交给幂等处理（覆盖 `session.deleted`）。限制：进程重启后内存 pending 与事件不重放会丢失（不承诺跨进程 durable）。

**写路径**：沿用 staged-goals 的实测约定——UI RPC 调用带 `directory`，落到会话所属 location 实例；根会话任务工具也运行在同一 location 实例；该实例用进程内 per-root 串行队列写 storage（每个键只有一个写者）。若未来出现跨 location/跨进程需求，再评估独立后端或事件日志。

**为什么不用官方 session 日志**：官方 OpenCode 是外部依赖，ADR 0001/0003 禁止往官方数据库写自定义记录；插件 storage 是公开 SDK 提供的唯一合法持久化通道。DSH 的「根会话日志 + 投影」在语义上保留（根级账本 + revision + 派生视图），实现换为 storage 账本。

### 2.4 `team:policy` 注入与缓存（核心机制）

1. **触发**：每次模型请求组装（`ctx.session.hook("context")`）时，`TeamPrompt` 解析 `sessionID → rootSessionID`，读取根会话在**开始前锁定的模式**（`enabled` + `lockedAt`）。
2. **开始前选定为开启的会话**：
   - 从该会话第一条请求起，在 system 系统中加入固定 `team:policy`（文本见第 4 节）；若 SDK 的 system 分段要求固定顺序，则固定在相同位置追加，保证 Lead、fresh 子 Agent、fork 子 Agent 得到完全相同的前缀。
   - 保证 4 个任务工具出现在 `event.tools` 中（schema 固定）。
   - 团队状态不往 system prompt 里塞任务列表；任务通过工具结果读取。
3. **开始前选定为关闭的会话**：
   - 4 个任务工具不出现在 `event.tools` 中，`team:policy` 不出现；会话开始后无法再打开，也没有中途开启/关闭的撤回通知。
   - 首次请求时若 `team/<rootSessionID>/mode` 尚未写入，视为关闭并锁定，后续 `setStartMode` 返回 `TEAM_MODE_LOCKED`。
4. **Worktree 信息**：固定 policy 只说明「默认共享 checkout，Lead 可按需分配独立 worktree」。具体某成员被分配的 worktree 路径/分支写入该成员的 runtime-context 或工具结果（追加在继承历史之后），不进入固定 system prompt。
5. **缓存**：因为模式在会话开始前落定，同会话内不会发生政策/任务工具的开关切换，不产生中途前缀缓存重建；首条请求新增 policy/schema 的 token 与 cache write 成本仍存在。fork 成员的首请求缓存复用是**条件性**的（见 §2.7），最终按 provider `cache.read/write` 指标验收。UI 的 Prompt Delta 在会话开始前展示「开启后会新增什么」。

> 注：`subagent_fork`、`send_message`、`wait_agent` 是标准委派/控制工具，像 DSH 一样**不随团队模式开关隐藏/显示**（团队模式只门控 `team:policy` 与 4 个 `team_task_*` 工具）。`list_agents` / `interrupt_agent` 暂不在 v1 清单；policy 文本只引用实际存在的工具与 Session ID 身份。
>
> **Hook 范围**：`session.context` 钩子只覆盖 primary 请求；`compaction` / `generate` 有独立 hook，若 policy/工具门控需要覆盖必须分别注册（P1 已注册 `context` / `compaction` / `generate` 三个 hook 共用 `TeamPrompt.apply`）。4 个任务工具必须以 `codemode: false` 的直接工具注册，才能在 `context` 钩子里按会话隐藏；execute 里仍须再次校验当前模式。此外 P1 还使用 `ctx.session.hook("prompt")`（事件字段 `{ sessionID, messageID, prompt, delivery }`）：在用户输入被接纳时同步标记 started 并调用 `lockIfNeeded`，与 `session.execution.started` 事件一起覆盖开始判定与锁定。

**缓存保持不变量（设计契约，需测试验收，不是口头保证）**：

1. fork teammate 通过显式成员表解析回原 Team root；普通用户 fork 不归入 Team。
2. `TeamPrompt` 对父会话与 fork 成员注入**完全相同**的 `team:policy` 与任务工具 schema；不因 fork 身份增加/隐藏/改写 system、工具或历史；能力限制只在执行层拒绝。
3. `subagent_fork` 使用 `before: context.messageID`；fork 专属信息（角色边界、任务书、worktree 状态）只追加在继承历史之后；`<fork-notice>` 的处理策略从首请求起稳定。
4. agent/model（含 variant/effort）/permission 与父一致；同一 provider 的模型/模板/插件版本不中途变化。
5. **验收方式**：对比父会话上一次请求与 fork 首请求在分叉点前的序列化前缀字节一致；再以 provider 返回的 `cache.read_input_tokens` / `cache_creation_input_tokens`（或等价字段）确认。provider 的 TTL、路由、最小缓存 token、`prompt_cache_key` 血缘、Gemini 尾部重算等外部条件不属于本方案能单方面保证的范围，需逐 provider 实测并记录。

### 2.5 Worktree 可选接口（v1 预留，默认关）

```
TeamWorktree
  assign(caller, rootSessionID, memberSessionID, input?: { baseRef? }): WorktreeAssignment
  clear?(caller, rootSessionID, memberSessionID): void          // 后续
  switch?(caller, rootSessionID, memberSessionID, name): ...    // 后续

WorktreeAllocator（adapter）
  create(sourceDirectory, branch): { path, branch }
  // v1 使用插件 SDK ctx.worktree.create；真实目录/分支命名与子会话 cwd 切换
  // 需实现时对照官方 API 验证
```

- `assign` 只允许根会话 Lead 或用户从 UI 调用；写入 `team/<rootSessionID>/worktree`；发出 changed 事件；UI 显示成员徽标。P1 已预留 `TeamWorktree`、storage 与 `assignWorktree` RPC，默认关闭并返回 `TEAM_WORKTREE_DISABLED`。
- 默认所有成员 `workspace.mode = "shared"`，不自动创建 worktree。
- **v1 不做**：合并回目标分支、冲突处理、子会话目录自动切换后验证、清理策略；这些留给下一阶段研究。

### 2.6 关键流程

```mermaid
sequenceDiagram
  actor U as 用户
  participant UI as 团队 UI
  participant RPC as TeamRpc
  participant D as TeamDomain/Store
  participant H as context hook
  participant M as 模型/Agent Loop

  U->>UI: 会话开始前开启团队模式
  UI->>RPC: setStartMode(directory, rootSessionID, true)
  RPC->>D: 校验 root + 会话尚未开始 + 写 mode（未锁定）
  D-->>UI: changed 事件 + snapshot（开关可写）
  U->>M: 发送首条消息
  M->>H: prompt hook 接纳时标记 started 并锁定 mode
  M->>H: 首条请求组装
  H->>H: 读取锁定模式，注入 team:policy + 4 个任务工具
  M->>D: team_task_update(claim/complete)
  D->>D: 校验模式/权限/CAS/DAG，串行写 storage
  D-->>UI: changed 事件（任务板后续展示用）
  U->>UI: 会话开始前查看 Prompt/Tool Delta
  UI->>RPC: getPolicyDelta()
  RPC-->>UI: 将新增 policy / 4 工具 / 子 Agent 汇报指引变化 / 缓存提示
  U->>UI: 会话开始后再次尝试切换
  UI->>RPC: setStartMode(...)
  RPC-->>UI: 拒绝 TEAM_MODE_LOCKED（只读）
```

```mermaid
sequenceDiagram
  participant L as Lead（模型）
  participant C as TeamControl
  participant T as 目标 teammate 会话
  participant E as 官方完成通知/事件
  participant I as team/&lt;root&gt;/inbox/&lt;target&gt;

  L->>C: subagent_fork(prompt, name?)
  C->>C: 调用官方 session.fork + prompt（经 adapter）
  C-->>L: 返回成员 sessionID / 名称
  L->>C: send_message(target, message)
  C->>I: 记录 inbound 消息 + pending
  C->>T: 通过官方 session API 投递/唤醒（steer / synthetic）
  C-->>L: messageId（接受即返回，不等回复）
  alt 需要等回复
    L->>C: wait_agent(timeout_ms)
    C->>I: 检查调用者 pending inbox
    T-->>E: 目标结束/发来消息
    E->>I: 写入新输入
    I-->>C: 唤醒 waiter
    C-->>L: { timedOut: false }（不消费；下一步正常交付输入）
  else 超时
    C-->>L: { timedOut: true }
  end
```

## 3. 关键设计决策（供 review）

1. **业务域与提示词/存储/UI 分离**：`TeamDomain` 是深模块，工具、RPC、未来 backend 都能复用同一套状态机与授权；避免像早期 DSH 那样把成员、消息、任务都塞进 Team 包。
2. **复用官方子 Agent + 补齐标准控制工具**：v1 用官方 `subagent` 创建 fresh 团队成员；新增 `subagent_fork`、`send_message`、`wait_agent` 补齐上下文 fork、点对点消息与 inbox 等待；Team 只叠加根模式、任务板、policy/任务工具门控、成员派生视图，不替换官方子 Agent 生命周期。
3. **成员名与 owner**：Session ID 作为 owner 授权身份与消息路由身份；`subagent_fork` / 成员目录提供展示名（向 DSH 的路径名语义靠拢）；任务快照同时保留 `ownerName` 展示快照。
4. **`wait_agent` 是 inbox 等待，不是任务轮询**：只等待调用者自己的下一步输入（消息/完成通知/用户 steer），不消费输入、不启动 Agent；任务变化不结束等待。`send_message` 接受即返回 `messageId`，不等待回复；需要同步等回复时由模型显式调用 `wait_agent`。
5. **任务板只做工作协调**：`completed` 只是声明，不是事实核验；不把任务快照做成决策日志或证据链。
6. **模式默认关、会话开始前选择、开始后冻结**：与 DSH 的会话级 opt-in 一脉相承，但按本项目要求收紧生效时机——会话开始后不能强行打开或切换；避免给普通会话增加提示词与 token 成本，也避免中途改前缀和工具集。
7. **Prompt Delta 是产品能力**：会话开始前的选择界面明确展示将新增的 policy、4 个任务工具、子 Agent 指引变化与缓存影响，避免「它怎么突然变笨/变贵」不可解释。
8. **Worktree 是接口能力而非默认行为**：v1 只落成员分配标记与 adapter 接口；合并留在后续，不与任务板强绑定。

## 4. v1 固定 `team:policy` 草案（适配 OPT 工具与可选 worktree）

```markdown
Agent Teams is available in this session.

By default the Team Lead and all teammates share the same working directory and filesystem; edits are immediately visible to every member. Write scopes on tasks describe intended files and warn about overlap; they are advisory, not locks. Split write work into disjoint scopes, record expected write scopes on shared tasks, and use task dependencies when work must be ordered.

Use the session ids returned by subagent or subagent_fork when assigning or filtering shared tasks. The root can reassign tasks to itself or any continuable descendant; other agents claim ready tasks themselves. Shared-task workflow is list, get, claim with the current revision, perform the work, then complete. Task readiness never starts an owner. The root agent must wait for required teammates before giving the final answer.

Task changes do not end wait_agent calls, add inbox messages, or start idle agents. Use send_message when another agent needs to act on a task.
```

说明：`subagent_fork`、`send_message`、`wait_agent` 是标准控制工具，不随团队模式开关隐藏；`TEAM_POLICY` 常量在 `TeamPrompt` 中固定生成，保证同树一致；若后续加入 `list_agents` 等能力，再按其工具名更新固定文本并记录一次 Delta。**v1 的 policy 不写 worktree 承诺**（因为 v1 只记录分配、不真正切换会话 cwd）；等 worktree 的目录切换与合并流程真实落地后，再更新 policy 并记录一次变更。该文本在实现前可再 review。

## 5. 代码落点与 P1 实现状态

### 5.1 P1 实际落点（已完成）

```text
plugins/team-mode/
  index.ts                 # 组装：工具、context/compaction/generate 与 prompt 接纳 hook、RPC、事件订阅、housekeeping、卸载
  rpc.ts                   # 导出 TeamModeRpc / POLICY_DELTA_PAYLOAD 给 GUI 插件
  src/types.ts             # 持久化记录、视图、TeamSnapshot、TeamError / 稳定错误码
  src/coord.ts             # 进程内 globalThis 共享协调器：per-root serial + 跨热装载 shared
  src/store.ts             # TeamStore：team/<rootSessionID>/... 键、JSON 校验、分页 scan、容量裁剪
  src/mode.ts              # TeamModeGate：会前 setStartMode、开始检测、lockIfNeeded、TEAM_MODE_LOCKED
  src/members.ts           # 根/后代 + 显式 fork 解析、命名、成员上限/名称唯一、removeFork
  src/domain.ts            # TeamDomain：任务状态机/DAG/CAS/owner 与 Lead 授权/reassign/派生视图
  src/tools.ts             # team_task_create/list/get/update + send_message/wait_agent（codemode: false）
  src/prompt.ts            # root 解析、team:policy 追加/移除、4 个任务工具门控
  src/delegation.ts        # subagent_fork 工具 + TeamDelegation + 公开 HTTP API fork adapter
  src/control.ts           # TeamControl：send_message / wait_agent / fork 完成通知
  src/mailbox.ts           # TeamMailbox：自有 inbox 账本、pendingInputs、waiter、事件去重与 location 过滤
  src/cleanup.ts           # session.deleted 整树/成员清理 + 启动/定时 housekeeping
  src/worktree.ts          # TeamWorktree：预留接口与持久化，v1 默认关闭
  src/rpc.ts               # RPC schema + policy delta payload
  src/policy.ts            # TEAM_POLICY 固定文本、工具名、POLICY_DELTA
  src/*.test.ts            # 状态机/权限/CAS/DAG/inbox/fork/HTTP/清理/装配测试（P1 共 7 文件 35 测试）
  src/test-support.ts      # 仅测试用的内存 storage / 假会话端口

scripts/bundled-plugins.ts # BUNDLED_PLUGINS 加入 team-mode（含中英文失败后果文案）
scripts/release.ts         # PLUGIN_ASSETS 加入 team-mode: []
package.json               # typecheck/test 脚本加入 plugins/team-mode
```

### 5.2 P2 UI 落点（已完成）

```text
apps/gui-plugins/src/team-mode/
  index.ts                 # 内置 GUI 插件声明：draft Store.global 与 builtinCatalog(en / zh / zht)
  renderer.tsx             # 注册 composer.controls、BuiltinPromptGate、BuiltinPanel Agent 团队工作台与可见性缓存、Style 与 policy-dialog
  control.tsx              # TeamModeControl：草稿模式读写草稿选择；会话模式订阅 snapshot/changed、toggle 与 toast；共用开关 + 查看提示词变更图标按钮
  draft.ts                 # 草稿选择键与 next[server] 解析（drafts/next 全局存储助手）
  policy-dialog.tsx        # ctx.ui.Dialog + createLatest 读取 getPolicyDelta；四个变更区块、加载/失败重试/关闭
  machine.ts               # composer 会话控制生命周期状态机：idle / active(loading|retrying|live|failed + toggle?) / disposed
  codec.ts                 # decodeSnapshot（tasks/members/activity/worktrees）/ decodeModeAnswer / decodeChanged / decodePolicyDelta
  workbench.tsx            # Agent 团队工作台：看板、成员条、任务详情、协作动态、会话树/拓扑、会话详情与打开会话
  workbench-model.ts       # 显式成员树（Fork 有效父级 forkOfSessionID）、任务列/阻塞/依赖、统计、成本/token、会话树过滤与消息摘要
  workbench-sync.ts        # 同步显式成员会话与官方 parentID 子会话；按需同步选中会话消息
  workbench.css            # .tmw- 工作台样式（主题 token + color-mix，深浅主题）
  styles.css               # .tm- 作用域样式（只用主题 token 与 color-mix，适配深浅主题）
  i18n/en.ts、zh.ts、zht.ts
  machine.test.ts、codec.test.ts、draft.test.ts、workbench-model.test.ts

plugins/team-mode/src/workbench.ts  # 服务端成员/动态投影（lead/fork/官方 parentID 子 Agent + 任务/Fork/inbox 动态）

apps/app/src/composer/composer.tsx、editor/editor.tsx   # Composer 接受宿主 controls 并渲染在底部控制行
apps/app/src/new-session/screen.tsx、view.tsx           # 新会话草稿传入 session=undefined 的 composer.controls
apps/app/src/session/composer/region.tsx                # 已有会话传入 session/server/directory
apps/plugin/src/gui/builtin.ts、apps/gui-plugins/README.md  # composer.controls 内置 slot 契约与文档
apps/gui-plugins/src/renderer.ts / main.ts              # 组装内置 GUI 插件列表加入 team-mode
apps/gui-plugins/package.json                           # 依赖 @opt-harness/plugin-team-mode（导入 TeamModeRpc）
.agents/skills/opt-harness-manual/features/team-mode.md # 功能手册条目
```

P2 行为：入口位于 composer 底部控制行（新建会话草稿与已有会话同位置），不再占用会话头部右上角；草稿页开关写入插件全局存储，`BuiltinPromptGate` 在根会话创建后、首条 prompt 前校验并提交 `setStartMode`；已有会话读取 snapshot 并订阅 `changed`，根会话开始前可切换，开始后（服务端 `locked` 或返回 `TEAM_MODE_LOCKED`）以及子会话/fork 只读；toggle 成功/失败 toast 反馈；服务端 prompt/execution 开始锁定时刷新只读；提示词变更弹层展示固定 policy 全文、4 个任务工具、标准控制工具与缓存说明，加载失败可重试。

P1/P2 未包含（按计划留待后续）：真实 worktree 分配与 cwd 切换/合并、`audit` 键、`list_agents`/`interrupt_agent`。

### 5.3 P1 spike 结论（官方 2.6.3 公开契约）

1. **Hook**：插件 SDK 有 `context`、`compaction`、`generate`、`prompt` 等会话 hook；`context/compaction/generate` 载荷含可变的 `system`（`SystemPart[]`，支持 `metadata`）与 `tools` 映射；`prompt` 载荷为 `{ sessionID, messageID, prompt, metadata?, delivery }`，在输入被接纳时触发。P1 用 `prompt` hook 同步标记 started 并锁定 mode，三个请求 hook 共用门控（开启追加固定 `team:policy`，关闭隐藏 4 个任务工具）；`session.synthetic` / `session.prompt` 支持 `id`、`delivery`、`resume`、`metadata`。
2. **公开 HTTP API fork**：插件 `SessionDomain` 没有 `session.fork` 调用方法；通过 `POST /api/session/{sessionID}/fork`（`content-type: application/json`，body `{ before: messageID }`，Basic auth）桥接。**原始 HTTP 响应是 `{ data: SessionInfo }` 包装**（SDK 生成客户端会自动取 `data`，直接 `fetch` 必须自己解包）；adapter 兼容包装与裸对象，校验返回的 `fork.sessionID` 指向源会话且 `parentID` 为空，否则清理新建会话并报 `TEAM_FORK_UNSUPPORTED`。服务地址/凭据依次取插件配置、`TEAM_MODE_SERVER_URL` / `OPENCODE_SERVER_URL`、`TEAM_MODE_AUTHORIZATION` / `TEAM_MODE_PASSWORD`，缺省通过公开 CLI `service status` / `service get password` 查询并短缓存：必须异步执行子进程（`service status` 会通过 HTTP 探测本机托管服务，同步 `spawnSync`/`execSync` 会阻塞本服务事件循环，让 CLI 误报 `stopped`）；优先直接执行当前运行中的 OpenCode 可执行文件（`process.execPath`），再回退 PATH/常见安装目录上的 `opencode`；状态输出按行取首个 HTTP(S) URL 并把 `0.0.0.0`/`[::]` 规范为 `127.0.0.1`。HTTP 404 按错误 `_tag`（`SessionNotFoundError` / `MessageNotFoundError`）区分会话不存在与 fork 边界消息不存在。
3. **会话开始判定**：`session.get` 的 `time.busy` / `time.idle` / `outcome` 表示是否有过执行，`session.context` 非空表示已有消息；配合进程内 `startedRoots`（先同步标记，再操作 storage）。首次请求时 mode 未写入则不落盘、只按关闭锁定并拒绝后续 `setStartMode`。
4. **事件与 inbox**：`ctx.event.subscribe({ types, signal })` 可用；事件 `location` 可选、无回放。`session.inbox.enqueued` 的 `data.item.type` 为 `user`/`synthetic` 等，`delivered`/`cancelled` 带 `sessionID` + `inboxID`。事件按 `(location, event.id)` 去重；缺 location 时会话可读则按目录过滤，读不到（如 `session.deleted`）放行交给幂等清理。`session.execution.succeeded/failed/interrupted` 用于 fork 完成通知，通知消息 id 由事件 id 稳定映射（`evt_x` → `msg_x`），账本与 `addPending` 双层幂等。
5. **Storage**：`ctx.storage.scan({ prefix, after })` 返回 `{ entries, next? }`；P1 所有键统一 `team/<rootSessionID>/...`，housekeeping 以「只有官方明确 not-found 才算会话不存在、瞬时错误不删数据」为原则，并清理孤儿 inbox 键。
6. **验证**：`bun run --cwd plugins/team-mode typecheck`、`bun run --cwd plugins/team-mode test`（8 文件 40 测试）、`bun run --cwd apps/gui-plugins typecheck:tsc`、`bun run --cwd apps/gui-plugins test`、根目录 `bun run lint` / `bun run typecheck` / `bun run test` 均通过。

P2 UI 说明：头部状态机只保留一个活跃目标，快照失败按 1s/2s/4s 重试 3 次后隐藏，旧 attempt 结果忽略；`changed` 事件按订阅与 session/root 匹配；`getPolicyDelta` 用 `createLatest` 在弹层内读取，失败显示重试；文案 en/zh/zht 三套，颜色只用主题 token。

当前 UI 落点：在 composer 底部控制行提供 **团队模式开关**（新建会话草稿与已有会话，开始后只读）与 **查看提示词变更**（图标按钮 + 弹层）。原 `Agent 团队` 页面已合并进 `team-mode` 插件成为团队工作台（默认看板 + `拓扑` 会话树视图；仅在团队模式开启的会话显示；Fork 会话按 `forkOfSessionID` 作为根会话子会话显式跟踪，不使用同僚启发式），见 [UI 设计说明 §4](team-mode-ui-design.md)。

## 6. 风险与待确认问题

- **上下文长度与 token**：团队模式开启后所有后续请求多出 `team:policy` + 4 个任务工具 schema；控制工具 schema 常驻；需测 token 增量与缓存表现（P1 未做真实 provider 测量）。
- **会话开始判定与会前选择交接（重点）**：P1 已实现 `prompt` hook 接纳即锁定 + `context/compaction/generate` 锁 + `execution.started` 兜底，并以同步 started 标记关闭 root 解析 await 窗口；P2 已通过 `BuiltinPromptGate` 在 `/new-session` 草稿创建根会话后、首条 prompt 前提交 `setStartMode`（gate 超时 1 秒则降级为关闭且不可补开），并在会话开始后经 `changed` 刷新只读。草稿选择以 server 为粒度记录下一个待提交草稿，多个同 server 草稿同时打开时以最后挂载/切换的草稿为准。
- **模式只读**：`setStartMode` 在开始后返回 `TEAM_MODE_LOCKED`（P1 已实现并有测试）；UI 不能用「隐藏开关」代替服务端校验。是否允许开始后关闭但禁止开启，本设计暂按完全冻结处理。
- **fork 成员边界**：P1 已实现平级 fork 校验、显式成员表（首条 prompt 前写入）、深度=1、名称唯一/上限 8、孤立会话清理、完成通知和普通用户 fork 排除。剩余：`<fork-notice>` 当前采用「保留并在任务 prompt 补角色边界」；fork 会话被其他按 `parentID` 判断的插件当顶级会话的行为未逐一收窄（按执行层身份判定后续评估）；上游 PR #47576 合入后需重新评估这些差异。
- **多实例与 storage**：插件按 location 实例化、storage 跨实例共享且无 CAS；「按 root 串行写」只在单进程内成立（`coord` 通过 `globalThis` 跨同进程实例共享，跨进程不保证），RPC 仍需按 directory 路由。`wait_agent` pending 靠自有 `team/<rootSessionID>/inbox/<target>` + `session.inbox.enqueued/delivered/cancelled` 维护（无 `inbox.list`，事件无回放）；P1 已实现并写明边界：重启后内存 pending 会丢、不承诺跨进程 durable。**storage 不随官方会话自动删除**：P1 已实现 `session.deleted` 清理（含无 Team 键时的 waiter 取消、瞬时 session.get 错误不误删）与定时 housekeeping（孤儿 root/fork/inbox），`storage.remove` 只清元数据，不删真实 worktree/分支/附件。
- **fork 存储成本/隐私**：fork 复制完整历史（含附件），需明确配额、清理策略与敏感内容边界；P1 只做 Team 元数据侧限制（任务 256、fork 8、inbox 每目标 64）。
- **SDK 限制**：P1 已验证可通过公开 HTTP API 直接调用 `POST /api/session/{sessionID}/fork`（需解包 `{ data }` 响应）；`send_message`/`wait_agent` 已基于公开 `session.prompt`/`session.synthetic` + 事件实现。若插件进程无法访问本地服务地址，才需要宿主桥接/小型自有后端（当前 adapter 支持环境变量与 CLI 查询地址/密码）。
- **wait_agent 语义实现**：P1 的 waiter 表在 `coordinator.shared` 中，同进程多种 location 实例共享；超时/取消/删除清理定时器与监听器有测试；任务板变化不唤醒。多进程/崩溃恢复与持久化消息不在 v1 保证内。
- **send_message 投递**：P1 使用 `prompt({ id, delivery: "steer", resume: true })`，正文带发送者名称与 Session ID；运行中/空闲/冷目标的真实官方行为仍需在目标版本上做端到端实测，消息 metadata 不进入模型请求。
- **RPC 多实例**：沿用 staged-goals 的 directory 路由约定；P1 RPC 读写 storage，无跨实例内存状态依赖（事件 `changed` 由处理变更的实例发出）。若 UI 调用落到别的实例，storage 仍一致，但事件订阅是否跨实例需在 P2 实测。
- **storage 事件/并发**：per-root 串行队列只在单进程实例内有效；跨进程/多托管实例下仍需按 ADR 0003 核对写者唯一性（当前假定单托管服务进程）。
- **Worktree 分配后的实际 cwd 切换**：P1 仅预留 `TeamWorktree` 接口、`team/<rootSessionID>/worktree` 存储与 `assignWorktree` RPC（默认 `TEAM_WORKTREE_DISABLED`）；`ctx.worktree` 创建后如何切子会话 cwd 待 P3 验证。
- **合并**：worktree 分支如何 merge/cherry-pick 回目标分支、谁处理冲突、如何验收，后续单独设计。
- **权限**：任务/控制工具不能绕过官方权限审批；队友消息视为不可信输入，不能替代用户批准高风险操作；`send_message` 只允许同一 Team 树内路由（`resolveAgent` 校验）。
- **命名**：现有术语「Agent 团队」已并行进 `team-mode` 成为团队工作台（看板 + 拓扑会话树）；模式本身称「团队模式」。最终 UI 文案见 [UI 设计说明 §4](team-mode-ui-design.md)。
- **入口位置（已按反馈调整）**：最初原型放在会话头部右上角，但新建会话在提交首条消息前是 `/new-session` 草稿页、没有会话头部，且输入框底部控制行才是模型/模式启动选项所在；因此入口统一放在 composer 底部控制行，草稿选择经全局草稿存储与 `BuiltinPromptGate` 在会话创建后首条 prompt 前落盘。

## 7. 分阶段计划

1. **P0（已完成）**：架构 review + 最小 UI 原型 review（仅开关 + 提示词变更），定稿本文件与页面落点。
2. **P1 服务端核心（已完成）**：`TeamDomain` + `TeamStore` + 4 任务工具（`codemode: false` 直接工具，context/compaction/generate hook 分别处理）+ 会话开始前模式锁定/开始后只读（`TEAM_MODE_LOCKED`）+ `team:policy` 注入/任务工具门控；`TeamDelegation` / `TeamControl` 的兼容性验证与实现（`subagent_fork` 用 `before: messageID`、显式 fork 成员表/深度=1/完成通知，`send_message`/`wait_agent` 自有 inbox/waiter 与事件去重）；公开 API fork adapter 与 HTTP 响应解包；worktree 仅预留默认关闭。单测覆盖状态机/授权/CAS/DAG/inbox/fork/HTTP/清理/装配。
3. **P2 最小 UI 接入（已完成）**：composer 底部控制行的团队模式开关（新建会话草稿与已有会话，开始后只读）、查看提示词变更弹层、toast 与 `changed` 事件刷新；新建会话草稿经全局草稿存储与 `BuiltinPromptGate` 在首条 prompt 前提交 `setStartMode`；复用公开 RPC 读写。具体 Tab 展示后续讨论。
4. **P3 worktree 接口**：`TeamWorktree` 分配方法 + RPC/GUI 入口 + 持久化字段；默认关闭。分配后 cwd 切换与合并流程另行设计。
5. **P4 评估**：按需评估 `list_agents` / `interrupt_agent` / 自动 owner 释放 / 跨进程持久化消息；根据实测决定是否扩大自有后端职责或 adapter 形态。
