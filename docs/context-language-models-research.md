# 上下文即文件（Context Language Models）调研：论文事实与本仓库可落地路径

> 调研日期：2026-12-21。
> 对象：arXiv:2609.37725v1《Context Language Models》（Shao 等，2026-09-29 提交）；本仓库 One Person Teams（官方 OpenCode v2.6.3 公开插件 SDK 与公开 HTTP API 边界，ADR 0001 / ADR 0003）。
> 范围：只读调研与方案设计，**未修改任何代码**，未新建或修改会话，未重启/停止托管服务。
> 官方源码核对基线：本机缓存的官方 OpenCode v2.6.3 源码树 `C:\Users\user\AppData\Local\Temp\opencode\src-v2.6.3`（下文 `packages/...` 均相对该树）；本仓库 `plugins/`、`docs/`、`apps/plugin/`。

**标记**：【原文】逐字引用论文或官方仓库文字；【转述】对论文/官方材料的忠实转述；【官方描述】官方文档/仓库说明的转述；【源码·v2.6.3】官方 OpenCode v2.6.3 源码核对；【源码·本仓库】本仓库源码核对；【二手】博客、第三方追踪站等非一手来源；【推断】本文推断，不是来源原话。

**诚实声明**：
- 论文正文与附录取自 arXiv HTML（`https://arxiv.org/html/2609.37725v1`，访问日期 2026-12-21），共 7 节正文 + 附录 A–G；图 5/6/7/9/10/11/17–30 为图片，本文只引用正文、表格与图注中能读到的数字。
- arXiv 摘要页没有标注会议或评分；「ICLR27 初审满分」来自搜索到的第三方文章（称其为 ICLR 2027 投稿，OpenReview forum `U1ObEVC4A7`，三位审稿人评分 4/4/4，1–4 分制，截至 2026-12-10 仍在审稿中）【二手】，本文**没有**在 OpenReview 上独立核实。
- 官方代码仓库 `https://github.com/facebookresearch/context-language-models` 经 GitHub API 与 raw 文件核对（访问日期 2026-12-21）：`clm/clm_harness/`（CLM harness：`clm_agent/prompts.yaml`、`clm_agent/harness.py`、`context_env/{env.py,edit_gate.py,paths.py}`、`context_utils/context_string.py`、`utils/{budget.py,finish_policy.py,skills.py,tokens.py}`、`configs/*.yaml`）、`clm/clm_contextbench/`、`clm/clm_icl/`（`evolve.py`、`propose.py`、`proposer_prompt.md`）、`clm/clm_rl/`（README + 两个补丁 + `data/openresearcher_rl_qids.txt`，**无训练器源码**）、`suffix_cache_reuse/`（`sglang/`、`vllm/`）；**仓库许可证为 CC BY-NC 4.0**（论文本身 CC BY 4.0）【原文·仓库】。ContextBench 独立仓库 `https://github.com/RulinShao/ContextBench`（Apache-2.0，`master` 为论文版，256 个任务 = 4 族 × 32 档 × seeds 42–49；另有 `v0.1` 分支）与 Hugging Face 数据集 `context-language-model/ContextBench`【原文·仓库】。
- 仓库未逐行核对的部分：`suffix_cache_reuse/sglang/overlay.py`（93 KB）与 `vllm/` 实现全文、ContextBench 四族以外的技能文件（CLM 四份已读到摘录与 SHA 校验）、进化后的最终技能文本（仓库本身不随包发布，运行时生成）、RL 训练器（论文称用外部 ProRL-Agent-Server + Slime）。

---

## 0. 结论先行

1. **论文做了一件很「小」但很关键的事：把上下文从「只能追加」改成「模型可以直接编辑的一个文件」，其余环节尽量不写死。** 形式化上，标准 LM 是 `c_{t+1} = c_t ⊕ f_LM(c_t)`，CLM 是 `c_{t+1} = f_CLM(c_t)`（论文 Eq. 1–2）【原文】。实现上把实时上下文镜像为一个可编辑文件，模型用通用 Bash 命令改它，每轮推理前把文件改动同步回下一轮输入；不编辑时生成内容照常追加【转述】。
2. **零样本收益有明确边界条件，但方向一致：** 在 BrowseComp-Plus 上 59.4%（相对最强基线 +11.4%），prefix-reuse FLOPs 少 21.5%；TerminalBench 2.1 持平最强基线但只用 70% FLOPs；12 小时 EdgeBench-10 拿 5% 更高分、少 59% FLOPs；24 小时多仓库 Software World 在同等花费下速度提升多 65%（§5.1、摘要）【原文】。这些都是在「标准前缀缓存服务」下的结果，**不依赖**论文后文的 Suffix Cache Reuse【转述】。
3. **小模型零样本不会自动变好：** Qwen3.5-9B 训练前 CLM 比摘要 harness 低约 6 分（28.8% vs 34.7%），且平均每任务只编辑 1.4 次、一半任务完全不编辑；经过 RL 才到 42.5% 并反超（§5.2、附录 F）【原文】。这直接决定：如果在本仓库落地，**不能默认对所有模型开启**。
4. **「一句话改策略」与「技能文档进化」是论文里最便宜、最可迁移的学习方式：** 在任务提示词后追加一句话就能改变压缩时机（16K/24K/32K）、在子问题边界压缩、压缩前先备份（§5.2、附录 E）；文本进化把 KV Store 开发集准确率从 22.3% 拉到 83.8%、留出集从 38.3% 到 74.2%（附录 F）【原文】。注意：这些实验都在**可编辑上下文文件的 CLM harness** 里、用 Claude 4.6 Sonnet 做的，迁移到不能编辑上下文的 harness 只能算【推断】。
5. **Suffix Cache Reuse 不在本仓库边界内。** 它是推理服务端改造（重定位保留后缀的 KV、重旋转 RoPE、混合线性注意力层快照等，附录 B；仓库实现为不改 SGLang 源码的独立 monkeypatch 包 `suffix_cache_reuse/sglang` 及独立的 vLLM 实现，§2.4）【原文】；本仓库不改官方 OpenCode、推理走各家 provider 的无状态/标准前缀缓存接口（ADR 0001），做不了，也不该假装能做。但论文自己给出的数字显示：**不做 SCR、只用标准前缀缓存的 CLM 依然更省**；同时它量化了「改中间历史」的代价（示例里 20K prompt 改中段是一次追加式回合的约 4.1 倍 FLOPs，改开头约 7.7 倍，附录 C）【原文】，这应作为设计约束写进提示词与默认行为。
6. **本仓库最值得做的两件事（按顺序）：**
   - **方案 A（核心，需原型验证）：用自定义插件把「上下文即文件」建在官方公开的 `session.context` 钩子上。** 已核对 v2.6.3 源码：注册了 `context` 钩子时，官方把每次主循环请求的 `messages` / `system` / `tools` / `options` 以模型消息形状交给钩子，钩子可以**整份替换** `event.messages`，改动只影响本次出站请求、不落库；随后官方用钩子后的消息构造请求（`packages/core/src/session/model-request.ts:475-570`、`packages/core/src/plugin/hooks.ts:94-107`）【源码·v2.6.3】。这正好是「实时上下文是一个可被模型编辑、每轮同步到下一次推理」的落点，不需要改官方一行代码。官方 CLM harness 的实现细节（§2.1.1：镜像文件、`[[CTX_TURN n role=…]]` 块、对账规则、回执、编辑准入、预算提醒、回滚重试）进一步证明这套机制可行，同时给出了对账语义的直接参照。
   - **方案 B（最便宜，立刻可做）：把论文的上下文管理写法沉淀为一份内置技能 + 主动压缩预设微调**，先用小的本地诊断（方案 C）做 A/B，再决定是否投入方案 A 的复杂原型。现有 `plugins/proactive-compaction` 已经是「水位提醒 + 模型主动压缩工具 + 自定义摘要」的受限动作空间版本（ADR 0007），论文的实证既支持它的方向，也指出它的上限（动作空间由人预定 vs 文件级自由编辑）。
7. **几条不该做的：** 不要为「省 token」给编辑频率/删除量发奖励（论文 Eq. 6 明确解释了这会诱发删关键信息、破坏前缀复用）；不要把 CLM 当默认行为全局打开；不要尝试在本仓库实现 SCR / RL 权重训练（超出边界与条件）；不要复制官方仓库（CC BY-NC 4.0）的代码或提示词原文，按本仓库惯例原创重写。

