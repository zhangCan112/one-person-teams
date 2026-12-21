---
status: accepted
date: 2026-12-13
---

# 主动压缩：自带自定义插件 + 设置页 RPC，原地主动压缩与官方默认压缩严格隔离

One Person Teams 以自带服务端自定义插件 `plugins/proactive-compaction` 和原生设置页 `apps/app/src/settings/proactive-compaction` 实现「主动压缩」：全部配置由设置页经插件 RPC 写入托管服务的 `ctx.storage`，默认关闭（`enabled: false`）；关闭时隐藏模型工具且不注入任何内容；开启后按用户自定义的水位线在当次出站请求尾部追加客观提醒（不落库、不改前缀缓存），模型判断到达任务断点后调用 `compact_context` 发起原地主动压缩，并在 `compaction` 钩子里凭一次性令牌严格隔离接管，丝毫不影响官方 OpenCode 默认的手动 `/compact` 与自动压缩。调研依据见 [proactive-compaction-research](../proactive-compaction-research.md)。

## 背景

长会话在触及官方 OpenCode 默认自动压缩线（窗口 − max(15%, 16k)）之前就会出现注意力稀释（context rot）；但提前硬压容易打断进行中的编辑或调试任务。用户希望在 One Person Teams 里自带一项默认关闭、实验自由度高的能力：在设置页配置水位线、水位提醒词（预设 + 自由编辑）、主动压缩总结提示词（预设 + 自由编辑）以及压缩后保留末尾多少条消息；且严格采用原地压缩（不碰外部 handoff 插件），不修改官方 OpenCode 代码、不影响官方默认压缩。

## Considered Options

- **在自有 Web UI 浏览器侧监控 `experimental.session.contextUsage` 并自动往会话发用户消息或调 `/compact`。** 被否决：浏览器页签关闭、切换会话或本机 CLI 使用时就会断掉；且往会话写消息会污染聊天记录并破坏模型上下文。按 ADR 0003 / 0004，跨会话生效的请求拦截必须跑在托管服务的自定义插件里。
- **把配置写进用户的 `opencode.jsonc`（走插件 `ctx.options`）。** 被否决：官方公开接口 `PATCH /api/experimental/config` 只能改 `shell` 和 `agents.title.model`；ADR 0004 也否决了由自有 Web UI 直接改写用户 `opencode.jsonc`。改用插件注册双向 RPC `proactive-compaction`（`getConfig` / `setConfig`）读写托管服务共享的 `ctx.storage`，所有 location 实例立即可见，且不碰用户配置文件。
- **把设置放进「通用（偏好）」本地存储（`settings.v3`）再设法同步。** 被否决：`settings.v3` 只存于浏览器 `localStorage`，托管服务读不到。做成 `SettingsServerTab` 下的原生每服务器设置页（`/settings?tab=proactive-compaction`），直接绑定当前所选托管服务的 RPC，多服务器切换和服务器不可达状态复用设置页既有骨架。
- **用 `delivery: "queue"` 排队主动压缩。** 被否决：核对官方 OpenCode v2.5.1 `runner/llm.ts` 源码后发现，`queue` 要等到本回合完全结束才交付，这期间若本回合后续步骤触发官方自动压缩，会先抢走令牌或让官方自动压缩先跑；而且工具调用后模型如果直接停手，无人值守会话会停在原地（`anthropics/claude-code#18027` 实录）。改用 `delivery: "steer"`，压缩在下一个步边界执行（先于下一次模型调用和自动压缩检查），确保令牌与本次主动压缩一一对应且压缩后平滑继续。
- **直接修改官方全局 `compaction.keep.tokens` 或无条件接管 `compaction` 钩子。** 被否决：会波及用户手动 `/compact` 和官方到达硬阈值时的自动压缩，违背「仅作用于主动压缩」的隔离要求。只在 `compact_context` 被调用时往进程协调器写入一次性令牌（TTL 60s，下次主循环请求到来若未消费自动作废），`compaction` 钩子仅在消费到该令牌时接管并写入 `event.result`（自定义摘要 + `metadata.keepID`），其余所有压缩直接放行。
- **把提醒写进 `event.system` 静态前缀或用 `ctx.session.synthetic` 落库。** 被否决：修改前缀每轮都会打破 Prompt Cache（7 家模型厂商官方文档共识）；落库会污染聊天记录甚至诱发模型复述（`Tarquinen/opencode-dynamic-context-pruning#662`）。在 `context` 钩子里把提醒追加在当次 `event.messages` 末尾，不落库、不改前缀。

