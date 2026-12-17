---
status: proposed
date: 2026-12-08
---

# 轨迹页可行性分析：参照 DSH 的「轨迹」，评估自有 Web UI 能做到什么

本文回答三个问题：DSH（DeepSeek Harness）的「轨迹」页做了什么；用现有插件 SDK 和托管服务的公开数据，自有 Web UI 能做到哪一步；相对现有「上下文」页签里的「原始消息」，值得改什么。只做分析，不含代码改动。

依据的版本：官方 OpenCode v2.4.5（本机托管服务和已安装的客户端包）、DSH 仓库 `master` 分支 2026-12-08 的克隆（`packages/client/ui-trajectory`，包版本 0.2.3-alpha.4）。结论来自读代码和类型定义，没有实际运行；需要实测的点列在最后一节。

> **2026-12-09 更新**：官方 OpenCode 2.4.6 提供了公开接口 `experimental.session.contextUsage`，给出系统提示词分段与全文、工具定义、带变体的模型和上下文窗口。第八节讨论的"用自定义插件记录请求头部"因此不再需要，为此写的 `session-tracker` 插件已删除（见 ADR 0003 的修订）。界面的现状见 `.agents/skills/opt-harness-manual/features/trajectory.md`。

## 结论

- **大部分能做，不需要给 SDK 加挂点，也不需要改宿主。** 轨迹页的核心——按轮次、步骤列出每条消息和工具调用，带耗时、词元、成本，可搜索，点击一条在旁边打开检查器——用公开 SDK 的 `Panel` 加托管服务已有的数据就够。
- **首 token 时间是有的。** 助手消息每一步带 `time.firstToken`，所以首 token 延迟、生成耗时、吞吐量都能算。
- **数据比 DSH 更完整的地方**：工具输出是存下来的，历史会话也能看（DSH 只留在内存里，每个会话最多 1000 条）；有带序号的事件日志接口，能看整条事件原文。
- **做不到等价的两处**：工具调用内部再嵌套工具调用（模型里不存在，只有"子智能体是另一个会话"这一种嵌套）；每次请求实际使用的系统提示词和工具列表。
- **没有现成组件、要自己写的三处**：JSON 树、时间概览条、虚拟列表（第三方界面代码包拿不到虚拟列表库；内置插件有 `@tanstack/solid-virtual` 和先例）。
- **建议**：新写一个内置插件做「轨迹」页签，和「上下文」并存，两者互相跳转；不把「原始消息」改掉。

## 一、DSH 轨迹页是什么

代码在 `E:\deepseek-harness\packages\client\ui-trajectory`，React 19，是一个独立的客户端插件，注册进"对话视图环"，和「对话」页签并列。

### 记录表

- 只有两列，没有表头：事件列（请求边界、轮次标签、种类图标加名称）和内容列（单行预览）。每行 30px。
- 行的种类：用户、上下文、系统、助手、工具、子工具、压缩，另有请求分隔行和折叠摘要行。
- 层级是轮次 → 步骤组 → 记录。每个模型请求是一个步骤组，顺序为输入、请求分隔、助手输出、工具、子工具。
- 工具行显示"工具名 · 参数预览 → 结果预览"，失败时标红。子调用平铺在父工具之后，支持多级；折叠后显示"N 个工具调用 · 名字列表"。
- 流式进行中的行不显示耗时；失败和中断的记录保留，可以检查。

### 检查器

- 整页共用一个右侧栏，默认 320 到 440px，可拖宽。点击一行打开，点空白关闭。
- 消息类记录的页签：概述、预览（渲染后的内容）、原始内容（逐块原文）、来源。
- 工具类记录的页签：概述、参数、结果（原始结果和渲染结果上下并排）、Schema、计时。
- 系统记录：更新（diff）、系统提示词、工具目录。
- 还有请求级检查器：概述、选项、用量（本次和会话累计）、计时。

### 时间概览条

- 固定在表上方，50px 高，三条泳道：输入、模型、工具。
- 助手的时间条用深浅两色区分首 token 前和生成中。
- 交互：拖选区间聚焦、点条选中、滚轮缩放、右键清除或平移、悬停提示。