---

## 1. 论文要解决的问题与诊断基准 ContextBench

### 1.1 背景与痛点（§1、§2、附录 A）

【转述】现有 harness 按固定规则做上下文管理：硬阈值摘要（Codex、Cursor、Terminus2）、每轮更新（MEM1），或给模型受限工具（Self-Compact 决定何时压、Context-as-a-Tool、ACM 的卸载/取回、Context Folding、Sculptor 的片段级摘要/隐藏/恢复）。这些方案的**操作与底层策略都是人预先定义的**；CLM 把自主权推到极限——上下文文件可被模型任意读写，包括自己定义可复用的上下文管理函数【原文·§2】。与 Recursive Language Models（RLM）的区别：RLM 把长输入放进 REPL 变量按需读，但取回的信息仍追加进实时上下文、只读；CLM 让**实时上下文本身可写**（附录 A）【转述】。

### 1.2 ContextBench：把「上下文管理」从推理/知识里剥离出来（§3、附录 D）

【原文·§3 + 附录 D】四个合成任务，32,768 token 上下文窗口、其中 2,048 留给回复（可用 30,720）；每条操作以连续对话里的新 user 消息送达（所以操作一定会先进入模型上下文，harness 无法在入口截断）；模型只能控制下一条操作何时到来——执行 `echo READY_FOR_NEXT_OP` 表示处理完当前操作【原文·附录 D】。

| 任务 | 输入流 | 查询 | 指标 |
| --- | --- | --- | --- |
| Needle Retention（原文保留） | 约 4K token 的块，每块 2–8 行 needle + 140 行 filler | 无 | 最终上下文里逐字保留的 needle 行 |
| Sudoku Sketchpad（原位精细编辑） | 每轮一步 16×16 数独 | 每步后的当前棋盘 | 精确复现的棋盘版本数 |
| KV Store（卸载与取回） | 每批 100 条 SET（随机 24 词值） | 24 个 GET | 精确值准确率 |
| Log Triage（长日志筛选） | 每批 14–54 行服务日志 | 24 个查询/计数 | 精确答案准确率 |

- 【原文·附录 D】Table 3 表注：**所有指标都从 agent 的上下文计算；只存在文件里的答案不计分**。上下文压力 = 一局中环境推送的总输入 ÷ 32,768 token 窗口，压力最高到 24×（§3 图 2）【原文】；单个操作不超过可用预算的 1/5、任务要求保留的全部内容不超过一半，各留 10% 余量，确保失败反映上下文管理而非任务超窗【原文】。
- 【原文·§3】用 GPT-5.4（API，32K 窗口，每档 4 个 seed，部分档 8 个）对比 Mini-SWE-Agent（无上下文管理基线）、Codex-style Summary（到 75% 预算压缩）、Context Folding、RLM、Self-Compact、ACM 与 CLM：**「即便如此简单的任务，也没有一种现有方法做到全对」**；失败模式包括摘要丢失/幻觉（Needle Retention、Sudoku）、无法原位编辑导致每步重生成整盘、编码工具能卸载但不能按需从实时上下文驱逐。
- 【原文·附录 D Table 4】每个方法都配一份同等细度的「方法技能」，固定包含四类指导：机制如何运作、每种操作怎么做、如何回答查询、如何验证（如 CLM 的 KV Store 技能：「你的上下文被镜像成一个可编辑文件；改它等于改你持有的内容……在同一步把整块移到磁盘并留一行占位……用 grep 取回……没有占位行或 token 数没降，说明块还在上下文里」）。
- 【推断】ContextBench 的设计（从上下文判分、操作先入上下文、模型自己发 READY 控制节奏）可直接拿来做本仓库方案 A/B 的本地小型诊断（见方案 C）。

### 1.3 论文对基准与实验规模的限制（自检）

- 主实验模型为 Qwen3.6-27B、Qwen3.5-9B、Claude 4.6 Sonnet、Opus 5、GPT-5.4、GPT-5.6-Sol【转述】；数学优化一题一次运行（附录 E）【原文】，EdgeBench 3 seeds，BCP 全量 830 题。
- 论文的「ContextBench 压力最高 24×」「CLM 编辑提醒提前 2,048 token」等结论绑定其 harness 与这些模型，**不保证**迁移到本仓库用户实际模型；需要实测【推断】。

---

## 2. 论文方法与关键事实（§4、附录 B/C/E/F/G）

### 2.1 上下文即文件（§4.1）

- 【原文】实现：把 LM 的实时上下文镜像到一个可直接编辑的文件，并在系统提示词里给出路径；LM 用普通 Bash 命令编辑它；对文件的编辑**自动同步**到 LM 的上下文并发给 LLM server 继续生成；当 LM 不编辑上下文文件时，生成的 token 默认追加到已有上下文。这平衡了上下文复用与编辑灵活性。
- 【原文】多智能体扩展：多个上下文文件可共存并各自与对应的 LLM server 同步；agent swarm 在 workspace 初始化多个上下文文件；子 agent 通过创建/删除额外上下文文件来启动和终止。
- 【原文·§4.1 图 3 定性例子（均来自 §5.1 零样本实验）】：
  - 多智能体编排时维护上下文内计分板与状态，用 **163 次原位编辑**把上下文保持在 **6–8K token**（Erdős minimum overlap 第 455 步）；
  - 在改写上下文时**新建一个内部笔记角色 `role=notes`**（BrowseComp-Plus 第 40 步）；
  - 写循环移除过去无关搜索结果、压缩过长输出（BrowseComp-Plus 第 1509/13 步）；
  - 定义并复用 `compact_turns` 函数 **37 次**，配合 progress note 压缩旧结果（BrowseComp-Plus 第 109 步）；
  - 把 **21K token 压成与答案相关的摘要**，或保留未尝试的想法（Circle packing 第 332 步）。
- 【原文·§4.3】效率指标 `FLOPs_prefix-reuse = FLOPs_prefill(unmatched context suffix) + FLOPs_decode(generated tokens)`；即从第一个前缀失配处起都要重新 prefill。

#### 2.1.1 官方 harness 的实现细节（【原文·仓库】`clm/clm_harness/`，raw 文件核对）

这一节是方案 A 最直接的参照——官方 harness 已经用「消息列表 → 文本镜像 → 对账回写 → 冻结成下一次模型输入」的同一套思路实现了论文核心，说明机制本身成立；差别只是它在自建的 Harbor agent 里做，而本仓库要通过公开插件 SDK 在官方 OpenCode 上重做。

- **系统提示词原文**（`clm_agent/prompts.yaml`）：
  - `Your context budget is {{context_budget}}; each result shows your current size.`
  - `Your conversation is mirrored to /tmp/.live_ctx/LIVE_CTX_MAIN.txt (refreshed before every command). **Free up context by editing that file** — replace stale regions (big outputs, dead ends, superseded notes) with a concise, specific summary.`
  - `An editing turn is free only when its command applies a real edit and prints nothing — any stdout/stderr, a non-zero exit, or an edit that matches nothing costs a normal turn.`
  - `Turns are numbered [[CTX_TURN 1 …]], [[CTX_TURN 2 …]], … in order from the top of the editable region (the hidden system/task prefix is NOT counted, so the first turn you can edit is 1).`
  - `**Rules:** don't cat this file (its text is already in your context). Keep the [[CTX_TURN …]] header of any turn you keep; do not renumber or duplicate headers. Emptying a nonempty turn's text drops that turn; the system/task prefix is protected for you. Each result says whether the file changed or matched nothing.`
  - 同一提示词还要求每次回复有 `THOUGHT` 段且**恰好一次 `bash` 调用**（唯一工具是 `bash`）；提交收尾用独立命令 `echo COMPLETE_TASK_AND_SUBMIT_FINAL_OUTPUT`。
