# 工具提示词到底进不进上下文：官方 OpenCode v2.5.1 的工具定义、权限过滤与 Code Mode 调研

> **2026-12-15 后续变更**：`pinpoint` 已切到 Code Mode（命名空间 `pinpoint`，短描述 `Use when you want the user to answer questions or review a plan, proposal, or any long text point by point.`）；`create_goal` 挂到 `goal` 命名空间（短描述 `Long-running goal; continues across turns until a reviewer confirms completion.`）；`compact_context` 保持直接工具（`codemode: false`）；`godot-ai` MCP 保持 Code Mode。下文记录的是切换前的调研状态。

用户的问题：默认提示词里，通过自定义插件给模式/会话塞进去的工具（包括系统工具）提示词往往比较长，这些提示词是不是都会直接塞到上下文中？

本文是只读调研，结论来自官方 OpenCode v2.5.1 源码树、本仓库自定义插件源码，以及对运行中托管服务的只读 HTTP 查询。调研日期：2026-12-15。没有修改代码、创建或修改会话，也没有重启/停止托管服务。

**依据与标记**

- 【源码·v2.5.1】官方源码树 `C:\Users\user\AppData\Local\Temp\opencode\src-v2.5.1`，下文所有 `packages/...` 路径都相对这棵树，行号以这棵树为准。只读查询 `/api/info` 确认本机托管服务版本为 `2.5.1`。
- 【源码·v2.4.6】旧版源码树 `C:\Users\user\AppData\Local\Temp\opencode\src-v2.4.6`，仅在对照时标出。
- 【源码·本仓库】本仓库 `plugins/` 与 `apps/` 下的代码和文档。
- 【实测】对运行中托管服务做只读 `GET` 得到的数字或返回：`/api/experimental/flag`、`/api/experimental/session/{id}/context/usage`、`/api/experimental/session/{id}/context/raw`，只读查询已有会话，未新建/修改会话。
- 【推断】基于源码与实测的推论，不是官方明文。

**先给直接回答（分情况，不能一句「是」或「否」）**

1. **工具的「提示词」就是注册时的 `description` 加输入参数 schema（JSON Schema，含每个参数的 `description` 等注解）**；直接工具以 `{name, description, inputSchema}` 作为独立 `tools` 字段发给模型，**不是**拼进系统提示词文本。它**每次主循环 step 都会重发**，**计入输入上下文/输入 token**；提供商前缀缓存只能复用未变的前缀，不能让工具定义从上下文里消失。【源码·v2.5.1】`packages/core/src/tool/runtime.ts:49-60`、`packages/core/src/session/model-request.ts:530`、`packages/core/src/session/runner/llm.ts:307-329`
2. **但插件工具不一定都进 `tools` 字段。** v2.5.1 的注册选项 `options.codemode` 默认为 true（只有显式写 `codemode: false` 才是直接工具）。在 `execute` 权限未被整体拒绝时：
   - `codemode: false` 的插件工具（本项目的 `pinpoint`、`compact_context`）是直接工具，长描述和 schema 每步都在 `tools` 字段里；
   - 没写 `options.codemode` 的插件工具（本项目的 `create_goal`）和默认的 MCP 工具走 Code Mode：`tools` 字段里只保留一个 `execute`，它们只在系统提示词里的 Code Mode 目录占命名空间行；未 pinned 的工具默认连描述都不展开，要靠 `execute` 里的 `search` 按需查。
   【源码·v2.5.1】`packages/core/src/tool/runtime.ts:384`、`packages/core/src/tool.ts:619-697`、`packages/core/src/codemode/catalog.ts:50-60,125-139`
3. **被权限整体 deny 的工具，描述不会进上下文。** 过滤发生在列表组装阶段（`Tool.snapshot` → `SessionContext.select`），不是只剩执行时检查：工具动作被有效权限策略整体拒绝（所有资源都只能得到 deny）时，该工具从直接工具定义和 Code Mode 目录/搜索里一起被剔除，描述与 schema 都不发送。**但 `ask` 或只针对部分资源的 deny 不会把它移出上下文**：工具仍带完整描述出现在列表里，调用到被拒资源时才在执行层报错。【源码·v2.5.1】`packages/core/src/tool.ts:634-642`、`packages/core/src/permission/policy.ts:150-201`
4. **极简模式（先 deny `*`，再 allow `shell`/`read`）里，未放开工具的描述不会发给模型。** 基线极简模式的有效策略下，除 `shell`/`read` 外所有工具动作都被整体拒绝，且 `execute` 也被拒绝，所以 Code Mode 整个关闭，最终只剩 `read`、`shell` 两个直接工具定义；技能指引、MCP 指引、Code Mode 目录也都不进系统提示词。实测该模式会话只有 2 个工具定义（共 2,439 字符 / 约 696 token）。【源码·v2.5.1】`packages/core/src/plugin/agent.ts:74-94`、`packages/core/src/session/context.ts:176-211`、`packages/core/src/tool.ts:623-646`；本仓库 `plugins/harness-modes/modes.ts:25-29`；【实测】见第 6 节
5. **极简模式或任何自定义模式一旦通过会话级权限放开额外工具，要分两种情况**：
   - `execute` 仍被 `*` deny 拒绝（目前极简模式边栏不会生成 `execute` 的放行规则，`ctx.tool.list()` 只列已注册工具，而 `execute` 是 snapshot 临时合成的）：Code Mode 不可用，**被放开的默认 Code Mode 工具（例如整台 MCP 服务器的全部工具、`create_goal`）会退化成直接工具，全量描述和入参 schema 每步进入 `tools` 字段**。
   - `execute` 被放行：默认 Code Mode 工具回到目录/搜索，只有 `codemode: false` 的直接工具继续全量进 `tools` 字段。
   【源码·v2.5.1】`packages/core/src/tool.ts:619-697`、`packages/core/src/tool.ts:617`；本仓库 `plugins/harness-modes/minimal-config.ts:107-111`、`plugins/harness-modes/tools.ts:81-85`
6. **Code Mode 的目录确实会作为文本进入系统提示词**，但它是一份压缩后的目录，不是所有工具定义：默认只有命名空间行（名字、工具数量、命名空间描述）和 pinned 工具的完整签名/描述；未 pinned 工具的完整描述默认不在初始上下文里，模型在 `execute` 里调 `search` 后才作为工具结果进入对话。当前 v2.5.1 服务实测：会话里 14 个直接工具定义约 4,298 token，而 Code Mode 目录文本只有 2,890 字符 / 约 826 token。【源码·v2.5.1】`packages/core/src/codemode/instructions.ts:32-41`、`packages/core/src/codemode/catalog.ts:50-168`；【实测】见第 6 节
7. **工具之外确实还有额外文字进系统提示词**：默认骨架提示词里按工具名插入的 `${OPENCODE_TOOL_GUIDANCE}`、Code Mode 目录与 `agent()/llm()` 指引、MCP 服务器说明、技能列表、AGENTS.md、模型家族提示词，以及插件 `session.context` 钩子往 system/messages/tools 里加的东西（如动态追加子代理列表、worktree 提示、极简模式替换固定提示词）。这些与工具定义分开，但同样占上下文 token。【源码·v2.5.1】`packages/core/src/session/system-prompt.ts:9-27`、`packages/core/src/session/context.ts:227-251`、`packages/core/src/tool/plugin/subagent.ts:211-238`、`packages/core/src/tool/plugin/opencode.ts:105-115`
8. **本项目控制长描述的手段**（不改代码的前提下按成本从低到高）：给工具/模式加整体 deny 权限（完全移出上下文）；让非高频工具走默认 Code Mode（不要设 `codemode: false`，不要 pin，短命名空间描述，依赖 `search`）；用注册条件与 `ctx.tool.reload()` 关掉整个工具；对直接工具用 `session.context` 钩子删除 `event.tools[name]`（但只对直接工具+`execute` 有效，且不会自动清理系统提示词里已生成的指引）；精简工具 description 和参数 schema 描述。详见第 7 节。

---

## 1. 工具的「提示词」到底是什么

### 1.1 注册对象到模型定义

工具在 v2.5.1 里统一走 `Tool.Info`：`{ name, description, input, output?, freeform?, options?, execute }`，其中 `input` 可以是 Effect Schema、Standard Schema 或原生 JSON Schema（MCP 直接传 MCP 的 `inputSchema`）。注册时 `commit()` / `register()` 把每个工具转换成 `ToolDefinition` 并缓存到 `definitions` Map：

- `definition(tool, codemode = false)` 生成 `{ type: "tool", name: effectiveName(tool), description: overrides?.description ?? tool.description, inputSchema: inputJsonSchema(...), freeform?, outputSchema? }`；`codemode` 为真且 `options.codemode` 是对象时，Code Mode 专用的 `description`/`input`/`output` 覆盖直接定义值。
- `inputJsonSchema` 把 Effect Schema 转成 JSON Schema（参数上的 `Schema.annotate({ description })` 变成 JSON Schema 的 `description`；做过去 `allOf`、内联 `$ref` 等适配，避免 schema 抖动破坏缓存）。
- 直接工具发给模型的是 `{name, description, inputSchema}`；**`outputSchema` 不出现在厂商的 `tools` 字段里**（各协议 lowering 只用 name/description/inputSchema）。在 Code Mode 目录/搜索签名里，输入和输出 schema 会被渲染成 TypeScript 签名（含参数和输出字段的 JSDoc 描述），这是唯一会带出输出类型的路径。
  【源码·v2.5.1】`packages/schema/src/tool.ts:96-126`、`packages/core/src/tool/runtime.ts:49-60,236-277`、`packages/core/src/tool.ts:570-591,883-902,942-947`、`packages/ai/src/schema/tools.ts:86-105`、`packages/core/src/codemode/tool.ts:1284-1326`、`packages/codemode/src/codemode/tool-schema.ts:166-219,258-284`、`packages/codemode/src/codemode/tool-runtime.ts:166-188`

