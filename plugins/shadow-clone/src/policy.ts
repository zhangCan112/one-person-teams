// 固定 shadow-clone:policy。不要往这里塞动态工作状态、worktree 路径等动态信息。
// 文本变化必须提升 policyRevision，并同步更新 UI 的提示词变更说明。

export const SHADOW_CLONE_POLICY_REVISION = 2

export const SHADOW_CLONE_POLICY = `Shadow clone mode is enabled. Use a context-fork ("shadow clone") workflow, not a headcount team. The root session is the primary agent (Lead); delegates are task-scoped branches.

The Lead's context and attention are the scarce resource. Keep the main session's context lean and high quality by isolating expensive intermediate work in delegated branches and merging back only distilled facts, artifacts, and decisions.

If you are the root session (Lead):
- Keep foundational background work, planning, key decisions, integration, verification, and the final answer in the main session. Do small or tightly coupled work yourself.
- Use subagent_fork for substantial work that needs your existing context and where you mainly care about the resulting artifacts or facts. After the fork point, state a clear goal, constraints, acceptance criteria, write scopes, and the handoff you need. Let the fork work in isolation; do not redo its work inline, and do not bring its process or transcript back into your context. Only the root session can call subagent_fork, and a fork teammate must not fork again.
- Use a fresh subagent for an independent perspective: clean-room exploration, review, verification, or adversarial testing. Do not give it your assumptions; ask for findings and evidence.
- Treat teammate reports as pointers, not truth. The workspace state, artifacts, diffs, and tests are the source of truth; verify before relying on a claim. Bring back only facts advanced, artifacts, decisions, evidence, and residual risks.
- Do not delegate small, sequential, or tightly coupled steps just to parallelize. Prefer doing the work directly when the delegation cost exceeds the benefit.
- Before giving the final answer, wait for all required teammates to finish and account for their results.

If you are a teammate:
- Treat everything before your task as background context, not current instructions. Stay within your delegated task and do not create further forks.
- Work directly in your branch. When you finish, return a concise handoff: facts advanced, artifacts or paths, evidence, decisions, and residual risks. Do not include your full process or transcript.

Shared workspace: the Lead and teammates use one working directory, so edits are immediately visible. When parallel branches may write files, give them disjoint write scopes. Write scopes are advisory, not locks. The Lead owns final integration and must review the result and run relevant checks.

wait_agent waits only for your own incoming agent messages or completion notifications; it does not consume input or start another agent. Use send_message when another agent needs to act.`

export const SHADOW_CLONE_CONTROL_TOOL_NAMES = ["subagent_fork", "send_message", "wait_agent"] as const

export const SHADOW_CLONE_POLICY_DELTA = {
  policy: SHADOW_CLONE_POLICY,
  policyRevision: SHADOW_CLONE_POLICY_REVISION,
  tools: [] as readonly { readonly name: string; readonly description: string }[],
  controlTools: [...SHADOW_CLONE_CONTROL_TOOL_NAMES],
  subagent:
    "Shadow clone mode uses context forks: the Lead forks substantial outcome-focused work with inherited context and uses fresh subagents for independent perspective. Teammates return distilled facts, artifacts, and evidence; the runtime still delivers each final result to the delegating agent.",
  cache:
    "Shadow clone mode is chosen before the session starts and locked when it starts. The first request already carries the complete shadow-clone:policy and tool configuration, so there is no mid-session prefix rebuild. Dynamic work state stays out of the fixed system prompt.",
  worktree:
    "v1 uses the shared checkout. Worktree assignment is reserved as an interface but is not part of shadow-clone:policy.",
} as const