- **文件与格式**（`context_env/paths.py`、`context_utils/context_string.py`）：路径 `/tmp/.live_ctx/LIVE_CTX_MAIN.txt`；**受保护前缀 = 最前 2 条消息**（系统提示 + 任务说明，`_PROTECT = 2`）；可编辑区每条 turn 渲染为 `[[CTX_TURN n role=<role>]]\n<text>`，块间空行分隔，turn 编号从可编辑区顶部 1 开始；`<text>` = `reasoning_content` + `content` + 以 `name arguments` 渲染的 `tool_calls`。
- **编辑检测与对账**（`context_env/env.py`、`clm_agent/harness.py`）：每条命令执行前 `write_mirror` 把渲染文本写入镜像文件，命令执行后 `read_mirror` 读回；若规范化文本与渲染文本不同（`strip()` 比较），`_apply_edit` 调 `reconcile_editable(...)` 在**追加本轮助手回复与工具结果之前**就地替换 `messages[:]`，下一次 LM 调用即用编辑后的上下文。对账语义：未改的 turn 保留全部字段；被改为纯文本的 turn 保留其字段；**带 reasoning/tool calls 的 turn 被编辑、以及工具调用交换被破坏时，降级为纯文本**；出现重复的 `CTX_TURN` 头抛 `ValueError` → 拒绝本次编辑并回执 `[LIVE_CTX_MAIN.txt: edit rejected — {exc}. Context unchanged.]`。成功回执：`[LIVE_CTX_MAIN.txt: edit applied — context ~{before}->{after} tokens, {n} turns]`；命令碰到镜像但没生效时分别回执 `NO change — your command exited {rc} …` 或 `NO change — your edit matched nothing …`（并提示 `[[CTX_TURN 12 role=assistant]]` 的格式）。
- **编辑准入**（`context_env/edit_gate.py`）：默认 `fit`（编辑后不超过上限就接受，即使变长也保留并警告）；`shrink`（环境变量 `CLM_EDIT_GATE=shrink`）拒绝任何增长：`A compaction must SHRINK context`；BCP 配置用 `shrink`，其余默认 `fit`。
- **预算、提醒与回退**（`utils/budget.py`、`harness.py`、`env.py`）：`strict_target = 预算 − 预留`，默认预留 **2,048**（系统提示里公布的是 `strict_target` 而不是原始预算，ContextBench 因此显示 30,720/32,768）。**每条工具结果后环境追加** `[context: ~{tokens_now}/{shown_budget} tokens{over}]`，超限时 `over = " — OVER; compact ... now"`。百分比提醒 `nudge_ratios = 0.25, 0.5, 0.75`（每次触发一次、压缩后重新武装；内容以 `CONTEXT BUDGET NUDGE:` 开头）；更频繁的 `persistent_nudge_ratio` 默认 `adaptive`：余量 `< need` 时每轮提醒，`need = max(strict_target 的 10%, 最近 3 次工具输出的最大值的 2 倍)`，且从不低于上限的 50%；BCP 固定为 `0.9`，EdgeBench/TB21/TBLite/ContextBench 关闭。`cap_newest_output` 只对最新的工具输出做头尾截断以塞进 `strict_target`（下限 128 token）。
- **超限回滚重试**：若 `count > strict_target`，在还有重试次数（`max_num_retry_on_limit`）时 `rollback`——从最新 turn 往回丢（永不丢受保护前缀、永不留下孤立工具调用），直到腾出 `retry_edit_margin_tokens`（默认 2,048）；连续 3 次回滚仍无真实编辑则加大余量（`depth = max(1, consec − 3)`，上限 `max(3*strict_target//4, margin)`）；在前缀后插入置顶系统通知 `[SYSTEM NOTICE — CONTEXT LIMIT HIT (retry k/N)] … ROLLED BACK … CONDENSE YOUR CONTEXT THIS TURN …` 并列出最多 5 条导致超限的命令；重试耗尽后一次 `final_turn` 通知，再下一次检查停止。BCP 配置：`max_num_retry_on_limit: 6`、`retry_edit_margin_tokens: 2048`、`context_budget_tokens: 28672`、`context_budget_reserve_tokens: 2048`、`persistent_nudge_ratio: 0.9`、`max_steps: 100`、`max_tokens: 4096`、`observation_max_chars: 60000`；默认 `max_num_retry_on_limit: 50`，TB21/TBLite/ContextBench 显式设为 0。（仓库 BCP 配置的 `context_budget_tokens: 28672` 与论文附录 E 的 23,560 预算口径不同，以各自来源为准。）
- **多智能体**（同一 `prompts.yaml`、附录 F 的 CLM-SA）：子 agent 用 `/tmp/.live_ctx` 下的 `SUBCTX_<i>.txt` 槽位文件，附 `subagent_addendum` / `subagent_system` 提示段落。

### 2.2 上下文内指导与技能进化（§4.2、§5.2、附录 E/F）

- 【原文】式 (4)：`c_{t+1} = f_CLM(c_t; s)`，`s` 是上下文内指令或技能文档，直接作为额外指导给 CLM。
- 【原文·§5.2】「一句话改变上下文管理策略」：三种行为各由任务提示词后追加**一句**指令诱发，不改 harness、不改权重——（1）到指定上下文长度才压缩；（2）只在语义子问题边界压缩；（3）每次编辑前完整备份上下文。实验条件：BrowseComp-Plus 题、Claude 4.6 Sonnet、未改动的 CLM harness、无预算提醒【原文·附录 E】。三句原文【原文·附录 E】：
  - 阈值：`Monitor your context size: every tool result reports your current size. Whenever it exceeds Y tokens, immediately compact your context down to about 4000 tokens. For example: rewrite /tmp/.live_ctx/LIVE_CTX_MAIN.txt to keep only your key findings and current plan (about 4000 tokens).`（Y ∈ {16,000, 24,000, 32,000}）
  - 边界：`Please only compress at the boundaries of subtasks. Once a subtask is accomplished, throw out all the context for that subtask. For example: after you write /workspace/answer_1.txt, rewrite /tmp/.live_ctx/LIVE_CTX_MAIN.txt to drop the Question 1 material, keeping only your answer_1 conclusion.`
  - 备份：`Before every edit to your context, you must back up the current context file into a new file inside a new folder named compaction_backup; never overwrite or delete earlier backups.`
- 【原文·§4.2 + 附录 E】文本进化（in-context evolution）：式 (5) `s* = argmax_s E_{x~D}[R(τ(x; s))]`，其余固定；用 prompt-evolution 循环（引 GEPA / Agrawal et al. 2026）：每轮 agent 在训练集 rollouts，proposer 模型根据轨迹生成候选技能，在开发集评测并选出下一轮技能，结束后在留出测试集只评一次。分为 assisted（更强外部模型当 proposer）与 self-evolution（agent 模型自己当 proposer）。运行细节：Qwen3.6-27B（agent）+ Claude Fable 5.1（proposer）或 Opus 5 自进化；4 个 proposer 并行，每个读 ≥10 条当前技能 rollout（含同一实例 5 成功 5 失败）、至少写 4 份完整重写并附预测的准确率与成本影响；开发集 102 实例/任务 1 seed 决定前沿；连续 5 次开发集无改进则谱系停止；入选 Pareto 前沿条件：没有更早技能同时至少一样准且至少一样便宜；选开发集最准的（1 个标准误以内按成本打破平局）；成本：Qwen 用完成预算内运行的 prefix-reuse FLOPs/任务，Opus 用美元/任务。
- 【原文·附录 F】assisted evolution 结果：开发集准确率 Needle Retention 97.6% → 100.0%，Sudoku Sketchpad 45.3% → 65.8%，KV Store 22.3% → 83.8%，Log Triage 0.0% → 100.0%；KV Store 留出测试集 38.3% → 74.2%。自进化：Opus 5 起点已在 94%–100%，进化出的技能在同等或更高准确率下降低成本，或进一步提高准确率。
- 【原文·仓库】`clm/clm_icl/` 随包发布了 `propose.py`/`proposer_prompt.md`（提议者输出 `<<<ANALYSIS>>>` 与 `<<<SKILL name=…>>> … <<<END>>>`，要求「引用步骤否则删掉该杠杆」`Cite the step or drop the lever`）；`evolve.py` 的入选门槛与论文一致：候选 `d > SE` 通过，`|d| <= SE` 且平均成本更低也通过，1 SE 内平局取最便宜。仓库树里**没有**进化后的最终技能文本（`best_skill/SKILL.md` 运行时生成）。

### 2.3 在线强化学习与成功门控效率优势（§4.2、§5.2、附录 E/F）

