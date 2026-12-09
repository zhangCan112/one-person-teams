# 轨迹页数据形状审计

只读审计，2026-12-08，本机官方 OpenCode v2.4.5。证据来源：类型定义（`apps/plugin`、`.bun/@opencode+ai@2.4.5`、`@opencode+schema@2.4.5`、`@opencode+client@2.4.5`）、官方库 `opencode.db`（`kv` 表 `plugin:…:request|head|messages`，5 个会话 248 条记录）、真实 `buildRows` 跑真实数据。`rows.ts` 的 `headSummary` 数组修复**已提交**（`9847586`），全局插件副本与仓库一致。

> **2026-12-09 更新**：轨迹页已改读官方 OpenCode 2.4.6 的公开接口 `experimental.session.contextUsage`，不再使用本文审计的自定义插件记录（提交 `91c4024`）。第 1 节关于 `context` 钩子事件形状的结论仍是理解请求内容的参考；第 6 节里 `tracker.ts` 解码器和第 7 节的插件存储描述的是已删除的代码。接口返回的形状以 `apps/gui-plugins/src/trajectory/prompt.ts` 的解码为准。
>
> **2026-12-09 补充**：别的项目的会话里有 `<system-reminder>…</system-reminder>` 合成消息（`type:"synthetic"`、没有 metadata，正文是「用户打开了某个文件」一类的提醒），所以第 0 节第 2 条和第 2 节表格里的「本版本不存在」只对本仓库的会话成立。轨迹页把它画成「注入」上下文行，正文去掉外层标签（`rows.ts` 的 `unwrapReminder`）。

## 0. 结论

- 用户抱怨"看不到底层注入"，根因不在快照解析：**v2.4.5 里所有进入消息列表的注入内容都是已存会话消息**（177 条带 `id` 的快照消息全部能在 `session_message` 找到）。看不到是因为 (a) 系统提示词在检查器里被当成 JSON 字符串显示（B1），(b) 技能正文在 `message.skills[].text`，轮次行只显示 `message.text`（B3），(c) 现有"上下文"行全部和"合成消息"事件行重复（B2）。
- 没有任何 `<system-reminder>` 注入消息；没有 `role: "system"` 的快照消息（已跟踪会话都没遇到）。技能、下级 AGENTS.md、后台 shell/子代理结果、自动唤醒都走 `type: "user"` 或 `type: "synthetic"` 的会话消息。
- 唯一"只存在于快照"的情形是**压缩后的消息列表**：压缩摘要不落成会话消息（压缩行后面紧跟 `assistant`），必然在请求时注入。已跟踪会话都没压缩过，需要实测（§8）。

## 1. `context` 钩子事件的精确形状

`ctx.session.hook("context", …)` 的事件是 `SessionContext`（`apps/plugin/src/promise/session.ts:40-43`），继承 `SessionRequest`（`:28-38`）：

| 字段 | 类型 | 实测 |
| --- | --- | --- |
| `sessionID` | `Session.ID` | — |
| `agent` | `Agent.ID` | `build` / `general` |
| `model` | `Model.Ref = { id, providerID, variant? }`（`schema/model.d.ts:77-99`） | 插件只留 `{providerID,id}`，**丢了 `variant`** |
| `system` | `Array<SystemPart>` | 4 段，见下表 |
| `messages` | `Array<SessionRequestMessage>` | 见 1.2 |
| `options` | `SessionRequestOptions`（生成选项 + 任意厂商键） | `{maxTokens:131072}` |
| `tools` | `Record<string, { description, input: JsonSchema }>` | 11 个（`build`）/ 10 个（`general`，少 `subagent`） |

事件**没有 `kind`**。`SessionRequestKind = "primary"|"compaction"|"title"|"generate"`（`:69`）只出现在 `experimental.model.resolve` / `model.request` / `http.*` 等钩子（`:77-109`）；`compaction`、`generate` 钩子的事件是 `SessionContext` 的子类型（`:53-58`）。插件目前靠时间对齐猜用途，可以改钩 `experimental.model.resolve` 拿到 `kind`。

### 1.1 `SystemPart`（`ai/dist/schema/messages.d.ts:8-17`）

`{ type: "text", text: string, cache?: CacheHint, metadata?: Record<string, unknown> }`。实测 4 段，都没有 `cache`：

| 段 | 字数 | 内容 | `metadata` |
| --- | --- | --- | --- |
| `[0]` | 1750 | 骨架提示词（"You are an AI agent running in OpenCode…" + `# Harness`） | 无 |
| `[1]` | 83 | `# Your Model - Name: GLM-5.4 - Provider ID: …` | 无 |
| `[2]` | 17566 | 六个来源按 `"\n\n"` 拼接 | `experimental.instructions: [{key,text}×6]` |
| `[3]` | 238 | worktree / `session.move` 提示 | 无 |