具体来源：

- **官方内置工具**：`description` 是 `tool/plugin/*.ts` 里写死的字符串或函数（如 `shell` 的 `description(shell, codeMode)`，会随所选 shell 和 Code Mode 变化）；参数 schema 上的 `.annotate({ description })` 也是提示词的一部分。例如 `read` 的 `description` 与 `path/offset/limit` 参数描述在 `read.ts:19-43,57-66`；`shell` 在 `shell.ts:48-81,798-810`。
- **MCP 工具**：MCP 发现后以 `description: tool.description ?? ""`、`input: tool.inputSchema as JsonSchema.JsonSchema`、`output: tool.outputSchema ?? {}` 注册，并带 `options.namespace = namespace(server)` 与 `options.codemode`（默认 true；`tool.codemode === false` 才是 false；只读/idempotent 标记只影响 Code Mode resume 语义）。MCP 工具没有单独的 `description` 包装，长描述完全来自 MCP 服务器清单。【源码·v2.5.1】`packages/core/src/tool/mcp.ts:88-102`
- **自定义插件工具**：`ctx.tool.transform(tools => tools.add({...}))` 注册同一个 `Tool.Info`；`description` 与 `input` 就是模型看到的内容。`description` 还可以在每次请求的 `session.context` 钩子里被改写（见 1.2）。
- **Code Mode 工具**：`execute` 自身的定义由 `CodeModeTool.create()` 生成，`description(full, repl)` 是固定长文本（含“只能通过 tools 调目录里的工具，不要猜名字，用 `tools.<namespace>["name"]`”等），`input` 是 `{ code: string }`（full 模式扩展 `timeout`/`background`），`freeform` 为 `{type:"text", field:"code"}`。其余 Code Mode 工具在 `inventoryTools` 里使用 `definition(tool, true)`，目录里展示的是名字/签名/描述。【源码·v2.5.1】`packages/core/src/codemode/tool.ts:222-261,627-689,1044-1056,1176-1214,1284-1326`

### 1.2 描述不是永远是静态的：context 钩子可以按请求改写

`session.context` 钩子在每次请求组装完快照之后、发给模型之前触发。事件里的 `tools` 是 `{ [name]: { description, input } }` 的深拷贝，插件可以改描述、改 input schema、删除工具；新增的「发明工具」在钩子结束后会被丢弃。官方自己就用了这个机制：

- `subagent` 工具在 context 钩子里读取当前 agent 可见的子代理列表，把 `Available subagents: - id: description ...` 追加到 `tool.description` 末尾（所以 `subagent` 的描述长度随可用 Agent 数量增长）。【源码·v2.5.1】`packages/core/src/tool/plugin/subagent.ts:211-238`
- `codemode-agents` 注册的 `structured_output` 默认 `codemode:false`，但 context 钩子对普通会话直接 `delete event.tools[OUTPUT_TOOL]`，只对带结构化输出标记的 Code Mode 子会话保留并按子会话 schema 改写 `tool.input`。【源码·v2.5.1】`packages/core/src/tool/plugin/codemode-agents.ts:85-128`
- 本项目的主动压缩插件在开关关闭或子会话时 `delete event.tools[COMPACT_TOOL_NAME]`，让直接注册的 `compact_context` 在这些请求里不出现；工具本身用 `options: { codemode: false }` 显式作为直接工具注册，目的就是能进 `event.tools` 被精确隐藏与直接调用。【源码·本仓库】`plugins/proactive-compaction/lifecycle.ts:164-166,307-322`、`plugins/proactive-compaction/index.ts:47-71`

钩子返回后的处理规则很关键：只有能按对象身份或同名匹配回原 `ToolDefinition` 的条目才保留，并采用钩子改写后的 `description`/`input`；删除的条目不发送，执行时也会被拒绝（`Tool is not available for this request`）。但执行时输入校验仍使用注册时的原 schema，不是钩子里改过的 schema——改 schema 只改变「给模型看的广告」，不改变执行校验。【源码·v2.5.1】`packages/core/src/session/model-request.ts:455-491,530,621-622`、`packages/core/src/tool.ts:722-725`

### 1.3 本仓库几个具体工具的形态（源码对照）

| 工具 | 注册方式 | 在 v2.5.1 里的进入方式（默认 build，`execute` 可用） | 实测大小/备注 |
| --- | --- | --- | --- |
| `pinpoint` | `options: { codemode: false }`（`plugins/pinpoint-tool/index.ts:27-33`），描述与 JSON Schema 在 `plugins/pinpoint-tool/review.ts:22-52` | 直接工具，每次请求进 `tools` 字段 | 该会话工具定义 JSON 中 1,844 字符 / 约 527 token（含描述+schema）；只在有权限的会话出现，极简模式/explore 里不出现 |
| `compact_context` | `options: { codemode: false }`（`plugins/proactive-compaction/index.ts:61-69`），描述与 schema 在 `compaction.ts:9-27` | 直接工具，每次请求进 `tools` 字段；子会话或关闭时 context 钩子删除 | 902 字符 / 约 258 token；注意 `contextUsage` 统计的是钩子前快照，可能仍显示它 |
| `create_goal` | 没有 `options`，因此 `defaultCodeMode()` 为 true（`plugins/goal-tool/index.ts:24-28`；描述/schema 在 `goal.ts:13-31`） | Code Mode 工具：不在 `tools` 字段，只在 `core/codemode` 目录出现为 `- create_goal (1 tool, none shown)`；未 pin、没有命名空间描述，所以完整描述默认不进初始上下文；模型通过 `execute` 内的 `search` 才取到 | 实测 `core/codemode` 系统段里能看到这一行；只有 `execute` 被整体拒绝或工具改成直接注册时才全量进 `tools` |
| `godot-ai` MCP 工具 | 无 `options.codemode:false`，默认 codemode true；权限动作是 `godot-ai_<tool>`（`packages/core/src/tool/mcp.ts:28-30,88-102`） | Code Mode 工具：当前服务实测目录显示 `- godot-ai (47 tools, none shown)`，无描述；搜索时才展开 | 如果模式/session 拒绝 `execute` 但放开了这些 MCP 动作，会变成 47 个直接工具定义全量进 `tools`（见第 7 节） |

---

## 2. 工具定义放在请求哪里、每步发不发、算不算 token

### 2.1 一次主循环请求的组装链路

注：v2.5.1 的 `packages/core/src/session/prompt.ts` 只做输入准备（`SessionPrompt.prepare`：触发 `session.prompt` 钩子、物化附件、解析用户显式 `@skill`），**不负责模型请求的 system/tools 组装**；实际组装在 `session/model-request.ts`（`baseTranscript` + `SessionModelRequest.prepare`），主循环驱动在 `session/runner/llm.ts`。

1. **每步先重选上下文**：`SessionRunner.drain` 的 `while` 循环每步调 `advanceToStep` → `prepareContext` → `context.select(sessionID)`（`llm.ts:215-231,239-246,249-256`）。`SessionContext.select` 每步重新计算有效权限策略、`flags`、模型策略和 `registry.snapshot(policy, ...)`，并加载所有 instruction 来源。【源码·v2.5.1】`packages/core/src/session/context.ts:166-253`
2. **组装 transcript**：`SessionModelRequest.baseTranscript` 把 system 分成初始两段（`agent.system` 或默认骨架；`Instructions.join(input.initial)` 指令块），并把历史消息转成模型消息。【源码·v2.5.1】`packages/core/src/session/model-request.ts:113-142`
3. **主循环请求**：`context.request.primary({ session, agent, model, tools: loaded.tools, system: transcript.system, messages, toolChoice, ... })`；`SessionModelRequest.prepare` 把 `tools.definitions` 逐个复制成钩子可改的 `{description, input}` 并触发 `session.context` 钩子，随后用钩子结果构造 `ai.request({ ..., system, messages, tools: Array.from(hooked, ...), toolChoice, ... })`。**`tools` 是 `LLMRequest` 的独立顶层字段**，与 `system`、`messages` 并列。【源码·v2.5.1】`packages/core/src/session/runner/llm.ts:308-329`、`packages/core/src/session/model-request.ts:445-534`
4. **各厂商协议**把 `request.tools` 降级为各自请求体的 `tools` 字段，不拼进系统文本：
   - OpenAI Chat：`tools: [{ type: "function", function: { name, description, parameters: inputSchema } }]`；OpenAI Responses 用 `tools`（部分新模型用 `additional_tools` 的 developer 项，见 `openai-responses.ts:142-156,240-256`）；AI SDK 适配器 `aisdk.ts` 用 `tools: flattenTools(...).map(tool)` 并映射为 `LanguageModelV3FunctionTool { name, description, inputSchema }`。
   - Anthropic Messages：`tools: [{ name, description, input_schema: inputSchema }]`。
   - Gemini：`tools: [{ name, description, parametersJsonSchema: inputSchema }]`。
   系统内容单独由 `system` 字段发送；AI SDK 路径把 system 各 part 文本用 `\n\n` 拼成一条 system prompt（`aisdk.ts:560-583`），原生协议把 `request.system` 按 part 发送。【源码·v2.5.1】`packages/ai/src/protocols/openai-chat.ts:348-371,824-850`、`packages/ai/src/protocols/anthropic-messages.ts:487-492,950-980`、`packages/ai/src/protocols/gemini.ts:241-245,406-443`、`packages/core/src/aisdk.ts:536-557,731-738`