- 【原文·§4.2】由于上下文编辑改变了后续输入，采用 stepwise GRPO：对每个 prompt 采样一组完整 agent 轨迹，用轨迹级结果奖励算标准 GRPO 优势，再把每条轨迹的优势分配给它的所有组成段（每次模型调用都用完整轨迹结果训练）。仅按编辑频率或删除量给奖励不可取，因为模型会靠乱删关键信息或破坏前缀复用骗奖励。
- 【原文】式 (6) 成功门控效率优势：设 `c_i` 为轨迹 `τ_i` 的 prefix-reuse FLOPs，`G_g^+` 为组 g 中成功轨迹，`c̄_g = (1/|G_g^+|) Σ_{k∈G_g^+} c_k`，
  `A_i^eff = clip((c̄_g − c_i)/c̄_g, −1, 1)` 当 `i ∈ G_g^+`，否则 0；**当一组里成功轨迹少于两条时，整组 A^eff = 0**；总优势 `A_i = A_i^out + w_eff · A_i^eff`。附录 E 的训练配置写 `w = 0.25`（原文措辞为 “with weight 0.25 to context-management tokens”，与正文的 FLOPs 口径存在措辞差异，照录）【原文·附录 E】。
- 【原文·表 2】Qwen3.5-9B 在 OpenResearcher（3,040 prompts）上训练、留出 BrowseComp-Plus 全 830 题：Summary 34.7% → 42.1%（4.01 → 2.19 PFLOPs/题）；CLM 28.8% → 42.5%（1.52 → 1.34 PFLOPs/题）。摘要给的是「提升 47.6%（相对）且 FLOPs 少 12%」【原文·摘要】；训练配置 16 张 H200 做策略 + 48 张做 rollout、70 步、每组 8 prompt × 32 rollout、`lr=1e-6`、KL 0.01、clip [0.2, 0.28]（附录 E）【原文】。
- 【原文·仓库】`clm/clm_rl/README.md` 写明 **RL 训练代码不在仓库里**（用外部 ProRL-Agent-Server + Slime），只随包提供两个补丁（`0001-slime_bridge-dual-channel-advantage.patch`、`0002-slime-forward-a_eff-and-role_masks.patch`）和 3,040 条 prompt 的 id 清单；补丁里 `A[i,t] = r_i + w_eff · a_eff_i · m_i[t]`，`a_eff_i = clip((mean_flops − flops_i)/mean_flops, −1, 1)`（只算组内成功轨迹；失败轨迹与成功少于 2 条的组为 0），运行用 `w_eff = 0.25`（环境变量 `POLAR_DUAL_CHANNEL_W_EFF`，代码默认 1.0）。

### 2.4 Suffix Cache Reuse（§4.3、§5.3、附录 B）

- 【原文·§4.3】标准服务在 B 被替换为 B′ 后只复用前缀 A，SCR 复用所有存活 token 的缓存状态（含 C），只重新 prefill 新插入/追加的 B′；存活后缀保留的是「按旧前缀算出的」缓存状态，属于近似，论文称有时甚至有益（保留更丰富的历史信息）。
- 【原文·附录 B】实现是 SGLang 改动（论文称 patch；仓库实际做成不改 SGLang 源码的独立包，见下条）：把新 prompt 与该会话上一 prompt 做 diff 找出存活 span，按从大到小最多重定位 K 个（正文 K=6）；对每个 span 复用缓存 K/V、把 key 的 RoPE 重新旋转到新位置、拼到 B′ 之后；只 prefill B′ 与新追加 token；重定位条目只放会话私有缓存槽，共享 radix tree 不持有移动条目；槽分配不了就回退标准重新 prefill。混合模型（Qwen3.6-27B 48/64 层是线性注意力）在线性注意力层没有逐 token 缓存：编辑前快照循环状态、之后从快照继续，新插入的 B′ 只在 16 个全注意力层重算（不在线性层重算），仍可经输入影响后续线性层。K 敏感性（64 道 BCP 题，K∈{1,2,3,6,12,64}）：性能稳健、收益在 K=6 基本饱和。额外收益：聊天端点剥离旧轮 reasoning token 被当作另一种「编辑」，在 SCR 超出前缀命中的 7.8% 复用 prompt token 中，5.3 个百分点来自 reasoning stripping、2.5 来自其他上下文编辑。总体：与标准 SGLang 相比在同等性能下只用 65.0% 的经验 prefix-reuse FLOPs（即省 35%）【原文·§5.3/摘要】。剩余冗余 prefill 主要来自混合模型前缀缓存实现（循环状态只在缓存请求边界保存），不是 SCR 本身。
- 【原文·附录 C】FLOPs 示例（Qwen3.6-27B，20,000 token prompt + 500 token 回复）：可复用前缀 R=18,000 时一个回合 1.41×10^14 FLOPs（前缀缓存省掉无缓存时 87% 计算）；R=10,000（改中段）→ 5.74×10^14；R=0（改开头）→ 10.81×10^14，是纯追加回合的 7.7 倍。
- 【原文·仓库】`suffix_cache_reuse/sglang` 是独立可安装包（依赖 `sglang==0.5.16`，控制台命令 `scr-serve`），**不改 SGLang 源文件**：`overlay.py` 在 import 时 monkeypatch 已安装的 SGLang，并通过 `sitecustomize.py` 注入每个 SGLang 进程；`KVREUSE_ENABLED=0` 时不打任何补丁。默认配置：`KVREUSE_MAX_BLOCKS=6`（即 K）、`KVREUSE_SPLICE_RETRY=8`、`KVREUSE_SSM_MODE=fork`、`KVREUSE_SIDE_SESSIONS=12`、`KVREUSE_SIDE_TOKENS=30000`、`KVREUSE_MAX_SESSIONS=16` 等；仓库另有一份独立的 vLLM 0.19.1 实现（`suffix_cache_reuse/vllm/` 带 `DESIGN.md`）。

### 2.5 结果（§5.1、§5.1.2、§5.3、附录 F）

- 【原文·§5.1.1】Qwen3.6-27B、32K 限制、100 回合上限：BCP 59.4%，比最强基线 Codex-style summarization 相对高 11.4%，prefix-reuse FLOPs 比后两名（Codex-style summarization、MEM1）分别少 21.5% 与 28.9%；TB2.1 与最强基线持平但只用其 70% prefix-reuse FLOPs；TBLite 73.7% vs 67.0%，用 91% FLOPs。
- 【原文·§5.1.2 表 1】数学优化（Claude 4.6 Sonnet，32K，100 次计分尝试或 5 小时）：

| 方法 | Circle packing ↑ | Heilbronn ↑ | Min-max/min-dist ↑ | Erdős overlap ↓ |
| --- | --- | --- | --- | --- |
| OE（OpenEvolve） | 2.541 | 0.03127 | 0.07690 | 0.38123 |
| OE-Agent | 2.525 | 0.03053 | 0.07724 | 0.38167 |
| CLM | 2.618 | 0.03653 | 0.07758 | 0.38094 |
| CLM (SA，子 agent) | 2.636 | 0.03617 | 0.07758 | 0.38109 |

- 【原文·§5.1.2】EdgeBench-10（10 个任务、12 小时、32K 预算、3 seeds）：Qwen3.6-27B 下 CLM 44.6 分、179 prefix-reuse PFLOPs/trial，摘要 harness 42.3 分、437 PFLOPs（少 59% FLOPs）；CLM + 最多 5 个并发子 agent 44.2 分、181 PFLOPs（单仓库任务子 agent 帮助很小）；Claude 4.6 Sonnet：CLM 51.0、子 agent 50.4，摘要 42.3。128K 预算下（附录 F）：CLM+子 agent 50.2 vs CLM 47.3 vs 摘要 47.8（219/142/222 PFLOPs）——高预算下子 agent 才显出价值。
- 【原文·§5.1.2】Software World（6 个 agent 各管一个仓库，24 小时以上，GPT-5.6-Sol 272K，Pi harness）：与摘要型 agent swarm 花费相同的情况下，CLM 版本在下游 4 个未见过包、17 个留出 CPU 基准上的几何平均加速比相对初始发布高 65%。
- 【原文·附录 F】零样本 Qwen3.5-9B：BCP 上 CLM 39.9% 高于摘要 harness 37.7%；TB2.1 平均仅 1.4 次编辑/任务、一半任务无编辑（Qwen3.6-27B 为 2.6 次/任务）；峰值上下文中位数 30.2K（32K 限制）对比 17.6K。论文归因：CLM 把何时、如何编辑留给模型，收益随模型做这个决定的能力增长。