## 公开接口边界与已知差距

严格遵守 ADR 0001，不修改官方 OpenCode 源码，以下能力以公开接口实际提供者为限：

1. **`POST /api/session/:id/compact` 无自定义提示词或保留条数参数**：实际通过 `compaction` 钩子的 `event.result`（调用 `ctx.experimental.generate.text` 生成摘要）与 `event.result.metadata.keepID`（官方源码明确支持 `// A compaction hook may choose its own kept range.`）达成同样效果。已核对官方 v2.5.1 源码实证三点：(a) `packages/core/src/generate.ts` L145-166 确认 `generate.text` 直接调 `llm.generate`（无状态、不进会话收件箱，无死锁风险）；(b) `packages/core/src/session/history.ts` L282-290 确认历史重放用 `Schema.is(SessionMessage.ID)(keepID)` 判定是否拼接 `<recent-context>`，因此 `keepRecentMessages = 0` 时写入合法 JSON 值 `keepID: null` 即可既覆盖官方默认 `keepID` 又安全跳过 `<recent-context>`；(c) 缺点是无状态摘要调用不复用主对话前缀缓存，但主动压缩频率低且可控，换来对摘要提示词与官方 `SUMMARY_TEMPLATE` 模板校验的完全解耦。
2. **`experimental.session.contextUsage` 不在插件 SDK 中**：插件侧采用与官方 `compaction.ts` 一致的双源口径——`session.step.ended` / `session.step.failed` 的真值 tokens（`input + cache.read + cache.write + output + reasoning`）加本步新增字符估算（`chars / 4`），并通过 `ctx.model.list()` 取 `min(limit.input, limit.context)`。
3. **Code Mode 会话下的工具隐藏**：核对官方 v2.5.1 `packages/core/src/tool.ts` L634-642 确认，默认注册的插件工具在 Code Mode 会话里进入 `codemodeEntries`（`tools.*` 目录）而非 `event.tools`，单靠 `context` 钩子里 `delete event.tools.compact_context` 无法在关闭态把它从 Code Mode 目录藏掉。因此改为：仅在 `enabled === true` 时才在 `ctx.tool.transform` 注册 `compact_context`，同时设 `options: { codemode: false }` 作为直接工具暴露，并在 `setConfig` 切换开关时跨所有 location 实例调用 `ctx.tool.reload()`——从而在关闭态对普通会话和 Code Mode 会话均彻底零暴露，`context` 钩子仅作关闭态兜底删除；开启态不对任何会话隐藏工具（主 Agent、子 Agent 与影分身 fork 均可使用主动压缩）。
4. **官方后台预写摘要（`compaction.background`）的竞态与上限钳制**：官方在距自动压缩线 `min(60k, (ceiling - cycleStart) / 2)` 时会在后台预写摘要；一旦预写完成，后续任何 `session.compact` 都会在 `usePrecomputed` 直接换入预写摘要并跳过 `compaction` 钩子。为此，插件计算 `effectiveThreshold` 时自动把生效水位钳制在「官方预写起点 − 余量」之前，并在提醒文案里标出 `(capped)`。若用户手动改小了官方 `compaction.buffer` 导致官方预写提前，或者小窗口模型在单步内暴涨跨过预写线，官方可能换入预写摘要——这是公开接口层的已知限制，不影响会话安全。

## 代为决定的默认值与日后改法

