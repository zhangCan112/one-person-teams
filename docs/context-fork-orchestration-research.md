# 上下文分叉编排（Context Fork Orchestration）调研

> 调研日期：2026-12-18
> 范围：主流模型/API 的前缀缓存能力与限制；编码 Agent 与 Agent 框架的会话分叉、分支、恢复；上下文压缩与选择性保留；多 Agent 与上下文隔离的实证；事实推进/交接协议；已有「从当前会话 fork 完整上下文分身并回传」的产品先例。
>
> 本文所有链接的访问日期均为 **2026-12-18**，后文不再逐条重复日期；关键结论逐条标注证据等级与链接。
>
> **标记**：
> - 【原文】逐字引用来源文字（官方文档、论文摘要、issue 原帖等；非官方来源会在括号说明）。
> - 【官方描述】对官方文档、官方仓库、官方产品说明的转述。
> - 【转述】对非官方来源（论文正文概述、社区/用户 issue 讨论、二手材料）的忠实转述。
> - 【推断】本文基于证据作出的推断，不等同于来源原话。
>
> **访问限制与诚实声明**：Anthropic Platform 文档、OpenAI 开发者文档、Google Gemini 文档在本次环境中多次出现区域限制、403 或传输超时。凡是未能直接打开的页面，本文只使用搜索引擎返回的**官方页面原文片段**、官方 GitHub 仓库原文、云厂商官方镜像（如 Amazon Bedrock 文档）交叉核对；凡属此类都明确写出，不把搜索摘录伪装成已打开全文。查不到可靠一手来源的地方写「未找到」。

---

## 0. 结论先行

**总判断：这个设计方向可行，而且 2026 年已经有直接产品先例；但「现成能力」只覆盖到「带上下文分叉 + 独立执行 + 只回传最终结果」这一层。跨分支的事实合并、决策日志、证据核验、预算/深度治理、存储去重和缓存血缘，仍然需要自建。它不是把「多开一个子 Agent」换个名字，而是一种独立于 fresh subagent 和原地压缩之外的第三种上下文管理原语。**

### A. 模型/provider 层的缓存：分叉能否命中缓存？