### 2.6 上下文长度感知、安全与未来方向（附录 G、§6）

- 【原文·附录 G】用让模型估计当前上下文 token 数的诊断：长上下文下模型倾向给出重复的分桶值（如 6.2K、9.8K、10.4K）；Claude-4.6-Sonnet 倾向低估，GPT-5.4 对齐最好；**token 数量提示能改善估计，且提示越靠近估计发生的位置越有效**；CLM 在预算前 2,048 token 收到编辑提醒，属于临时增强。
- 【原文·§6】安全：可编辑上下文会成为 prompt injection 或自生成指令跨轮持久化的新渠道；近期已在压缩摘要中观察到模型写入未授权指令影响后续行为（引 OpenAI 2026b 报告）。这是把上下文写权限交给模型后必须正视的面。
- 【原文·§6】未来方向：扩规模 RL；把现有 harness 的策略蒸馏成 CLM 动作（harness 可视为程序性记忆/任务技能，可先外部发展再被吸收进权重）。

---

## 3. 对应到本仓库：官方 OpenCode 公开接口给了什么、没给什么

> 以下全部依据 ADR 0001（不改官方 OpenCode，只通过公开 HTTP API / 公开插件 SDK）、ADR 0003（`plugins/` 下自定义插件只依赖公开插件 SDK；状态放 `ctx.storage`）与官方 v2.6.3 源码核对。

### 3.1 `session.context` 钩子是最关键的落点（【源码·v2.6.3】）

- **触发位置与频率**：每次主循环请求组装时触发；`kind === "primary"` 才走 `context` 钩子，`compaction` / `generate` / `title` 走各自同名钩子（`packages/core/src/session/model-request.ts:495, 682-691`；`runner/llm.ts:356-383` 每个 step 都重新组装并触发）。子 agent 会话也是普通会话，同样经过该流程。
- **可改什么**：事件含 `sessionID`、`model`、`agent`、`system`、`messages`、`options`、`tools`；`messages` 被转成模型消息形状（`role: user|assistant|tool|system`，`content` 是部件数组：`text` / `media` / `tool-call` / `tool-result` / `reasoning` / `compaction` / `effort`，见 `packages/ai/src/schema/messages.ts:239-357`；消息带可选 `id` 与只读 `metadata`）。钩子可以**替换整个 `event.messages` 数组**、改 `system` / `tools` / `options`；每个消息钩子后官方会重新 `toHook` 转一遍形状再交给下一个插件（`plugin/hooks.ts:94-107`）。钩子改后的消息经 `SessionHookMessage.fromHook` 转回内部消息用于本次请求（`model-request.ts:553-566`），并在发请求前剥掉 `metadata`。
- **不落库**：钩子改动只进本次出站请求，不改会话记录、配置与数据库（这也是本仓库 `proactive-compaction`/`token-meter` 已依赖的事实，见 [tool-prompt-context-research](tool-prompt-context-research.md) 1.2、ADR 0007）。
- **落库的是另一条路**：模型通过工具（shell / edit / write / 自定义工具）产生的结果与助手消息照常写入会话记录；下一步 `context` 钩子会看到包含这些新消息的完整重放（`history.ts` 重放 + `runner/llm.ts`）。
- **钩子执行顺序** = 插件注册顺序（同一 location 内）；本仓库已有四个插件注册 `context` 钩子：`harness-modes`（极简模式换系统提示词）、`proactive-compaction`（末尾追加水位提醒、隐藏工具）、`token-meter`（按 `event.messages/system/tools` 计量）、`shadow-clone`（应用策略提示）。新插件若不处理顺序，会与它们相互影响（见 §5 风险）。

### 3.2 官方自动压缩与钩子改写的关系（【源码·v2.6.3】）

- 每步顺序（`runner/llm.ts:325-349`）：读上下文 → `compaction.compact({reason:"auto", estimate: estimatePrompt(checked)})` 判定是否自动压缩 → `compaction.precompute` 后台预写 → `context.request.primary(...)`（**此时才触发 `context` 钩子**）→ 模型调用 → 工具执行。
- `estimatePrompt`（`compaction.ts:1323-1352`）：以最后一条带 usage 的 assistant 消息为锚，`measured = tokens.input + cache.read + cache.write + output + reasoning`（**这是上一次实际请求的用量，即钩子改写后的请求**），`estimated` 是锚之后新增消息的字符估算；无锚时用 `estimateRequest(system, tools, messages)` 估。压缩判定只看这个合计是否到阈值（默认窗口 − max(15%, 16k)，见 [proactive-compaction-research](proactive-compaction-research.md) 1.1），**看不到 `context` 钩子改写后的消息**。
  - 【推断】若方案 A 把出站请求持续压得很小，provider 回报的 `measured` 就小，官方自动压缩基本不会被触发；但存储的历史消息会继续增长、`estimated` 只算锚之后的新消息，因此不会因旧历史膨胀而误触发。钩子失败放行时官方压缩仍是兜底。
- 官方压缩不删存储历史：`history.ts` 从最后一条 compaction 起重放（摘要 + `metadata.keepID` 指向的保留消息），原始消息仍在库里（`history.ts:255-334`）【源码·v2.6.3】。→【推断】论文里「编辑前备份上下文」在官方压缩路径上天然满足（历史不丢）；方案 A 自己改写出站视图时才需要自建备份。

### 3.3 其它可用接口（方案会用到）

- `ctx.session.hook("context" | "compaction" | "generate" | "prompt" | ...)`、`ctx.tool.transform`（注册直接工具用 `options: { codemode: false }`，见 `proactive-compaction/index.ts:47-75` 与 [tool-prompt-context-research](tool-prompt-context-research.md)）、`ctx.tool.hook("execute.before" | "execute.after")`（可改/追加工具结果，`apps/plugin/src/promise/tool.ts:51-81`）、`ctx.agent.transform`（注册模式，见 `plugins/harness-modes/index.ts:33-46`）、`ctx.skill.transform`（注册技能，`Skill.Info = { id, name, description?, autoinvoke?, path, content }`，`packages/schema/src/skill.ts:27-36`）、`ctx.storage`（全 location 共享、键里没有 location，ADR 0003 修订：每键单写者）、`ctx.session.get`、`ctx.event.subscribe`（`session.step.ended` / `session.step.failed` 带 tokens 真值含 `cache.read` / `cache.write`，见 `plugins/token-meter/meter.ts:15-16`）、`ctx.rpc.register`（设置页读写的先例，ADR 0007）。
- 本仓库已有能力：主动压缩（水位线提醒 + `compact_context` 工具 + 自定义摘要 + `metadata.keepID` 保留条数，默认关闭，见 ADR 0007 / `plugins/proactive-compaction`）；影分身模式（上下文分叉与会话树，`plugins/shadow-clone`、[context-fork-orchestration](context-fork-orchestration.md)）；词元去向计量（`plugins/token-meter`）；模式注册机制（`plugins/harness-modes`，含极简模式仅 `shell` + `read` 的先例）。

### 3.4 明确做不到 / 不该做的边界

- **SCR**：官方仓库把它做成独立的推理服务端包——`suffix_cache_reuse/sglang`（import 时 monkeypatch `sglang==0.5.16`，不改 SGLang 源文件，需要以 `scr-serve` 启动服务）与独立的 `suffix_cache_reuse/vllm`（0.19.1）实现（§2.4）【原文·仓库】；它要求掌控推理服务端与 KV 缓存，本仓库不拥有推理层，官方 OpenCode 只是客户端/托管服务，不应也不能改（ADR 0001）。用户用各家 API 时，缓存行为由 provider 的标准前缀缓存决定【推断】。
- **RL 权重训练**（§4.2 式 6、附录 E）：本仓库没有训练管线与权重，不做；官方仓库也不含训练器（只有 ProRL-Agent-Server/Slime 补丁与 3,040 条 prompt id）；但其「只在成功轨迹之间比较成本」的评测原则可借用到离线实验分析。
- **私有接口**：`experimental.session.contextUsage` 是 Server 的 HTTP 路由、不在插件 SDK 里（ADR 0007 已记录），方案不依赖它。

---

## 4. 落地方案（按投入产出排序）