以下细节用户未逐一拍板，按调研依据与最保守、最易调整的原则选定：

| 决策项 | 当前默认值 | 依据 | 日后怎么改 |
| --- | --- | --- | --- |
| 总开关 | 关闭（`false`） | 用户明确要求默认关闭 | 设置页顶部开关；代码默认值在 `plugins/proactive-compaction/config.ts` 的 `DEFAULT_CONFIG.enabled` |
| 水位线模式与默认值 | 百分比模式，默认 `65%`（范围 `20%–85%`）；切换为固定词元数时默认 `100,000`（范围 `10,000–1,000,000`） | 低于官方默认 85% 自动压缩线并留足空间；固定词元默认 100k 参考 HumanLayer 1M 窗口实践 | 设置页直接修改；边界常量在 `plugins/proactive-compaction/config.ts` 的 `LIMITS` |
| 提醒冷却频率 | 首次跨线立即提醒，之后至少间隔 `5` 步（范围 `1–50` 步），压缩后重置并留 1 步宽限期 | GSD（5 次防抖）、DCP（`nudgeFrequency: 5`）与 `claude-code#9239` 刷屏教训 | 设置页直接修改；默认值在 `plugins/proactive-compaction/config.ts` |
| 主动压缩保留末尾消息条数 | `4` 条（范围 `0–30`；`0` 表示全量摘要不留尾巴） | 兼顾最近两轮上下文衔接与压缩收益 | 设置页直接修改；切分逻辑在 `plugins/proactive-compaction/compaction.ts` 的 `selectKeepMessageId` |
| 两段提示词预设与自定义 | 水位提醒词 4 套行业预设（默认 `balanced`）+ 命名自定义预设（最多 30 份）；压缩总结词 6 套预设（默认 `five-point`）+ 命名自定义预设（最多 30 份） | 调研沉淀的 Top 级写法与 `handoff` skill 文本适配，按本地约定重写，不粘贴上游或 GPL 文本；自定义预设独立持久化在 `customReminderPresets` / `customSummaryPresets`，切换内置预设时不丢失 | 设置页下拉切换、另存为、重命名、原地更新或删除；内置预设定义在 `plugins/proactive-compaction/presets.ts` |
| 模型主动压缩入口 | 注册工具 `compact_context({ reason?, focus? })`；仅在开关关闭时隐藏（注册表移除 + `context` 钩子兜底） | 关闭时零词元开销、零行为变化；开启后主 Agent、子 Agent 与影分身 fork 均可使用主动压缩（影分身只限制 fork 不能再次 fork） | 工具描述与参数在 `plugins/proactive-compaction/compaction.ts` |
| 自定义摘要生成超时 | `120s`；失败或超时则不设 `event.result`，回落给官方默认压缩 | 避免挂死会话 | 常量 `SUMMARY_TIMEOUT_MS` 在 `plugins/proactive-compaction/lifecycle.ts` |

## Consequences

- `plugins/proactive-compaction` 加入 `scripts/bundled-plugins.ts` 的 `BUNDLED_PLUGINS`，启动 UI 托管进程或开发服务器（或运行 `bun run plugins:sync`）时自动同步到 `~/.config/opencode/plugins/proactive-compaction`。要彻底停用插件可在全局 `opencode.json` 的 `plugins` 里加 `-proactive-compaction`，此时设置页显示「未加载」引导态而非静默报错。
- 开关关闭时，模型工具清单与请求消息与未装插件完全一致；开启后，只有经 `compact_context` 发起的压缩才会套用自定义总结词与 `keepRecentMessages`，手动 `/compact` 与官方自动压缩零变更。
- 依赖三处未在公开类型里明文承诺的官方行为，升级官方 OpenCode 后需复核：`compaction` 钩子 `event.result.metadata.keepID` 覆盖官方保留起点；官方默认自动压缩缓冲（`15%` / `16k`）与后台预写提前量（`60k`）公式；检查点消息的 `<conversation-checkpoint>` 标记。