`[2]` 的来源（顺序即拼接顺序，已验证 `text === instructions.map(i=>i.text).join("\n\n")`）：`core/codemode`(2852) · `core/mcp-guidance`(732，`<mcp_instructions>`) · `core/skill-guidance`(11623) · `core/instructions`(1940，根 `AGENTS.md`，`Instructions from: <路径>`) · `core/date`(29) · `core/environment`(380)。类型注释（`session.ts:31-34`）：别的钩子改了 `text` 时 `instructions` **不会跟着更新**。

### 1.2 `SessionRequestMessage`（`session.ts:25-26`）

`Message & { metadata?: Record<string, unknown> }`，`metadata` 是会话消息的元数据，"只读、不发模型"。`MessageRole = "system"|"user"|"assistant"|"tool"`（`messages.d.ts:6`）：

| role | 顶层键 | `content` 片段 | 实测 |
| --- | --- | --- | --- |
| `user` | `id?`, `providerMetadata?` | `text{text,cache?,providerMetadata?}`、`media{media:{source:{type:"bytes"\|"base64"\|"url"\|"ref",…},mediaType?,kind?,info?},filename?}`（`:1540-1606`） | 全部带 `id`；`[text]`、`[text,text]`、`[text,media,media]`、`[text,text,media,media]` |
| `assistant` | `id?`, `providerMetadata?` | `text`、`reasoning{text,encrypted?,providerMetadata}`、`tool-call{id,name,input,namespace?,providerExecuted?}`、`tool-result{…}`、`media`、`compaction{provider,encrypted\|text}`（`:1609-2110`） | 全部带 `id`；`reasoning.providerMetadata = {zai:{reasoningField}}` |
| `tool` | `id?` | `tool-result{id,name,result:{type:"json"\|"text"\|"error"\|"content"},providerExecuted?}`（`:2113-2501`） | **全部无 `id`**；`result.type` 实测 `text`×278、`content`×32、`error`×10；`providerExecuted` 恒 `false` |
| `system` | `id?`, `tools?: {add,remove}` | `text`、`effort{effort?,previous?}`（`:1496-1537`） | 快照里未出现；`Message.system()` 注释（`:2553-2559`）说它是"操作者在对话中途加的说明" |

实测 `metadata` 形状（全部来自已存会话消息）：`{displayText,comments,attachments,agent,model:{modelID,providerID,variant}}`（用户输入）· `{automation:{id,name,run,dueAt,late}}` · `{instruction:{paths:[…]}}` · `{source:"shell",shellID,jobID,state,truncated?,exit?}` · 无。`displayText` 与 `text` 147/148 相同。

### 1.3 插件丢掉的东西

`model.variant`；`Uint8Array` → `"[binary]"`（`capture.ts:87`，但 `{type:"base64"}` 原样保留，见 B11）；请求用途 `kind`（事件本身没有）。

## 2. 每种"注入 / 底层"内容在哪里

| 内容 | 位置 | 带 `id`？ | 标记 | 已是会话消息？ |
| --- | --- | --- | --- | --- |
| 骨架提示词、模型信息、worktree 提示 | head `system[0/1/3]` | — | 无（只能按位置认） | 否 |
| code mode / MCP / 技能清单 / 根 AGENTS.md / 日期 / 环境 | head `system[2].metadata.experimental.instructions` | — | `key` | 否 |
| 日期或 AGENTS.md 等来源**变化**的通知 | 会话消息 `type:"system"` | 是 | `metadata.notice:"instructions"`, `instructionSources:[…]`；`text` 是"模型看到的更新"（`session-message.d.ts:535`），`description` 是摘要 | 是（`event[system消息]` 行） |
| 下级 AGENTS.md | 会话消息 `type:"synthetic"` | 是 | `metadata.instruction.paths`；`description:"Loaded apps/…/AGENTS.md"` | 是（`event[合成消息]` 行） |
| 技能正文 `<skill_content name=…>` | 会话消息 `type:"user"` 的 `skills[].text`（`session-message.d.ts:290-316`），请求时作为独立 `text` 片段排在用户文字前 | 是 | `skills[]` | 是（轮次行，但轮次行不显示正文） |
| 用户附件（图片） | `user.files[].data`（base64）→ 快照 `media` 片段 | 是 | `files[]` / `metadata.attachments` | 是 |
| 后台 shell 结果 `<background-result kind="shell">` | `type:"synthetic"` | 是 | `metadata.source:"shell"` | 是 |
| 子代理结果 `<background-result kind="subagent">` | `type:"synthetic"` | 是 | `metadata.source:"subagent", childID, agent` | 是 |
| 自动唤醒（`【额度唤醒】…`） | `type:"user"` | 是（`msg_aut_…`） | `metadata.automation` | 是（现在各开一轮） |
| "已转入后台"提示、重启提示 | `type:"synthetic"` | 是 | 无 metadata / `notice:"restart"` | 是 |
| `<system-reminder>` | **本版本不存在**（命中的都是助手正文里提到它） | | | |
| 压缩摘要 | 推测：请求时注入，快照独有 | 推测无 | 推测无 | **否**（`compaction` 行只有 `summary` 字段，后面紧跟 `assistant`） |