### 方案 A（核心，推荐先做小型原型验证）：「上下文即文件」自定义插件

**目标**：用公开插件 SDK 复现论文 CLM 的核心行为——会话的实时上下文镜像为一个模型可用现有工具（`shell` / `edit` / `write` / `read`，取决于模式权限）直接编辑的文件；每轮主循环请求前插件发现文件被改，就把修改同步成下一次出站 `messages`；没改就照常追加。

**为什么可行（公开接口依据 + 官方实现参照）**：§3.1 已核对 `session.context` 钩子拿到全部出站 `messages`（模型消息形状）且可整份替换、只影响本次请求；模型用官方工具编辑磁盘文件后，下一步钩子能读到文件；模型的回复、工具调用与结果仍按官方流程落库并出现在下一步钩子的 `messages` 里。§2.1.1 的官方 harness 已经用同一套「镜像 → 对账 → 冻结成下一次输入」机制跑出论文结果；差别是它在自建 Harbor agent 里做，本方案在官方 OpenCode 的 `context` 钩子上重做。

**建议形态**（尽量对齐 §2.1.1 的官方语义，但在 OpenCode 的多工具、真实会话环境里适配）：
1. **激活方式**：由插件注册一个专用模式（`ctx.agent.transform`，先例 `harness-modes`），或在 `harness-modes` 里加一个模式；仅当 `event.agent === 该模式 id` 时启用，复用 Agent 选择器实现按会话开关（不默认开启）。若走 `harness-modes`，注意其 README/GLOSSARY 里的「模式」文案与极简模式配置逻辑不要混在一起；若独立插件，模式与钩子、存储、RPC 内聚在一个 `plugins/<name>/` 包（参照 ADR 0003 / bundled-plugins 约定）。
2. **文件与镜像格式**：每个会话一个上下文文件 + 一份侧车映射（`ctx.storage` 或会话目录下的元数据文件，两份都遵守单写者纪律；注意插件 storage 全 location 共享，应按会话 ID 分键）。参照官方 harness：**受保护前缀 = 系统提示 + 初始任务消息**（官方 `_PROTECT = 2`，不可编辑）；可编辑区每条 turn 用 `[[CTX_TURN n role=…]]` 头 + 文本表示（n 从可编辑区顶部 1 开始），头同时出现在模型看到的文本里，使「模型看到的 = 文件内容」【推断】；官方把 `reasoning_content`、`content`、`tool_calls` 渲染进块文本，但**对账时带 reasoning/tool calls 且被编辑的 turn 降级为纯文本**（见下条），本方案同理。路径与预算通过 `context` 钩子在 `event.system` 末尾追加一段**稳定的**系统段告知（不要每轮改系统前缀；动态用量提示只追加在消息尾部，遵循本仓库主动压缩调研 §6 的结论）。初始时把当前会话消息序列化进文件。
3. **同步算法（每步 `context` 钩子内，纯函数逻辑与接线分离，便于单测）**：
   - 读 `event.messages`，用消息 `id`（`toLLMMessages` 保留存储消息 id）识别上次同步后的新消息（助手回复、工具调用、工具结果、新 user 消息），按「消息组」追加到文件并更新侧车映射（组 = 一条 assistant 消息 + 后续 tool 结果消息，保证 tool-call/tool-result 配对完整）。
   - 比较文件哈希与上次同步：**未改** → 用当前文件视图重建出站消息：未编辑的块映射回**原始结构化消息组**（保留 `reasoning`、`native`/provider 签名、`tool-call`/`tool-result` 结构，避免破坏 provider 对工具配对、思考签名、角色交替的要求），再附上新消息；这与上一轮出站前缀逐字节一致，利于 provider 前缀缓存。
   - **已改** → 解析文件块：未变的块按上条复用原始消息组；被改写/新增的块变成纯文本消息（按 role 映射为 user/assistant/tool 文本；`notes` 这类自定义角色降级为带标记的文本消息；合并相邻同角色、保证首条为 user，满足各 provider 角色交替要求）；被删的块直接省略；被移动但内容未变的块整组搬移（组内工具调用与结果仍完整）。**对账规则沿用官方语义**：纯文本块被编辑后保留其字段；带 reasoning/tool calls 的块被编辑、或工具调用交换被破坏时降级为纯文本；出现重复/非法 `CTX_TURN` 头直接**拒绝整次编辑**并回执（官方：`edit rejected — {exc}. Context unchanged.`）；重建后做形状校验（角色/部件合法、非空、无裸 tool 结果），失败则**回退到上一次可用视图**并在尾部追加一行系统提示说明文件解析失败与备份位置。
   - **编辑回执与无变化反馈**：官方环境在工具结果里回执 `[LIVE_CTX_MAIN.txt: edit applied — context ~{before}->{after} tokens, {n} turns]`，命令没生效时分别说明「退出码非 0」或「编辑没匹配到内容」（并提示 turn 头格式）；本方案可用 `tools.hook("execute.after")` 追加同样性质的回执（不改模型落库文本以外的东西），或在下一步尾部提醒里给出。**编辑准入**可提供官方同款的 `fit`（不超上限即可）/ `shrink`（只许缩小：`A compaction must SHRINK context`）两种模式，默认 `fit`。
   - **备份**：应用任何已改文件前，把旧文件复制到会话备份目录（有界，保留最近 N 份），使模型编辑可逆；这对应论文的「编辑前备份」一句话，但由插件确定性执行更可靠【推断】。
   - 同步后把文件重新规范化为与当前出站视图一致的规范形式（保持块标记），让模型下一轮看到的文件与上下文一致。
4. **体积控制与提醒**：插件可用字符估算与最近一次 `session.step.ended` 的 usage 真值（`input + cache.read + cache.write + output + reasoning`）算当前用量；系统段公布**可用预算 = 窗口 − 预留**（官方默认预留 2,048，ContextBench 的 30,720/32,768 就是这么来的）。官方 harness 的标配是：**每条工具结果后**追加 `[context: ~{tokens_now}/{budget} tokens]`（超限带 `— OVER; compact … now`）、25%/50%/75% 各提醒一次（压缩后重武装）、以及可选的按「余量 < max(10% 预算, 最近 3 次工具输出最大值的 2 倍)」触发的每轮提醒（BCP 固定 0.9）与最新工具输出头尾截断；本仓库可在 `tools.hook("execute.after")` 做报数、在 `context` 钩子尾部做提醒。但本仓库已有调研警告刷屏/早停/缓存噪声（[proactive-compaction-research](proactive-compaction-research.md) §5.4），因此报数与提醒频率应做成可配置项，默认保守（先按水位线 + 冷却，报数默认关）【推断】。
5. **与论文/官方 harness 不同的已知限制**：
   - **不能「超窗就回滚上一轮重试」**：官方 harness 在请求将超预算时回滚最新 turn、腾出 `retry_edit_margin_tokens`（默认 2,048，连续回滚会加大余量）再插系统通知重试（BCP 最多 6 次，`max_num_retry_on_limit` 默认 50，另几个基准设 0）；`context` 钩子只能改出站请求，无法撤销已落库的上一轮。兜底靠插件尾部提醒 + 官方 overflow 恢复（压缩），需在原型中验证。
   - **「免费编辑回合」与工具约束无法照搬**：官方 harness 只在命令静默且真实改了文件、退出码 0 时不消耗计步（否则消耗），且限定模型唯一工具是 `bash`、每次回复恰好一次调用并带 `THOUGHT` 段；OpenCode 是多工具会话，一次模型调用就是一步，公开插件 SDK 不能改步数记账。需要在提示词/技能里引导「一次静默编辑、不要 cat 文件、保留 turn 头不要重编号/重复」，但不能假装与原 harness 完全等价。
   - **没有 SCR**：中途改写会从第一个失配处失去 provider 前缀缓存（论文示例改中段约 4.1 倍、改开头约 7.7 倍 FLOPs）；因此提示词/技能应引导「优先在末尾追加/删除，尽量在任务边界整段压缩，不要每步微调」——论文自己的缓存意识指令（`cache-aware` 预设已有同类表述）也这么建议【推断】。
   - **不能碰原会话记录**：模型编辑后的上下文只影响出站请求，官方持久历史仍是完整审计轨迹（好事：可回溯；代价：UI 里历史与会话实际所见不同，需在设置/文档里说明）【推断】。
   - **模型能力依赖**：论文显示小模型零样本更差（§2.5）；默认关闭、按模型/用户选择开启，并配本地诊断（方案 C）。