### 工具栏与搜索

- 三个整体折叠开关（轮次、调用、子调用）、等宽和实际时长切换、搜索框。
- 搜索是空格分词的子串匹配，索引建在未折叠的布局上，表里只留命中行，时间条上非命中条变淡。

### 性能

- 打开时只取最新 50 个节点，滚到顶部再加载一页；只渲染可见行。

### 它不负责"整条事件原文"

轨迹页的"原始内容"是分项的（内容块、来源、参数、结果），不含事件本身的序号和时间。完整的会话事件 JSON 在另一个独立包 `packages/experimental/session-inspector` 里，是面向开发者的工具，和轨迹页没有代码依赖。两者分工：轨迹页给用户看得懂的时间线，session-inspector 给完整的原文。

## 二、托管服务提供了什么数据

公开接口返回的是 v2 消息模型（`SessionMessageInfo`）。类型定义在 `apps/app/node_modules/@opencode/client/dist/promise/generated/types.d.ts`。

注意：`@opencode/schema/dist/v1/session.d.ts` 里是旧模型（`step-start`、`step-finish`、`subtask`、`callID`），客户端包没有引用它。做轨迹页要以 v2 模型为准。

| 轨迹页需要的数据 | 托管服务 | 位置 |
| --- | --- | --- |
| 消息种类与内容 | 有 | 消息共 11 种：`agent-switched`、`model-switched`、`location-switched`、`user`、`synthetic`、`system`、`skill`、`shell`、`assistant`、`compaction`、`idle` |
| 步骤边界 | 有 | 一步就是一条助手消息，自己带 `tokens` 和 `cost` |
| 首 token 时间 | 有 | 助手 `time.firstToken`；另有 `streamed`（响应体结束）、`completed`（工具执行完） |
| 每步词元和成本 | 有 | 助手 `tokens { input, output, reasoning, cache { read, write } }`、`cost` |
| 思考片段起止 | 部分 | reasoning 片段 `time.created / completed`，可选 |
| 文本片段起止 | 部分 | 文本片段没有时间，只能用所属助手消息的 |
| 工具调用 | 有 | `content` 里的 tool 片段：`id`、`name`、`state`、`time.created / ran / completed` |
| 工具状态 | 有 | `streaming` → `running` → `completed` 或 `error`，原地变迁 |
| 工具输入和输出 | 有 | `state.input`、`state.content`（完成时）；`state.error` |
| 工具元数据（退出码、diff） | 部分 | 自由 JSON，键无类型保证，需实测 |
| 工具输出是否被截断 | 没有 | 类型里没有标志 |
| 压缩 | 有 | 独立的 `compaction` 消息，带 `reason`、`cost`、`tokens`、`status` |
| 失败与重试 | 有 | 助手 `error`、`finish`、`retry { attempt, at, error }`；`idle.outcome` |
| 完整重试历史 | 部分 | 消息上只留最后一次；完整序列在事件日志里 |
| 子智能体 | 有 | subagent 工具的 `metadata.sessionID`；`SessionInfo.parentID`；窗口里 `data.session.family()` |
| 工具内嵌套工具调用 | 没有 | 模型里只有"子会话"一种嵌套 |
| 每次请求的系统提示词、工具列表 | 托管服务不存，可自己记录 | 指令文件全文和变更能拿到（`instructions.entry.list`、`session.instructions.updated`）；拼装后的请求用插件 SDK 的 `context`、`http.request` 钩子自己记录，见第八节 |
| 事件日志 | 有 | `client.experimental.session.log`，带序号和时间（实验接口） |
| 实时事件 | 有 | `event.subscribe`；窗口里 `data.on(type, handler)` |
| 历史分页 | 有 | `message.list({ limit, order, cursor, type })`；窗口里 `loadMore` |
| 单条原始 JSON | 有 | `client.session.message.get`、`experimental.session.export` |

几点说明：