5. **每个 step 都发**：`runStep` 的每一步（以及同一步的模型重试）都会重新走 `context.request.primary`，完整 `tools` 数组随每次请求发送；OpenCode 不在会话历史里持久化「当前工具定义」，模型调用记录里只有 tool-call/tool-result 消息。`SessionContext.select` 每步重建快照，因此工具列表变化（插件重载、MCP 刷新、会话权限变化）下一步即可见。【源码·v2.5.1】`packages/core/src/session/runner/llm.ts:249-256,275-340`、`packages/core/src/tool.ts:619-697`
6. **达到最大步数时**：仍把工具定义保留在请求里（注释写明是为了保持提供商缓存前缀），只把 `toolChoice` 设为 `"none"`，并在消息末尾追加 `MAX_STEPS_PROMPT`；本地执行入口也会因 `toolChoice.none` 直接拒绝工具调用。也就是说「工具禁用」不是从上下文删掉工具，而是 `tool_choice: none`。【源码·v2.5.1】`packages/core/src/session/runner/llm.ts:307-329`、`packages/core/src/session/runner/step.ts:134-136`、`packages/core/src/session/runner/max-steps.ts:1-15`
7. **旁路请求**：`title` 请求不带工具（`input.tools` 未传时 `prepare` 用空快照，`model-request.ts:451-454`；`title.ts:84-96`）；`compaction` 请求默认带同一份 `context.tools`（`compaction.ts:896-906`），若需要把长历史压扁到目标大小则会构造 `tools: []` 的文本版请求（`compaction.ts:798-826`）；`generate` 无输出 schema 且带历史时也会带 session 工具，带 `output` schema 时只带强制输出工具（`generate.ts:75-117,166`）。【源码·v2.5.1】

### 2.2 是否计入上下文与输入 token

**是。** 无论厂商把 `tools` 放在请求体哪个字段，工具定义都是模型输入的一部分，计入 prompt/input token。源码里的三处口径互相印证：

- 提供商 usage：`SessionUsage.tokens` 把 usage 记为 `input`（非缓存输入）+ `cache.read` + `cache.write`；上下文占用 `promptTokens = input + cache.read + cache.write`。缓存命中只是把同一批输入分成缓存读写计费，不会让工具定义不再占上下文窗口。【源码·v2.5.1】`packages/core/src/session/usage.ts:12-21`、`packages/core/src/session/compaction.ts:1040-1041`
- 自动压缩的估算 `estimatePrompt` 无历史锚点时调 `estimateRequest({ system, tools: context.tools.definitions, messages })`；`estimateRequest` 明确把 `system`、`tools`、`messages` 三部分相加，`estimateTool` 按 `name + description + JSON.stringify(inputSchema)` 估 token（约 4 字符/token）。已有上一响应 usage 时，measured 已包含工具定义。【源码·v2.5.1】`packages/core/src/session/compaction.ts:1189-1222,1298-1310`
- 官方上下文占用接口 `contextUsage` 把每个 `ToolDefinition` 序列化为 `{name, description, inputSchema}` JSON，按 3.5 字符/token 估算，并作为单独项 `Tool definitions (N)` 统计；注意它在 bucket 里归到 `cm_catalog`（界面中文文案是「代码模式目录」），并不表示它只是 Code Mode 目录；`cm_catalog` 里同时有工具定义和 `core/codemode` 目录文本。【源码·v2.5.1】`packages/core/src/session/context-usage.ts:109-110,251-257,625-642`、`packages/core/src/session/context-usage-classify.ts:20-40`、`packages/schema/src/session-context-usage.ts:11-27`；本仓库 `apps/gui-plugins/src/context/i18n/zh.ts:95`

### 2.3 缓存机制：有前缀缓存，但定义仍每次发送

- **提供商前缀缓存**：官方 OpenCode 通过 `request.cache`、请求头亲和性等复用前缀：`model-request.ts:497-515` 设置 `x-session-affinity` / `x-session-id` 等，session affinity 让子会话/分叉共享父会话的缓存路由（`session/affinity.ts:5-7`）。`model.cache.ttl` 存在时传 `cache` TTL；`packages/ai/src/cache-policy.ts` 的自动策略默认在「最后一个工具定义、system 首尾、对话尾部」放缓存断点（`cache-policy.ts:6-11,30-39,75-101`）；Anthropic 的 4 个断点按失效顺序 tools → system → messages 分配（`anthropic-messages.ts:944-951`）；Qwen 忽略工具定义上的断点而与 system 一起缓存（`cache-policy.ts:58-64`）；部分网关/厂商还支持 `prompt_cache_key`（`plugin/provider/prompt-cache-key.ts:25-42`）。其它协议和 AI SDK 也各自传 cache hints / TTL。
- **OpenCode 进程内复用**：`ToolDefinition` 在注册时转换一次并存放 `definitions`（`tool.ts:90,942-947`）；直接工具定义按名字排序（`tool.ts:693-695`）；Code Mode 的 inventory、渲染后的 catalog 与 `execute` 定义按 mode+工具名列表缓存（`tool.ts:544-550,648-688`，最多 32 份）；工具定义和 system 的 instructions 初始基线冻结在 session/instruction_state 中，后续变化用新增的系统消息传递（见 4.1）。**这些都没有跳过每步发送 `tools` 字段**，只是保持字节稳定以命中提供商前缀缓存。
- **破坏缓存的情况**：每步工具列表/顺序变化（权限变化、MCP 工具刷新、插件 reload）、`session.context` 钩子按请求改写 description/input、system 首段变化（agent 切换、模型切换）、instructions 变化等，都会让前缀从变化处失效；所以源码把变化较大的 Agent 指令放最后（`context.ts:227-250` 注释），并在最大步数仍保留工具定义只改 `toolChoice` 以保住前缀（`llm.ts:325-326`）。

---

## 3. 哪些工具进入一次请求：过滤发生在哪一层

### 3.1 分层顺序总览

| 层 | 发生位置 | 作用与结果 |
| --- | --- | --- |
| 1. 注册表 | `Tool.Service` 状态，`tool.ts:570-591,617`；内置工具、MCP `tools.transform`、插件 `ctx.tool.transform` | 决定当前 Location 有哪些已注册工具（名称、description、input schema、`options`）。没有 v2.5.1 的 `tool.enabled` 字段；工具是否存在由是否注册、是否被 transform 条件添加/移除、`ctx.tool.reload()` 决定。MCP App 仅对 App 可见的工具（`mcp_apps` 且 visibility 不含 model）在注册时不加入（`tool/mcp.ts:85-88`）。 |
| 2. Agent 与会话权限 | `SessionContext.select` → `Policy.fromRules(agent.info.permissions, session.permissions ?? [])`，`context.ts:173-176` | 合并规则是后匹配覆盖先匹配。Agent 的权限来自官方自带的插件（如 `explore` 先 deny `*` 再 allow 若干动作，`plugin/agent.ts:74-94`；`plan` 加 question allow、edit deny `*` 再 allow plan 目录，`plugin/plan.ts:27-36`）、配置文件和全局权限（`config/plugin/agent.ts:59-108`）。v2.5.1 的 `ConfigAgent.Info` 没有 `tools` 字段，只有 `permissions`（`packages/schema/src/config/agent.ts:13-29`）；旧配置的 `tools: {name: boolean}` 在规范化时迁移为 `{action, resource:"*", effect: allow|deny}` 权限规则（顶层：`config/normalize.ts:562-574`；旧 Agent 配置：`v1/config/agent.ts:50-57`）。 |
| 3. 模型策略隐藏 | `modelTools`，`packages/core/src/tool/model-policy.ts:10-26`，由 `context.ts:209-210` 传入 `snapshot` | 隐藏集合：没有可用 websearch 时隐藏 `websearch`；`full_codemode` 开启时隐藏 `glob`/`grep`/`webfetch`；GPT-5+ 类模型隐藏 `edit`/`write`（保留 `patch`），其它模型隐藏 `patch`。 |
| 4. 列表组装过滤与分流 | `Tool.snapshot`，`tool.ts:619-697` | `codeModeEnabled = !isActionDenied(policy, "execute")`。逐个注册工具：`hidden` 命中则跳过；`isActionDenied(policy, tool.options?.permission ?? name)` 为真则跳过；若 Code Mode 可用且 `defaultCodeMode(tool)`（`options.codemode !== false`）且不在 `keepDirect`（v2.5.1 `modelTools` 返回的 `direct` 恒为空集）→ 进入 `codemodeEntries`；否则进入 `direct`。最终 `definitions` = 按名称排序的 `direct` + `execute`（若 Code Mode 可用）。`codemodeEntries` 构成 inventory，用来生成目录与 `search` 索引。**权限整体 deny 的工具在这里就被剔除，描述与 schema 都不再进入任何上下文。** |
| 5. context 钩子（按请求） | `SessionModelRequest.prepare`，`model-request.ts:455-491`；钩子类型 `packages/plugin/src/effect/session.ts:41-44` | 钩子拿到直接工具+`execute` 的 `{description,input}` 深拷贝，可删除/改写；删除后不发送，执行也会报 `Tool is not available for this request`（`tool.ts:722-725`）。**注意：`event.tools` 不含 Code Mode inventory 里的单个工具**，所以删除一个默认 Code Mode 工具（如 `create_goal`、单个 MCP 工具）在 `event.tools` 里通常找不到它；只能删除 `execute`（连带所有 Code Mode 工具不可用）或在前面用权限/注册过滤。 |
| 6. 执行时权限 | 各工具实现里的 `permission.assert` / `permission.evaluate`；`Tool.ts:727-755`、`permission.ts:351-379` | 列表可见性不是执行授权：即使工具出现在列表，调用到被 deny/ask 的具体资源仍会在执行时被拦或询问。`ask` 在执行时发起权限请求/等待回复；资源级 deny 在执行时返回 `BlockedError`/`ToolFailure` 给模型。 |

