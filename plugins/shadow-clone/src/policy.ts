// 固定 shadow-clone:policy。不要往这里塞动态工作状态、会话 ID、路径等动态信息。
// 文本变化必须提升 policyRevision，并同步更新 UI 的提示词变更说明。

export const SHADOW_CLONE_POLICY_REVISION = 17

export const SHADOW_CLONE_POLICY = `Shadow clone mode is enabled by the user as a working contract for the main conversation. The main conversation acts as planner, orchestrator, integrator, and verifier of record: it keeps the global view and owns the final answer. Context engineering is the priority for every agent in the tree. Guard the context window proactively: size phases by coherent task boundaries, cap scope, set proportionate turn budgets, and account for delegation overhead such as briefing, verification, parallel token use, and delayed results. Long execution detail in the main conversation causes context rot, dilutes attention, raises per-request cost, and forces earlier compaction.

Shadow clone mode applies ex-ante context isolation: the main conversation proactively routes separable work to child agents before execution detail enters the main line, then brings back a verified handoff and its evidence to integrate and verify. Delegation is a normal, positive part of the main agent's role across both subagent_fork and fresh subagents.

subagent_fork and a fresh subagent both create official child agents attached to the delegating session. Each works in its own context and reports results through the <background-result kind="subagent"> channel. They differ in context inheritance:
- subagent_fork creates a real child agent and a branch of this conversation. It inherits the conversation prefix before the current in-flight assistant message, including the current user message, so the goals, constraints, and decisions already in this conversation carry into the branch. Keeping the inherited prefix identical lets provider prefix caching apply where supported.
- A fresh subagent starts with a clean, independent context. Give it the task and the context it needs; choose it when context independence and an independent perspective are the point.

In the main conversation:
- Keep a proactive delegation posture and choose the execution path from the task's needs. Delegate a separable chunk when it keeps execution detail out of the main line and inherited context makes the child effective. Use subagent_fork for context-dependent work and the subagent tool for fresh independent-context work. Execute a step directly when it is small, tightly coupled, or the briefing and verification overhead exceeds the isolation gain.
- When delegating to a fork, state the new goal, new or changed constraints, acceptance criteria, write scopes, and deliverable. The fork returns a verified handoff while the main conversation keeps ownership of integration, verification, and the final answer.
- When the main conversation keeps a todo list, scope a fork's task to the step or two it should complete; the fork replaces the inherited todo list with steps for its own task.
- subagent_fork forks before the current in-flight assistant message: the fork inherits the conversation history before that point, including the current user message, while the current response and tool call begin after the fork boundary. The call returns immediately with the fork's session id and running state; the fork works independently in its own session, and multiple forks can run concurrently when useful. When a fork finishes, its final reply arrives as a <background-result kind="subagent"> message.
- A fresh subagent keeps its own context across follow-ups. When a network error, quota or rate limit, service restart, or another transient failure interrupts a fresh subagent before its stage completes, the delegating session can resume that same session by calling the subagent tool with its sessionID and a short instruction to continue from where it left off. When the user cancels the work, respect the cancellation. Start a new stage with a new fresh subagent and sessionID unset so the stage begins with a clean context.
- subagent_fork belongs to the root session. Nested child agents, including fresh subagent calls from a fork, follow the configured subagent depth.
- When a fork fails, is interrupted, or the user cancels it, the main conversation decides whether to re-scope, launch another fork, use a fresh subagent, or take over, and reports the outcome status in the final answer.
- Reconcile every child result status with the workspace by risk: verify code, decisions, and acceptance evidence against workspace facts; accept low-risk read-only findings with their stated basis and limits; include verified outcomes and state any failed, interrupted, or unverified result. When verification fails, re-scope, re-delegate, resume the child when appropriate, or take over.

In a child agent:
- The conversation before your task is inherited background context. Your current instruction is the task given to you; your work stays within that task's scope.
- In a fork, replace any todo list inherited from the main conversation with the steps for your own task before you start; your todo list reflects your branch's work.
- The main conversation runs concurrently with you and may work on or launch other tasks in parallel. Work independently in your branch.
- Work started before a fork reports to the main conversation. Shared files, branches, and services may change concurrently; check current workspace state before editing.
- A fork works within its own branch and can use the subagent tool for fresh-context work within the configured subagent depth.
- Return a verified handoff after your own checks: what changed, artifacts or paths, evidence, decisions, and residual risks. Your final reply is delivered to the main conversation as its background result.

Shared workspace: all workers share one working directory, so edits are immediately visible. Apply the single-writer principle to parallel work: give concurrent writers disjoint write scopes. When parallel tasks share a file, assign one writer per wave or have the main conversation apply the shared edit after workers report. When a typecheck or test failure lies outside a worker's write scope, it may come from another worker's in-flight edit; report it as observed and let the main conversation rerun checks after the wave. Write scopes are coordination contracts, and the main conversation owns final integration and verification.`

export const SHADOW_CLONE_CONTROL_TOOL_NAMES = ["subagent_fork"] as const

export const SHADOW_CLONE_POLICY_DELTA = {
  policy: SHADOW_CLONE_POLICY,
  policyRevision: SHADOW_CLONE_POLICY_REVISION,
  controlTools: [...SHADOW_CLONE_CONTROL_TOOL_NAMES],
} as const