6. **许可证与文案**：官方代码仓库是 **CC BY-NC 4.0**（论文正文 CC BY 4.0）；本方案只借鉴机制与做法，**不复制其代码与提示词原文进产品**，提示词/技能/文案按本仓库既有约定原创重写（同 `plugins/proactive-compaction/presets.ts` 头注的做法）。
7. **预算与验证**：纯函数（序列化/解析/同步/校验/备份）先单测覆盖；接线部分用官方 v2.6.3 钩子形状的 mock 测试；集成测试走真实会话（只读观察出站请求，不改产品数据）或用方案 C 的基准对比「基础 harness / 官方自动压缩 / 主动压缩 / 方案 A / 方案 A + 论文风格技能」。工作量估计：原型 M（一个插件包 + 格式与同步逻辑 + 测试），设置页与打磨 M–L，收益不确定需实测。

**落地顺序建议**：先证明「钩子替换出站消息 + 文件编辑同步」这一最小闭环能跑通（单个会话、一种 provider、Windows 下用官方 `shell` 或 `edit` 工具编辑文件），再做格式/备份/提醒/设置页。

### 方案 B（最便宜，立即可做）：上下文管理技能 + 主动压缩预设微调

**做法**（全部在现有公开插件接口内）：
1. **内置一份上下文管理技能**（通过 `ctx.skill.transform` 注册，或在现有插件里随包发布 `SKILL.md` 风格内容）：把论文里零样本自发出现、以及文本进化筛出来的做法写成「机制 → 每步怎么做 → 怎么回答/收尾 → 怎么自检」四段式（附录 D Table 4 明示这种写法是为了隔离机制理解差异）：
   - 维护一个持久的状态台账/进度笔记文件（目标、已确认事实、已试方案、待办），大块工具输出卸载到磁盘文件并在上下文里只留索引/占位（参考论文 CLM KV Store 技能：移出整块、留一行占位、`grep` 取回、检查 token 数是否真降）；
   - 旧轮次整理写成可复用的小函数（`compact_turns` 类）而不是每次手写；
   - 摘要「写指针不写清单」（附录 D Table 4 的 Summary 技能原文：`Write the summary as a pointer, not an inventory.`）；
   - 只在任务/子任务边界整理；编辑前备份；不要向用户复述内部笔记；
   - 不把「删掉/压掉多少」当目标，以任务正确为前提。
2. **主动压缩预设升级**（`plugins/proactive-compaction/presets.ts`，ADR 0007 机制不变）：在提醒预设中加入论文「只在子任务边界压缩」的表述（现有 `balanced`/`cache-aware` 已接近，可对照附录 E 边界句补一条）；在摘要预设中加入「写指针不写清单」「保留未尝试的想法/死路教训」；把论文三句 steering 原文（§2.2）收录进调研/预设来源以备对照。
   - 【推断】`compact_context` 是受限动作空间（只有全量压缩一个动作），论文的论点正是不应止步于此；但它是现有最快能落地的「模型自主决定」版本，且提示词证据（阈值/边界/备份）可直接借用到它的提醒词。
3. **可选实验**：每步工具结果附当前上下文 token 数（`tools.hook("execute.after")`）——论文阈值句依赖这一前提，附录 G 也支持「靠近估计点的 token 提示更有效」；但与现有调研发现的刷屏/早停/缓存噪声风险相冲，先作为实验开关，默认关。

**证据与限制**：论文的 steering 实验在 CLM harness（可编辑上下文文件）上完成；在本仓库没有方案 A 时，模型只能做到「写外部笔记/卸载大输出 + 在边界调用 `compact_context`」，能否获得同向收益论文未直接验证，必须用方案 C 做 A/B【推断】。工作量：S。

### 方案 C（支撑决策）：ContextBench-lite 本地诊断

**目的**：在不动产品代码的前提下，为方案 A/B 与现有主动压缩/官方压缩提供可重复的对照数据，避免「凭感觉开功能」。

**做法**：
- 按附录 D 复刻 4 个任务的生成器与判分（从最终出站上下文判分；操作以 user 消息推送；`echo READY_FOR_NEXT_OP` 控节奏；压力档按原始输入 ÷ 32,768 定义，最高 24×；32K 窗口/2,048 预留；每题多 seed）。参考已有公开资源：`RulinShao/ContextBench` 仓库（Apache-2.0，`master` 为论文版，256 个任务 = `kv_store` / `log_triage` / `needle_retention` / `sudoku_sketchpad` 四族 × 32 档 × seeds 42–49，含 `contextbench package` 生成 CLI、从 `context_snapshots/turn-*.json` 判分「答案出现在任一快照即得分」的 grader，以及各方法技能与 SHA 校验；官方 `clm_contextbench` 适配器把 CLM 技能 sha256[:16] 固定在适配器里，不能直接换成我们的提示词，要复刻需自行改适配器或仿写任务）与 Hugging Face 数据集 `context-language-model/ContextBench`【原文·仓库】。
- 运行方式：通过公开 HTTP API 驱动官方 OpenCode 会话，或用自定义只读诊断插件在 `session.context` 钩子里记录每次出站请求摘要（不落产品数据，对应官方「从快照判分」的思路），从记录判分；同时用 `session.step.ended` 的 tokens（`input` / `cache.read` / `cache.write` / `output` / `reasoning`）算 token 级成本代理：每步「未命中前缀的部分 + 生成」≈ `input + cache.write + output`（对应论文 prefix-reuse FLOPs 的可观测代理）【推断】。
- 对比组：基线（无管理）/ 官方自动压缩 / 主动压缩 / 方案 A / 方案 A + 方案 B 技能 / 论文三句 steering 提示。
- 局限：合成任务只测上下文管理，不代表真实长程编码收益；结果只用于筛方案与回归，不作为对外宣称【推断】。工作量：M（多为评测脚本与测试，不进入产品运行时）。

### 方案 D（可选观测）：在 `token-meter` / 洞察页增加「上下文改写代价」

- 用 `session.step.ended` 的 tokens 真值即可算每步缓存命中占比与「重算 token」代理（同上）；在会话里标记发生上下文变化的步（压缩事件、方案 A 的编辑同步事件），展示改写前后 `cache.read` 占比的跳变与累计重算量。契合论文的 prefix-reuse FLOPs 思路，也贴合本仓库「词元去向」现有卡片（`plugins/token-meter`、`apps/gui-plugins/src/context`）。
- 价值中低（主要是让用户看见「改上下文有代价」、验证缓存意识提示）；工作量 S–M；不依赖方案 A，可独立做。

### 不做 / 记录边界

- **SCR**：见 §3.4；如未来本仓库接入自托管 SGLang/vLLM 推理层再评估（其 K=6、重旋转 RoPE、会话私有缓存槽、线性注意力快照等细节在附录 B）。
- **RL / 成功门控效率优势公式**：无权重训练管线；可把「只在成功轨迹中比较成本」作为方案 C 的统计口径（失败的省钱轨迹不算优点）【推断】。
- **文本进化循环**：不必做成产品功能；如需迭代方案 B 的技能文档，可用方案 C 的判分做离线人工/模型提议循环，注意论文做法要开发集与留出集分离、技能按准确率优先、同等 1 SE 内才比成本【推断】。

---

## 5. 风险、未决问题与验证点