### 3.2 权限语义：整体 deny、ask、局部 deny 的区别

`PermissionPolicy` 的规则求值是 last-match-wins（`policy.ts:104-135`）；`isActionDenied(policy, action)` 不是「存在一条 deny」，而是「该 action 所有可能资源都保证得到 deny」：它用 `reachableEffects` 从初始 `{ask}` 折叠匹配规则，通配资源（universal pattern）会清空集合并设成新 effect，非通配资源只追加 effect；只有结果集合恰为 `{deny}` 才返回 true（`policy.ts:150-201`）。因此：

- **整体 deny**（例如 `*` deny 且后面没有该 action 的 allow/ask；或 `edit` deny `*` 且无后续可放行规则）：`isActionDenied` 为 true，工具在 `Tool.snapshot` 阶段被跳过（`tool.ts:636`）。直接工具不会出现在 `tools`，Code Mode 工具不会出现在目录、搜索或 inventory，MCP 服务器若没有任何可见工具，其 `mcp_instructions` 也不会进入系统提示词（`mcp/instructions.ts:85-102`）。`execute` 动作整体被拒时 `codeModeEnabled=false`，不生成 `execute`，也不生成 Code Mode 目录（`CodeModeInstructions.make(undefined)` 渲染为 removed；`tool.ts:623-646,691`、`context.ts:234`）。
- **`ask`**：工具保留在上下文里，调用时弹权限请求/等待用户确认。例如默认 agent 的权限里 `read` 对 `*.env` 是 `ask`（`packages/schema/src/agent.ts:48-65`），`read` 工具仍然出现。
- **局部 deny（按资源）**：只要存在其它可放行的资源，effect 集合含 allow/deny 多个值，`isActionDenied` 为 false，工具仍出现在上下文；被 deny 的资源在执行时才拦截。典型例子：`plan` 模式先 `edit` deny `*` 再 `edit` allow `plan` 目录（`plugin/plan.ts:33-35`），因为存在 allow 资源，`edit`/`write` 工具仍会在 `plan` 会话的 `tools` 里出现（实测 plan 会话 14 个工具定义，与 build 相同，见第 6 节），但改 plan 目录之外的文件会在执行时被拒绝（`EditTool` 等的 `permission.assert` 检查）。
- **权限动作名**：过滤时动作取 `tool.options?.permission ?? name`（`tool.ts:636`），其中 `name` 是注册时的 effective name（带命名空间时是 `namespace.replaceAll(".", "_") + "_" + name`，如 MCP 的 `godot-ai_animation_create`；`tool/runtime.ts:379-382`、`tool/mcp.ts:28-30`）。`edit`、`write`、`patch`（以及 `opencode_edit`）共享权限动作 `edit`（`tool/plugin/edit.ts:288-297`、`write.ts:43-52`、`patch.ts:63-72`、`opencode.ts:220`）；MCP 工具没有额外 `options.permission`，所以动作就是其扁平化名字（`tool/mcp.ts:105-111` 的异步执行检查也用同名动作）；`execute` 用特殊动作 `"execute"`（`tool.ts:912-913`）。插件可以用 `options.permission` 把工具绑定到另一个动作（如 `"edit"`）。如果某工具内部 `permission.assert` 使用的动作/资源与列表过滤动作不同，它可能「留在列表里但调用时被拒」，这是 leaf 自己的权限检查决定的。
- **技能**：`SkillInstructions.load(policy)` 调用 `Skill.available`，按 `PermissionPolicy.evaluate(policy, "skill", skill.id).effect !== "deny"` 过滤每个技能 id（`skill.ts:87-88`、`skill/instructions.ts:61-68`），所以按技能资源的 deny 能把它从技能列表中剔除；技能工具本身则按 `skill` 动作整体过滤。注意 `eval` 是静态策略求值，不会触发 `permission.evaluate` 插件钩子（例如极简模式的技能白名单钩子只在执行时拒绝，执行前技能指引仍可能列出所有技能，见 7.2）。

### 3.3 极简模式与「会话级只放开部分工具」逐条说明

- **极简模式基线**：`plugins/harness-modes/modes.ts:21-39` 注册 Agent `minimal`，权限顺序为 `*/* deny` → `shell/* allow` → `read/* allow`。`Policy.fromRules` 保留顺序，后匹配覆盖。对 `shell`/`read` 之外的动作（包括 `execute`、`edit`、`write`、`pinpoint`、`skill`、`subagent`、`create_goal`、每个 MCP 工具动作），匹配到的只有 `*` deny，`isActionDenied` 为 true；`Tool.snapshot` 全部剔除。`execute` 也被整体拒绝，故 `codeModeEnabled=false`，不存在 Code Mode 目录、不会把默认 Code Mode 工具转成直接工具（因为它们自己也被权限拒绝），也不存在 `execute` 定义。实测基线极简会话只有 `read` + `shell` 两个直接工具定义，系统提示词也没有 `core/codemode`、`core/skill-guidance`、`core/mcp-guidance`（仍保留固定 agent prompt、模型 identity、`core/instructions`（AGENTS.md）、date、environment）。【源码·v2.5.1】`packages/core/src/permission/policy.ts:150-201`、`packages/core/src/tool.ts:623-642`、`packages/core/src/session/context.ts:200-250`；【实测】第 6 节
- **极简模式扩展配置 / 会话级权限只放开部分工具**：`plugins/harness-modes/minimal-config.ts:99-111` 把额外开放的能力生成为追加到会话 `permissions` 的 `allow` 规则（每个动作 `resource:"*"`）；`index.ts:65-72` 只负责在配置激活时把固定系统提示词替换为不枚举工具的扩展版。`SessionContext.select` 把 `session.permissions` 追加在 agent 规则之后（`context.ts:176`），所以被追加 allow 的动作不再是整体 deny，会进入快照；没被追加的工具动作仍然整体 deny，描述与 schema 不进入上下文。**关键副作用**：因为极简模式原有 `*/* deny` 仍拒绝 `execute`，而这些规则没有放行 `execute`，`codeModeEnabled` 仍为 false，所有被放开的默认 Code Mode 工具都会走直接工具分支（`tool.ts:637` 条件不成立 → `direct.set`），完整 description + inputSchema 进 `tools` 字段；例如勾选整台 `godot-ai` MCP 服务器会把当时全部 47 个工具都作为直接定义发给模型。只有手工给会话权限追加 `{action:"execute", resource:"*", effect:"allow"}`，才会恢复 Code Mode 分流（此时 `execute` 与直接工具定义照旧，默认 Code Mode 工具回到目录/搜索）。【源码·v2.5.1】`packages/core/src/tool.ts:623-697`；【源码·本仓库】`plugins/harness-modes/minimal-config.ts:107-111`、`plugins/harness-modes/index.ts:18-20,65-72`
- **会话级权限继承**：`Session.create` 里子会话未显式给权限时继承父会话 `permissions`（`session.ts:333-336`；`subagent.ts:147-159` 创建子会话不传 permissions；`codemode-agents.ts:372` 创建结构化输出子会话时显式传 `[...(parent.permissions ?? []), {action: OUTPUT_TOOL, ...allow}]`）。而 `Policy.fromRules(agent.permissions, session.permissions)` 总是把会话规则放在 agent 规则之后，所以父会话追加的 allow 在子会话里也排在子 Agent 自己的 deny 之后并可能覆盖它——这是自定义模式/子代理场景里需要留意的权限语义，不是工具列表本身的 bug。【源码·v2.5.1】`packages/core/src/session.ts:333-336`、`packages/core/src/session/context.ts:175-176`、`packages/core/src/tool/plugin/subagent.ts:147-159`、`packages/core/src/tool/plugin/codemode-agents.ts:368-374`
- **`context` 钩子删除 vs 权限过滤**：权限过滤发生在快照组装阶段，删得彻底且不需要每请求钩子；`context` 钩子删除发生在快照之后，适合按会话状态/是否子会话等运行期条件决定，例如主动压缩插件隐藏 `compact_context`。但 context 钩子删除有两个边界：（1）只删得到 `event.tools` 里的条目，即直接工具 + `execute`，删不到 Code Mode inventory 里的内部工具；（2）`baseTranscript` 的系统提示词和初始 instructions 在钩子之前已由快照生成，删工具不会自动删系统提示词里依据工具名生成的 `${OPENCODE_TOOL_GUIDANCE}` 或已冻结的 `core/codemode` 目录文本；要让这些也消失，得同时改 `event.system`，或在更早的权限/快照层拒绝。【源码·v2.5.1】`packages/core/src/session/model-request.ts:113-142,468-491`、`packages/core/src/session/system-prompt.ts:9-27`、`packages/core/src/tool.ts:722-725`
- **`tool.enabled` 不存在**：v2.5.1 的 `Tool.Info`/`Tool.Options` 没有 `enabled` 字段（`packages/schema/src/tool.ts:83-126,182-197`）；「关闭工具」靠不注册、`ctx.tool.transform` 条件添加/`remove`/`update`、`ctx.tool.reload()`、权限整体 deny、模型策略隐藏或 context 钩子删除。旧版配置的 `tools` map 已迁移为 permissions（见 3.1 表）。

---

## 4. 系统提示词有哪些来源段，工具额外说明和工具定义分开吗

### 4.1 系统提示词来源

