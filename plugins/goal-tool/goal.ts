// goal-tool 的判定与文案：纯逻辑，不碰 SDK，便于测试。
//
// 模型调用 create_goal 时按顺序做四件事：校验目标、确认是顶层会话、读官方 goal 插件的当前状态、
// 没有未完的目标才交给官方的 `/goal <objective>` 命令。续行循环、评审、轮数上限和停滞检测都不在这里，
// 它们属于官方 goal 插件；本插件只是让模型多一个入口。任何一步拿不准，都不设目标。

/** 官方 `/goal` 给目标定的长度上限。先在这里挡一次，模型能立刻改；留给官方命令拒绝也是一样的结果。 */
export const MAX_OBJECTIVE = 4_000

/** 工具描述。模型每次请求都看得到，它决定模型会不会主动设目标、什么时候设。 */
export const CREATE_DESCRIPTION =
  "Give this session a goal: the session then keeps working across turns until a reviewer confirms the objective is met. " +
  'Use it when the user asks for a long-running objective, even if they did not say "goal"; ' +
  "not for single-turn work, questions, or a task the user wants to review step by step. " +
  "It refuses while a goal is active or paused, and in a subagent."

/** 工具参数的 JSON Schema。 */
export const CREATE_INPUT = {
  type: "object",
  properties: {
    objective: {
      type: "string",
      description:
        "The concrete completion objective, stated so that evidence in this session can show whether it is met.",
    },
  },
  required: ["objective"],
  additionalProperties: false,
} as const

/** 官方 goal 插件登记的一个会话目标。只列本插件读的字段，完整形状见 `@opencode/schema/goal` 的 `State`。 */
export type CurrentGoal = {
  readonly objective: string
  readonly status: "active" | "paused" | "complete"
  readonly reason?: string | undefined
}

/**
 * `opencode.goal` 的 `get` 返回的值，按不可信数据收窄：没有目标是 null，有目标是带 `objective` 和 `status`
 * 的对象。别的形状返回 "unknown"，调用方按“读不到”处理，不设目标。
 */
export function readGoal(value: unknown): CurrentGoal | null | "unknown" {
  if (value === null) return null
  if (typeof value !== "object" || value === null) return "unknown"

  const { objective, status, reason } = value as Record<string, unknown>

  if (typeof objective !== "string") return "unknown"
  if (status !== "active" && status !== "paused" && status !== "complete") return "unknown"

  return typeof reason === "string" ? { objective, status, reason } : { objective, status }
}

/** 本插件用到的三个官方接口，由入口接上，测试里换成假的。 */
export type Ports = {
  /** 当前会话的记录。带 `parentID` 的是子会话。 */
  readonly session: () => Promise<{ readonly parentID?: string | null }>
  /** 官方 goal 插件里这个会话的当前目标，没有就是 null。 */
  readonly goal: () => Promise<CurrentGoal | null>
  /** 官方的 `/goal <objective>` 命令。 */
  readonly command: (objective: string) => Promise<void>
}

/** 一次调用的结局。只有 `created` 设上了目标；`status` 是因已有目标而被拒时，那个目标的状态。 */
export type Outcome = {
  readonly content: string
  readonly metadata: {
    readonly outcome: "created" | "invalid" | "subagent" | "unavailable" | "refused" | "failed"
    readonly status?: "active" | "paused"
  }
}

const reply = (content: string, outcome: Outcome["metadata"]["outcome"], status?: "active" | "paused"): Outcome => ({
  content,
  metadata: status === undefined ? { outcome } : { outcome, status },
})

/** 模型给的参数 → 规范化后的目标，或者不收的原因。 */
function readObjective(input: unknown): { readonly objective: string } | { readonly problem: string } {
  const value = typeof input === "object" && input !== null ? (input as Record<string, unknown>).objective : undefined

  if (typeof value !== "string") return { problem: "pass the goal as `objective`, a non-empty string" }

  const objective = value.trim()

  if (objective === "") return { problem: "the objective is empty" }
  if (objective.length > MAX_OBJECTIVE)
    return { problem: `the objective is limited to ${MAX_OBJECTIVE} characters (got ${objective.length})` }
  return { objective }
}

/** 已有未完的目标时拒绝：官方命令会直接覆盖并重置轮数预算，所以由这里守住，换不换目标只能由用户决定。 */
function refusal(goal: CurrentGoal): string {
  return [
    `No goal was set: a goal is already ${goal.status}: ${goal.objective}`,
    goal.reason?.trim(),
    "Only the user can pause, resume or clear a goal. Keep working toward the active goal, or ask the user if a paused one should be replaced.",
  ]
    .filter((line) => line)
    .join("\n")
}

/** 一次 create_goal 调用。四步里任何一步不通过都返回给模型一句说明，不抛错，也不设目标。 */
export async function setGoal(input: unknown, ports: Ports): Promise<Outcome> {
  const objective = readObjective(input)
  if ("problem" in objective) return reply(`No goal was set: ${objective.problem}.`, "invalid")

  let session: Awaited<ReturnType<Ports["session"]>>

  try {
    session = await ports.session()
  } catch (error) {
    return reply(`No goal was set: the session could not be read (${describe(error)}).`, "unavailable")
  }

  // 子会话设了目标，会在没人看着的情况下自己一轮轮续行，而父会话还在等它回报。
  if (session.parentID)
    return reply(
      "No goal was set: a subagent cannot set one. Goals belong to the session the user is talking to. Finish your part and report back.",
      "subagent",
    )

  let current: CurrentGoal | null

  try {
    current = await ports.goal()
  } catch (error) {
    return reply(
      `No goal was set: the goal plugin could not be read (${describe(error)}). Tell the user the goal could not be set.`,
      "unavailable",
    )
  }

  if (current && current.status !== "complete") return reply(refusal(current), "refused", current.status)

  try {
    await ports.command(objective.objective)
  } catch (error) {
    return reply(`No goal was set: /goal refused the objective (${describe(error)}). Tell the user.`, "failed")
  }

  return reply(created(objective.objective), "created")
}

function created(objective: string): string {
  return [
    `Goal active: ${objective}`,
    "The session keeps working toward it across turns until a reviewer confirms it is met. Show evidence as you go: command output, test results or file contents. A claim without evidence does not count. If you need something only the user can provide, say so and stop.",
  ].join("\n\n")
}

/** 报错里给模型看的一句话。拿不到文字时说不知道，不猜。 */
function describe(error: unknown): string {
  if (typeof error === "string") return error.slice(0, 300)

  const message = typeof error === "object" && error !== null && "message" in error ? error.message : undefined

  return typeof message === "string" && message !== "" ? message.slice(0, 300) : "unknown error"
}