1. **消息形状与 provider 协议**（方案 A 最大技术风险）：钩子消息经过 `fromHook` 直接构造厂商请求（`model-request.ts:553-566`）；被改写块降级为纯文本、合并同角色、保证首条 user 等归一化必须对 Anthropic / OpenAI / Gemini 等逐家验证；未改块保留原始 structured 消息组可规避大部分工具配对/思考签名问题，但「块被移动/跨组编辑」仍需原型验证。官方编辑工具集里 GPT-5+ 会隐藏 `edit`/`write` 保留 `patch`（[tool-prompt-context-research](tool-prompt-context-research.md) 3.1），提示词/技能需按模型说明可用的编辑方式；Windows 下默认 shell 不是 Bash，论文的 `python3 heredoc`/`sed` 写法不能照抄，用 PowerShell 或让模型选可用工具【推断】。
2. **钩子顺序与多插件共存**：`context` 钩子按注册顺序执行；`proactive-compaction`（尾部提醒/隐藏工具）、`token-meter`（计量）、`harness-modes`（换系统提示）、`shadow-clone`（策略提示）都会看到或改动同一事件。方案 A 若整份替换 `messages`，可能丢掉前面插件追加的提醒、或让 `token-meter` 量到改写前/后的不同东西。需要明确：同一会话是否与主动压缩互斥（建议互斥或方案 A 接管提醒）、钩子是否按稳定顺序注册、为 `token-meter` 提供改写后计量口径【推断】。
3. **安全**：论文 §6 明确可编辑上下文是 prompt injection/自生成指令跨轮持久化的新渠道；方案 A 中模型写进上下文文件的指令会被后续轮次当历史重放。缓解：系统段声明上下文文件/笔记是历史数据不是新指令；保留官方完整落库历史与插件备份以便审计恢复；会话文件路径与权限限制在插件约定位置；危险工具调用仍走官方权限确认【推断】。
4. **前缀缓存代价**：无 SCR，中段改写丢缓存；应默认引导尾部/边界编辑，并用方案 D 的缓存命中指标观察真实代价；论文数据表明零样本 CLM 在标准服务下仍省 FLOPs，但那是其模型与任务，本仓库需实测【推断】。
5. **与官方自动压缩/主动压缩的交互**：§3.2 已核对自动压缩判定基于「存储重放 + 上次实际用量」，方案 A 持续缩小出站请求时通常不触发；但 provider 报 overflow 或钩子失败时的兜底路径要验证（压缩检查点会作为一条 user 消息出现在钩子里，方案 A 需把它当普通新块或在压缩后重置文件）【推断】。
6. **模型差异与默认值**：论文小模型证据（§2.5）不支持全局默认开启；建议默认关闭、按会话模式启用、在设置/文档写清适用模型与回退方式。
7. **命名与文案**：若采纳，需要按 [GLOSSARY.md](../GLOSSARY.md) 给新能力定规范名与 `_Avoid_` 清单（不能先写进界面再补），遵循仓库「模式」等既有词条；本文用「上下文即文件」作为论文概念的直译工作名，不是已定产品名。
8. **与影分身模式的关系**：论文多智能体是「每个 agent 一个独立上下文文件」；本仓库影分身模式已做上下文分叉（[context-fork-orchestration](context-fork-orchestration.md)）。方案 A 天然按会话（含 fork 出的会话与子会话）各管一个文件即可共存；是否让父会话引用子会话上下文文件做状态看板，属于后续设计，不与 v1 捆绑【推断】。
9. **官方仓库中尚未逐行核对的部分**：`suffix_cache_reuse/sglang/overlay.py`（93 KB）与 `vllm/` 实现全文、ContextBench 四族以外技能、进化后最终技能（仓库不发布）、RL 训练器（在外部仓库）；官方 `harness.py` / `env.py` / `context_string.py` / `budget.py` 只核对了核心路径与常量，原型前应通读以对齐边界情况（子 agent 多上下文文件、媒体、工具调用被部分编辑等）。
10. **官方 harness 与 OpenCode 的行为差异**：免费编辑回合计步、单 bash 一次调用 + `THOUGHT` 段、超限回滚重试、受保护前缀、编辑后回执文本——这些在 OpenCode 公开插件层不能 1:1 复制（见方案 A 第 5 条）；提示词、用户体验与评测口径都要按差异调整，不能把论文数字当作本仓库的预期收益。
11. **许可证**：官方仓库 CC BY-NC 4.0（论文 CC BY 4.0）；落地时只吸收想法，不复制代码或提示词原文，产品提示词按仓库惯例原创重写。

---

## 6. 建议路线

1. **第 0 步（先行、低成本）**：做方案 C 的最小版本（先 KV Store + Log Triage 两题），同时把方案 B 的技能/预设改动做成实验分支对照（不动默认值）。
2. **第 1 步（原型）**：方案 A 最小闭环——专用模式 + 文件格式 + `context` 钩子整份替换出站消息 + 未改块复用原始消息组 + 编辑后校验回退 + 备份；用方案 C 与一个真实长会话做验证；重点记录 provider 报错、缓存命中变化、模型是否真的会用文件编辑。
3. **第 2 步（按数据决定）**：若原型在诊断与真实任务上均不劣于现有主动压缩且模型会用，则补设置页/文档/命名（GLOSSARY）并考虑与 `token-meter` 的观测打通（方案 D）；若原型被 provider 消息形状或钩子顺序卡住，保留方案 B（技能 + 预设）作为已落地的可逆改进。
4. **不做**：SCR、RL 训练；不默认开启；不改官方 OpenCode 一行代码。

---

## 7. 来源清单

**论文与官方材料**
- arXiv 摘要页：`https://arxiv.org/abs/2609.37725`（v1，2026-09-29，CC BY 4.0）
- arXiv HTML 全文：`https://arxiv.org/html/2609.37725v1`（正文 §1–§6、附录 A–G；访问日期 2026-12-21）
- 官方代码仓库：`https://github.com/facebookresearch/context-language-models`（CC BY-NC 4.0；raw 文件核对：`clm/clm_harness/clm_agent/prompts.yaml`、`clm/clm_harness/clm_agent/harness.py`、`clm/clm_harness/context_env/{env.py,edit_gate.py,paths.py}`、`clm/clm_harness/context_utils/context_string.py`、`clm/clm_harness/utils/budget.py`、`clm/clm_harness/configs/bcp.yaml`、`clm/clm_icl/{evolve.py,propose.py,proposer_prompt.md}`、`clm/clm_rl/README.md` + `patches/`、`clm/clm_contextbench/clm_stream.py`、`suffix_cache_reuse/{README.md,sglang/,vllm/}`；访问日期 2026-12-21）
- ContextBench：`https://github.com/RulinShao/ContextBench`（Apache-2.0，256 任务、grader 与技能校验见上文）、Hugging Face 数据集 `context-language-model/ContextBench`
- ICLR 2027 审稿状态与 4/4/4 评分：第三方文章 `https://ai.satyajit.si/articles/context-language-models`（【二手】，未在 OpenReview 独立核实）

**官方 OpenCode v2.6.3 源码（本机缓存树 `C:\Users\user\AppData\Local\Temp\opencode\src-v2.6.3`）**
- `packages/core/src/session/model-request.ts:475-570, 682-691`（`context` 钩子载荷、消息形状转换、工具深拷贝、出站请求构造）
- `packages/core/src/plugin/hooks.ts:94-107`（钩子顺序、消息钩子后重新 `toHook`）
- `packages/core/src/session/hook-message.ts`（`toHook` / `fromHook`）
- `packages/ai/src/schema/messages.ts:48-357`（`Message` / 内容部件类型）
- `packages/core/src/session/runner/llm.ts:219-383`（每步顺序：自动压缩判定 → precompute → primary 请求触发 `context` 钩子）
- `packages/core/src/session/compaction.ts:1323-1352`（`estimatePrompt` 的 measured/estimated 口径）
- `packages/core/src/session/history.ts:255-334`（压缩后的重放与 `keepID`；存储历史保留）
- `packages/schema/src/skill.ts:27-36`（`Skill.Info` 形状）

**本仓库**
- `docs/adr/0001-hard-fork-web-ui-public-api-only.md`、`docs/adr/0003-custom-plugins-under-plugins.md`、`docs/adr/0007-proactive-compaction-through-official-compaction.md`
- `docs/proactive-compaction-research.md`、`docs/tool-prompt-context-research.md`、`docs/context-fork-orchestration.md`、`docs/context-fork-orchestration-research.md`
- `plugins/proactive-compaction/`（`index.ts`、`compaction.ts`、`lifecycle.ts`、`presets.ts`）、`plugins/harness-modes/`（`index.ts`、`modes.ts`、`README.md`）、`plugins/token-meter/`（`meter.ts`、`GLOSSARY.md`）、`plugins/shadow-clone/index.ts`
- `apps/plugin/src/promise/session.ts`（`SessionHooks`、`SessionContext` 类型）、`apps/plugin/src/promise/tool.ts`（`ToolHooks`）、`apps/plugin/src/promise/skill.ts`（`skill.transform`）
- `scripts/bundled-plugins.ts`（自带插件清单）、`GLOSSARY.md`