物理上，`baseTranscript` 先构造两个 `SystemPart`：`[base, instructions]`（`model-request.ts:123-133`），随后 `session.context` 等钩子可改写/插入/追加；`contextUsage` 展示时会把 instructions 按来源拆成多条逻辑项。按 v2.5.1 的逻辑来源：

| 来源（逻辑） | 内容 | 源码位置（v2.5.1） |
| --- | --- | --- |
| `system[0]` 基础/Agent 提示词 | 若 Agent 有 `agent.system`（`explore`、`title`、`summary`、极简模式、自定义 agent 的 prompt）则原样替换；否则用 `session/runner/prompt/system.txt`，其中 `${OPENCODE_TOOL_GUIDANCE}` 根据快照工具名中是否有 `shell`/`write`/`edit` 插入对应提示。GPT/Claude/Meta/Trinity 等模型家族再由 `OptimizePlugin` 覆盖或追加对应模板（有 `agent.system` 时跳过）。 | `session/system-prompt.ts:5-27`、`session/runner/prompt/system.txt:1-16`、`plugin/optimize.ts:18-59,77-102`、`plugin/agent.ts:7-17,52-117`、`config/plugin/agent.ts:59-108` |
| `plugin/identity` | `# Your Model`：模型名称、Provider ID、Model ID；由 context 钩子插到 system 第 2 位。 | `plugin/identity.ts:10-29` |
| `core/codemode` | Code Mode 指引 + 目录：说明只有 `execute` 里的 `tools.*` 能调目录工具，给 `search(...)` 签名，列出命名空间行和 pinned 工具描述/签名；`execute` 被整体拒绝时该源为 removed，不出现。 | `codemode/instructions.ts:9-41,152-167`、`session/context.ts:233-234` |
| `core/codemode-agents` | 当 `codemode_agents` flag 开启、Code Mode 可用且插件已加载时，说明 `agent()/agent.start()/llm()` 全局；若 `subagent` 动作整体被 deny 则用 `llmOnlyGuide` 版本。 | `codemode/agents.ts:236-271`、`session/context.ts:235-238` |
| `core/mcp-guidance` | `<mcp_instructions>`：来自 MCP 服务器 initialize 的 instructions，只列「本快照里至少有一个可见工具（直接或 Code Mode）」的服务器；Code Mode 可用时为每个服务器加一行「通过 execute 的 tools["namespace"] 调用」，否则不加。 | `mcp/instructions.ts:19-45,85-102` |
| `core/reference-guidance` | `<available_references>` 列表（name/path/description）。 | `reference/instructions.ts:12-76` |
| `core/skill-guidance` | `<available_skills>` 列表，每个技能 id/name/description；按权限策略过滤被 deny 的技能，跳过无 description 或 `autoinvoke:false` 的技能。技能正文不在这里，调用 `skill` 工具或用户直接引用时才进入会话。 | `skill/instructions.ts:16-33,61-79`、`skill.ts:87-88` |
| `core/machines/v2` | 可用/待处理的机器列表（`machines` flag 开启时）。 | `machine/instructions.ts:17-82` |
| `core/instructions` | 配置/全局/项目发现的 `AGENTS.md`/`CLAUDE.md`，渲染成 `Instructions from: <路径>\n<全文>`。子目录 `AGENTS.md` 在读取该目录文件时作为合成/用户消息注入，属于消息而非这里。 | `instruction-discovery.ts:15-21,49-123`、`session/instructions.ts:1-120` |
| `core/date`、`core/environment` | 当天日期与环境信息（工作目录、workspace、git、平台、临时目录）。 | `instructions/builtins.ts:30-60` |
| `core/cwd-instructions` | 会话切换 cwd 后该目录的 AGENTS.md/CLAUDE.md（不走普通发现时）。 | `session/cwd-instructions.ts:20-95` |
| `core/secrets` | 已配置的环境密钥**名称与作用域**（值永不进入模型；`env_secrets` flag 默认关，当前服务也关）。 | `env-secret/instructions.ts:12-38` |
| `api/<key>` | 通过插件/公开接口写入的会话上下文条目，渲染为 `<context key="...">`。 | `session/instruction-entry.ts:94-113,163-165` |
| `core/agent` | `agent.instructions`（字符串或 `{selected, unselected}`）：选中时加上 Agent 介绍句，切换 Agent 时给「不再是该 Agent」的说明；放在最后，避免切换 Agent 破坏前面缓存。 | `instructions/agent.ts:16-49`、`session/context.ts:248-249` |
| 钩子追加的 system part | 例如 OpencodeTools 在 `execute` 或 `opencode_session_move` 在工具列表时追加 worktree/session.move 提示到 `event.system`（`plugin/opencode.ts:105-115`）；本仓库 `harness-modes` 的 context 钩子在极简扩展配置激活时替换固定提示词（`plugins/harness-modes/index.ts:65-72`）。任何自定义插件 context 钩子都可以改 `event.system`。 | `packages/plugin/src/effect/session.ts:29-39` |

**指令块会变动吗？** 初始 instructions 在会话建立时渲染并连同哈希存入 `instruction_state`（`instruction-state.ts:21-61,211-221`；`history.ts:318-335`），之后每次请求从存储重放同一份初始文本，哪怕当前来源变了也不改写 system[2] 字节；变化的来源由 `InstructionsUpdated` 事件生成一条新的 `type: "system"` 会话消息（`metadata.notice = "instructions"`），带「哪些来源变了」的增量文本（`message-updater.ts:151-170`；`instruction-state.ts:38-78`）。这也是保住前缀缓存的设计。`CodeMode` 目录变化（例如会话权限放开新工具、MCP 工具增减）也走这一机制：目录增量/全量替换文本作为系统消息追加，而不是改初始 system 块（`codemode/instructions.ts:47-125`）。

### 4.2 工具相关的额外说明和工具定义是分开的吗？

是分开的，但有些文字由工具存在与否或工具列表推导出来：

| 文字 | 位置 | 与工具定义的关系 |
| --- | --- | --- |
| `${OPENCODE_TOOL_GUIDANCE}`（shell/write/edit 的使用建议） | `system[0]` 内（`system-prompt.ts:9-27`） | 按快照直接工具名是否存在插入；不是工具 `description` 的搬运。当前服务 build 会话 `core/system` 约 1,808 字符 / 452 token，包含这些行 |
| `core/codemode` 目录与 `search` 签名 | 系统指令块（`context.ts:233-234`） | 与 `tools` 字段分离；pinned 工具的描述/签名是 `description`/schema 的复制渲染；未 pinned 只有命名空间行，详情按需搜索 |
| `core/codemode-agents` 的 `agent()/llm()` 指南 | 系统指令块（`context.ts:235-238`） | 与工具定义分离；是否出现取决于 flag、Code Mode 可用与 `subagent` 权限 |
| `core/mcp-guidance` 服务器 instructions | 系统指令块（`mcp/instructions.ts`） | 来自 MCP 服务器，不是 MCP 工具 description；只有服务器有可见工具才加载 |
| `core/skill-guidance` 技能列表 | 系统指令块（`skill/instructions.ts`） | 与 `skill` 工具定义分离；正文按需加载；当前服务实测该段 10,198 字符 / 2,550 token，是系统指令块里最大的一段（约为工具定义估算 token 的六成） |
| `subagent` 的可用子代理列表 | 追加在该工具自己的 `description` 末尾（`subagent.ts:211-238`） | 属于工具定义本身，是按请求动态变化的 description；source 不含它时就不追加 |
| OpencodeTools 的 worktree/session.move 提示 | context 钩子 `event.system.push`（`opencode.ts:105-115`） | 在系统提示词里，是否出现按 `execute`/`opencode_session_move` 是否在 `event.tools` 判断 |
| `structured_output` 工具的出现/隐藏与 schema | context 钩子改 `event.tools`（`codemode-agents.ts:115-128`） | 自身是直接工具定义，按子会话 metadata 动态出现/消失/改 schema |
| 模型家族模板中的工具/委派指导（如 GPT 的 `# Delegation`、meta 的 Tool Use 段） | `system[0]`（`plugin/system-prompt/*.txt`、`optimize.ts`） | 是静态模型提示词，不随具体工具列表裁剪（除 `${OPENCODE_TOOL_GUIDANCE}` 占位） |
| 主动压缩的水位提醒 | 追加到 `event.messages` 尾部的 user 消息（`plugins/proactive-compaction/lifecycle.ts:334-352`；`reminder.ts`） | 既不是工具定义也不是 system 提示词；只在触发时进入消息列表 |

---

## 5. Code Mode 的 catalog 是怎么进入上下文的

### 5.1 分流与目录生成（v2.5.1）