库内统计：`synthetic` 的 metadata 键集 — 无 2312、shell 986、子代理 1960、`{jobID,path,source,state}` 22、`notice` 46、`instruction` 37。`system` 的 `notice` — `instructions[core/date]` 188、`[core/codemode,core/mcp-guidance]` 136、`[core/instructions,core/environment]` 127、`[core/instructions]` 43 等。另有 `instruction_state` 表按会话记各来源哈希（`initial_values/current_values`），和 `system[2]` 的键一一对应。

## 3. 可靠的分类规则

**权威标记不是 `metadata.instruction`，也不是"没有 `id`"，而是 `id` 在已加载会话消息里的 `type`。** 实测 177 条带 `id` 的快照消息 0 条找不到会话消息；`role:"tool"` 全部无 `id`。

```
role === "tool" || role === "assistant"          → 跳过（已有工具行 / 步骤行）
role === "system"                                 → 上下文行（模型可见的中途说明；待实测）
有 id 且会话消息 type === "user" 且无 metadata.automation
                                                  → 已是轮次行，跳过
有 id 且 type === "synthetic" | "system"，或 type==="user" 且 metadata.automation
                                                  → 上下文行（"注入"），用 description / metadata 取标签
没有 id                                           → 上下文行（压缩摘要、将来别的注入）
```

边界的实证：所有用户消息都带 `id`，所以"没 `id`"在本版本对注入内容**永远不命中**；`userTexts` 启发式（`rows.ts:219,333`）在会话消息分页未加载全时会把真实用户消息误判成上下文。压缩后列表若以 `role:"user"` 无 `id` 的摘要开头，上面规则把它归上下文，正确。

## 4. DSH 的做法与映射

DSH 直接读自己的事件日志，不需要推断：

- 上下文行：`trajectory-message-definitions.ts:161-171` — `user/message` 事件若 `data.source.kind !== 'user'` 就是 `kind:'context'`，否则是 `user`；`developer/message` 恒为 `context`。标签来自 `contextProducer(source)`（`trajectory-event-projection.ts:60-76`）：`agent-instructions`→路径、`skill-invocation`→技能名、`session-reference`→"回忆"；`form ∈ instructions|catalog|snapshot|notice|relay|recall`（`:38-40`）。
- 系统行：`layout.ts:305-316` 初始提示词排在所属轮次最前；`layout.ts:326-336,373-396` 每个带 `promptChange` 的请求出一行，文案 `promptChangeLabel`（`:855-860`）：`initial`→初始系统提示词、`system`→系统提示词已更新、`tools`→工具已更新、合并→系统提示词和工具已更新。`RequestPromptChange.kind/previous/message`（`request-inspection.ts:99-116`）由 `request/header` 与 `system/message` 两个 Definition 对比上一份头部得出（`trajectory-request-header-definition.ts:115-160`），同一小时内两样都变则合并为 `system-and-tools`（`:140-143`）。
- 工具增减也是上下文行："已添加工具：X / 已移除工具：Y"（`layout.ts:170-192`）。检查器按来源列 `record.systemSection.added/updated/cleared/reordered/removed/unchanged`（`locales.ts:132-139`）。

映射到我们的数据：

| DSH | 我们 | 能不能有 |
| --- | --- | --- |
| 上下文行 + 来源标签 | `type:"synthetic"` + `description`/`metadata`；`type:"user"` + `metadata.automation` 或 `skills[]` | 能，且不需要快照 |
| 初始系统提示词 | 第一条记录的 `head` → `headSummary` | 能 |
| 系统提示词已更新（按来源） | 相邻两份 `head` 的 `sources` 按 `key` 对比；官方 `type:"system"` 消息的 `instructionSources` 也直接给出变化的来源 | 能 |
| 工具已更新（名字） | 相邻两份 `head.tools` 键集差 | 能 |
| `rebuilt`（压缩重建提示词） | 无对应信号 | **不能**，头部不随压缩变 |
| 按来源 `added/updated/removed` 的精细分类 | 没有"来源注册"概念，只有当前清单 | 只能给 added/removed/updated |
| 中途 `steering`（同一轮内插入的用户输入） | OpenCode 对应 `session_inbox` 投递，请求里就是普通 `role:"user"` 带 `id` | **不能**区分 |
| 子调用（`subtool`）行 | code mode 的 `execute` 在一个工具调用里跑多个工具，`session_part` 只有一层 | **不能** |