- 窗口里 `data.session.message.list` 只返回已加载的部分（首次取最新 20 条），要看全程得调 `loadMore`。
- 输出速度有官方算法 `SessionTurn.tokensPerSecond`（`@opencode/util/session-turn`），它把首 token 的等待排除在外。时间线已经在用它。
- `experimental.*` 的接口是实验性的，按 ADR 0001 属于升级时最可能变的部分，用之前要权衡。

## 三、SDK 和现有组件能直接用什么

| 能力 | 状态 | 位置 |
| --- | --- | --- |
| 加一个侧栏页签 | 可直接用 | SDK 的 `Panel` |
| 读消息、词元、成本、时间 | 可直接用 | `props.session.server.data.session.message.*`、`.get`、`.cost` |
| 订阅事件 | 可直接用 | `data.on` 返回取消函数，放在 `createKeyed` 里随会话或插件生命周期取消 |
| 打开、选中页签 | 可直接用 | `ctx.layout.open / toggle / state` |
| 滚动位置存取 | 可直接用 | `ctx.layout.scroll.get / set`；状态机可照抄 `apps/gui-plugins/src/context/machine.ts` |
| 界面偏好持久化 | 可直接用 | `Store.global`、`Store.session`、`ctx.storage.store` |
| 页签自己的宽度 | 可直接用 | `Panel.width`；侧栏最窄 320px，主从两列建议 560 以上 |
| 页签内主从布局 | 需自己搭 | `usePanel().sidebar` 有先例（`apps/gui-plugins/src/review/panel.tsx`）；分栏拖拽用 `ResizeHandle` 自己写 |
| 窄屏 | 需自己适配 | `Panel.mobile` 加 `usePanel().placement()`，切成单栏或抽屉 |
| 按钮、图标、菜单、提示、开关、下拉、输入框、加载指示 | 可直接用 | 内置用 `@opt-harness/ui`；第三方用 `ctx.ui.*` |
| 折叠面板、标签页、复选框 | 仅内置可用 | `@opt-harness/ui` 的子路径；`ctx.ui` 没有 |
| JSON 高亮显示 | 可直接用 | `@opt-harness/session-ui/file` 的 `mode="text"`，超过 200 行自动虚拟化 |
| JSON 树（可折叠的键值） | 没有 | 见第四节 |
| Markdown 渲染 | 可直接用 | 内置 `@opt-harness/session-ui/markdown`；第三方 `ctx.ui.Markdown` |
| 虚拟列表 | 需自己建 | 内置用 `@tanstack/solid-virtual`，先例 `apps/gui-plugins/src/file/list.tsx`；宿主时间线的不能复用 |
| 时间概览条 | 没有 | 见第四节 |
| 耗时、速度、金额格式化 | 可直接用 | `duration()`、`SessionTurn.*`、`createSessionContextFormatter`、`Intl.NumberFormat` |
| 搜索 | 需照抄逻辑 | `apps/app/src/session/timeline/search-machine.ts`，在 `apps/app` 里，内置插件不能 import |
| 工具标题、状态、分组 | 需照抄逻辑 | `facts.ts`、`events.ts`、`activity-label.ts` 未导出；`contentEntries`、`resolveContent` 已导出 |
| 思考内容的行 | 需自己写 | `ThoughtRow` 未导出；用 `BasicTool` 加 `Markdown` |

内置插件和第三方界面代码包的差别：

- 数据入口一样，都是 `props.session.server.data` 和 `.client`。
- 内置插件能直接 import `@opt-harness/ui`、`@opt-harness/session-ui`、`@opencode/util`、`@tanstack/solid-virtual`。第三方只能 require 白名单模块（`apps/plugin/src/gui/modules.ts`），没有虚拟列表库。
- 所以轨迹页应该做成内置插件。

## 四、做不到的部分和替代方案