1. `context.select` 先算 `codeModeEnabled = !isActionDenied(policy,"execute")`，与 `full_codemode` flag 无关；`full` 只决定是否开启完整 Code Mode 模式（额外 `path`/`Bun` 全局、`timeout`/`background` 入参、隐藏 `glob`/`grep`/`webfetch`、把 `read/write/edit/patch/shell/websearch` 改成带 `pinned` 的 Code Mode 定义）。当前服务实测 `full_codemode=false`，但普通 Code Mode 仍生效（`execute` 权限允许）。【源码·v2.5.1】`session/context.ts:177-211`、`tool.ts:623-646`、`tool/model-policy.ts:17-18`
2. `Tool.snapshot` 把「`codeModeEnabled` 且 `options.codemode !== false`」的可见工具全部放进 `codemodeEntries`，直接从 `definitions` 移除；`definitions` 只保留 `codemode:false` 的直接工具（按名排序）加上临时生成的 `execute`。`codemodeEntries` 作为 inventory 交给 `CodeModeTool.create`，生成 `execute` 的工具定义与 `catalog(inventory)` 快照；inventory/catalog/definition 按 mode 和工具名列表缓存（`tool.ts:648-689,1176-1194`）。
3. 目录清单 `CodeModeCatalog.summarize(inventory)` 默认 `INLINE_BUDGET = 0`（`codemode/catalog.ts:50-60`）：它按第一段路径分组成命名空间，始终保留命名空间行（名字、工具数、可选的命名空间 description），再把 pinned 工具的完整 listing 放进 `entries`；未 pinned 工具需要调用方给正预算才会内联，默认一个都不展开。`listing()` 对 pinned 工具渲染 `signature + 完整 description（按行注释）`；对未 pinned 只取 description 第一行并截到 2,000 字符（`catalog.ts:125-139`）。`namespaceLine` 在未全部展示时写 `N tools, none shown` 或 `N tools, K shown`（`catalog.ts:158-168`）。`signature` 来自 Code Mode runtime 把工具定义渲染成 TypeScript 表达式 `tools.<path>(...): Promise<...>`，参数和返回值里的描述会变成 JSDoc（`packages/codemode/src/codemode/tool-runtime.ts:166-188`、`tool-schema.ts:95-219,258-284`）。
4. `CodeModeInstructions.make(tools.codeModeCatalog)` 把目录转成 instructions 来源（key `core/codemode`），排在 `Instructions.combine` 第一位（`context.ts:233-234`）。初始渲染时 `render(catalog)` 输出 `# Code Mode` 头、`search` 签名说明和 `## Code Mode tools (call only inside execute)` 下的目录行（`instructions.ts:32-41`）。如果目录为空（`total === 0`），文本提示「No Code Mode tools are currently available... Do not call execute unless...」；如果 `execute` 被整体拒绝，`codeModeCatalog` 为 undefined，`make(undefined)` 返回 `Instructions.removed`，初始不出现该来源（`instructions.ts:152-167`、`tool.ts:691`）。
5. 后续目录变化（权限/session 权限改变、MCP 重连增删工具、插件 `tool.reload`）经 `InstructionState.observe/commit` 的哈希差异生成 `InstructionsUpdated`，`renderUpdate` 调 `CodeModeInstructions.update` 生成增量或整份替换文本，作为新的系统消息追加；不重写初始 system 块（`instruction-state.ts:21-78`、`instructions.ts:47-125`、`message-updater.ts:151-170`）。
6. 模型在 `execute` 的脚本里可以调全局 `search(query|{query,namespace,limit,offset})`；它返回 `items: [{path, description, signature}], remaining, next`（默认最多 10 项，精确路径/表达式查询可命中单项），`path` 是 `tools.<...>` 调用表达式。搜索结果是工具返回内容，只有模型主动搜索时才把对应描述/签名带入对话上下文（`packages/codemode/src/codemode/tool-runtime.ts:142-160,458-505`；`codemode/instructions.ts:9-24`）。

### 5.2 当前服务实测的目录形态

只读 `context/raw?includePrompt=true` 取到 `core/codemode` 文本（2,890 字符 / 估算 826 token），内容包括：

- `# Code Mode` 说明 + `search(...)` 完整签名；
- 目录行：
  - `- automation (5 tools, none shown) // Schedule recurring or one-off jobs ...`（带命名空间描述，较长 ~300 字符）
  - `- classify (1 tool, none shown)`
  - `- create_goal (1 tool, none shown)`（本项目插件工具，没有命名空间描述，也没有展开描述）
  - `- godot-ai (47 tools, none shown)`（MCP 服务器，无说明，无任何工具描述或 schema）
  - `- opencode (10 tools, 4 shown) // Tools for managing OpenCode itself, ...`，下挂 4 个 pinned 工具 `opencode.session.move`、`opencode.worktree_create`、`opencode.worktree_list`、`opencode.worktree_remove` 的完整签名、参数 JSDoc 与描述注释。

对比同会话的 14 个直接工具定义 JSON 约 15,043 字符 / 估算 4,298 token：目录机制把 MCP 47 个工具、`create_goal`、官方命名空间工具等的大头描述压成了一行命名空间摘要；但 pinned 工具与命名空间描述仍会占一些文本。

### 5.3 与 v2.4.6 的差异

两版在 `INLINE_BUDGET = 0`、`defaultCodeMode` 分流、`codeModeAvailable` 判断上结构相同；v2.5.1 主要是代码整理与确定性排序（`compareText`、`namespaceLine` 参数简化）、`tool.ts` 的 catalog 缓存上限从 5 提到 32、以及新增环境密钥等指令源，不是工具进入上下文方式的根本变化（对照 `src-v2.4.6` 与 `src-v2.5.1` 的 `codemode/*`、`session/context.ts`、`tool.ts` diff，2026-12-15 核对）。【源码·v2.4.6 对照】

---

## 6. 只读实测数据

**方式与边界**：对运行中的托管服务（`/api/info` 返回 `version: "2.5.1"`，`pid: 18808`）用本机 `service.json` 的 Basic 凭据做只读 `GET`，未创建、未修改、未压缩任何会话，未重启服务。查询的 `/api/experimental/flag` 返回 `full_codemode:false, mcp_apps:false, env_secrets:false`（该端点只上报 UI 关注的 flag）。数字来自服务端的 `contextUsage`/`contextRaw`，其中 `window.measured` 是最近一步提供商上报的真实 prompt token（`input + cache.read + cache.write`），system/tools 条目是官方按字符估算（工具按 3.5 字符/token，其余按 4.0 或 3.5），不是逐 tokenizer 精确值。

**实测注意**：`contextUsage.prompt` 的构造调的是 `SessionContext.select` + `baseTranscript` 的静态重建（`context-usage.ts:157-259`），**不会运行各插件的 `session.context` 钩子**，所以它列出的 `prompt.tools` 是钩子前快照（例如子会话里的 `compact_context` 会被列出，但实际 `session.context` 钩子可能删除它），system 也不含钩子追加的 system part；实际请求中这些钩子改动仍会发生（代码路径见第 1.2、4.1 节）。

**各 Agent 的实测概览（已有会话）**

| Agent/模式 | 会话（只读查询） | measured prompt tokens | `prompt.tools` 数量 | 工具定义估算 tokens | 关键观察 |
| --- | --- | ---: | ---: | ---: | --- |
| `build`（本仓库 worktree 会话） | `ses_d86a8dd6cffekB8RovhzEoZFn7` | 70,870 | 14 | 4,294（含拼接 4,298；15,043 chars） | 14 个直接定义包含 `pinpoint`、`compact_context`、`execute` 及官方直接工具；无直接 `create_goal`/MCP 工具 |
| `build`（另一长会话） | `ses_d8704d67dffeHRO2E0byLD3ap1` | 368,481 | 14 | 同左 4,298（`cm_catalog` bucket 共 5,124，含 `core/codemode` 826） | 工具定义约占 measured prompt 1.4% |
| `plan` | `ses_d880e5e13ffezF76LvhQ72Zlzk` | 28,118 | 14 | 约 4,298 | 权限里 `edit` 先 deny `*` 再 allow plan 目录，`edit`/`write` 仍在 tools 里；出现 `core/agent` 108 token 的 Plan 指令 |
| `general`（子会话） | `ses_d86a76df4ffeyCpUERJP7rfMtM` | 464,132 | 12 | 约 3,351 | 少了 `question`、`subagent`（general 权限 deny 它们）；`compact_context` 是快照统计，实际子会话请求会被 context 钩子隐藏 |
| `explore` | `ses_d870930f4ffeR9u6vzku6l13tQ` | 249,378 | 6 | 约 1,516 | 只有 `glob/grep/read/shell/webfetch/websearch`；`execute` 与 `subagent` 被 deny → 无 Code Mode、无技能指引；系统提示词 5 段（agent/explore、identity、AGENTS.md、date、env） |
| `minimal` | `ses_d87c5f01dffeyDGRa5eJ25zCtX` | 115,898 | 2 | 696 | 只有 `read`（880 chars/251 tok）与 `shell`（1,559 chars/445 tok）；无 `core/codemode`、`core/skill-guidance`、`core/mcp-guidance`；仍保留 `core/instructions`（AGENTS.md）、date、environment |

**当前本仓库 build 会话的明细（`ses_d86a8dd6cffekB8RovhzEoZFn7`，measured prompt 70,870 tokens）**

- 系统提示词逻辑来源 7 项，合计 16,483 字符 / 4,225 token：
  - `core/system` 1,808 / 452（基础提示词，含 shell/write/edit guidance）
  - `plugin/identity` 104 / 26
  - `core/codemode` 2,890 / 826
  - `core/skill-guidance` 10,198 / 2,550（当前环境可用技能列表，是系统侧最大的一段，约为工具定义估算 token 的六成）
  - `core/instructions` 984 / 246（本仓库 `AGENTS.md`）
  - `core/date` 29 / 7；`core/environment` 470 / 118
- 直接工具定义 14 项，合计约 15,028 字符 + 拼接口径 15,043 字符 / 4,298 token：
  - `compact_context` 902/258、`edit` 1,505/430、`glob` 618/177、`grep` 1,077/308、`pinpoint` 1,844/527、`question` 1,414/404、`read` 880/251、`shell` 1,559/445、`skill` 462/132、`subagent` 1,888/539、`webfetch` 762/218、`websearch` 410/117、`write` 518/148、`execute` 1,189/340。
- 因此该会话实测里：工具定义占 measured prompt 约 6.1%；系统提示词占约 6.0%；两者合计约 12.0%。如果看官方 `contextUsage` 的 `cm_catalog` bucket（工具定义 + `core/codemode`），为 5,124 token，占 70,870 的约 7.2%。长会话里历史/工具结果会进一步稀释这个占比（另一 build 长会话工具定义约占 1.4%），但**每次请求的固定开销绝对值不变**（除非工具集/权限变化）。

