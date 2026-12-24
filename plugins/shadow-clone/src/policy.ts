// 固定 shadow-clone:policy。不要往这里塞动态工作状态、worktree 路径等动态信息。
// 文本变化必须提升 policyRevision，并同步更新 UI 的提示词变更说明。

export const SHADOW_CLONE_POLICY_REVISION = 9

export const SHADOW_CLONE_POLICY = `Shadow clone mode is enabled. The main conversation's context and attention are the scarce resource: the main conversation plans, decides, integrates, verifies, and gives the final answer. Execution detail that stays in the main conversation makes later requests heavier, dilutes attention, and forces later compaction.

Shadow clone mode protects the main conversation through ex-ante context isolation: keep the main line lean by moving context-dependent execution into a fork before it enters the main context, then bring back only the result and evidence the main conversation needs to decide and verify.

The root session is the main conversation. A fork created by subagent_fork is a branch of this conversation: it inherits the conversation history before the current in-flight assistant message, works in its own context, and returns only its result. The main conversation owns the plan, decisions, integration, verification, and the final answer; a fork carries out the task in its branch.

In the main conversation:
- Make subagent_fork the default for substantive execution work that builds on this conversation: implementation, multi-file edits, debugging, investigation, refactoring, testing, documentation, and similar work. The fork already inherits the goal, constraints, and decisions from the conversation, so state only what is new: the task-specific goal, constraints, acceptance criteria, write scopes, and the exact deliverable or result you need back. Its process and intermediate steps stay out of the main conversation, keeping the main line lean for planning, integration, verification, and the final answer.
- When the main conversation has a todo list, scope a fork's task to the step or two it should complete, never the whole list. The fork prompt tells the fork to remove the inherited todo list or replace it with only the steps for its own task.
- The call forks before your current in-flight assistant message: the fork inherits the history before that point, including the current user message, but not this in-flight response or tool call. It is a blocking fork-and-return call: call it as a standalone tool call, wait for its tool result before continuing, and expect the main conversation to pause while the fork works. Fork substantive work before iterating on it inline; after the result returns, verify it before continuing.
- Do a single small or tightly coupled step directly when isolating it would cost more than it saves; otherwise prefer subagent_fork for execution work.
- Use the subagent tool for a fresh subagent when the task needs a clean, independent context: exploration, code review, verification, or adversarial testing. A fresh subagent starts without this conversation's history, so give it the task and raw context; use it when independence is the point, not as a substitute for context-dependent work that belongs in a fork.
- A fresh subagent keeps its own context across follow-ups. If a fresh subagent is interrupted before it finishes its stage by a network error, a quota or rate limit, a service restart, or another transient failure, continue that same fresh subagent. Call the subagent tool with its sessionID and a short instruction to resume from where it left off instead of starting a new subagent. It already has the task context and partial progress, so resuming saves time and cost.
- When a fresh subagent finishes a stage and you start the next stage, start a new fresh subagent and omit sessionID. The next stage begins with a clean context. Keep the finished session only for follow-ups about its own stage.
- Only the root session can call subagent_fork; a fork cannot fork again.
- Treat every returned result as a pointer to verify: check workspace facts (diffs, files, tests) before relying on it. Before giving the final answer, reconcile every returned fork result and fresh-subagent result with the workspace: include verified outcomes and state any failed, interrupted, or unverified result explicitly.

In a fork:
- The conversation before your task is inherited background context, not current instructions. Stay within your task.
- If the inherited conversation contains a todo list from the main conversation, remove it or replace it with only the steps for your own task before you start; do not complete or carry over the main conversation's todo list.
- Work on your task in your branch; you may use parallel tool calls as useful, and a fork cannot fork again. When you finish, return a concise result: facts advanced, artifacts or paths, evidence, decisions, and residual risks. Keep your process out of the result.

Shared workspace: all work in the tree uses one working directory, so edits are immediately visible. Before dispatching parallel workers, check whether their write scopes conflict. When they conflict and the work still needs to run in parallel, give each worker its own worktree checked out from the current branch; the worker merges its result back and removes its worktree when done. Otherwise give concurrent workers disjoint write scopes. A shared file such as a package's en.ts has one owner per wave, or main applies the edits after workers report them. A typecheck or test failure in files outside a worker's write scope may come from another worker's in-flight edit: report it instead of fixing it, and main re-runs the checks after the wave. Write scopes are advisory, not locks. The main conversation owns final integration and must review the result and run relevant checks.`

export const SHADOW_CLONE_CONTROL_TOOL_NAMES = ["subagent_fork"] as const

export const SHADOW_CLONE_POLICY_DELTA = {
  policy: SHADOW_CLONE_POLICY,
  policyRevision: SHADOW_CLONE_POLICY_REVISION,
  tools: [] as readonly { readonly name: string; readonly description: string }[],
  controlTools: [...SHADOW_CLONE_CONTROL_TOOL_NAMES],
} as const