| 做不到的 | 替代方案 | 代价 |
| --- | --- | --- |
| 工具内嵌套工具调用 | 按 `parentID` 建子会话的树，子会话默认折叠成一行，展开时再读它的消息列表 | 每个展开的子会话是一份完整消息列表，注意内存 |
| 每次请求的系统提示词和工具列表 | 不做这块记录；需要时去看 agent 配置 | 轨迹里少一类"上下文变更"行 |
| 旧步骤没有 `time.firstToken` | 该列显示"—"；或用 `streamed − created` 近似，并标明是近似 | 每行多一次空值判断 |
| JSON 树组件 | 原生 `<details>` 做零依赖的折叠树；不够再手写递归组件。不建议引入依赖 | `<details>` 最省事；手写约 100 到 150 行 |
| 时间概览条 | 用 SVG，每段一个 `<rect>`，先例 `apps/app/src/usage/go-meter.tsx` | 段数上千或要连续缩放时才考虑 canvas |
| 宿主时间线的虚拟化 | 自己用 `@tanstack/solid-virtual` 建，照抄 `file/list.tsx` | 固定行高最简单；要保留"行卸载前把焦点交回视口"的处理 |

## 五、对比现有「原始消息」

现有的「上下文」页签是内置插件 `apps/gui-plugins/src/context`。它的「原始消息」是一条消息一个折叠项，展开是整段 JSON，整段列表没有虚拟化；上面的统计网格是整个会话的汇总。

轨迹页的优势：

1. **不用读 JSON**：工具跑了多久、这一步花了多少钱，是一列一列摆好的。现在要在 JSON 里找字段。
2. **有先后和长短**：能看出哪些工具并行、哪一步最慢、首 token 等了多久。JSON 列表看不出这些。
3. **粒度对**：每一步、每个工具各自的用量。会话总用量看不出是哪一步吃掉的。
4. **能搜**。
5. **长会话不卡**：尾部窗口加虚拟化。现在是全部渲染。
6. **点击即检查**：渲染后的内容和原始内容并排，不用在整段 JSON 里滚动。

原始消息的优势：

1. **完整**：它就是服务端返回的消息对象，什么字段都在。
2. **已有**：零成本，导出会话也在这。

两者是分工关系，不是替代关系，和 DSH 把轨迹页与 session-inspector 分开的做法一致。我们比 DSH 多一个有利条件：有带序号的事件日志接口，可以在同一个页签里加一个"事件原文"视图，不必另做一个包。

## 六、建议

### 落地位置

新写一个内置插件目录（例如 `apps/gui-plugins/src/trajectory`），加进 `renderer.ts` 的 `compose` 列表，在侧栏加菜单项。理由：

- 「上下文」页签是侧栏的默认页签（`first: true`、`fallback: true`），在里面塞一个大视图会影响每个会话的默认外观。
- 轨迹可以单独演进，以后要拆出去也方便。
- 和「上下文」并存：轨迹里点一条能跳到原始消息，原始消息的标题上也能显示摘要。

两种位置都不需要改宿主。

### 分期

第一批，先让现有「原始消息」好用（改动最小）：

1. 折叠标题改成"第 N 轮 · 工具数 · 耗时 · 成本"，标题不再是 `assistant • ses_xxx`。
2. 加搜索框。
3. 把一条助手消息里的每个工具调用拆成自己的折叠项，带状态和耗时。

第二批，做轨迹页签的最小可用版：

1. 每条记录一行的表：种类图标、单行预览、耗时、词元、成本。
2. 按轮次分组，轮次可折叠。
3. 右侧共用的检查器：概述、输入、输出、原始内容（消息的原始 JSON）、跳到「上下文」的原始消息。
4. 尾部窗口加虚拟列表，滚到顶部加载更早。
5. 流式进行中跟随底部，向上滚动就暂停。

第三批，补齐 DSH 轨迹页的其余功能：

1. 每步用量表：首 token 延迟、生成耗时、吞吐量、缓存命中率。
2. 时间概览条（SVG）。
3. 子会话折叠展开。
4. 事件原文视图（用 `experimental.session.log`，接受它是实验接口）。
5. JSON 树。

不建议做：每次请求的系统提示词变更记录（数据没有）；工具内嵌套调用的视图（数据没有）。

## 七、需要实测的点

1. 旧会话经 v2.4.5 接口返回时字段是否完整，尤其是 `time.firstToken` 出现之前创建的会话。
2. 各内置工具 `state.metadata` 的实际键（退出码、diff、subagent 的 `sessionID`）。
3. `experimental.session.log` 在本机托管服务上的实际返回和分页行为。
4. 主从两列在侧栏最窄 320px 时的可用性。
5. 大会话下 `loadMore` 的内存占用。

