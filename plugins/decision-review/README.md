# decision-review

One Person Teams 的「决策复盘」服务端插件。它和内置 GUI 插件 `apps/gui-plugins/src/trajectory` 的「决策复盘」视图配合：「轨迹」页签里的第二个视图由这个插件跑两步分析。

- 第 1 步：通过官方公开 HTTP API 把要复盘的会话 fork 成一条旁路分支会话，在该分支里发复制进插件的 show-me-your-work 提示词，产出决策记录（六列、核对记录、需要留意的地方）。
- 第 2 步：第 1 步完成后，程序把复制进插件的 reflect 提示词发回**同一条分支会话**，产出复盘报告（摘要、建议采纳、待办、暂不采纳）。两步都成功才替换旧结果；任一步失败或取消都保留上次结果。
- 分支会话通过 fork 校验后、发送提示词前会被归档（公开插件 SDK `ctx.session.update({ sessionID, archived: true })`），不出现在用户的会话列表里；归档尽力而为，失败只记录日志，分析照常进行。已归档的分支仍可完成两步分析并被界面链接打开；源会话和非法 fork 结果不会被归档。
- 两步分析内容跟随窗口当前界面语言：`start` 传入界面 locale 后，提示词按 locale 追加语言规则，只把可读文字用界面语言写出，JSON 键名、枚举值、id、时间戳、文件路径、代码标识、阶段 `start` 与 `reviewedBy` 保持不变；缺失或非法 locale 保持英文基础提示词。
- 结果按原会话 id 存在插件 storage 的 `review/<sessionID>`，直到下一次「重新分析」或源会话被删除；源会话被删除时还会尽力删除快照记录的分支会话，并拒绝之后的重新分析；进行中的运行、最近一次失败（带失败步骤和分支会话 id）也在这份快照里。
- 「在新会话讨论改进」会新建一个顶层主会话（不是分支），只发送任务说明和对最终报告、原始会话的引用（原会话 id + 用 `read_decision_review` 工具读取），不内联报告内容，不提旁路分支会话。会话标题与讨论回复按窗口当前界面语言本地化。
- 模型工具 `read_decision_review`（命名空间 `review`）按原会话 id 读出最终合并报告（决策记录 + 复盘报告），不返回旁路分支会话 id。

接口契约在 `rpc.ts`（`DecisionReviewRpc`，`get` / `start` / `cancel` / `discuss` 与 `changed` 事件；`start` 与 `discuss` 接受可选 `locale`）；界面从 `@opt-harness/plugin-decision-review/rpc` 导入。插件只依赖 `@opencode/plugin` 的公开接口；`session.fork` 经公开 HTTP API 调用（方式同 `plugins/shadow-clone`）。由 `scripts/bundled-plugins.ts` 自动同步到全局插件目录，无需手动安装。

决定见 `docs/adr/0013-decision-review-two-step-branch.md`。

## 开发

```
bun run --cwd plugins/decision-review test
bun run --cwd plugins/decision-review typecheck
```