**与仓库已有记录的对照**：`docs/trajectory-view-analysis.md:274-283` 记录的 2026-12-08（v2.4.5 时代）请求快照是系统提示词 37.5 KiB（4.4%）、工具定义 11.3 KiB（1.3%）、消息约 800 KiB（94%）；当时是 11 个直接工具定义（`docs/trajectory-data-shapes.md:27`），统计单位是请求字节/占比，不是 token，且未装后来新增的 `pinpoint-tool` / `proactive-compaction`。方向一致：消息是绝对大头，但工具定义是每请求固定前缀成本，当前 v2.5.1 在默认 build 下约 4.3k 估算 token/请求（缓存命中时以 cache read 计入）。

---

## 7. 对本项目的含义

### 7.1 默认模式（build）与创造模式（creator）

- build 默认权限是 `* allow` 加 `.env` 类的 read ask（`packages/schema/src/agent.ts:48-65`）；`execute` 允许 → Code Mode 开启。默认 build 的直接工具是官方那些显式 `codemode:false` 的工具（当前服务实测 11 个官方直接工具）+ 本项目的 `pinpoint` 与 `compact_context`（均显式 `codemode:false`）+ `execute`，共 14 个，约 4.3k 估算 token 每请求。`create_goal` 与 `godot-ai` MCP 走目录，默认只占目录行。
- **pinpoint / compact_context 是固定成本大头中的插件部分**：pinpoint 1,844 字符 / 约 527 token，compact_context 902 字符 / 约 258 token；合计约 0.8k token/请求。只要插件启用且权限不整体拒绝，它们每步都在 `tools` 字段里；`compact_context` 虽然子会话里会被 context 钩子删除（实际请求省略），但主会话每步仍发送。
- 创造模式注册时 `permissions: []`（不改权限，沿用新 Agent 默认 `* allow` 等，`plugins/harness-modes/modes.ts:93-101`），并追加 `agent.instructions`（`references/instructions.md`）；`AgentInstructions` 进入系统指令块的 `core/agent` 来源，只在选中该模式时出现。工具集与 build 基本相同。
- 默认模式下想减少工具固定开销，最有效的是：把可延迟发现的插件工具从 `codemode:false` 改为默认 Code Mode（代价是模型要先 `execute` + `search` 或看目录行才知道它）；缩短 `pinpoint`/`compact_context` 描述和 schema 文本；或者用权限把它在特定模式/会话整体关闭。系统侧的技能列表（当前 2,550 token）是另一个大头，且同样每请求随系统提示词发送。

### 7.2 极简模式与会话级扩展配置（重点）

- **基线极简模式**已经做到最小工具提示词开销：实测只有 `read`+`shell` 2 个直接定义（696 token），没有 Code Mode 目录、技能列表、MCP 指引；系统侧仅固定 Agent 提示词（617 字符 / 154 token）+ identity + AGENTS.md + date/env。`harness-modes` 用 `agent.system` 整体替换默认骨架提示词，因此默认骨架里的 `${OPENCODE_TOOL_GUIDANCE}` 也不存在（但 AGENTS.md 仍会注入，见 `.agents/skills/opt-harness-manual/features/modes.md` 与实测 `core/instructions`）。
- **但极简模式的会话级扩展配置会把放开工具的定义直接塞进 `tools`**：因为极简模式的 `*/* deny` 继续拒绝 `execute`（`minimal-config.ts` 只生成额外工具/`skill` 的 allow，不包含 `execute`；`listTools` 从 `ctx.tool.list()` 也拿不到临时合成的 `execute`），`codeModeEnabled` 为 false。于是每多放开一个动作，它的工具就变成直接定义，完整 description + inputSchema 每步发送。比如勾选整台 `godot-ai` MCP 服务器，当前目录里有 47 个工具，就会一次把 47 个直接工具定义（加上原有 2 个）送入上下文，远大于默认 build 的 14 个；勾选“全部放开”时还包括 `create_goal` 和所有官方/插件/MCP 工具，开销更大。
  - 如果希望保留极简模式的固定提示词但抑制这类膨胀，可选做法（不必改插件代码）：（a）尽量只开需要的 MCP/工具，避免整台服务器“全部放开”；（b）若确实需要大量默认 Code Mode 工具，考虑给该会话追加 `execute` 的 allow 权限（目前边栏没有这一项，只能在会话权限/自定义配置里加），让这些工具回到“execute + 目录”模式，只把 `codemode:false` 的直接工具留在 `tools` 字段——但这会让模型获得执行 JavaScript 的能力，需要按风险决定；（c）在自定义插件里仿照主动压缩插件，用 `session.context` 钩子按会话/模式删除不需要的直接工具（对默认 Code Mode 工具需改注册选项或权限，不能只删 `event.tools`）。
- **技能**：极简模式基线 `*` deny 让 `skill` 动作整体被拒，技能列表不进系统提示词（实测无 `core/skill-guidance`）。一旦扩展配置启用技能（`skills: "all"` 或白名单），`minimalSessionPermissions` 追加 `{action:"skill", resource:"*", allow}`，`SkillInstructions.load(policy)` 会按静态策略把**所有可用技能**的描述都列进系统提示词；`permission.evaluate` 钩子的白名单只在执行 `skill`/读取技能时拒绝不在名单的资源，不会缩小这份系统提示词列表（`skill/instructions.ts:61-68` 只读静态策略；白名单钩子见 `plugins/harness-modes/index.ts:74-82`）。当前环境技能列表实测约 2,550 token，开技能会直接增加这部分固定开销。
- **子会话继承会话权限**：见 3.3，极简模式父会话追加的 allow 会随 `session.create` 被子会话继承，并且排在子 Agent 自己权限之后求值；如果极简会话将来放开 `subagent`，子 Agent 的原有 deny 可能被父会话的 session allow 覆盖。当前极简模式基线仍 deny `subagent`，所以默认不触发。

### 7.3 其他模式（explore / plan / 自定义模式）

- **explore 这类整体 deny `execute` 的模式**：没有 Code Mode 目录，被允许的工具全部是直接定义。如果自定义模式照这个模板写“先 deny `*`，再 allow 一大批 MCP/插件工具”，却不 allow `execute`，就会把一大批 MCP/插件工具的全部描述和 schema 直接放进 `tools`。要压缩就得允许 `execute` 走目录，或只 allow 必需动作。
- **plan**：`edit` 有局部 allow（plan 目录），所以 `edit`/`write` 仍留在 tools 里；若只打算让模型在 plan 模式完全不能编辑，需确认这是有意保留（官方目前就是这样设计的，用执行时权限拦目录外路径）。
- 任何自定义模式通过 `agent.system`/`agent.instructions` 改系统提示词时：`agent.system` 会完全替换默认骨架（连带去掉 `${OPENCODE_TOOL_GUIDANCE}`）；`agent.instructions` 走 `core/agent` 指令来源，随 Agent 切换有进出场消息。两者都不改变工具定义是否进入 `tools`。

### 7.4 可用于控制长工具提示词的办法（不修改代码的建议清单）

| 办法 | 作用层 | 效果 | 代价/边界 |
| --- | --- | --- | --- |
| 在 Agent/会话权限整体 deny 该工具动作（`resource:"*"`，且之后没有 allow/ask） | `Tool.snapshot` 列表组装（`tool.ts:636`） | 工具从目录、搜索、`tools`、MCP/技能相关指引中彻底消失，描述不进上下文 | 需要动作名准确（默认 effective name；`edit/write/patch` 用 `edit`；MCP 为 `server_tool`）；规则顺序后匹配覆盖先匹配；局部 deny 或 ask 不会隐藏 |
| 让工具保持默认 Code Mode（不写 `codemode:false`，不设 `pinned`） | `Tool.snapshot` 分流（`tool.ts:637`） | 不占 `tools` 字段；目录默认只显示命名空间行/数量；描述按需 `search` 取回 | 需要 `execute` 可用；模型发现工具需搜索；pinned/长命名空间描述/目录文本仍有成本；若 `execute` 被 deny 会退化成直接工具全量发送 |
| 缩短 description 和参数 schema 的 `description` | 注册内容本身 | 直接降低每请求工具定义 token；Code Mode 目录/搜索签名也变短 | 可能降低模型调用准确率；输出 schema 描述只在 Code Mode 签名/搜索时可见，直接工具不发送输出 schema |
| 条件注册工具并 `ctx.tool.reload()` | `ctx.tool.transform` + 注册表 | 关闭时工具完全不在任何上下文 | 需要插件自己处理配置热切换（主动压缩插件已这样做：`plugins/proactive-compaction/index.ts:51-72`） |
| `session.context` 钩子 `delete event.tools[name]` | 请求前钩子（只在快照之后） | 直接工具（`codemode:false`）按请求隐藏，且执行层拒绝调用 | 只对 `event.tools` 里有的直接工具+`execute` 生效；删不到目录内部工具；不会自动清理已生成的 system 提示/初始 Code Mode 目录文本；`contextUsage` 统计仍是快照值，需同时改 `event.system` 才能让系统文本也消失 |
| 用自定义 `agent.system` 换掉骨架提示词 | `baseTranscript` / Agent 配置 | 去掉默认 `${OPENCODE_TOOL_GUIDANCE}` 等固定文本（极简模式已用） | 失去默认 Harness/工具使用引导；仍需另配 Agent 行为说明 |
| 不开启不需要的技能；MCP 服务器配置 `codemode:false` 要慎用 | 技能策略/MCP 配置 | 避免技能列表或 MCP 工具变成直接定义全量发送 | 极简模式启用技能会列出全部技能描述；MCP `codemode:false`（或菜单里 `codemode:false` 的服务器如 executor.sh/PostHog 由 `mcp-codemode-defaults.ts` 设）会让该服务器全部工具变直接定义（若 `execute` 可用） |