前两项需要调接口，本机接口要密码，得请用户在浏览器控制台里跑脚本验证。

## 八、备注：能否知道每一步实际发给模型的内容

2026-12-08 补充。目标是轨迹页能回答"这一步到底发了什么给大模型"。结论：**托管服务自己不保存每次请求的内容，但公开的插件 SDK 提供了请求发出前的钩子，自己写一个插件就能从现在起把每次请求原样记下来，再通过公开接口交给界面。** 历史会话补不回来。以下均来自读类型定义和 SDK 文档，没有实测。

### 托管服务自己保存了什么

- **指令文件**（读上游 `dev` 分支源码）：官方 OpenCode 把发现的指令文件（`AGENTS.md`，没有时用 `CLAUDE.md`，含全局和项目的）作为一个指令来源管理，键名 `core/instructions`，值是 `[{ path, content }]`，`content` 是文件全文。变更时发 `session.instructions.updated`，带变更的键和渲染后的文字（新增给全文，修改给 diff）。见 `packages/core/src/instruction-discovery.ts`。本机是 v2.4.5，键名可能与 `dev` 不同。
- **agent 配置**：`agent.get` 的 `system`、`instructions`。
- **会话消息**：`session.message.list`，这是发给模型的消息的原料，但不是最终发送的那一份（见下）。
- **拼装后的请求**：没有任何接口返回。`session.context` 接口返回的也是 `SessionMessageInfo[]`，不是请求体。

### 插件 SDK 能截到什么

服务端插件 SDK（`@opencode/plugin`，就是仓库 `plugins/` 下自定义插件用的那套，见 ADR 0003）的会话钩子，定义在 `apps/plugin/src/promise/session.ts`：

| 钩子 | 拿到的内容 | 位置 |
| --- | --- | --- |
| `ctx.session.hook("context", …)` | 每次请求发出前：`system`（每段指令的来源键和文本在 `metadata.experimental.instructions`）、`messages`（完整消息数组）、`tools`（每个工具的描述和参数 schema）、`options`、`agent` | `session.ts:28-43` |
| `ctx.session.hook("http.request", …)` | 发给厂商的实际 HTTP 请求对象（地址、头、请求体） | `session.ts:93-100` |
| `ctx.session.hook("http.response", …)` | 厂商的响应 | `session.ts:102-109` |

- 请求分四种：`primary`（主循环）、`compaction`、`title`、`generate`。
- README 写明 `context` 钩子在"紧接厂商派发之前"运行，内容可改（`apps/plugin/src/README.md:113-119`）。也就是说其他插件的钩子也可能改它；我们的插件看到的是不是最终版，取决于钩子的执行顺序，这一点未确认。
- `http.request` 是最忠实的来源：那就是发出去的字节。

### 怎么交给界面

- 插件存：`ctx.storage.get / set / scan`（`apps/plugin/src/promise/storage.ts`）。
- 插件对外提供：`ctx.rpc.register(definition, handlers)`（`apps/plugin/src/promise/rpc.ts`）。
- 界面读取：公开 HTTP 接口 `client.rpc.call({ rpcID, method, input })`（`client.d.ts:239-241`）。
- 全程只用官方公开接口，不需要自有后端，不违反 ADR 0001。

### 限制

- 只能记录插件装好之后的请求。
- 请求体可能很大（含完整历史和工具 schema），要定保留策略。
- `experimental.*` 的命名和 `rpc` 属于较新的接口，升级时可能变。
- 读取 `http.request` 的请求体要用克隆，避免消费掉原始流，写的时候要验证。

### 实测结果（2026-12-08，原型插件 `plugins/request-recorder`）

装上原型插件后，用本仓库的这个会话实测，前三点里的前两点已确认：