## 5. 头部在步与步之间的变化

248 条记录只有 **2 份头部**，每个会话内 `heads=1`。两份的差异**只有工具集**（`build` 有 `subagent`，`general` 没有），四段系统提示词逐字相同。`core/date` 跨天会变，但已跟踪会话都在同一天。库内 973 条 `type:"system"` 消息说明来源变化（日期 188 次、AGENTS.md 43 次、插件重载导致 codemode/mcp 变 200+ 次）在其他会话里确实发生。

结论：一条"初始系统提示词"行值得保留；后续每次头部变化出一行**不吵**（实际很少），但应当写明变了什么，并且和同一时刻的官方 `event[系统消息]` 行合并，否则同一事件出两行。建议行文案：`系统提示词已更新 · core/date`、`工具已更新 · +subagent`、`系统提示词和工具已更新 · core/instructions, +subagent`。

## 6. 现有解析的 bug 与缺口

| # | 级别 | 位置 | 问题 | 建议 |
| --- | --- | --- | --- | --- |
| B1 | 高 | `inspector.tsx:23-29,164-167` | `SystemDetails` 把 `source.text`（字符串）交给 `JsonBlock`，它做 `JSON.stringify(value,null,2)`，系统提示词显示成带 `\n` 转义和引号的一行 JSON | 直接 `<File mode="text" file={{contents: source.text}}>`（或 markdown 渲染），不走 `JsonBlock` |
| B2 | 高 | `rows.ts:325-335` | 每条 `synthetic` 消息同时出 `event[合成消息]` 行和 `context` 行，文本相同（实测 5 + 2 处重复） | 快照消息的 `id` 命中已加载会话消息时不再出 `context` 行；把那条 `event` 行改标"上下文"并带上 `request`/`snapshot` 供检查器用 |
| B3 | 高 | `rows.ts:269-279`, `inspector.tsx` | 技能正文在 `message.skills[].text`（实测 30 KB），轮次行只显示 `message.text`；附件同理。这才是"看不到注入"的主因 | 轮次行加片段 `+ 技能 design-taste-frontend (30,477 字) · 图片 ×2`；检查器"注入的消息"列出 `skills[]`、`files[]` |
| B4 | 中 | `rows.ts:284-294` | 限流重试每次都触发 `context`，同一 `messages.hash` 的记录各成一行"其他请求"（实测连续 10 行、另一会话 11 条） | 相邻且 `messages.hash` 相同的记录合成一行"重试 ×N"，或挂到认领它的步骤上做 `retries` 数 |
| B5 | 中 | `rows.ts:269-279` | `metadata.automation` 的唤醒消息各开一轮（实测 6 轮同名） | 有 `metadata.automation` 的用户消息不开轮次，出上下文行"自动唤醒 · {name} · 第 {run} 次" |
| B6 | 中 | `rows.ts:315-322` | `from`：快照换了且 `compacted(created)` 为真就从头列。压缩之后任何一次快照分裂（见 B12 的媒体补全）都会把压缩以来的消息**整段重列** | 记录上次压缩的序号；快照分裂时对比新旧快照前缀，取第一个不同下标；只有"条数骤降"或"压缩后的第一条"才从 0 起 |
| B7 | 低 | `rows.ts:225` | `compacted()` 每步扫全部消息，O(n·m) | 预先排序压缩时间，用指针推进 |
| B8 | 中 | `rows.ts:457-458` | 没有清单的段 `key:""`，检查器显示"—"（三段共 2071 字） | 按位置给合成键：`core/prompt`、`core/model`、`core/worktree`，兜底 `part-N` |
| B9 | 中 | `rows.ts:450-456` | 数组里只要有一项合法就丢掉 `part.text`；类型注释说别的钩子改 `text` 后 `instructions` 不更新，两者会脱节 | 先校验 `join("\n\n") === part.text`（实测成立），不成立退回整段 `text`，清单只当标签 |
| B10 | 低 | `rows.ts:185-189,219,333` | `isInstruction` 只认 `metadata.instruction`；其余注入靠"user 角色 + 文本不在 `userTexts`"猜，`preview` 截 120 字会碰撞，分页未加载会误判 | 改用 §3 的 `id`→`type` 规则 |
| B11 | 低 | `capture.ts:86-87` | `Uint8Array`→`"[binary]"`，`{type:"base64"}` 却原样存（每张图 692 KB）；同一张图按 `source.type` 不同得到不同哈希 | `fromContext` 里把 `media.source` 统一成 `{type, mediaType, bytes, sha256}` |
| B12 | 低 | `capture.ts:123-128`, `recorder.ts:93-114` | 每次请求对整份快照做两次 stable 序列化 + sha256；过去的消息被改（实测图片片段补上 `mediaType`/`kind`）就不算延续，整份 2.4 MB 另存 | 每条消息单独哈希存 `msg/<sha>`，快照只存哈希列表；`isExtension` 比哈希列表 |
| B13 | 低 | `recorder.ts:109-111` | `sameCount` 覆盖：条数相同的旁路请求会覆盖别人的快照，旧记录的 `snapshot` 指向就错了 | 只在 `isExtension` 成立时覆盖；否则按 `agent`+`count`+`hash` 另存 |
| B14 | 低 | `capture.ts:143` | 丢了 `model.variant` | 原样保留 `Model.Ref` |
| B15 | 信息 | `index.ts:34` | 没记请求用途，界面靠时间对齐猜 | 加钩 `experimental.model.resolve`，把 `kind` 写进记录 |