1. **能，但条件严格。** 如果分叉后的首个请求在 **模型、系统提示词、工具定义及其顺序、消息前缀、缓存路由/缓存键** 上都与主干上一次请求逐字节一致，并且仍在 TTL 内、超过最小可缓存长度，那么子任务消息追加在分叉点之后，前缀可以命中缓存。Anthropic 文档、Claude Code 官方文档、OpenAI 官方 Cookbook、vLLM/SGLang 的机制都支持这个结论。【官方描述】[Claude Code: How Claude Code uses prompt caching](https://code.claude.com/docs/en/prompt-caching.md)、[vLLM Automatic Prefix Caching](https://docs.vllm.ai/en/latest/design/prefix_caching/)、[SGLang 论文 §3](https://arxiv.org/html/2312.07104v2)、[OpenAI Prompt Caching 201](https://raw.githubusercontent.com/openai/openai-cookbook/main/examples/Prompt_Caching_201.ipynb)
2. **分叉点之前任何改动都会让缓存从改动处失效。** Anthropic 按 `tools → system → messages` 建前缀，精确匹配、最多 4 个断点、20-block 回看；OpenAI 要求 exact prefix，按前缀哈希路由。只要在分叉历史里插入指示、改写角色、改工具顺序、换模型/effort，或者像 Codex 早期 fork 那样换了 `prompt_cache_key`，都会失去缓存。【官方描述】[Anthropic Prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching)、[OpenAI Prompt caching](https://platform.openai.com/docs/guides/prompt-caching)、[OpenAI Prompt Caching 201](https://raw.githubusercontent.com/openai/openai-cookbook/main/examples/Prompt_Caching_201.ipynb)
3. **TTL、路由、最小 token 是现实约束。** Anthropic 默认 5 分钟、1 小时可选；OpenAI 旧模型 5–10 分钟不活动（低峰可到 1 小时），GPT-5.5 系默认 24 小时，GPT-5.6+ 默认 30 分钟、Responses 可选 12 小时；缓存不保证跨机器，`prompt_cache_key` 是路由提示而非硬保证；OpenAI 要求至少 1,024 token（旧模型按 128 递增，GPT-5.6+ 按实际可缓存边界报告），Anthropic 512–4,096 token 视模型而定，Gemini 2.5 为 2,048、Gemini 3.x/4 为 4,096。【官方描述】[Anthropic Prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching)、[OpenAI Prompt caching](https://platform.openai.com/docs/guides/prompt-caching)、[OpenAI Prompt Cache 201](https://raw.githubusercontent.com/openai/openai-cookbook/main/examples/Prompt_Caching_201.ipynb)、[Gemini API Context caching](https://ai.google.dev/gemini-api/docs/caching)
4. **Gemini 有个容易忽略的尾部重算规则。** Gemini 文档说明，在多轮/Agent 循环中，只有新回合至少新增 2,050 token 时才缓存整段上一轮请求；新增更少时，最后 2,050 token 会按标准输入价重算。短任务消息追加在分叉点后，仍然能复用更早前缀，但末端会有额外未命中。【官方描述】[Gemini API Context caching](https://ai.google.dev/gemini-api/docs/caching)（页面直接访问超时，内容来自官方页面索引片段）。
5. **本地推理引擎：前缀复用是引擎内置能力，但缓存不跨实例自动共享。** vLLM V1 默认开启 APC，以父块哈希 + 本块 token + LoRA/多模态/盐值等做块哈希，只缓存满块，LRU 驱逐；SGLang RadixAttention 用基数树做最长前缀匹配，论文里明确有 `fork` 原语并向前端发前缀提示；HiCache 的 L1（GPU）和 L2（主机内存）是单实例私有，只有 L3 才可能跨实例共享。【原文】[vLLM 设计文档](https://docs.vllm.ai/en/latest/design/prefix_caching/)；【原文】（论文）[SGLang 论文](https://arxiv.org/html/2312.07104v2)；【官方描述】[SGLang HiCache 文档](https://docs.sglang.io/docs/advanced_features/hicache_design)

### B. 运行时是否已有「带上下文分叉」原语？

**有，2026 年已从单一产品扩散到多家产品和协议。**

- **Claude Code**：子 Agent 默认是 fresh context；但 **fork mode 默认开启**，forked subagent 继承完整父对话、系统提示词、工具、模型，首个请求复用父提示缓存，自己的工具调用不进入父上下文，**只把最终结果回传父会话**；fork 不能再 fork；可用 `isolation: "worktree"` 在独立 worktree 执行。此外 `/branch` 把当前会话复制成独立分支，`/fork` 复制整个会话到后台会话，`/subtask` 启动 forked subagent，`/rewind` 做对话/代码回退。【官方描述】[Claude Code: Create custom subagents](https://code.claude.com/docs/en/sub-agents)、[Claude Code: Manage sessions](https://code.claude.com/docs/en/sessions.md)、[Checkpointing](https://code.claude.com/docs/en/checkpointing)
- **OpenCode v2.5.1**：有正式的 `POST /api/session/{sessionID}/fork`，可带 `before` 消息 ID，创建「带该消息之前历史」的子会话，省略则复制完整历史；UI 的「Fork from here」会把原用户消息放回输入框。但普通 subagent 是 fresh context 的子会话，分叉会话与 subagent 不是一回事；fork 不会自动执行任务、也不会自动把结果回传父会话。【官方描述】[OpenCode API](https://opencode.ai/docs/build/api)、[OpenCode Agents](https://opencode.ai/docs/agents/)；【原文】（官方源码）[`fork.ts`](https://github.com/anomalyco/opencode/blob/v2.5.1/packages/app/src/session/fork.ts)
- **Claude Agent SDK**：`resume` + `fork_session=True` 会复制原会话历史到新 session ID，原会话保持不变；文件系统不会被分支，文件改动是真实的。【官方描述】[Claude Agent SDK: Work with sessions](https://code.claude.com/docs/en/agent-sdk/sessions)
- **OpenAI Codex**：`/fork`、`codex fork` 把当前对话复制成新 chat，原记录不变，可选新 worktree；subagent 的 MultiAgent V2 通过 `fork_turns` 控制继承（官方工具 schema 说明默认 `all`，`none` 为不带父历史）。但全量 fork 带来过角色/意图串扰、缓存血缘丢失、存储放大等真实 bug（见下文 F/D）。【官方描述】[Codex Developer commands](https://learn.chatgpt.com/docs/developer-commands)（索引片段）、[Codex config reference](https://developers.openai.com/codex/config-file/config-reference)（索引片段）；【原文】（用户 issue 原帖，非官方结论）[#13491](https://github.com/openai/codex/issues/13491)、[#24704](https://github.com/openai/codex/issues/24704)、[#34268](https://github.com/openai/codex/issues/34268)
- **协议层**：ACP 的 `session/fork`（Draft）已经由 `claude-agent-acp`、`codex-acp`、OpenCode、Goose、Qwen Code、Kimi Code、Mistral Vibe、oh-my-pi 等实现；可按 session cursor 分叉到某个位置，源会话不变；响应不带复制历史，客户端要 replay/load 才能展示。截至 2026-12-07，已发货的客户端都还没有发送 `cursorId`。【官方描述】（RFD）[ACP Session fork RFD](https://agentclientprotocol.com/rfds/session-fork)、[ACP Session cursors RFD](https://agentclientprotocol.com/rfds/session-cursors)
- **框架层**：LangGraph 支持从 checkpoint replay/fork（`update_state` 产生新分支，原 thread 不变，但会重跑后续节点）；CrewAI 有 checkpoint 与 `fork()` 分支血缘；OpenAI Agents SDK 默认 handoff 传递完整历史，可加 `input_filter`/`nest_handoff_history` 压缩历史；Google ADK 的会话事件有 `branch` 概念（会话历史分支/隔离同级子 Agent）；Google Antigravity 有完整的「Fork Conversation」并可选择新 git worktree。【官方描述】[LangGraph Time travel](https://docs.langchain.com/oss/python/langgraph/time-travel)、[CrewAI Checkpointing](https://docs.crewai.com/en/concepts/checkpointing)、[OpenAI Agents SDK Handoffs](https://openai.github.io/openai-agents-python/handoffs/)、[Google ADK InvocationContext](https://google.github.io/adk-docs/api-reference/java/com/google/adk/agents/InvocationContext.html)、[Google ADK Go session.go](https://github.com/google/adk-go/blob/v2.5.0/session/session.go)、[Antigravity Fork conversations](https://antigravity.google/docs/fork)
- **「分叉完整上下文并只回传结论」的现成组合，Claude Code forked subagent 最接近**；Codex full-history fork 也接近，但默认值、角色边界、缓存血缘和存储实现都踩过坑。**没有找到任何主流产品自动完成「把分支的事实/决策日志合并回主干并校验」**——Claude Code `/branch`、Codex `/fork`、OpenCode fork、Antigravity fork 都只是「独立会话」。

### C. 压缩与选择性保留：有保留前缀缓存的原地压缩吗？

1. **主流商用 API 没有「改写中间历史同时保住旧前缀缓存」的通用原语；官方明确说压缩/清除会导致缓存失效或需要重建缓存。**
   - Anthropic Context Editing：清除工具结果「Invalidates cached prompt prefixes when content is cleared」，建议用 `clear_at_least` 控制一次清足够多；清除 thinking 也在清除点使缓存失效。【官方描述】[Anthropic Context editing](https://platform.claude.com/docs/en/build-with-claude/context-editing)（官方索引片段）
   - Anthropic Compaction（`compact_20260112` 自动阈值 / `compact-2026-09-04` 按需签名块）：用摘要块替换此前消息，原被压缩内容被忽略，官方写明「when compaction is triggered, it can result in a cache miss on the subsequent request」；你可以在新的 compaction 块上放 `cache_control`，但那是给**新前缀**重建缓存，不是保留旧前缀。【官方描述】（含原文引用）[Amazon Bedrock: Compaction](https://docs.aws.amazon.com/bedrock/latest/userguide/claude-messages-compaction.html)
   - OpenAI Compaction + 官方 Cookbook：drop/summarize/compact 早期轮次会破坏缓存；「context engineering and prompt caching are inherently at odds」；compaction 会改写前缀。【原文】[OpenAI Prompt Caching 201](https://raw.githubusercontent.com/openai/openai-cookbook/main/examples/Prompt_Caching_201.ipynb)；【官方描述】[OpenAI Compaction](https://developers.openai.com/api/docs/guides/compaction)
   - Claude Code 官方明确：`/compact` 让对话层缓存失效，下一个请求是与旧历史不共享前缀的更短历史；`/rewind` 则截断回一个仍可能热的旧前缀，所以回退比压缩更缓存友好。【官方描述】[Claude Code Prompt caching](https://code.claude.com/docs/en/prompt-caching.md)
2. **但不是「不可能」。2026 年出现了针对这一矛盾的研究/服务层方案，尚未成为主流 API。** Portal（论文中的 `\portal`，arXiv:2612.19499）提出保持原始 prompt 不删不改、由服务端按 token 可见性掩码控制模型可见内容，并在 SGLang 上保住约 98% 命中率；CARTA（arXiv:2612.14381）只在压缩计划能保留全部可复用缓存 token 时应用；TokenPilot（arXiv:2606.17016）和 llm-d history stabilizer（arXiv:2612.11419）通过稳定前缀/批处理改写降低失配。它们说明「前缀缓存与选择性隐藏」的冲突可以在推理栈解决，但需要改引擎/服务层，不是现有 Claude/OpenAI/Gemini API 或 OpenCode 插件开箱即用的能力。【原文】（论文摘要）[Portal](https://arxiv.org/abs/2612.19499)、[CARTA](https://arxiv.org/abs/2612.14381)、[TokenPilot](https://arxiv.org/abs/2606.17016)、[Residency Is Not Enough](https://arxiv.org/abs/2612.11419)
3. **LLMLingua、Gist tokens、H2O、SnapKV、StreamingLLM 都不提供「对黑盒 API 的保留性原地压缩」。** LLMLingua 是 token 级删改（查询相关压缩会每查询产生不同前缀）；Gist tokens 需要训练/改注意力掩码并写入学得的 soft token；H2O/SnapKV 是 KV cache eviction/pruning，改的是引擎内 KV 状态；StreamingLLM 丢弃中间 KV 只留 sink + 最近窗口。它们会改变 token 序列或 KV 状态，不能直接当作商用 API 的前缀缓存保留原语。【原文】（论文摘要）[LLMLingua](https://arxiv.org/abs/2310.05736)、[Gist tokens](https://arxiv.org/abs/2304.08467)、[H2O](https://arxiv.org/abs/2306.14048)、[SnapKV](https://arxiv.org/abs/2404.14469)、[StreamingLLM](https://arxiv.org/abs/2309.17453)
4. **压缩有明确副作用证据。** 侧约束保留率仅 17%（CONPACT）；压缩后安全策略违规率从 0% 升到 30%，策略被摘要丢掉时达 38%；在真实工程师会话的压缩点，压缩后上下文只有 6% 能给出精确答案、40% 能给大意，只拿压缩摘要回答早期工作问题的正确率 22–35%，用可搜索完整记录则 81–94%。【原文】（论文摘要）[Lost in Context Compaction](https://arxiv.org/abs/2608.11242)、[Governance Decay](https://arxiv.org/abs/2606.22528)、[You Don't Need Long Context, You Need the Record](https://arxiv.org/abs/2611.39334)

### D. 多 Agent 与上下文隔离的实证

1. **多 Agent 确实能提升广度优先的并行研究任务，但 token 成本显著更高，且并不适合编码这类共享隐式决策多的任务。** Anthropic 的 research system 比单 Opus 4 高 90.2%，但单 Agent 约为 chat 的 4 倍 token、多 Agent 约为 chat 的 15 倍；文章原话指出大多数编码任务可并行部分少、Agent 实时协调委派能力不足。【官方描述】（含原文引用）[How we built our multi-agent research system](https://www.anthropic.com/engineering/built-multi-agent-research-system)
2. **Anthropic 的上下文工程建议是 compact、外部笔记、子 Agent 隔离三件事并用；子 Agent 典型只回传 1–2k token 的蒸馏摘要，并建议把大输出写入文件系统、只回传轻量引用。** 这与设计第 3 条高度一致。【官方描述】（含原文引用）[Effective context engineering for AI agents](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)、[Multi-agent research system Appendix](https://www.anthropic.com/engineering/built-multi-agent-research-system)
3. **反方：Cognition《Don't Build Multi-Agents》要求共享完整上下文/trace，指出动作携带隐式决策，朴素并行子 Agent 会产生互冲突的决策；它主张单线程线性 Agent 作为默认，长任务再用专门的压缩模型。** 这并不直接反对「继承完整上下文的分叉」——反而支持「不能只给子 Agent 一段孤立任务说明」；它反对的是**不共享完整决策上下文的并行多 Agent**，以及把协调责任丢给互相不可见的子 Agent。【原文】[Cognition: Don't Build Multi-Agents](https://www.cognition.ai/blog/dont-build-multi-agents)
4. **失败模式研究支持以上担忧。** MAST 分析 1,600+ 条轨迹、7 个 MAS 框架，归纳 14 种失败模式，分三类：系统设计、Agent 间错位、任务验证；κ=0.88。【原文】（论文摘要）[arXiv:2503.13657](https://arxiv.org/abs/2503.13657)
5. **长上下文本身会退化。** Chroma 在 18 个模型上发现性能随输入长度增长越来越不可靠；Lost in the Middle 发现相关信息位于长上下文中间时效果显著下降；Anthropic 称 context rot 是所有模型都有的注意力预算递减。【官方描述】（含原文引用）[Chroma Context Rot](https://www.trychroma.com/research/context-rot)、[Lost in the Middle](https://arxiv.org/abs/2307.03172)、[Anthropic Effective context engineering](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)
6. **递归/分层委派研究给出另一种答案：不一定靠「复制完整前缀」，也可以靠外部化上下文 + 递归调用。** RLM 把长 prompt 放进 REPL 作为变量，递归调用自己处理片段；在 GPT-5 上相对 compaction 中位高 26%、相对 Claude Code 高 13%，但作者也列出子调用成本爆炸等限制。Chain-of-Agents 让多个 worker 顺序读不同片段、用自然语言交接给 manager；ACE 用增量式 playbook 更新避免「摘要越压越短、细节被侵蚀」的 context collapse。【原文】（论文摘要）[RLM](https://arxiv.org/abs/2512.24601)、[Chain of Agents](https://arxiv.org/abs/2406.02818)、[ACE](https://arxiv.org/abs/2510.04618)
7. **并行 worktree 编码 Agent 的现实约束**：每个 worktree 是全新 checkout，gitignored 的 `.env`/依赖默认不在，需要 `.worktreeinclude` 或重新安装；Claude Code 默认从仓库默认分支创建 worktree，而不是父会话 `HEAD`，除非配置 `worktree.baseRef=head`；worktree 子 Agent 不读取 worktree 里的 `CLAUDE.md`/rules（除非在对话中加载）；隔离检查覆盖不了脚本/重定向；Claude Code Agent Teams 的 teammate **不继承 lead 对话历史**，只拿 spawn prompt 和共享任务列表；官方建议避免同文件冲突、按文件分给不同成员。Antigravity 的 fork 也能选新 worktree，但会把当前未提交改动复制过去，且旧 turn 的 fork 不会把文件回退到那个 turn。【官方描述】[Claude Code Worktrees](https://code.claude.com/docs/en/worktrees.md)、[Claude Code Agent Teams](https://code.claude.com/docs/en/agent-teams.md)、[Antigravity Fork](https://antigravity.google/docs/fork)

### E. 事实推进 / 交接协议

1. **A2A 的成熟做法是「交付物 artifact + 消息 + 任务状态」，不是复制内部对话。** A2A 规范明确目标是不需要访问彼此的 internal state/memory/tools；Artifact 是任务输出，`contextId` 只是逻辑分组相关 task/message 的可选 ID。它适合跨 Agent 的事实交接，不提供「从历史节点分叉并复制完整上下文」。【官方描述】（含原文引用）[A2A Specification](https://a2a-protocol.org/latest/specification/)
2. **Agent SDK / 框架的 handoff 默认是「转移控制 + 完整历史」，不是「回传后父继续」。** OpenAI Agents SDK 的 handoff 默认让新 Agent 看到完整历史，可配 `input_filter` / `nest_handoff_history` 摘要历史；这和「fork 一个分身，完成后只回传结果、父会话继续」是不同语义，实现时不能说成 handoff 就完事。【官方描述】[OpenAI Agents SDK Handoffs](https://openai.github.io/openai-agents-python/handoffs/)
3. **Anthropic 多 Agent 系统明确推荐「子 Agent 写文件系统，只回传轻量引用」作为 artifact-based handoff**，以减少「传话游戏」造成的信息损失和 token 复制。【官方描述】[Multi-agent research system Appendix](https://www.anthropic.com/engineering/built-multi-agent-research-system)
4. **ACP 把 fork 标准化成新会话，同时把 compaction 作为会话更新事件传播。** 但 ACP `session/fork` 不负责自动把 fork 结果合并回父会话，也不携带复制历史。【官方描述】（RFD）[ACP Session fork](https://agentclientprotocol.com/rfds/session-fork)、[OpenCode ACP](https://opencode.ai/docs/acp/)
5. **摘要漂移和上下文污染有实证，不只是直觉：**
   - ACE 把「逐轮重写摘要导致细节侵蚀」称为 context collapse / brevity bias；CliffCompaction 用「只截断/丢弃原始内容，不重写，不压缩压缩结果」来避免 context drift；「You Don't Need Long Context」量化了压缩后精确细节大量丢失。【原文】（论文摘要）[ACE](https://arxiv.org/abs/2510.04618)、[CliffCompaction](https://arxiv.org/abs/2609.26779)、[The Record](https://arxiv.org/abs/2611.39334)
   - 安全上的 context/memory poisoning 是独立风险：sleeper memory poisoning 可以让恶意内容经外部文档进入持久记忆并在未来会话被检索使用；OWASP 2026 将「Memory & Context Poisoning」列为 ASI06。【原文】（论文摘要）[Hidden in Memory](https://arxiv.org/abs/2605.15338)；【官方描述】[OWASP ASI06](https://genai.owasp.org/agentic-applications-2026/asi06-memory-context-poisoning)
   - 分叉场景里的「意图污染」也有真实 bug：Codex `fork_context: true` / `fork_turns: all` 的子 Agent 继承父对话后，把父级「派个子 Agent」误当成自己的指令，试图递归派 Agent；用户被迫改回 `fork_turn: none`。这不是恶意攻击，但属于上下文继承导致角色/意图错置的实证。【原文】（用户 issue 原帖，非官方结论）[#13491](https://github.com/openai/codex/issues/13491)、[#20077](https://github.com/openai/codex/issues/20077)
6. **「decision log」作为跨 Agent 标准协议：未找到。** 没有查到 A2A/ACP/MCP 中有一个叫 decision log 的规范；能复用的是 A2A artifact、Anthropic 建议的 artifact + lightweight reference、Amp 的 Handoff/Artifacts、本仓库已有的交接简报/交接计划模式。参考 ADR/工程决策记录是合理自研方向，但不能引用为「业界 Agent 标准」。

### F. 直接先例 / 产品

- **Claude Code forked subagent（最接近设计 2+3）**：继承完整父对话、相同系统提示词/工具/模型，首请求复用父缓存，只回传最终结果，不能再 fork，可选独立 worktree；fork mode 默认开启；同时保留 fresh subagent 用于独立审查。【官方描述】[Claude Code subagents](https://code.claude.com/docs/en/sub-agents)
- **Claude Code `/branch` / `/fork` / `/subtask` / `/rewind`**：`/branch` 复制当前对话为新 session，原会话不变；`/fork` 复制整个会话到后台独立会话；`/rewind` 恢复对话/代码到早期点。它们不自动回传结果到原分支，也不是「分身后自动合并」。【官方描述】[Claude Code Sessions](https://code.claude.com/docs/en/sessions.md)、[Checkpointing](https://code.claude.com/docs/en/checkpointing)、[Agent view](https://code.claude.com/docs/en/agent-view)
- **OpenCode fork session**：API/UI 支持 whole session 或 before-message 分叉；创建的是独立子会话，不自动执行/合并；普通 subagent 是 fresh context 且后台运行，完成时向父报告。【官方描述】[OpenCode API](https://opencode.ai/docs/build/api)、[Agents](https://opencode.ai/docs/agents/)；【原文】（官方源码）[fork.ts](https://github.com/anomalyco/opencode/blob/v2.5.1/packages/app/src/session/fork.ts)
- **OpenAI Codex `/fork` + `fork_turns`**：`/fork` 是会话复制；subagent 全量/无/最近历史继承可配（当前 schema 默认 `all`，支持 `none`；部分版本/issue 提到最近 N 轮）。生产问题包括：子 Agent 继承父级意图导致递归委派、缓存血缘/`prompt_cache_key` 丢失（0.145.0 修复）、全量复制导致 session 存储膨胀、角色/模型 override 与全量 fork 冲突。它证明了能力可行，也证明了边界、缓存血缘、存储是必须设计的工程问题。【官方描述】[Codex Developer commands](https://learn.chatgpt.com/docs/developer-commands)（索引片段）、[Codex config reference](https://developers.openai.com/codex/config-file/config-reference)（索引片段）；【原文】（用户 issue 原帖，非官方结论）[#13491](https://github.com/openai/codex/issues/13491)、[#20077](https://github.com/openai/codex/issues/20077)、[#24704](https://github.com/openai/codex/issues/24704)、[#34268](https://github.com/openai/codex/issues/34268)
- **Google Antigravity Fork Conversation**：可从任意完成 turn 或会话头分叉，复制消息、推理、工具输出；可选在当前目录或新 git worktree；子 Agent/后台任务不复制到 fork；仅本地会话，远程会话暂不支持；早期 turn 的 fork 不还原文件。【官方描述】[Antigravity Fork conversations](https://antigravity.google/docs/fork)
- **Cursor / Devin / Factory / GitHub Copilot / ChatGPT**：都有会话级 fork 或从检查点/消息分叉。Cursor 有 `/fork` 和从早期消息 fork chat；Devin CLI `/fork [step]`；Factory SDK 支持在选定消息处切分 fork；GitHub Copilot v1.110 支持从 checkpoint fork conversation；ChatGPT 支持「Branch in new chat」。这些多为「独立分支」而非「自动回传合并」。【官方描述】（官方索引片段）[Cursor slash commands](https://cursor.com/docs/cli/reference/slash-commands)、[Devin commands](https://docs.devin.ai/cli/reference/commands)、[Factory changelog](https://docs.factory.com/changelog/release-notes)、[GitHub Copilot VS Code v1.110](https://github.blog/changelog/2026-03-06-github-copilot-in-visual-studio-code-v1-110-february-release/)、[ChatGPT Projects help](https://help.openai.com/en/articles/10169521-projects-in-chatgpt)
- **反例/路线分化：Amp**：2025-10 移除 compaction 改成 Handoff（抽取「下一个目标所需」的上下文写进新 thread 草稿）；2026-01 移除显式 Fork，改用 Handoff + 在线程中引用原 thread URL/ID。它说明「完整上下文 fork」不是唯一优解，产品会为了简单性和聚焦线程而选择「摘要交接 + 线程引用」。【官方描述】[Amp Handoff](https://ampcode.com/news/handoff)、[Amp Stick a Fork in It](https://ampcode.com/news/stick-a-fork-in-it)、[Amp Threads](https://ampcode.com/docs/threads)
- **框架/协议**：LangGraph time travel/fork、CrewAI checkpoint fork、ACP `session/fork`、OpenAI Agents SDK session branching/checkpoint copy、Claude Agent SDK `fork_session`、Google ADK session `branch`。【官方描述】[LangGraph](https://docs.langchain.com/oss/python/langgraph/time-travel)、[CrewAI](https://docs.crewai.com/en/concepts/checkpointing)、[ACP](https://agentclientprotocol.com/rfds/session-fork)、[OpenAI Agents SDK Sessions](https://openai.github.io/openai-agents-python/sessions/)、[Claude Agent SDK](https://code.claude.com/docs/en/agent-sdk/sessions)、[ADK InvocationContext](https://google.github.io/adk-docs/api-reference/java/com/google/adk/agents/InvocationContext.html)、[ADK Go session.go](https://github.com/google/adk-go/blob/v2.5.0/session/session.go)

---

## 1. 两个断言核实结果

### 断言 1：「主流运行时/API 目前没有通用的、改写中间历史又保住前缀缓存的保留性自压缩原语」

**结论：基本成立，但措辞需要限定为「主流商用 API 与通用 Agent runtime 没有开箱即用的通用原语」，不能说「业界不存在」。**

- 成立的部分（一手证据）：
  - Anthropic Context Editing 清除工具结果/thinking 时官方直接说会使缓存前缀失效/在清除点失效；建议用 `clear_at_least` 让一次清够多来摊薄重建成本。【官方描述】[Context editing](https://platform.claude.com/docs/en/build-with-claude/context-editing)（官方页面索引片段）
  - Anthropic Compaction 明确「can result in a cache miss on the subsequent request」；原被压缩内容被忽略，新 compaction 块可以重新设 `cache_control`，但旧前缀已不复用。【官方描述】（含原文引用）[Amazon Bedrock: Compaction](https://docs.aws.amazon.com/bedrock/latest/userguide/claude-messages-compaction.html)
  - OpenAI 官方 Cookbook 直接写「when you drop, summarize or compact earlier turns in a conversation, you'll break the cache」，并称 context engineering 与 prompt caching 本质上相互拉扯；OpenAI compaction/compaction item 会把上下文缩成不透明块，后续请求与新前缀匹配。【原文】[Prompt Caching 201](https://raw.githubusercontent.com/openai/openai-cookbook/main/examples/Prompt_Caching_201.ipynb)；【官方描述】[Compaction](https://developers.openai.com/api/docs/guides/compaction)
  - Claude Code 明确 `/compact` 使对话层缓存失效；`/rewind` 截断到旧前缀反而能命中旧缓存。【官方描述】[Claude Code Prompt caching](https://code.claude.com/docs/en/prompt-caching.md)
  - 2026 年 Claude Code、OpenCode 等运行时默认压缩仍是「摘要替换历史」；OpenCode v2.5.1 的 `/compact` 生成 checkpoint 摘要替换历史，不是对中间消息的保留性改写。【官方描述】[OpenCode ACP compaction](https://opencode.ai/docs/acp/)；本仓库 [proactive-compaction-research.md](proactive-compaction-research.md) 对 v2.5.1 源码有核对。
- 需要修正的部分：
  - 2026 年已有研究原型在推理引擎层实现「不改原 prompt、只控制可见性」或「只应用保留所有缓存 token 的压缩计划」：Portal（SGLang）、CARTA（vLLM）、TokenPilot、llm-d history stabilizer。它们说明这不是不可逾越的定律，但都是研究原型/服务层方案，不是主流商用 API 或 OpenCode/Claude Code 的现成能力。【原文】（论文摘要）[Portal](https://arxiv.org/abs/2612.19499)、[CARTA](https://arxiv.org/abs/2612.14381)、[TokenPilot](https://arxiv.org/abs/2606.17016)、[Residency Is Not Enough](https://arxiv.org/abs/2612.11419)
  - 建议改写为：「截至 2026-12，主流商用模型 API（Anthropic/OpenAI/Gemini）与通用 Agent runtime 不提供通用的、改写中间历史同时保留旧前缀缓存的原地压缩原语；官方压缩/上下文编辑会改变前缀，后续请求需重建缓存或出现缓存未命中。引擎层/研究原型有替代路径，但不能假定现成可用。」

### 断言 2：「总 token 通常不会更少，多 Agent 往往更多；缓存降低单价而非调用量」

**结论：基本成立，但过于绝对，需要拆开「不同基线」和「缓存计费口径」。**

- 支持证据：
  - Anthropic：Agents 约为普通 chat 的 4× token，多 Agent 系统约为 15×；token 使用量单独解释 BrowseComp 80% 性能方差。Claude Code 官方也说同时运行几个会话/子 Agent 会成倍增加 token 使用。[原文] [Multi-agent research system](https://www.anthropic.com/engineering/built-multi-agent-research-system)；[官方描述] [Claude Code: Run agents in parallel](https://code.claude.com/docs/en/agents.md)
  - 缓存是**按 token 计价的折扣**：Cache read tokens 仍然出现在 usage 中（只是按 cached input rate 计费）；它减少重复 prefill 计算和 TTFT，不减少模型生成 token，也不减少 API 调用次数。Fork 本身还多出分支调用和上下文归档成本。【官方描述】[Claude Code Prompt caching](https://code.claude.com/docs/en/prompt-caching.md)、[Anthropic Prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching)、[OpenAI Prompt caching](https://platform.openai.com/docs/guides/prompt-caching)
- 需要修正/限定：
  - 「总 token 通常不会更少」取决于基线：如果基线是每轮把不断增长的完整对话重发，压缩或把脏活移到分支后，主干后续每轮 prefix 确实变小，**累计输入 token 可能更少**；但分支自己也要读入继承的前缀并生成，所以**系统总 token 往往不比单线程少，甚至更多**。没有找到针对「fork-subagent vs 单线程+压缩」的严格同任务对照实验；应把它写成待测假设，而不是已证事实。
  - 「多 Agent 往往更多」对 Anthropic 的并行 research 系统和 Claude Code 并行 Agent 成立，但 RLM 论文报告在某些长上下文任务上「comparable cost」甚至更便宜（相对 full-context 或某些 scaffold）；因此应写成「多 Agent/多分支通常放大总 token 与调用量，但是否更贵取决于任务、基线、缓存命中与上下文复用」。【原文】（论文摘要）[RLM](https://arxiv.org/abs/2512.24601)
  - 「缓存降低单价而非调用量」准确，但补充：缓存可以显著降低 TTFT、减少重复 prefill 计算；若缓存未命中反而会因 cache write 溢价（Anthropic 5 分钟 +25%，1 小时 2×；OpenAI 新模型 cache write 也有溢价）或分叉 cache key 不一致而更贵。【官方描述】[Anthropic Prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching)、[OpenAI Prompt Caching 201](https://raw.githubusercontent.com/openai/openai-cookbook/main/examples/Prompt_Caching_201.ipynb)

---

## 2. 逐项技术事实与证据

### 2.1 模型/provider 缓存对照

| 提供方 | 触发/配置 | 匹配与失效规则 | TTL / 路由 / 最小长度 | 价格与限制 | 来源 |
| --- | --- | --- | --- | --- | --- |
| Anthropic Claude API | 顶层 `cache_control` 自动缓存，或块级最多 4 个显式断点；写入 `tools → system → messages` 顺序 | 前缀 100% 相同；改变任一块或之前内容会使该处及之后哈希变化；只缓存断点前缀；20-block 回看 | 默认 5 分钟，命中续期；可选 1 小时；最小 512–4,096 token 视模型 | 5 分钟写 1.25×，1 小时写 2×；读 0.1×（新模型部分 0.05×/0.025×）；组织隔离 | [Anthropic Prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching)（官方索引片段） |
| OpenAI API | 自动前缀缓存，无需显式标记；`prompt_cache_key` 影响路由；`prompt_cache_retention` / `prompt_cache_options.ttl` 按模型 | 精确重复前缀；按会话/前缀哈希路由到同一机器；compaction/改工具/改早期指令会失配 | 旧模型 5–10 分钟不活动（低峰至 1 小时）；GPT-5.5 系 24h；GPT-5.6+ 30m 默认、Responses 可 12h；≥1,024 token，128 递增 | Cached input 按模型有折扣（最高 95%）；best-effort，不保证同机 | [OpenAI Prompt caching](https://platform.openai.com/docs/guides/prompt-caching)、[Prompt caching how it works](https://platform.openai.com/docs/guides/prompt-caching/how-it-works)、[OpenAI Prompt Caching 201](https://raw.githubusercontent.com/openai/openai-cookbook/main/examples/Prompt_Caching_201.ipynb)（均官方索引/仓库原文） |
| Google Gemini API | 隐式缓存默认开；显式缓存（cache object）在 Gemini 3/2.5 支持，Gemini 4 不支持显式 | 隐式从第一个 token 做前缀匹配；需相同前缀与相似时效；显式缓存内容是前缀，顺序重要 | 隐式 2.5 最小 2,048、3.x/4 最小 4,096；多轮新增 <2,050 token 会重算上轮末尾 2,050 token；显式 TTL 最小 1 分钟、可长于 24h | 隐式可能省 90–95% 输入费但无节省保证；显式按存储时长计费；隐式前缀最长可达 24h | [Gemini API caching](https://ai.google.dev/gemini-api/docs/caching)（官方索引，直连超时）；[Google Cloud Context caching](https://docs.cloud.google.com/gemini/platform/models/capabilities/context-caching)（官方索引） |
| vLLM（自托管） | V1 默认开启 APC，可 `--no-enable-prefix-caching`；`cache_salt` 隔离 | 每满块哈希包含父块哈希 + 本块 token IDs + 额外值（LoRA、多模态、盐）；从开头最长前缀匹配，只有满块可缓存；LRU 驱逐 | 无 TTL；受 GPU KV 内存池限制；块大小通常 16 token；同实例内复用 | 不改模型输出；多副本需前缀感知路由；不跨实例自动共享 | [vLLM APC 设计](https://docs.vllm.ai/en/latest/design/prefix_caching/)、[vLLM APC 特性](https://docs.vllm.ai/en/latest/features/automatic_prefix_caching/)（官方） |
| SGLang（自托管） | RadixAttention 基数树自动做最长前缀匹配/复用/缓存；论文有前端 `fork` 原语 | token 级基数树，节点记录 token 区间和 KV，LRU 逐出叶子；fork 时前端先发前缀提示；缓存感知调度按最长共享前缀排序 | GPU 内存池 LRU；HiCache 可扩到主机内存/分布式存储；L1/L2 单实例私有、L3 可选共享 | 论文报告吞吐提升；跨实例依赖 L3 配置 | [SGLang 论文](https://arxiv.org/html/2312.07104v2)、[LMSYS 博客](https://www.lmsys.org/blog/2024-01-17-sglang/)、[SGLang HiCache](https://docs.sglang.io/docs/advanced_features/hicache_design)（原文/官方） |

**对设计的直接含义**：

- 分叉请求必须尽量保持 **same model / effort / system prompt / tool schema / tool ordering / history bytes**；任务指令只能追加在父历史末尾（分叉点之后），不能插在开头，也不能改写父消息角色或系统提示词。Claude Code forked subagent 明确做到「same system prompt, tools, model, message history」，所以官方说首个请求复用父缓存；其他运行时如果自作主张在复制历史前加一个「你现在是子 Agent」的 developer 消息，**就会断掉前缀缓存**。【官方描述】[Claude Code subagents](https://code.claude.com/docs/en/sub-agents)；【原文】（用户 issue 原帖，非官方结论）[Codex #24704 对 `/side` 的剖析](https://github.com/openai/codex/issues/24704)
- OpenAI 场景下，`prompt_cache_key` 必须继承父会话/缓存血缘，而不是按新线程 ID 重新生成。Codex #24704 的用户报告与讨论记录：fork child 生成新的 thread-derived `prompt_cache_key`，导致继承的大前缀大量按未缓存计费；讨论称后续在 0.145.0 改为共享 session ID 作为 cache key。做自有编排时，这是必须验收的指标，不是理论问题。【原文】（用户 issue 原帖，非官方结论）[#24704](https://github.com/openai/codex/issues/24704)
- 分叉点之后追加任务可行，但有尾部成本：Gemini 4 的小增量会重算最后约 2,050 token；Anthropic 的 20-block 回看要求新断点在旧缓存写入位置附近，自动缓存会移动断点；OpenAI 最小 1,024 token/128 递增导致尾部不能全命中。【官方描述】[Anthropic Prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching)、[Gemini API caching](https://ai.google.dev/gemini-api/docs/caching)、[OpenAI Prompt caching](https://platform.openai.com/docs/guides/prompt-caching)
- 并行多分支会争抢同一缓存/GPU 内存：本地 vLLM/SGLang 的分支共享前缀节点，活跃请求会提高引用计数并阻止驱逐；但分支差异和后续新请求会按 LRU 驱逐旧分支。TTL 内未访问的分支可能已冷掉。设计里若同时 fan-out 多个分身，要评估缓存抖动与排队（可参考 Claude Code workflow fan-out 的 5 秒等待首请求以读缓存的做法）。【官方描述】[Claude Code Prompt caching: Workflow fan-outs](https://code.claude.com/docs/en/prompt-caching.md)、[vLLM APC](https://docs.vllm.ai/en/latest/design/prefix_caching/)

### 2.2 各运行时「带上下文分叉」能力对照

| 产品/框架 | 原语与入口 | 是否继承完整前缀 | 是否自动只回传结果/合并 | 关键限制与缓存事实 |
| --- | --- | --- | --- | --- |
| Claude Code | forked subagent（`/subtask` 或 fork mode 自动；fork mode 默认开）；`/branch`；`/fork` 后台会话复制；Agent SDK `fork_session`；`/rewind` | 是：forked subagent 继承完整对话、系统提示词、工具、模型；`/branch` 复制 transcript；`/fork` 复制整个会话 | forked subagent 的工具调用不进父会话，**只回传 final result**；`/branch`、`/fork` 不自动回传；没有自动事实合并 | forked subagent **不能再 fork**；system prompt/tools 必须与父一致；首请求复用父 prompt cache；`isolation: "worktree"` 可选；`/branch` 与 `--fork-session` 的权限/后台任务行为不同；`/compact` 破坏对话缓存，`/rewind` 截断可能命中旧缓存 | [Subagents](https://code.claude.com/docs/en/sub-agents)、[Sessions](https://code.claude.com/docs/en/sessions.md)、[Prompt caching](https://code.claude.com/docs/en/prompt-caching.md)、[Agent SDK](https://code.claude.com/docs/en/agent-sdk/sessions)、[Checkpointing](https://code.claude.com/docs/en/checkpointing) |
| Claude Agent SDK | `resume` + `fork_session=True`；`resume` 原会话 | 是：新 session 从原会话历史拷贝；原会话不变 | 无自动回传；是独立 session | 分支的是对话历史，不是文件系统；文件编辑对所有同目录 session 可见；跨主机需 session store/搬 transcript | [Agent SDK Sessions](https://code.claude.com/docs/en/agent-sdk/sessions) |
| OpenCode v2.5.1 | `POST /api/session/{id}/fork`，body `before` 消息 ID 可省；UI Fork from here / whole fork；普通 subagent 仍 fresh | 是：创建 child session 复制消息前/全部历史；UI 把原用户消息放回草稿 | 否：fork 是独立会话，不自动执行任务/回传；普通 subagent 完成时父收到 report | 普通 subagent 是 fresh context；fork 继承模型/agent/location 等；`Session.Info.fork` 记录 `{sessionID,boundary}`；缓存命中文档未承诺，需自行测量 | [OpenCode API](https://opencode.ai/docs/build/api)、[OpenAPI](https://opencode.ai/docs/openapi.json)、[Agents](https://opencode.ai/docs/agents/)、[fork.ts](https://github.com/anomalyco/opencode/blob/v2.5.1/packages/app/src/session/fork.ts) |
| OpenAI Codex | `/fork`、`codex fork` 新 thread；subagent `spawn_agent` 的 `fork_context`/`fork_turns`（V2 当前默认 `all`，支持 `none`） | 是：full-history fork；`codex fork` 复制对话；可选 worktree | subagent 有协作/回传机制，但 full-history fork 有强烈角色串扰风险；`/fork` 是独立会话 | full-history fork 默认带来：意图继承/递归委派（#13491）、缓存 key 血缘丢失（#24704，issue 讨论称 0.145.0 修复）、持久化存储复制放大（#34268）、角色/模型 override 兼容问题（#20077）；`/fork` 可选 `--worktree` | [Codex commands](https://learn.chatgpt.com/docs/developer-commands)、[Codex config](https://developers.openai.com/codex/config-file/config-reference)、issue 链接同前 |
| Google Antigravity | App Fork Conversation / CLI `/fork` `/branch` | 是：复制到选定 turn 的消息、推理、工具输出；可选新 worktree | 否：独立对话，提供侧边对比；子 Agent/后台任务不复制 | 仅本地会话，远程/headless 不支持；早期 turn fork 不还原文件；worktree 则从当前 commit + 未提交改动复制（可能包含 fork 点之后改动）；artifact 复制当前状态而非早期状态 | [Antigravity Fork](https://antigravity.google/docs/fork) |
| Cursor | `/fork` slash command；从早期消息 fork chat（Agent UI/checkpoints） | 是：从选定消息复制之前对话；fork 后上下文截止到 fork 点 | 否：独立 chat；fork 后需自行继续 | 恢复 checkpoint 只回退文件不清消息；fork 是缩短/分支对话的方式；worktree 需另做 | [Cursor slash commands](https://cursor.com/docs/cli/reference/slash-commands)、[Cursor Agent docs](https://cursor.com/docs/agent/chat/checkpoints)（官方索引片段） |
| Devin CLI / SDK | `/fork [step]`、`/steps`；LocalSession revert/fork；云端 handoff | 是：从指定 step fork 新会话；SDK fork 返回 `forkedSessionId` | 否：独立会话；本地↔云端有 handoff（带当前任务/未提交改动） | fork 后原会话保留；`/handoff` 到云/本地带当前分支、对话上下文、未提交 diff | [Devin commands](https://docs.devin.ai/cli/reference/commands)、[Devin handoff](https://docs.devin.ai/cli/handoff)（官方索引/页面） |
| Factory Droid | SDK fork 可在选定 message 切分；CLI/App 会话 fork（官方 changelog） | 是（选定 message 之前） | 否：独立会话 | 无效切分被拒绝；以 SDK 暴露为准 | [Factory changelog](https://docs.factory.com/changelog/release-notes) |
| GitHub Copilot / VS Code | 从 checkpoint fork conversation（VS Code v1.110 起） | 是：复制到该 checkpoint 的对话 | 否：独立会话；可对比/alternative path | 官方明确 compaction 不可逆、摘要丢细节；fork 与 compaction/文件恢复是不同能力；Copilot 上下文管理默认 80% 后台压缩、95% 暂停（CLI） | [GitHub Copilot v1.110 changelog](https://github.blog/changelog/2026-03-06-github-copilot-in-visual-studio-code-v1-110-february-release/)、[Managing context](https://docs.github.com/en/copilot/concepts/prompting-and-context/context-management)、[VS Code checkpoints](https://code.visualstudio.com/docs/copilot/chat/chat-checkpoints) |
| ChatGPT | Branch in new chat（从消息 ⋯ 菜单）；项目内可分支 | 是：包含到该消息为止的对话 | 否：新 chat 独立；原 chat 不变 | 分支不包含消息之后的内容；项目/共享项目有额外记忆与权限规则 | [ChatGPT Projects help](https://help.openai.com/en/articles/10169521-projects-in-chatgpt)（含 Branch a chat；具体菜单项另见官方支持索引） |
| Amp | 曾有 Fork（2025-07 上线[Thread Forking](https://ampcode.com/news/thread-forking)，2026-01 移除）；Handoff（2025-10 替代 compaction）；thread mention | Handoff 不是复制完整历史，而是生成新 thread 的 draft prompt + 相关文件；thread mention 让 agent 读取旧 thread 相关内容 | Handoff 面向下一目标抽取所需上下文，不代表完整前缀 | 2026-01 官方明确移除 Fork，优先 Handoff + thread mentions；说明「完整 fork」在 UX/维护上并非总是最佳选择 | [Amp Handoff](https://ampcode.com/news/handoff)、[Amp Stick a Fork in It](https://ampcode.com/news/stick-a-fork-in-it)、[Amp Threads](https://ampcode.com/docs/threads) |
| LangGraph | checkpointers；`get_state_history`；`invoke` 旧 checkpoint（replay）；`update_state`（fork） | 是：恢复旧 checkpoint 的状态；`update_state` 产生新分支 checkpoint，原线程不变 | 否：图恢复执行；后续节点重新执行（包括 LLM/API/中断） | 不是模型级 prompt cache 原语；fork 通常修改 state，可能影响前缀；子图默认只保存父级 super-step checkpoint，需给子图独立 checkpointer 才能细粒度 fork | [LangGraph Time travel](https://docs.langchain.com/oss/python/langgraph/time-travel)、[Persistence](https://docs.langchain.com/oss/python/langgraph/persistence) |
| CrewAI | Checkpoint/restore/`fork()`；会话 turn checkpoint/rewind；分支 lineage | 是：checkpoint 保存 crew/flow/agent 状态、事件历史、任务进度；fork 恢复为新 lineage | 否：继续运行/独立分支，没有自动事实合并 | 默认按任务/flow method/conversation turn 写 checkpoint；回调/lambda 等不保存或需重绑；版本不一致可能拒绝恢复 | [CrewAI Checkpointing](https://docs.crewai.com/en/concepts/checkpointing) |
| OpenAI Agents SDK | Sessions（SQLite/Redis/OpenAI Conversations 等）；AdvancedSQLiteSession `create_branch_from_turn`；v1 checkpoint `state=` 可存新 ID；Handoffs（默认完整历史，可 filter/summarize） | Sessions 保存历史；handoff 默认继承完整对话；分支 API 在 AdvancedSQLiteSession/v1 是历史分支 | Handoff 是控制转移，不是「返回父后继续」；`nest_handoff_history` 可摘要历史 | 服务端 managed conversation（`conversation_id`/`previous_response_id`）不支持 handoff input filter；handoff 默认传完整历史，需注意 token 成本 | [OpenAI Agents SDK Sessions](https://openai.github.io/openai-agents-python/sessions/)、[v1 Sessions](https://openai.github.io/openai-agents-python/beta/v1/sessions)、[Handoffs](https://openai.github.io/openai-agents-python/handoffs/) |
| OpenAI Responses API | `previous_response_id` 链；WebSocket 新 `stream_id` + 旧 `previous_response_id` 可 fork 到新流；compaction | 是：继承响应链；`store=false` 时依赖可用性/显式 input | 否：应用自己继续调用 | 分叉要求原响应仍可用；服务端 compaction 返回不透明 compaction item，压缩后前缀变化；WebSocket 文档提醒排队 fork 时原响应可能已从缓存移除 | [OpenAI Compaction](https://developers.openai.com/api/docs/guides/compaction)、[WebSocket mode](https://developers.openai.com/api/docs/guides/websocket-mode)（官方索引） |
| ACP | `session/fork`（Draft/v1&v2 schema，可选 `cursorId`）；`session/load`/`resume` replay | 是：复制源会话到 fork 点的历史；源会话不变；fork 响应不带历史 | 否：协议只建新会话；客户端可 replay/继续 | fork 点位置受 agent 支持范围限制（如 Codex 只能按 turn 边界）；cursor 在源会话 compaction 后可能失效；fork 不继承源 cursor；已有 8 个 agent 实现无 cursor 版本，客户端尚未普遍发 cursorId | [ACP session-fork RFD](https://agentclientprotocol.com/rfds/session-fork)、[session-cursors RFD](https://agentclientprotocol.com/rfds/session-cursors) |

**B 的关键结论**：

- 「fork 一个完整上下文分身」在 2026 年已是**跨产品、跨协议的成熟原语**，不是研究概念：Claude Code、Codex、OpenCode、Antigravity、Cursor、Devin、Factory、Copilot、ChatGPT、LangGraph、CrewAI、ACP 都有不同形态。
- 但只有少部分产品把 fork 用作**可回传的子 Agent**（Claude Code forked subagent 最完整；Codex `fork_context`/`fork_turns` 是子 Agent 继承，但有实现坑）；多数产品的 fork 是**独立会话/分支**，不自动「回传结果」。
- **没有任何一个被调研的主流产品自动完成「合并事实与决策日志回主干、按需读事实核验」**。这一层空白属于设计自己的编排层价值。

### 2.3 压缩与选择性保留的横向事实

| 机制 | 做什么 | 是否保留旧前缀缓存 | 一手证据 |
| --- | --- | --- | --- |
| Claude Code `/compact` / auto-compact | 把对话压成结构化摘要，替换旧历史；可带 focus 指令；1M 模型默认在约 400K 触发等 | 否：官方说对话层缓存失效，下一请求是新较短历史；摘要请求本身可读旧缓存 | [Prompt caching](https://code.claude.com/docs/en/prompt-caching.md)、[Context window](https://code.claude.com/docs/en/context-window.md) |
| Claude Code `/rewind` 的 Summarize from/up to here | 只压缩一段对话，或压缩此点之前，保留后段；或直接截断到旧 checkpoint | Summarize 改变历史；**Rewind 截断回旧前缀**通常可命中旧缓存 | [Checkpointing](https://code.claude.com/docs/en/checkpointing)、[Prompt caching](https://code.claude.com/docs/en/prompt-caching.md) |
| Claude API Context Editing | `clear_tool_uses_20250919` 清除旧 tool use/result；`clear_thinking_20251015` 管理 thinking 保留/清除 | 清除工具结果明确使前缀失效；清除 thinking 在清除点失效；保留 thinking 则缓存保持 | [Context editing](https://platform.claude.com/docs/en/build-with-claude/context-editing)（官方索引） |
| Claude API Compaction | `compact_20260112` 阈值自动摘要；`compact-2026-09-04` 按需摘要并返回签名 compaction block；后续把 block 放最前替代原消息 | 原压缩内容被忽略，官方明确「can result in a cache miss」；可在新 block 上设新 `cache_control` | [Amazon Bedrock Compaction](https://docs.aws.amazon.com/bedrock/latest/userguide/claude-messages-compaction.html) |
| Claude Memory Tool | 文件式持久记忆，跨上下文窗口存/取；可配 context editing | 不解决前缀缓存，属于外部化上下文 | [Memory tool](https://platform.claude.com/docs/en/agents-and-tools/tool-use/memory-tool)（官方索引） |
| OpenAI server-side compaction | `context_management: [{type:"compaction", compact_threshold: N}]`，跨阈值时在响应流里产生 compaction item 并修剪上下文；也可 `/responses/compact` | 否：压缩 item 替代历史；Cookbook 明确会破坏缓存 | [Compaction](https://developers.openai.com/api/docs/guides/compaction)、[Prompt Caching 201](https://raw.githubusercontent.com/openai/openai-cookbook/main/examples/Prompt_Caching_201.ipynb) |
| OpenCode compaction | `/compact` 或自动压缩生成 checkpoint 摘要替换历史；官方 ACP 文档暴露 compaction updates；本仓库源码调研显示摘要请求追加在完整对话末尾以复用前缀，但压缩后前缀改变 | 摘要请求可利用旧前缀；压缩后新历史与旧前缀不共享前缀 | [OpenCode ACP](https://opencode.ai/docs/acp/)、本仓库 [proactive-compaction-research.md](proactive-compaction-research.md) |
| Claude Code `microcompact` | 面向模型的「微压缩」公开行为/配置 | **未找到**官方公开文档；Claude Code 文档搜索只返回 `/compact`，没有 microcompact 说明。社区/源码层面的说法未列为一手证据 | [Claude Code docs search](https://code.claude.com/docs/.well-known/search?q=microcompact)（未找到官方页面） |
| LLMLingua | 粗到细 token 级 prompt 压缩（最多 20×） | 否：删改 prompt token；查询相关压缩每次前缀不同 | [LLMLingua](https://arxiv.org/abs/2310.05736) |
| Gist tokens | 微调模型把 prompt 压成可缓存复用的 gist tokens（最多 26×） | 否：需要训练的 soft token，非商用黑盒 API 通用手段 | [Gist tokens](https://arxiv.org/abs/2304.08467) |
| H2O / SnapKV / StreamingLLM | KV cache 驱逐/压缩/滑窗保留 attention sink | 否：修改引擎 KV 状态；不是输入前缀保留原语 | [H2O](https://arxiv.org/abs/2306.14048)、[SnapKV](https://arxiv.org/abs/2404.14469)、[StreamingLLM](https://arxiv.org/abs/2309.17453) |
| Portal / CARTA / TokenPilot / llm-d stabilizer | 通过服务端 visibility mask、条件应用压缩计划、稳定前缀/批处理改写来减少前缀失配 | **部分可以**，但属于研究/推理层改造，非主流 API 现成功能 | [\portal](https://arxiv.org/abs/2612.19499)、[CARTA](https://arxiv.org/abs/2612.14381)、[TokenPilot](https://arxiv.org/abs/2606.17016)、[Residency Is Not Enough](https://arxiv.org/abs/2612.11419) |

**对设计的含义**：

- 「用事前分叉替代大部分事后压缩」在**主干不原地改写**这一点上确实保住主干前缀缓存：主干继续追加、历史不变，分叉分支承担脏活；分支自己的历史最终归档，不反灌主干。这与 Claude Code 官方「compaction 破坏缓存、rewind 截断旧前缀更缓存友好」的逻辑一致。【官方描述】[Claude Code Prompt caching](https://code.claude.com/docs/en/prompt-caching.md)
- 但「替代大部分事后压缩」不等于消灭压缩代价：分支做久了同样要压缩/截断，分支压缩一样会丢细节（侧约束/安全约束/精确细节证据如上）；而且每个分叉还多一次继承前缀的 prefill（缓存命中时便宜，未命中时很贵）。正确说法应是：**把压缩损失和缓存破坏隔离到分支，主干只接收经过核验的事实与轻量交接；用分支归档 + 检索弥补分支压缩的损失。**

### 2.4 多 Agent 与上下文隔离：对分叉设计的正反证据

**支持「继承上下文 + 隔离脏活 + 只回结论」的证据：**

- **共享完整上下文比只给任务说明更少误解。** Cognition 的 Principle 1 是「share context, and share full agent traces, not just individual messages」；Principle 2 是「actions carry implicit decisions」。分叉继承完整前缀，正好避免「fresh subagent 只拿到一段摘要任务说明，不知道前面决策为什么这么定」的问题。【原文】[Don't Build Multi-Agents](https://www.cognition.ai/blog/dont-build-multi-agents)
- **脏活隔离能保护主干。** Anthropic 上下文工程把子 Agent 作为三种长任务策略之一：子 Agent 在独立上下文里消耗数万 token，只返回 1–2k token 蒸馏摘要；Anthropic 多 Agent 文章附录进一步建议子 Agent 把产物写入文件系统、只回传轻量引用，减少「传话游戏」。【官方描述】[Effective context engineering](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)、[Multi-agent research system](https://www.anthropic.com/engineering/built-multi-agent-research-system)
- **Claude Code 的产品验证**：forked subagent 继承完整父会话、只回传最终结果、复用父缓存、不能递归 fork，并默认开启 fork mode；官方给的适用场景是「其他 subagent 需要太多背景才有用」或「想从同一起点并行试几种方案」。这是设计 2+3 的直接产品证据。【官方描述】[Claude Code subagents](https://code.claude.com/docs/en/sub-agents)
- **长上下文退化与压缩损失支持「不要把所有细节堆在主干」。** Chroma 18 模型 context rot、Lost in the Middle、侧约束保留 17%、压缩后治理违规 0→30%、真实会话压缩点精确回忆仅 6% 等，都是减少主干持续膨胀的动机。【原文】（论文摘要）[Chroma Context Rot](https://www.trychroma.com/research/context-rot)、[Lost in the Middle](https://arxiv.org/abs/2307.03172)、[Lost in Context Compaction](https://arxiv.org/abs/2608.11242)、[Governance Decay](https://arxiv.org/abs/2606.22528)、[The Record](https://arxiv.org/abs/2611.39334)

**反对/需要警惕的证据：**

- **全量继承会把父级的角色和意图一起带进子级。** Codex #13491 多个用户报告：父会话说「派个子 Agent 做 X」，子会话 fork 完整历史后把这句话当成自己的指令，继续试图派子 Agent；用户被迫使用 `fork_turns: none` 或 `fork_context: false`。这说明分叉必须加**显式角色切换/任务边界**（且最好在行为/工具权限层而非仅在 prompt 里限制递归委派）。【原文】（用户 issue 原帖，非官方结论）[#13491](https://github.com/openai/codex/issues/13491)
- **并行分叉会产生冲突隐式决策。** Cognition 的反方论点针对的是不可见彼此工作的并行子 Agent；分叉继承前缀解决了「过去决策的上下文」，但**不能解决并行分支之间未来决策的冲突**（两个分支同时改同一事实/文件、形成不同假设）。因此需要单写者/写入范围隔离/事实合并协议，不能指望「都继承了上下文」就自动一致。【原文】[Don't Build Multi-Agents](https://www.cognition.ai/blog/dont-build-multi-agents)；【官方描述】[Claude Code Agent Teams: avoid file conflicts](https://code.claude.com/docs/en/agent-teams.md)
- **多 Agent/多分支成本会放大。** Anthropic 多 Agent 15× chat token；Claude Code 官方明确同时跑多个会话/子 Agent 会成倍增加 token；Codex 全量 fork 甚至出现单棵树 100+ GiB 的持久化存储放大报告（虽然属于实现 bug/极端案例，但说明「完整历史副本」不能按每个分支深拷贝）。【官方描述】（含原文引用）[Multi-agent research system](https://www.anthropic.com/engineering/built-multi-agent-research-system)、[Claude Code Run agents in parallel](https://code.claude.com/docs/en/agents.md)；【原文】（用户 issue 原帖，非官方结论）[#34268](https://github.com/openai/codex/issues/34268)
- **MAST 的失败模式主要是协调/规格/验证问题，不是模型能力不够**；这与「加了分叉仍需要 orchestration 协议」一致。【原文】（论文摘要）[MAST](https://arxiv.org/abs/2503.13657)
- **递归/分层委派研究提醒深度和输出预算问题。** RLM 的高递归深度在部分任务上提升，但作者明确提到子调用成本可能爆炸；Claude Code fork 直接禁止再 fork，Claude Code Agent Teams 不允许 teammate 再组队，Codex 也有深度/并发上限；说明工程上要保守限制递归。【原文】（论文）[RLM](https://arxiv.org/abs/2512.24601)；【官方描述】[Claude Code subagents](https://code.claude.com/docs/en/sub-agents)、[Agent Teams limitations](https://code.claude.com/docs/en/agent-teams.md)
- **Amp 的反向选择**：把 compaction 换成 Handoff、把 Fork 移除换成 Handoff + thread mentions，理由是聚焦线程、简单性和「抽取下一任务所需上下文」；这提示设计不能只靠「fork 更多」来解决长任务，仍需保留 Handoff/fresh subagent 路径，并避免分支数量失控。【官方描述】[Amp Handoff](https://ampcode.com/news/handoff)、[Amp Stick a Fork in It](https://ampcode.com/news/stick-a-fork-in-it)

### 2.5 事实推进 / 交接协议的现状

- **A2A 的 artifact/task 模型是跨 Agent 事实交接标准中最接近的**：Agent Card 声明能力，Task 有生命周期、status、artifacts；`contextId` 仅作逻辑分组。规范明确「不访问彼此内部状态/记忆/工具」。它没有「fork 父会话历史」的方法，因此适合作为**回传侧协议**而非分叉侧协议。【官方描述】（含原文引用）[A2A Spec](https://a2a-protocol.org/latest/specification/)
- **ACP 补上了分叉侧协议**：`session/fork` 复制源会话历史到一个新 session，可选 cursor；`session/load`/`session/resume` replay；`session/compaction` 作为更新事件。但 ACP 也没有「fork 结果自动回传并合并到父」的语义。【官方描述】[ACP Session fork RFD](https://agentclientprotocol.com/rfds/session-fork)、[OpenCode ACP](https://opencode.ai/docs/acp/)
- **Anthropic 的实践是 artifact-based handoff**：子 Agent 把报告/代码/数据写到外部系统，回传轻量引用；父按需读取。这与设计第 3 条「只回传轻量交接，主干按需读事实核验」一致，而且有官方背书。【官方描述】[Multi-agent research system Appendix](https://www.anthropic.com/engineering/built-multi-agent-research-system)
- **OpenAI Agents SDK handoff 不是这个语义**：默认新 Agent 接管完整历史；可以 `input_filter` / `nest_handoff_history` 改变下一 Agent 看到的历史，但控制转移后通常不是「回父」。它更适合路由/转交，而不是 fork-return。【官方描述】[Handoffs](https://openai.github.io/openai-agents-python/handoffs/)
- **本仓库已有的「交接计划/交接简报」模式**（GLOSSARY 中定义）与设计的事实交接方向一致：固定小节（背景、已定决策、约束与非目标、关键文件与命令、术语、验收标准、已知风险）、提炼而非复制对话、新会话执行。调研未发现外部标准命名为 decision log 的协议；这是可以自研并格式化的部分，但不应假称业界标准。

**建议的 handoff 最小字段（本文建议，非现有标准）**：
- 身份/血缘：fork id、parent session id、fork point（消息/step/commit）、模型、agent 版本、时间。
- 状态：done / partial / blocked / failed；当前目标与阶段。
- 产物：commit SHA、PR、分支名、文件路径（artifact ref）、测试/命令输出摘要。
- 证据：可重放命令、关键输出、失败日志位置、环境（worktree/工具/MCP/permissions）。
- 决策日志：新增决策、改写的旧决策（附理由）、被否决方案、遗留假设/风险。
- 未决与下一步；建议主 Agent 的核验动作（读哪些文件/跑哪些测试）。
- 明确「不要继承的执行性指令」：本分支内部约定/临时指令，与主干决策的边界。

### 2.6 worktree 并行编码 Agent 的实际约束

- **文件隔离 ≠ 上下文隔离**：Claude Code worktree 只隔离工作目录/文件，系统提示词/项目配置按主会话/工作树规则加载；gitignored 文件（`.env`、依赖、缓存）默认不带入，需要 `.worktreeinclude` 或 setup；Worktree 是 fresh checkout，依赖需要重装；默认从默认分支（`fresh`）而非父会话 `HEAD` 创建，隔离进行中的任务要设 `baseRef: "head"`。清理时 gitignored 文件不算「有工作」，可能在退出/清理时丢失。【官方描述】[Claude Code Worktrees](https://code.claude.com/docs/en/worktrees.md)
- **Claude Code worktree 子 Agent 可能看不到 worktree 自己的 CLAUDE.md/rules**：官方明确在默认 `.claude/worktrees/` 下，子 Agent 不加载 worktree 根目录的 `CLAUDE.md` 和 `.claude/rules/`，除非在对话中另行加载；这会造成 fork 自父会话但实际工作目录配置不同。【官方描述】[Claude Code Worktrees](https://code.claude.com/docs/en/worktrees.md)
- **工具级隔离有边界**：Worktree 检查拦 Edit/Write/NotebookEdit 指向主 checkout、拦命令行 cwd/明显 git redirect，但脚本内写文件、无 git 的 `cp`/重定向仍可能逃逸；权限/sandbox 仍须单独配置。【官方描述】[Claude Code Worktrees](https://code.claude.com/docs/en/worktrees.md)
- **Claude Code Agent Teams 默认不做 worktree 隔离**：官方要求把工作按文件分给不同 teammate，避免同文件覆盖；teammate 各自独立 context，不继承 lead 历史；一个 session 只有一个 team，不能 nested team；in-process teammate 不能后台 spawn subagent，退出重启后 teammate 会停。【官方描述】[Claude Code Agent Teams](https://code.claude.com/docs/en/agent-teams.md)
- **Antigravity 的 worktree fork**：从当前 commit 创建新 worktree 并复制未提交改动（可能包含 fork 点之后的改动）；早期 turn fork 只回退对话历史，不回退文件；多文件夹仓库或无 commit 仓库用当前目录 fork；fork 本地有效，远程会话暂不支持。【官方描述】[Antigravity Fork](https://antigravity.google/docs/fork)
- **Codex**：`codex fork <id> --worktree` 可用，`codex --worktree` 影响 fork/exec；但 full-history fork 与 worktree 一起用时仍要处理历史存储、缓存 key、角色边界问题。【官方描述】[Codex Developer commands](https://learn.chatgpt.com/docs/developer-commands)（索引片段）；【原文】（用户 issue 原帖，非官方结论）[#24704](https://github.com/openai/codex/issues/24704)、[#34268](https://github.com/openai/codex/issues/34268)

---

## 3. 与我们的设计逐条对照

| 设计想法 | 现成支持 | 空白/需自研 | 需修正/注意 |
| --- | --- | --- | --- |
| 1. 主 Agent 常驻，只做规划/决策/验收；上下文精简，细节按需重读 | Anthropic 上下文工程明确建议「just-in-time retrieval」、轻量标识符 + 按需读文件、外部笔记；Claude Code 默认让子 Agent 做搜索/调研、只把摘要带回；Cognition 主张默认单线程线性主 Agent。【官方描述】（含原文引用）[Anthropic Context engineering](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)、[Claude Code subagents](https://code.claude.com/docs/en/sub-agents)、[Cognition](https://www.cognition.ai/blog/dont-build-multi-agents) | 「主干只负责规划/决策/验收」的角色纪律、验收标准与证据门槛、何时必须亲自读事实，需要自研 prompt/harness 约束；没有产品自动保证「只做这些」 | 没有直接对照实验证明「规划质量更好」；Cognition 甚至指出单线程完整上下文更利于共享隐式决策。精简主干的收益需用「是否重新读事实就迟到/不够」来验证，不能仅以 token 少衡量 |
| 2. 从当前对话节点 fork 完整前缀的「影分身」，任务追加在分叉点后保缓存；需要独立性用 fresh subagent | Claude Code forked subagent 完整实现「继承完整对话、同系统提示词/工具/模型、首请求复用父缓存、只回传 final result」；Codex `fork_context`/`fork_turns`、OpenCode fork、Antigravity Fork、ACP session/fork 均支持复制历史到新会话；Claude Code fork mode 默认开启，还支持 `isolation: worktree`。【官方描述】[Claude Code subagents](https://code.claude.com/docs/en/sub-agents)、[OpenCode API](https://opencode.ai/docs/build/api)、[Antigravity Fork](https://antigravity.google/docs/fork)、[ACP](https://agentclientprotocol.com/rfds/session-fork) | 把「from current node」变成稳定 API、注入任务但不改前缀、缓存血缘/路由保持、分支生命周期管理、OpenCode 侧具体实现需基于公开 API/插件或自有后端；Claude Code/Codex 可参考但闭源/实现约束不能直接搬 | 缓存命中不是无条件：需 same model/effort/system/tools/bytes、同 cache key/路由、TTL、min token；Codex 曾因新 thread cache key 丢失命中；在历史前插「角色说明」会破坏前缀；Gemini 小增量会重算尾部 2,050 token。**任务边界必须明确**，否则继承父意图会导致递归委派/角色混淆（Codex #13491） |
| 3. 分支推进共享事实（commit/文件/测试/报告）；只回传轻量 handoff（状态/产物/证据/遗留/假设）；主干按需核验；完整分支归档不进主干 | Anthropic 多 Agent 附录建议产物写文件系统 + 轻量引用；Claude Code forked subagent 只回传 final result；Anthropic 上下文工程子 Agent 回传 1–2k 摘要；OpenAI Agents SDK handoff 支持 input filter/摘要；A2A artifact 作为正式交付物。【官方描述】（含原文引用）[Anthropic Multi-agent appendix](https://www.anthropic.com/engineering/built-multi-agent-research-system)、[Claude Code subagents](https://code.claude.com/docs/en/sub-agents)、[A2A Spec](https://a2a-protocol.org/latest/specification/) | handoff schema、事实源定位（branch commit/artifact URI）、证据核验命令、分支归档存储/检索/过期策略、防止归档膨胀（参考 Codex 的存储放大教训）、父会话去重与冲突处理 | 「回传轻量 handoff」不能只靠模型自由文本；需要结构化 + 可检验引用。归档要按「共享不可变前缀 + 分支 delta」设计（或内容寻址/引用计数），不能每分支深拷贝完整历史；分支内部压缩仍可能丢失关键信息，需要可搜索归档兜底（The Record 证据） |
| 4. 合并事实与决策日志，不拼对话；分叉可递归但限深度/预算；独立性用 fresh subagent | 「合并事实/决策而非对话」与 A2A artifact、Anthropic 外部化产物、ACE 增量 decision/playbook、Claude Code `/branch` 与 forked subagent 分离、Amp Handoff（抽取要点）方向一致；递归限制有 Claude Code「fork 不能 fork」、Agent Teams「不能 nested team」、RLM 递归深度实验；MAST/Cognition 支持「需要独立视角时用 fresh subagent」。【官方描述】（含原文引用）[ACE](https://arxiv.org/abs/2510.04618)、[Claude Code](https://code.claude.com/docs/en/sub-agents)、[Agent Teams](https://code.claude.com/docs/en/agent-teams.md)、[RLM](https://arxiv.org/abs/2512.24601)、[MAST](https://arxiv.org/abs/2503.13657) | decision log 的数据模型/冲突合并/版本与来源追踪；递归预算（token/调用/时间/深度）、并发上限、写权限与事实锁、谁来裁决冲突；没有现成产品/协议可直接复用 | 仅继承前缀不能解决并行分支之间的冲突；必须规定单写者/写入范围（worktree/文件分区/事实锁）。「合并决策日志」是自研核心，不是已有产品能力；应区分事实（可验证状态）与决策（带理由/可撤销），不要把分支临时假设写回主干为事实 |
| 5. 收益：缓存命中、主干膨胀变慢、规划质量更好、事前压缩替代事后压缩 | 「主干膨胀变慢/主前缀不被改写」在结构上成立；缓存命中在严格条件下成立（Claude Code 官方文档称 fork 首请求复用父缓存，成本低于 fresh subagent）；Anthropic 压缩/上下文编辑与 OpenAI Cookbook 都证明原地压缩破坏缓存、context rot 与压缩损失支持隔离脏活。【官方描述】（含原文引用）[Claude Code subagents](https://code.claude.com/docs/en/sub-agents)、[Claude Code Prompt caching](https://code.claude.com/docs/en/prompt-caching.md)、[OpenAI Prompt Caching 201](https://raw.githubusercontent.com/openai/openai-cookbook/main/examples/Prompt_Caching_201.ipynb) | 「规划质量更好」没有找到针对该编排的直接实证，只能列为待验证假设；「总成本更低」「总 token 更少」都需要 A/B 测量；缓存命中率、TTFT、cache write/read tokens、分支归档存储成本都要度量 | 事前压缩不是零成本：分支也要读继承前缀（未命中时很贵）并写归档；分支压缩仍丢细节；分叉并发可能挤占缓存；分叉/多 Agent 通常增加总 token/调用量。收益应表述为「保护主干前缀与主干上下文质量，代价是分支计算与治理复杂度」，不是「用分叉替代压缩更便宜」 |
| 6. 两个断言 | 断言 1 对主流商用 API/runtime 成立；断言 2 对并行多 Agent 典型成本成立 | 需要把「绝对没有」改成「主流商用 API 无通用现成原语；研究/自托管引擎层有原型」；把「总 token 不会更少」改为「通常不会更少，取决于基线；总系统 token 常更高」 | 见第 1 节详细限定 |

---

## 4. 建议补充到设计文档的术语、风险、约束与未决问题

### 4.1 术语（建议统一）

- **上下文分叉（context fork）/ 分叉点（fork point）**：从某会话历史节点（消息/step/turn/compaction 边界）复制前缀到新会话；fork point 是子任务唯一允许开始偏离的位置。
- **继承前缀（inherited prefix）**：分叉时复制的消息、系统提示词、工具定义与历史；强调 byte/token 级一致。
- **缓存血缘（cache lineage）**：为共享前缀复用缓存而继承的缓存键/路由/会话血缘（如 OpenAI `prompt_cache_key`、Anthropic 前缀断点策略、本地引擎路由）；应与对话身份（thread/session ID）解耦。
- **分支（branch）/ 分身（forked worker）**：从主干分出的独立执行会话；分支有独立 transcript/状态/工作区，生命周期与主干隔离。
- **新鲜子 Agent（fresh subagent）**：不继承父对话、只拿任务说明+项目上下文的独立执行单元；用于独立性/审查/未知路径探索。
- **交接信封（handoff envelope）**：分支回传主干的轻量结构化记录（状态、产物、证据、决策、遗留、假设、下一步）。
- **决策日志（decision log）**：append-only 的决策记录：决策、理由、备选、日期/来源会话、影响范围、状态（提议/已定/撤销）；与「事实状态」分开。
- **事实源（source of truth）**：commit、文件、测试结果、artifact、报告等可被重新读取/执行验证的外部状态；主干不信任纯文本自述，按需重读/重跑。
- **事后压缩（post-hoc compaction）**：原地摘要/清除并替换历史，会改变后续请求前缀。
- **前置隔离（ex-ante isolation）**：在任务开始前把探索/实现脏活放进分支，使主干历史保持 append-only；注意这是隔离，不是零成本。
- **验证性交接（verified handoff）**：主干根据引用执行最低限度检查（读 diff/跑测试/查 artifact hash）后才把分支结果当事实。

### 4.2 风险清单

1. **角色/意图串扰（role & intent bleed）**：完整继承父历史后，子级把父级「派个子 Agent」等指令当成自己的任务，试图递归委派或继续父级工作。证据：Codex #13491、#20077。缓解：在分叉点后立即给出权威任务边界；显式说明历史是背景非当前指令；从工具权限/深度上限硬限制子级 spawn；要求子级先复述当前角色与验收标准。[issue 链接](https://github.com/openai/codex/issues/13491)
2. **缓存血缘丢失与隐性重计费**：新 child thread 自动生成新 cache key/路由，继承前缀没有命中；或为了「角色提醒」在历史前加开发者消息，破坏 exact prefix。证据：Codex #24704（用户称 0.145.0 已修复）；OpenAI `prompt_cache_key` 文档。缓解：继承父 cache lineage；保持系统/工具/历史前缀逐字节一致；只在末尾追加；验证首轮 `cache_read_input_tokens`/`cached_tokens`。[issue](https://github.com/openai/codex/issues/24704)
3. **缓存命中不等于免费**：cache write 有溢价（Anthropic 1h 2×、5m 1.25×；新模型 cache write 计费），短命单轮 fork 可能在拿到一次 read 前就结束，无法摊薄写成本；TTL 过期/模型切换/effort 变更/工具增删/升级会全量失配。证据：Anthropic prompt caching、Claude Code prompt caching、Codex #24704 讨论。
4. **分支存储/归档放大**：完整历史复制（尤其包含内联图片、多轮 compaction replacement_history）会让每个分支复制成 GB 级，用户报告过单会话树 100+ GiB 的磁盘占用。证据：Codex #34268（用户报告/issue，非官方统计）。缓解：不可变共享前缀 + 分支 delta/内容寻址引用；归档配额/清理/压缩；不要把归档塞进下一个模型请求。[issue](https://github.com/openai/codex/issues/34268)
5. **并发分支冲突**：并行分支对同一文件/事实/共享外部状态产生冲突隐式决策；分支隔离只护历史，不护世界。证据：Cognition、Claude Code Agent Teams「avoid file conflicts」、worktree 说明。缓解：单写者/写范围锁定、worktree、事实版本/CAS、合并前 rebase/测试。
6. **摘要漂移与约束丢失**：分支内部压缩/摘要会丢侧约束、安全策略、精确标识、早期决策；反复压缩叠加更严重。证据：CONPACT 17% 保留、Governance Decay 0→30%、ACE context collapse、CliffCompaction 明确「不压压缩结果」、The Record 6% 精确/40% 大意。缓解：关键约束 pin 在不可压缩区；决策/事实外置；归档可检索；压缩提示保留原话/路径/命令。
7. **上下文污染/记忆投毒**：分支或归档可被外部内容/恶意文档污染，后续被当事实引用；持久记忆攻击可跨会话潜伏。证据：OWASP ASI06、Sleeper Memory Poisoning。缓解：证据分级与来源标注、分支产物经主干核验、不把未验证分支假设写入共享事实库、权限隔离。
8. **递归/扇出失控**：分支再 fork、并发过高、预算耗尽、死循环委派。证据：RLM 子调用成本风险、Codex #13491 讨论中的多级递归委派案例、Claude Code 显式禁止 fork 再 fork / Agent Teams 禁止 nested team。缓解：深度/并发/token/时间硬上限；子级默认无 spawn 权限；监控树形开销。
9. **worktree 环境漂移**：依赖/gitignore/CLAUDE.md/rules/环境变量在 worktree 不一致，测试结果不可比；清理时删掉未跟踪文件；worktree 子 Agent 读不到 worktree 自己的规则。证据：Claude Code worktrees 文档。缓解：`.worktreeinclude`、显式 setup、验证基线、锁定 baseRef、保留清理策略。
10. **验证成本被低估**：主干按需读事实需要锚点（commit/path/test），否则仍要重新搜索；过度核验会抵消隔离收益。缓解：handoff 强制携带可执行验证命令与最小证据；按风险分级抽检/全检。
11. **私有/敏感内容**：完整历史复制到分支/归档，可能把秘密、凭据、用户数据扩散到更多存储；worktree 复制 `.env` 会扩大暴露面。缓解：归档访问控制/加密/保留期；secret 不入 transcript；权限继承最小化。
12. **工具/协议碎片化**：不同 provider 的缓存 TTL、最小长度、cache key 语义、Gemini 尾部 2,050 token 规则、本地引擎副本路由不同；同一套策略无法用统一 token 数字预测。缓解：按 provider 适配的 cache policy；实测而非估算。

### 4.3 必须写入设计的约束

1. **分叉点之后只追加**：分叉任务说明放父历史之后；不得在继承前缀前插入角色说明/系统提示/时间戳/动态字段。需要角色边界时，放在 fork 点之后的任务消息里，并用工具权限做硬边界。参考 Claude Code fork 同系统提示/工具/缓存；Codex `/side` 在历史前加 developer instruction 导致 cache key 和前缀都失效的教训。
2. **缓存条件是契约**：同模型、同 effort、同系统提示、同工具列表及顺序、同历史序列化；继承 cache lineage/routing key（如 OpenAI `prompt_cache_key`）；在 TTL 内发首请求；必要时首请求预热/等并发首请求缓存；遵守最小 token 与 Gemini 尾部重算特性；验收看 provider usage 的 cache read/write 字段，不凭感觉。
3. **分叉预算**：每个 fork 有 token/调用/时间/深度/并发上限；默认子级不得再 fork（或只允许受限一级）；总预算按树聚合，不只按分支。
4. **角色与写入权限**：子级工具集/权限/工作区与父级声明式区分；默认只读或 worktree 内写；禁止子级直接改主干工作区；递归 spawn 默认关闭；权限继承逐项审计。
5. **单一事实写入路径**：事实（commit、文件、测试、报告）由分支产出后由主干或明确集成者核验/合并；禁止多个分支同时写同一事实无 CAS/锁；分支假设不得自动升级为共享事实。
6. **交接契约**：handoff 有 schema 与大小上限；必须包含可核验的 artifact/commit/测试引用、决策变化、遗留风险；分支完整 transcript 只归档不反灌主干。
7. **归档与存储**：共享不可变前缀 + 分支 delta/引用；归档可检索（按需查询而不是全量塞回上下文）；保留期/清理/配额；敏感数据策略。
8. **独立性出口**：需要独立审查、避免锚定、探索非常路径时使用 fresh subagent（不继承父对话，只给必要 brief）；Claude Code 官方也把 fork 与 fresh subagent 并存使用。
9. **压缩策略**：主干避免原地压缩（靠分叉隔离脏活）；分支内压缩要保留约束/决策/精确标识；可重读原始记录以对抗摘要漂移；关键约束放不可压缩/可 pin 区域。

### 4.4 未决问题（需要实验或进一步调研）

1. **OpenCode 的 fork 是否真的共享父提示缓存？** 官方文档没有说明 fork 后会话的 provider 缓存键策略；需要在目标模型/provider 上实测首轮 `cache_read_input_tokens`/`cached_input_tokens`。OpenCode API 可 `POST /api/session/{id}/fork`，但「fork 后自动跑任务并回传」仍需自定义编排（插件/自有后端/客户端）——本调研未找到 OpenCode 原生「fork-subagent-return」组合。
2. **缓存命中率与总成本的净收益**：没有找到「forked worker 编排 vs 单线程+compaction vs fresh subagent」在真实编码任务上的公开对照；需自测：总输入/输出/cache write/cache read/费用/延迟/通过率/返工率/主干 token 曲线。尤其测短任务单轮 fork 的 cache write 溢价是否得不偿失。
3. **规划质量**：没有直接证据证明「主干上下文更短」必然提升规划质量；需定义规划质量指标（返工、错误假设、约束遗漏、验收通过率）并对照。
4. **递归上限与成本曲线**：最优深度/并发/预算没有通用数字；参考 Claude Code 禁二次 fork、RLM 深度实验与成本爆炸警告，用自有任务分布定标。
5. **事实/决策日志的冲突语义**：决策被分支推翻时如何标记撤销、如何保留 provenance、如何与 git commit/PR 对齐；没有现成协议可抄。
6. **归档检索与验证接口**：用 grep/搜索完整 transcript 或摘要索引？The Record 显示可搜索记录大幅优于仅摘要，但如何避免把检索工具变成新的上下文污染/注入入口，需要安全设计。
7. **跨 provider 一致性**：同一编排在 Anthropic/OpenAI/Gemini/自托管 SGLang/vLLM 上的 TTL、min token、尾部重算、cache key、compaction 行为不同；是否存在可配置的 provider cache policy 层，需单独设计。
8. **Gemini 隐式缓存 2,050 token 规则的精确适用模型/版本**：官方文档说明存在该规则，但本次未能完整打开页面确认所有模型范围；实现前应以目标模型文档/实测为准。
9. **Claude Code `microcompact` 的确切行为**：未找到公开一手文档；如要在设计/对标中引用，需拿到 Anthropic 官方说明或无可争议的公开来源，否则不要作为已知能力。
10. **「decision log」是否有跨厂商标准趋势**：本次未找到 A2A/ACP/MCP 的 decision log 规范；后续可关注 ACP/MCP 新 RFD 或 Agentic AI Foundation 相关规范。

---

## 5. 关键来源清单

> 以下所有链接访问日期均为 **2026-12-18**。标「索引」表示页面因区域/403/超时未直接打开，仅使用官方页面索引片段或官方仓库原文交叉核对。

### 5.1 缓存与上下文管理（provider / engine）

| 来源 | 支持什么结论 | 证据等级/备注 |
| --- | --- | --- |
| [Anthropic Prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching) | 前缀顺序 tools→system→messages、最多 4 断点、20-block 回看、精确匹配、TTL 5m/1h、写/读价格、最小 token 512–4096 视模型、缓存失效表 | 【官方描述】官方页索引（直连区域限制）；价格/限制为官方索引片段 |
| [Claude Code: How Claude Code uses prompt caching](https://code.claude.com/docs/en/prompt-caching.md) | 前缀匹配、哪些操作使缓存失效、compaction 使对话层缓存失效、`/rewind` 截断命中旧缓存、fork 首请求复用父缓存、subagent 独立缓存、缓存 TTL 分桶 | 【官方描述】（含原文引用）直接打开官方页面 |
| [OpenAI Prompt caching](https://platform.openai.com/docs/guides/prompt-caching) / [How it works](https://platform.openai.com/docs/guides/prompt-caching/how-it-works) | 自动前缀缓存、≥1024 token、128 递增、`prompt_cache_key` 路由、TTL/保留按模型差异、cached input 折扣 | 【官方描述】官方索引（直连 403） |
| [OpenAI Prompt Caching 201（官方仓库原文）](https://raw.githubusercontent.com/openai/openai-cookbook/main/examples/Prompt_Caching_201.ipynb) | exact prefix、同机路由、compaction 会破坏缓存、Codex 稳定前缀做法、`prompt_cache_key` 路由/容量、Responses API 缓存优势、上下文工程与缓存的张力 | 【原文】直接从官方 openai-cookbook GitHub 仓库获取笔记本原文 |
| [OpenAI Compaction](https://developers.openai.com/api/docs/guides/compaction) / [platform 版本](https://platform.openai.com/docs/guides/compaction) | server-side compaction 的 `context_management`/`compact_threshold`、不透明 compaction item、`/responses/compact` | 【官方描述】官方索引（直连 403）；与 Azure 官方文档一致 |
| [OpenAI Keep the prefix unchanged](https://developers.openai.com/api/docs/guides/keep-prefix-unchanged) | 改早期历史会削减从该点起的缓存复用；compaction 会改前缀但保留其后 reasoning | 【官方描述】官方索引（直连 403） |
| [Gemini API Context caching](https://ai.google.dev/gemini-api/docs/caching) | 隐式/显式缓存、最小 2,048/4,096、前缀匹配、Gemini 4 不支持显式、多轮新增 <2,050 token 重算尾部、价格/TTL | 【官方描述】官方索引（直连超时） |
| [Google Cloud Context caching limits](https://docs.cloud.google.com/gemini/platform/models/capabilities/context-caching) | 显式/隐式限制、最小/最大 TTL、隐式前缀最长 24h | 【官方描述】官方索引（直连超时） |
| [vLLM Automatic Prefix Caching](https://docs.vllm.ai/en/latest/design/prefix_caching/) | 块哈希（父哈希+token+额外值）、只能满块、LRU、GPU KV 池、V1 默认开、cache_salt | 【原文】直接打开官方文档 |
| [SGLang 论文（arXiv:2312.07104v2）](https://arxiv.org/html/2312.07104v2) | RadixAttention 基数树、token-level KV、LRU 逐出叶子、cache-aware 调度、前端 `fork` 原语发前缀提示 | 【原文】（论文）直接打开 arXiv HTML |
| [SGLang HiCache 文档](https://docs.sglang.io/docs/advanced_features/hicache_design) | L1/L2 单实例私有、L3 可选跨实例共享、HiRadixTree 匹配规则 | 【官方描述】直接打开官方文档 |
| [Anthropic Context editing](https://platform.claude.com/docs/en/build-with-claude/context-editing) | 清除 tool result 使前缀缓存失效、`clear_at_least`、thinking 保留/清除对缓存的影响 | 【官方描述】官方索引（直连区域限制），并参照 Console 镜像片段 |
| [Amazon Bedrock: Anthropic Compaction](https://docs.aws.amazon.com/bedrock/latest/userguide/claude-messages-compaction.html) | 两种 compaction beta（`compact_20260112`、`compact-2026-09-04`）、摘要块替换旧历史、原压缩内容忽略、可致 cache miss、`cache_control` 只能缓存新摘要、暂停/自定义指令 | 【官方描述】（含原文引用）直接打开 AWS 官方文档 |
| [Anthropic release notes](https://platform.claude.com/docs/en/release-notes/overview) | 2026-09-14 Messages API 按需 compaction beta 上线 | 【官方描述】官方索引片段（直连区域限制） |
| [Anthropic Memory tool](https://platform.claude.com/docs/en/agents-and-tools/tool-use/memory-tool) | 文件式 memory tool 与 context editing 配合 | 【官方描述】官方索引（直连区域限制） |

### 5.2 运行时、产品与协议

| 来源 | 支持什么结论 | 证据等级/备注 |
| --- | --- | --- |
| [Claude Code: Create custom subagents](https://code.claude.com/docs/en/sub-agents) | fresh subagent vs forked subagent；fork 继承完整对话/系统提示/工具/模型；首请求复用父缓存；只回传 final result；不能二次 fork；fork mode 默认开启；worktree 隔离；子 Agent 独立 transcript/清理 | 【官方描述】（含原文引用）直接打开 |
| [Claude Code: Manage sessions](https://code.claude.com/docs/en/sessions.md) | `/branch`、`--fork-session` 复制历史、原会话不变、权限/后台任务行为、`/compact`/`/clear` | 【官方描述】直接打开 |
| [Claude Code: Checkpointing](https://code.claude.com/docs/en/checkpointing) | `/rewind` 恢复代码/对话、Summarize from/up to here、fork session from here；限制（Bash 改动、子 Agent 改动不恢复等） | 【官方描述】直接打开 |
| [Claude Code: Agent SDK Sessions](https://code.claude.com/docs/en/agent-sdk/sessions) | `resume`、`fork_session` 新 ID、复制历史、原会话不变、文件不分支 | 【官方描述】直接打开 |
| [Claude Code: Worktrees](https://code.claude.com/docs/en/worktrees.md) | worktree 隔离范围、默认 base、gitignored/依赖、子 Agent 规则加载差异、隔离边界、清理行为 | 【官方描述】直接打开 |
| [Claude Code: Agent Teams](https://code.claude.com/docs/en/agent-teams.md) | teammate 不继承 lead 历史、共享任务列表、避免同文件、nest team 限制、token 成本更高 | 【官方描述】直接打开 |
| [Claude Code: Agent view](https://code.claude.com/docs/en/agent-view.md) | `/fork` 复制整个会话到 background session；副本默认建 worktree；限制 | 【官方描述】直接打开 |
| [OpenCode API](https://opencode.ai/docs/build/api) / [OpenAPI](https://opencode.ai/docs/openapi.json) | `POST /api/session/{id}/fork` 语义、`before` 可选、`Session.Info.fork` boundary (`before`/`through`)、compact 接口 | 【官方描述】直接打开 / 官方 OpenAPI JSON |
| [OpenCode Agents](https://opencode.ai/docs/agents/) | subagent 是 fresh context 子会话、后台运行、父收到 report | 【官方描述】直接打开 |
| [OpenCode ACP](https://opencode.ai/docs/acp/) | ACP 支持 session/fork；compaction 更新 | 【官方描述】直接打开 |
| [OpenCode `fork.ts` v2.5.1](https://github.com/anomalyco/opencode/blob/v2.5.1/packages/app/src/session/fork.ts) | UI fork whole/before prompt；把原 prompt 放回 composer；调用 `session.fork` | 【原文】（官方源码）通过 GitHub API 获取 |
| [Codex Developer commands](https://learn.chatgpt.com/docs/developer-commands) / [Subagents docs](https://learn.chatgpt.com/docs/agent-configuration/subagents) | `/fork` 复制对话、`codex fork`、worktree、slash commands；subagent 并行与 context rot 说明 | 【官方描述】官方索引（页面直连失败） |
| [Codex config reference](https://developers.openai.com/codex/config-file/config-reference) | `fork_turns` 等配置、compaction 配置 | 【官方描述】官方索引 |
| [Codex issue #13491](https://github.com/openai/codex/issues/13491) | 用户报告：fork_context 子 Agent 继承父意图、误递归派 Agent、只读角色变实现 | 【原文】（用户 issue 原帖，非官方结论）直接打开，非官方结论 |
| [Codex issue #20077](https://github.com/openai/codex/issues/20077) | 用户报告：V2 默认 full-history fork、role/model override 冲突、fork 导致的失败 | 【原文】（用户 issue 原帖，非官方结论）直接打开 |
| [Codex issue #24704](https://github.com/openai/codex/issues/24704) | 用户报告：fork 子 Agent 新 `prompt_cache_key` 导致缓存血缘丢失；0.145.0 修复；`/side` 在历史前插 developer instruction 破坏前缀；GPT-5.6 cache write 成本 | 【原文】（用户 issue 原帖，非官方结论）直接打开；包含用户测量的缓存命中率，不是官方统计 |
| [Codex issue #34268](https://github.com/openai/codex/issues/34268) | 用户报告：full-history fork 复制 compaction 快照/内联图片导致会话存储放大；后续评论给大型/极端数值 | 【原文】（用户 issue 原帖，非官方结论）直接打开；极端案例，不代表普遍水平 |
| [ACP session-fork RFD](https://agentclientprotocol.com/rfds/session-fork) | `session/fork` 语义、cursor 可选、新 session active、源会话不变、无历史响应、已实现 agent 调查、限制 | 【官方描述】（RFD）直接打开 |
| [ACP session-cursors RFD](https://agentclientprotocol.com/rfds/session-cursors) | 会话 cursor 锚点、fork/rewind、cursor 生命周期、compaction 后失效、adapter 能力差异 | 【官方描述】（RFD）直接打开 |
| [Google Antigravity Fork conversations](https://antigravity.google/docs/fork) | 从 turn/会话分叉复制历史、worktree 选项、不复制子 Agent/后台任务、文件/artifact 行为、本地限制 | 【官方描述】直接打开 |
| [Cursor slash commands](https://cursor.com/docs/cli/reference/slash-commands) / [Cursor agent docs](https://cursor.com/docs/agent/chat/checkpoints) | `/fork`、从早期消息 fork chat、checkpoint 只恢复文件 | 【官方描述】官方索引（直连失败） |
| [Devin CLI commands](https://docs.devin.ai/cli/reference/commands) / [Devin handoff](https://docs.devin.ai/cli/handoff) | `/fork [step]`、`/steps`、`/handoff` 上下文转移 | 【官方描述】前者直接打开；handoff 页面官方索引 |
| [Factory changelog](https://docs.factory.com/changelog/release-notes) | SDK fork 可在选定 message 切分、无效切分拒绝 | 【官方描述】直接打开 |
| [GitHub Copilot v1.110 changelog](https://github.blog/changelog/2026-03-06-github-copilot-in-visual-studio-code-v1-110-february-release/) | VS Code 支持从 checkpoint fork conversation | 【官方描述】直接打开 |
| [GitHub Copilot: Managing context](https://docs.github.com/en/copilot/concepts/prompting-and-context/context-management) | 自动/手动 compact、80% 后台起压/95% 暂停（CLI）、摘要丢细节、不可逆、checkpoint 多重含义 | 【官方描述】直接打开 |
| [VS Code checkpoints](https://code.visualstudio.com/docs/copilot/chat/chat-checkpoints) | 恢复 checkpoint 会恢复受影响文件并移除后续聊天轮次，不撤销外部副作用 | 【官方描述】直接打开 |
| [ChatGPT Projects help](https://help.openai.com/en/articles/10169521-projects-in-chatgpt) | 项目内 Branch a chat；分支保留原对话；共享项目规则 | 【官方描述】直接打开；具体「Branch in new chat」菜单项另见官方支持/社区索引 |
| [Amp Handoff](https://ampcode.com/news/handoff) / [Stick a Fork in It](https://ampcode.com/news/stick-a-fork-in-it) / [Threads](https://ampcode.com/docs/threads) | Amp 移除 compaction 改 Handoff；移除显式 Fork 改 Handoff + thread mentions；thread 作为上下文引用 | 【官方描述】直接打开 |
| [LangGraph Time travel](https://docs.langchain.com/oss/python/langgraph/time-travel) / [Persistence](https://docs.langchain.com/oss/python/langgraph/persistence) | checkpoint replay/fork、`update_state` 新分支、原历史不变、后续节点重跑、子图 checkpointer 限制 | 【官方描述】直接打开 |
| [CrewAI Checkpointing](https://docs.crewai.com/en/concepts/checkpointing) | checkpoint、restore、`fork()` 分支、会话 turn rewind、保存/不保存内容 | 【官方描述】直接打开 |
| [OpenAI Agents SDK Handoffs](https://openai.github.io/openai-agents-python/handoffs/) | handoff 默认完整历史、input_filter、nest_handoff_history 摘要、服务端 conversations 限制 | 【官方描述】直接打开 |
| [OpenAI Agents SDK Sessions](https://openai.github.io/openai-agents-python/sessions/) / [v1 Sessions](https://openai.github.io/openai-agents-python/beta/v1/sessions) | session 持久化、AdvancedSQLiteSession branching、v1 checkpoint state 复制可存新 ID、compaction session | 【官方描述】直接打开 |
| [OpenAI Codex / Responses WebSocket](https://developers.openai.com/api/docs/guides/websocket-mode) | WebSocket 新 stream + previous_response_id 可 fork 对话；原响应可用性限制 | 【官方描述】官方索引（直连 403） |
| [A2A Specification](https://a2a-protocol.org/latest/specification/) | Task/Message/Artifact/contextId、不共享内部状态/记忆/工具、artifact 作为交付物 | 【官方描述】（含原文引用）直接打开 |
| [Google ADK Session](https://google.github.io/adk-docs/sessions/session/) / [ADK InvocationContext](https://google.github.io/adk-docs/api-reference/java/com/google/adk/agents/InvocationContext.html) / [adk-go session.go](https://github.com/google/adk-go/blob/v2.5.0/session/session.go) | session events/state；`branch` 表示会话历史分支，用于隔离同级子 Agent 历史 | 【官方描述】Session 页直接打开；branch API/源码来自官方索引与 GitHub 源码 |
| [Amp Thread Forking](https://ampcode.com/news/thread-forking) | 2025-07 Amp 在 VS Code 增加 Fork，创建含此前消息的新 thread；2026-01 官方更新移除显式 Fork | 【官方描述】直接打开 |

### 5.3 论文与研究报告

| 来源 | 支持什么结论 | 证据等级/备注 |
| --- | --- | --- |
| [Lost in the Middle（arXiv:2307.03172）](https://arxiv.org/abs/2307.03172) | 长上下文位置效应、中间信息效果下降 | 【原文】（论文）TACL 2024 |
| [Why Do Multi-Agent LLM Systems Fail?（arXiv:2503.13657）](https://arxiv.org/abs/2503.13657) | MAST：1600+ traces、7 MAS、14 失败模式、3 类、κ=0.88 | 【原文】（论文摘要）直接打开 |
| [Chroma Context Rot](https://www.trychroma.com/research/context-rot) | 18 个模型、输入增长性能更不可靠、NIAH/LongMemEval/Repeated Words | 【原文】（技术报告）官网页面（直连超时，用 curl 获取正文） |
| [Cognition: Don't Build Multi-Agents](https://www.cognition.ai/blog/dont-build-multi-agents) | 共享完整上下文/trace、actions carry implicit decisions、单线程默认、压缩模型 | 【原文】（官方博客）直接打开 |
| [Anthropic: Effective context engineering](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents) | context rot、compaction、structured notes、subagents 返回 1–2k、just-in-time retrieval | 【官方描述】（含原文引用）直接打开 |
| [Anthropic: Multi-agent research system](https://www.anthropic.com/engineering/built-multi-agent-research-system) | 90.2% 提升、4×/15× token、编码并行性差、子 Agent 写文件系统只回传轻量引用 | 【官方描述】（含原文引用）直接打开 |
| [Recursive Language Models（arXiv:2512.24601）](https://arxiv.org/abs/2512.24601) | 外部化 prompt + 递归子调用、相对 compaction/Claude Code 效果、成本与子调用爆炸限制 | 【原文】（论文摘要/正文）直接打开 |
| [Chain of Agents（arXiv:2406.02818）](https://arxiv.org/abs/2406.02818) | worker 顺序处理分段并自然语言交接、manager 汇总 | 【原文】（论文摘要）直接打开 |
| [Agentic Context Engineering（arXiv:2510.04618）](https://arxiv.org/abs/2510.04618) | brevity bias / context collapse、增量结构化更新、+10.6%/+8.6% | 【原文】（论文摘要）直接打开 |
| [CliffCompaction（arXiv:2609.26779）](https://arxiv.org/abs/2609.26779) | 只截断/丢弃原文、不重写、不压缩压缩结果，防 context drift | 【原文】（论文摘要）直接打开 |
| [You Don't Need Long Context, You Need the Record（arXiv:2611.39334）](https://arxiv.org/abs/2611.39334) | 真实压缩点精确回忆 6%/大意 40%、摘要上下文 22–35%、完整搜索记录 81–94% | 【原文】（技术报告摘要）直接打开（预印本/技术报告） |
| [Lost in Context Compaction（arXiv:2608.11242）](https://arxiv.org/abs/2608.11242) | 侧约束保留率 17%、30/100 会话压缩后未批准删邮件、SC extractor >90% | 【原文】（论文摘要）直接打开 |
| [Governance Decay（arXiv:2606.22528）](https://arxiv.org/abs/2606.22528) | 压缩后安全违规 0→30%（部分模型 59%）、策略存活则 0%、pin 可恢复 0% | 【原文】（论文摘要）直接打开 |
| [When Can Agents Forget Their Reasoning?（arXiv:2609.29875）](https://arxiv.org/abs/2609.29875) | 外部化状态后历史推理更可替换；减少 input/output/cache read token | 【原文】（论文摘要）直接打开 |
| [Portal（arXiv:2612.19499）](https://arxiv.org/abs/2612.19499) | visibility mask 保持原 prompt 与前缀复用、~98% 命中率、需要 SGLang 改造 | 【原文】（论文摘要）直接打开；新预印本，非主流 API |
| [CARTA（arXiv:2612.14381）](https://arxiv.org/abs/2612.14381) | 只在保留全部可复用缓存 token 时应用压缩计划；在 vLLM 上节省/吞吐 | 【原文】（论文摘要）直接打开；新预印本 |
| [TokenPilot（arXiv:2606.17016）](https://arxiv.org/abs/2606.17016) | 前缀稳定 + 生命周期驱逐，减少 cache invalidation 与成本 | 【原文】（论文摘要）直接打开 |
| [Residency Is Not Enough（arXiv:2612.11419）](https://arxiv.org/abs/2612.11419) | 19 个 harness 源码调查；rewrite 与 eviction 两类缓存损失；history stabilizer/调度器 | 【原文】（论文摘要）直接打开；新预印本 |
| [Cache-Aware Prompt Compression（arXiv:2607.15516）](https://arxiv.org/abs/2607.15516) | 查询相关压缩破坏前缀缓存；query-agnostic + cache_control 的 CAPC 成本模型 | 【原文】（论文摘要）直接打开 |
| [LLMLingua（arXiv:2310.05736）](https://arxiv.org/abs/2310.05736) | token 级 prompt 压缩（最多 20×），改变 prompt 内容 | 【原文】（论文摘要）直接打开 |
| [Gist tokens（arXiv:2304.08467）](https://arxiv.org/abs/2304.08467) | 微调模型生成可缓存 gist tokens（最多 26×），需训练/改 attention mask | 【原文】（论文摘要）直接打开 |
| [H2O（arXiv:2306.14048）](https://arxiv.org/abs/2306.14048) | KV cache eviction（heavy hitters + recent），改引擎 KV 状态 | 【原文】（论文摘要）直接打开 |
| [SnapKV（arXiv:2404.14469）](https://arxiv.org/abs/2404.14469) | 基于 observation window 的 KV cache 压缩/驱逐 | 【原文】（论文摘要）直接打开 |
| [StreamingLLM（arXiv:2309.17453）](https://arxiv.org/abs/2309.17453) | attention sink + 滑窗 KV，丢弃中间历史 | 【原文】（论文摘要）直接打开 |
| [Hidden in Memory（arXiv:2605.15338）](https://arxiv.org/abs/2605.15338) | sleeper memory poisoning：外部内容写入持久记忆，后续会话被利用 | 【原文】（论文摘要）直接打开 |
| [OWASP ASI06: Memory & Context Poisoning](https://genai.owasp.org/agentic-applications-2026/asi06-memory-context-poisoning) | 将 memory/context poisoning 列为 2026 Agentic Top 10 风险 | 【官方描述】官方页面索引 |

---

## 6. 最后的判断：哪些想法有现成支持，哪些必须自研

**有现成支持的部分：**
- 从当前会话分叉完整上下文并保留前缀缓存：Claude Code forked subagent 已产品化，且明确「same system prompt/tools/model + first request reuses parent cache」；Codex、OpenCode、Antigravity、ACP 都提供复制历史的分叉原语。
- 分支独立执行、脏活不进主干、只回传最终结果：Claude Code forked subagent 已做；Anthropic 多 Agent 与上下文工程推荐子 Agent 输出隔离 + 轻量摘要/文件引用。
- fresh subagent 独立审查与并行 worktree 隔离：Claude Code/Codex/Antigravity 都有成熟入口，但 worktree 环境、规则加载和合并仍需工程约束。
- 压缩破坏缓存、压缩损失证据链：Anthropic/OpenAI 官方文档 + 2026 论文（侧约束、治理约束、摘要漂移）都已充分。

**需要自研的部分：**
- 事实与决策日志的数据模型、合并/撤销/来源追踪/冲突解决；目前没有产品/协议现成实现。
- 交接信封 + 证据核验协议 + 归档检索协议（不是单纯 summary prompt）。
- 缓存血缘保持与跨 provider 的 cache policy 适配（尤其 OpenAI `prompt_cache_key`、Anthropic 断点、Gemini 尾部 2,050 token、本地引擎路由）。
- 深度/预算/权限/并发/递归治理，以及分支存储去重（共享不可变前缀 + delta）。
- 对「规划质量是否提升」「总成本/总 token 是否更低」的自有评测。

**需要从原断言中修正的部分：**
- 「主流运行时/API 没有通用保留性原地压缩」→ 正确但要限定为「主流商用 API/通用 runtime 无开箱即用原语；推理引擎层已有 2026 研究原型」。不能说「业界完全没人做到」。
- 「总 token 通常不会更少，多 Agent 往往更多；缓存降单价不降调用量」→ 基本成立，但要改为「相对单线程基线，多分支/多 Agent 通常增加总 token 与调用量；缓存只改变 cached token 单价与重复 prefill 计算，不减少生成 token/调用次数；总 token 是否更少取决于基线、压缩替代程度与缓存命中，需实测」。
- 还需新增一条重要修正：**「完整继承上下文」不是无代价的正确性保证**。它会带来角色/意图串扰（Codex #13491）、并行隐式决策冲突（Cognition）、缓存血缘丢失（Codex #24704）和存储放大（Codex #34268）；设计里必须把「任务边界、角色边界、缓存血缘、共享不可变存储」当成一等约束，而不能只写「从当前节点 fork」。