**不要误用**：v2.5.1 没有 `tool.enabled`；在 `session.context` 里改 `event.tools[name].input` 只改给模型看的 schema，不改变实际执行校验（执行用注册 schema）；在 `event.tools` 里新增的工具会被丢弃；`toolChoice: "none"` 不会从上下文删除工具定义；`contextUsage` 的 `Tool definitions (N)` 数字归在 `cm_catalog` bucket 里，并且是钩子前快照的字符估算，不是最终 wire 请求的逐 tokenizer 精确值。

---

## 8. 未核实与局限

- 本次未抓取 v2.5.1 的完整真实 HTTP 请求体（不创建/修改会话、不装请求记录插件），而是用源码 + 只读 `contextUsage/contextRaw` + 已有记录；`contextUsage` 的 system/tools token 是字符估算（3.5 字符/token），`window.measured` 才是提供商上报值。
- `contextUsage` 不执行 `session.context` 插件钩子，因此其 `prompt.tools` 是钩子前快照（如子会话隐藏 `compact_context`、子代理工具描述追加列表、worktree 提示等不会反映在数字里）；系统提示词里由 `OptimizePlugin` 做模型家族替换/追加的静态结果会反映，但任意自定义钩子的修改不会。
- 未逐个协议验证所有 provider（核对了 OpenAI Chat/Responses、Anthropic Messages、Gemini 和 AI SDK 适配器；Claude Agent provider 也透传 tools，但未在运行中切换验证）。不同 provider 的 tokenizer 对同一工具 JSON 的计数可能不同。
- 未在运行中的会话上动态切换极简模式扩展配置/自定义权限来实测“全部放开”的 token 数；第 7.2 节关于 47 个 MCP 变直接工具和技能列表的结论来自源码路径与当前目录/技能数字推断。
- 旧版 `docs/trajectory-view-analysis.md` 的 11.3 KiB 是请求快照体积占比（v2.4.5 时期，11 个工具），与本文 token 估算不可直接换算。
- 本次只新增了本调研文档，没有改动任何代码、配置、插件或已有文档；没有运行 typecheck/test（纯文档调研）。

---

## 9. 来源清单

**官方 OpenCode v2.5.1 源码（相对 `C:\Users\user\AppData\Local\Temp\opencode\src-v2.5.1`）**

- `packages/core/src/tool.ts`：工具注册、`snapshot` 过滤/分流（619-697）、catalog 缓存（544-550,648-688）、执行时 definitions 校验（722-725）、Code Mode 顶层回落（727-752）、`codeModeAvailable`（912-913）
- `packages/core/src/tool/runtime.ts`：`definition`（49-60）、`inputJsonSchema`（236-277）、`effectiveName`（379-382）、`defaultCodeMode`（384）
- `packages/core/src/tool/model-policy.ts`：`modelTools`（10-26）
- `packages/core/src/tool/mcp.ts`：MCP 工具注册、description/inputSchema/options（88-102）、权限动作（105-111）
- `packages/core/src/tool/AGENTS.md`：工具注册约定与「过滤是目录可见性不是执行授权」（特别是 32-55,63-66 行）
- `packages/core/src/tool/plugin/*.ts`：`read.ts:19-66`、`shell.ts:48-81,798-810`、`edit.ts:276-297`、`write.ts:33-52`、`patch.ts:50-72`、`subagent.ts:51-58,211-238`、`opencode.ts:105-115`、`codemode-agents.ts:50-128`
- `packages/core/src/codemode/tool.ts`：execute description（222-261）、`create`（627-689,1044-1056）、`catalog`（1176-1214）、`inventoryTools`（1284-1326）、`qualifiedName`（1411-1415）
- `packages/core/src/codemode/catalog.ts`：`summarize`（50-114）、`listing`（125-139）、`namespaceLine`（158-168）
- `packages/core/src/codemode/instructions.ts`：prompt/render（9-41）、update（47-125）、make（152-167）
- `packages/core/src/codemode/agents.ts`：guide/llmOnlyGuide（237-271）
- `packages/codemode/src/codemode/tool-runtime.ts`：`describeTool`/signature（166-188）、search tool 与输出（142-160,458-509）、`searchSignature`（507-510）
- `packages/codemode/src/codemode/tool-schema.ts`：TS 签名与 JSDoc 渲染（95-219,258-284）
- `packages/core/src/session/context.ts`：`select`（166-253）、权限策略（176）、snapshot（200-211）、instructions 合并顺序（227-251）
- `packages/core/src/session/model-request.ts`：`baseTranscript`（113-142）、`prepare` 钩子与深拷贝（445-534）、`executeTool` definitions（621-622）、各 flow hook 绑定（639-648）
- `packages/core/src/session/system-prompt.ts`：`make/render` 与 `${OPENCODE_TOOL_GUIDANCE}`（5-27）；`session/runner/prompt/system.txt:1-16`
- `packages/core/src/session/runner/llm.ts`：步骤循环（239-246）、`prepareContext`（249-256）、`runStep` 请求组装与最大步数（275-340）、手动压缩入口（150-173）
- `packages/core/src/session/runner/step.ts`：`toolChoice:none` 执行拦截（134-136）；`runner/max-steps.ts:1-15`
- `packages/core/src/session/instructions.ts`、`instruction-discovery.ts`、`instruction-state.ts`、`message-updater.ts`：指令来源、冻结初始与增量系统消息（重点 `instruction-state.ts:21-78,211-221`、`message-updater.ts:151-170`）
- `packages/core/src/instructions/index.ts`、`instructions/agent.ts`、`instructions/builtins.ts`
- `packages/core/src/mcp/instructions.ts`、`packages/core/src/skill/instructions.ts`、`packages/core/src/skill.ts`、`reference/instructions.ts`、`machine/instructions.ts`、`env-secret/instructions.ts`、`session/cwd-instructions.ts`、`session/instruction-entry.ts`
- `packages/core/src/plugin/agent.ts`、`plugin/plan.ts`、`plugin/optimize.ts`、`plugin/identity.ts`、`plugin/hooks.ts`、`plugin/provider/prompt-cache-key.ts`
- `packages/core/src/permission.ts`、`packages/core/src/permission/policy.ts`、`packages/schema/src/agent.ts`、`packages/schema/src/config/agent.ts`、`packages/core/src/config/normalize.ts`、`packages/core/src/v1/config/agent.ts`、`packages/core/src/config/plugin/agent.ts`
- `packages/schema/src/tool.ts`、`packages/schema/src/session-context-usage.ts`
- `packages/core/src/session/compaction.ts`：`promptTokens`（1040-1041）、`estimatePrompt`（1189-1222）、`estimateRequest/estimateTool`（1298-1310）、压缩请求带工具与降级清空（798-826,896-906）
- `packages/core/src/session/context-usage.ts`、`context-usage-classify.ts`、`packages/core/src/session/usage.ts`
- `packages/core/src/aisdk.ts`：`callOptions`/`prompt`/`tool`（536-557,560-583,731-738）
- `packages/ai/src/schema/tools.ts`、`packages/ai/src/protocols/openai-chat.ts`、`openai-responses.ts`、`anthropic-messages.ts`、`gemini.ts`、`packages/ai/src/cache-policy.ts`
- 插件 SDK 类型：`packages/plugin/src/effect/session.ts:29-44`（`SessionRequest`/`SessionContext`）

**官方 OpenCode v2.4.6 对照（相对 `C:\Users\user\AppData\Local\Temp\opencode\src-v2.4.6`）**

- `packages/core/src/tool.ts`（第 646-661 行附近的分流逻辑）、`packages/core/src/codemode/catalog.ts`、`packages/core/src/codemode/instructions.ts`、`packages/core/src/session/context.ts`、`packages/core/src/tool/model-policy.ts`（与 v2.5.1 对照确认结构一致，差异为排序/缓存上限/指令源等）

**本仓库文件**

- `plugins/pinpoint-tool/index.ts:24-86`、`plugins/pinpoint-tool/review.ts:22-52`
- `plugins/goal-tool/index.ts:21-46`、`plugins/goal-tool/goal.ts:13-31`
- `plugins/proactive-compaction/index.ts:47-95`、`plugins/proactive-compaction/lifecycle.ts:164-166,307-352`、`plugins/proactive-compaction/compaction.ts:9-27`、`plugins/proactive-compaction/reminder.ts:135-160`
- `plugins/harness-modes/index.ts:25-83`、`plugins/harness-modes/modes.ts:21-71,93-101`、`plugins/harness-modes/minimal-config.ts:99-111`、`plugins/harness-modes/tools.ts:81-118`、`plugins/harness-modes/README.md`
- `apps/gui-plugins/src/context/i18n/zh.ts:95`、`apps/gui-plugins/src/context/usage.ts`、`apps/gui-plugins/src/context/usage-view.tsx:112-122`
- `.agents/skills/opt-harness-manual/features/modes.md`、`docs/trajectory-view-analysis.md:247-291`、`docs/trajectory-data-shapes.md:15-43`、`docs/upstream-2.5.1-review.md:9-15,156-164`

**只读 HTTP 查询（2026-12-15，运行中托管服务 v2.5.1）**

- `GET /api/info`、`GET /api/experimental/flag`
- `GET /api/session?limit=100`（仅用于找已有会话）
- `GET /api/experimental/session/{id}/context/usage`、`GET /api/experimental/session/{id}/context/raw`（用于第 6 节数字；未创建或修改任何会话）