`tracker.ts` 的解码器（`:52-97`）与实测形状一致，没有发现问题。

## 7. 存储

插件总共 6.25 MB：`messages` 6.20 MB、`head` 95 KB、`request` 95 KB。4 份快照：3.45 MB（503 条）、2.34 MB（290 条）、0.41 MB（139 条）、350 B。前两份是同一会话，内容大部分重复。

| 快照 | 图片 base64 | 工具结果 | 工具参数 | 思考 | 文本 | metadata |
| --- | --- | --- | --- | --- | --- | --- |
| 2.34 MB | **77.8%** | 11.5% | 4.8% | 2.8% | 3.0% | 0.1% |
| 3.45 MB | **52.9%** | **35.7%** | 6.1% | 2.9% | 2.3% | 0.2% |
| 0.41 MB | 0% | **72.8%** | 10.4% | 10.0% | 6.8% | 0% |

主导项：有图时是图片 base64（三张 677/539/517 KB），否则是工具结果。`metadata` 可以忽略。

1. **媒体只存摘要**（B11）：省 53–78%。代价：快照不再逐字节等于请求，检查器要看图得回 `session_message.user.files[]`（图本来就在那里）。
2. **不存 `role:"tool"` 消息**，只留 `{count, ids}`：省 36–73%。工具结果已全部在 `session_part`，工具行本来就从那里读；`buildRows` 也一直跳过 `tool`。代价：快照不能再"证明"发出去的工具结果和存的一样。
3. **内容寻址 + 增量**（B12）：快照 = 哈希列表，消息存一次。两份重叠快照只多存 213 条；消息被改只多存那一条。代价：键数从 4 涨到几百，读取要多轮。

## 8. 需要实测的问题

1. **压缩后的消息列表长什么样。** 在一个已跟踪会话里跑 `/compact`，然后 `select value from kv where key like 'plugin:%messages/<ses>/%'`，看最新快照：摘要消息有没有 `id`、`role` 是 `user` 还是 `system`、有没有 metadata；压缩请求本身是否也触发 `context`（预期是，`SessionCompaction extends SessionContext`）。同时验证 B6。
2. **`type:"system"` 消息是否进入快照。** 在已跟踪会话里改根 `AGENTS.md` 再发一条消息（或等跨天），看 `session_message` 新增的 `system` 行，并在快照里找同 `id` 的 `role:"system"` 消息；确认 `content` 是 `text` 还是 `effort`。
3. **`experimental.model.resolve` 能否稳定拿到 `kind`。** 临时在插件里加这个钩子，跑一次普通步骤、一次起标题、一次压缩，各记一条日志对比 `created` 和 `context` 的先后。
4. **会话消息分页未加载全时 `userTexts` 的误判。** 打开一个长会话不滚到顶，看是否多出文本像用户输入的上下文行。
5. **同一张图 `source.type` 为 `bytes` 的情况。** 从剪贴板贴图和拖文件各发一次，看快照里是 `"[binary]"` 还是 base64。
6. **限流重试之外，还有没有 `messages.hash` 相同的记录**（例如 `idle` 唤醒、子代理回传），决定 B4 合并的键。
