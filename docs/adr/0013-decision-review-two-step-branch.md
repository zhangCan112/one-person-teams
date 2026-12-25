---
status: accepted
date: 2026-12-25
---

# 决策复盘：旁路分支两步分析 + 新主会话只带最终报告引用

「轨迹」页签内增加第二个视图「决策复盘」（英文 `Decision review`）：用户点击「开始分析」后，程序在一条旁路分支会话里先跑复制进功能的 show-me-your-work 提示词写决策记录，再把复制进功能的 reflect 提示词发回**同一条分支会话**生成复盘报告，两步都成功才保存最终结果；结果按会话保存在自定义插件 `plugins/decision-review` 的 storage 里，直到下一次「重新分析」。结果页可以在一个全新的主会话里讨论复盘提出的改进。

## 背景

参考两个技能：`show-me-your-work`（决策记录 TSV：ts、phase、decision、why、evidence、result，末尾核对记录和 Attention）和 `reflect`（挖掘会话里能长期复用的学习，分成 Accepted / Rejected / Backlog，只提案、不直接改技能）。两者都必须复制进功能提示词维护，运行时不能读取已安装的 skill 目录，也不能直接调用 skill 工具。提示词把输出收紧为固定 JSON，并禁止调用工具，避免分支会话读技能文件或改文件。

## Considered Options

- **放在会话顶层作为独立页签。** 被否决：「决策复盘」是「轨迹」页签里的一个功能，外层仍是「对话｜轨迹」，页内用分段视图「过程｜决策复盘」切换。
- **用 `session.create` 新开一个分析会话并把原文塞进提示词。** 被否决：会话可能很长，复制历史进提示词成本高且容易截断；用公开 HTTP API `session.fork` 得到继承完整历史的分支会话，分支本身就是旁路，不写回原会话。
- **两步分别新开两个分支会话。** 被否决：第 2 步需要第 1 步刚写出的决策记录和它读过的同一份上下文；在同一个分支里发第二条消息才满足「给做 show-me-your-work 的会话再发一句 reflect 指令」。
- **由浏览器 GUI 插件直接驱动分析。** 被否决：页签关掉/刷新就中断，也不该让窗口持有会话编排和持久化状态。分析驱动与存储放在跑在托管服务里的自定义插件 `plugins/decision-review`，界面只通过 RPC 读写快照和订阅事件。
- **新主会话带上旁路分支会话或内联报告全文。** 被否决：旁路分支会话是内部执行过程，不是给讨论会话的资料；报告全文内联会撑大上下文。新主会话只拿到任务说明、原会话 id 和对最终报告的引用，用模型工具 `read_decision_review` 按需读取合并后的最终报告（决策记录 + 复盘报告），不暴露分支会话。如果链接对话，指向被分析的原始会话。
- **失败了留下半份结果。** 被否决：两步都成功才替换旧结果；任一步失败或取消保留上次结果并写明失败。

## Consequences

- 新增自定义插件 `plugins/decision-review`：RPC `decision-review`（`get` / `start` / `cancel` / `discuss` 与 `changed`），模型工具 `review_read_decision_review`（名 `read_decision_review`），storage 键 `review/<原会话 id>`。由 `scripts/bundled-plugins.ts` 自动同步到全局插件目录。
- 快照的 `error` 带 `code`（`fork` / `step-failed` / `timeout` / `no-text` / `parse` / `stale` / `unknown`）、失败步骤 `step: 0|1` 和失败尝试的 `branchSessionID`：界面按码本地化失败原因，冷加载失败卡片也能打开分支会话。`context` / `prompt` / `result` 不把分支会话 id 交给讨论会话。
- `start` 在 fork 通过校验后、保存运行快照前用插件 SDK `ctx.session.update({ sessionID, archived: true })` 归档新分支，使其不出现在用户的会话列表里；归档尽力而为，失败只记录日志并继续分析，源会话和非法 fork 结果不归档。已归档的分支仍可完成两步分析，界面已有链接照常打开。
- 新主会话是顶层会话（不是 fork），`session.create` 带 metadata `{ source: "decision-review", kind: "discuss", sourceSessionID }`，标题按 `discuss` 传入的界面 locale 本地化（`决策复盘讨论` / `決策復盤討論` / `Decision review discussion`）；开场只发任务与引用，不内联报告内容，不提旁路分支会话；不编辑任何技能或文件，改动由用户在新会话里批准后再做。
- 「轨迹」插件 `apps/gui-plugins/src/trajectory` 内新增 `review.tsx`、`review.css`、`review-model.ts`、`review-codec.ts` 和对应测试；`tab.tsx` 加「过程｜决策复盘」二级视图，默认「过程」，空会话也能切到决策复盘。原轨迹视图的工具栏、节奏带、账本、检查器不变。
- 轨迹页的「过程」视图仍不依赖自定义插件（只读公开接口）；「决策复盘」需要 `decision-review` 插件运行。插件没有同步/加载失败时，复盘视图给出失败与重试，「过程」视图照常可用。
- 第 1 步的核对和 Attention 目前由同一模型核对记录并标出需要留意的地方；没有强制跨厂商模型复查，提示词也不让模型调用工具，确保不读取技能文件、不改文件。结果解析失败按该步失败处理。
- 窗口在 `start` 与 `discuss` 传入当前界面 locale（`ctx.locale.locale()`）：`start.locale` 选择两步分析生成的决策记录与复盘报告语言，`discuss.locale` 同时选择讨论回复语言与新会话标题。提示词只在 locale 是短 BCP 47 形态标签且能解析出英文语言名时追加语言规则，缺失或非法 locale 保持基础提示词不变；规则只要求可读文字使用界面语言，JSON 键名、枚举值（`verified` / `open` / `info`）、id、时间戳、文件路径、代码标识、阶段 `start` 与 `reviewedBy` 不翻译，英文示例文字只是占位。
- 公开 HTTP API 的 `session.fork` 与 `session.prompt`/`session.context`/`session.interrupt` 形状变化时，`plugins/decision-review` 要随官方版本复核。