- **加载**：拷到全局插件目录后，托管服务约 1 秒内自动发现并加载，不用重启。日志里没有报错。
- **请求体能安全读出**：用克隆读 `http.request` 的请求体，原请求照常发出。记录里的请求体是合法 JSON，顶层键有 `model`、`messages`、`tools`、`stream`、`stream_options`、`max_tokens`、`reasoning_effort`、`thinking`、`tool_stream`。
- **指令来源的键**（`context` 钩子里 `system[].metadata.experimental.instructions`），v2.4.5 上实际有六个：
  `core/codemode`、`core/mcp-guidance`、`core/skill-guidance`、`core/instructions`、`core/date`、`core/environment`。
  `core/instructions` 的内容是 `Instructions from: <路径>\n<文件全文>`，实测时只有仓库根的 `AGENTS.md` 一个文件。子目录的 `AGENTS.md` 没有出现在这里，是以消息的形式进入上下文的。
- **`context` 和 `http` 的内容对得上**：一次请求里 `context` 给 4 段系统提示词加 333 条消息，`http` 的请求体里是 334 条消息（系统提示词并成了第一条）。
- **凭据已脱敏**：`authorization` 头的值是 `[redacted]`，记录里搜不到密钥。

还没验证的：

- 多个插件同时注册 `context` 钩子时的执行顺序。

（`ctx.rpc.register` 加 `client.rpc.call` 这条路后来已验证是通的，见 `plugins/session-tracker/README.md`。）

实测发现的两件事：

- **一条记录很大**：这个会话平均每条 836 KiB，一次请求的两条记录约 1.9 MiB。按默认每个会话保留 50 条算，一个长会话会占约 40 MiB 的官方数据库。做正式版之前要定保留策略。
- **默认的请求体上限快不够**：默认 1 MiB，实测请求体已经 817 KB，再长一点就会被截断。

验证后原型已从全局插件目录删除。原型随后改成正式形状并改名 `plugins/session-tracker`（只记头部和每次请求的小记录）。它写进官方数据库的 37 条记录（约 29.5 MiB）也已清除。插件的存储落在官方数据库 `opencode.db` 的 `kv` 表，键形如 `plugin:<插件名的 UTF-16BE 十六进制>:<键>`。

### 由此定下的方向：只记缺的那部分

一条 `context` 记录约 854 KiB，构成是：

| 部分 | 大小 | 占比 | 连续两次请求之间 |
| --- | --- | --- | --- |
| 系统提示词 | 37.5 KiB | 4.4% | 没变 |
| 工具定义 | 11.3 KiB | 1.3% | 没变 |
| 请求选项 | 不到 0.1 KiB | 约 0% | 没变 |
| 消息 | 约 800 KiB | 约 94% | 每步追加 |

消息的大头是工具结果（约 496 KiB），其次是助手消息和用户消息。而消息是托管服务已经保存的（会话消息和工具输出都在），重复存一遍是浪费。

所以正式版只记托管服务没有的部分，每次请求一条小记录：

- 系统提示词、工具定义、请求选项，按内容哈希去重后存一份，记录里只放哈希。一个会话通常只有一两份（改了 `AGENTS.md`、压缩、切换模式时才会多一份）。
- 消息只记条数和内容哈希，不记正文。用来回答"这次请求发了多少条消息、和会话里存的对不对得上"。
- 这样每次请求从约 1.9 MiB 降到不到 1 KiB。

代价：拼不出逐字节精确的请求体。消息从会话里的存法转成厂商格式的那一步只存在于 `http.request` 的请求体里。要精确的时候有两个办法：保留"把某一次请求原样存下来"的手动操作；或者每个会话只留最近一次请求的完整请求体，覆盖写。非主循环的请求（压缩、起标题）的消息不是会话消息，这一类要么单独完整存，要么不记，做的时候再定。

建议下一步：在 `plugins/` 下写一个最小的记录插件验证以上四点，验证通过后再决定轨迹页的"请求原文"视图怎么做。

分析过程中有一处更正：最初依据 `@opencode/schema/dist/v1` 的旧模型，得出"没有首 token 时间、步骤是两个片段"的结论。核对客户端包后确认，公开接口返回的是 v2 模型，首 token 时间是有的，一步是一条消息。本文已按 v2 模型写。
