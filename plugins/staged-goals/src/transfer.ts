// 跨会话交接计划的形状、校验、模型工具定义与给模型的提示词。两半共用，不碰 SDK、存储和网络。
import {
  MAX_OBJECTIVE,
  MAX_OVERALL,
  MAX_STAGES,
  type ActionErrorCode,
  type Queue,
} from "./stages"

/** 交接简报的长度上限，与 Pinpoint 单个要点的正文上限相同。 */
export const MAX_BRIEF = 20_000

export const DRAFT_TOOL_NAME = "draft_staged_goals"
export const DRAFT_TOOL_NAMESPACE = "stages"

export type ModelRef = {
  readonly id: string
  readonly providerID: string
  readonly variant?: string
}

export type DraftStage = {
  readonly id: string
  readonly objective: string
}

export type TransferDispatch = {
  readonly sessionID: string
  readonly at: number
}

/** 当前规划会话里保存的跨会话交接计划草稿；派发后保留记录与目标会话 id。 */
export type TransferDraft = {
  readonly sessionID: string
  readonly directory: string
  readonly objective: string
  readonly brief: string
  readonly stages: readonly DraftStage[]
  readonly createdAt: number
  readonly updatedAt: number
  readonly dispatched?: TransferDispatch
}

/** RPC 快照与变更通知都携带同一份会话数据。 */
export type Snapshot = {
  readonly queue: Queue | null
  readonly draft: TransferDraft | null
}

export type AgentOption = {
  readonly id: string
  readonly name: string
  readonly description?: string
  /** 模式自己配置的默认模型；没有时由派发界面选默认模型。 */
  readonly model?: ModelRef
}

export type ModelOption = {
  readonly id: string
  readonly providerID: string
  readonly name: string
  readonly providerName?: string
  readonly variants: readonly string[]
}

export type DraftOptions = {
  readonly agents: readonly AgentOption[]
  readonly models: readonly ModelOption[]
  readonly defaultModel?: ModelRef
}

export type DispatchTarget = {
  readonly agent: string
  readonly model: ModelRef
}

export type DraftActionResult =
  | { readonly ok: true; readonly draft: TransferDraft | null; readonly targetSessionID?: string }
  | { readonly ok: false; readonly code: ActionErrorCode; readonly detail?: string }

export type DraftInput = {
  readonly objective: string
  readonly brief: string
  readonly stages: readonly string[]
}

export const DRAFT_TOOL_SHORT_DESCRIPTION =
  "Save a reviewed cross-session staged-goals draft for the user to dispatch in a new session."

export const DRAFT_TOOL_DESCRIPTION =
  "Save a cross-session staged-goals draft for the current session after the user has reviewed the proposed handoff brief and stages with the `pinpoint` tool. " +
  "Use it when the conversation has produced an overall objective, a handoff brief, and ordered stages (starting with stage 0, understanding and verifying the context) for a fresh execution session. " +
  "It only stores the draft for the current session; it does not create a session or start a goal. " +
  "The user chooses the target mode and model and runs the draft from the \"Set staged goals\" sidebar tab. " +
  "Refused in subagent sessions, while a goal is active, or while a staged-goal queue exists."

export const DRAFT_TOOL_INPUT = {
  type: "object",
  properties: {
    objective: {
      type: "string",
      description: "The overall goal of the plan, in the user's language.",
    },
    brief: {
      type: "string",
      description:
        "The handoff brief in Markdown for a fresh execution session: Background; Decisions made; Constraints and non-goals; Key files, paths and commands; Terms; Overall acceptance criteria; Known risks. At most " +
        MAX_BRIEF +
        " characters. Distilled from the conversation; do not list later stages.",
    },
    stages: {
      type: "array",
      minItems: 1,
      maxItems: MAX_STAGES,
      description:
        "Ordered stages for the execution session. stages[0] is stage 0: understand and verify the context without changing code. Each stage objective must be self-contained with the brief, say what to build or change and the checkable conditions that show it is done, and leave out later stages. At most " +
        MAX_STAGES +
        " stages; each objective at most " +
        MAX_OBJECTIVE +
        " characters.",
      items: {
        type: "object",
        properties: {
          objective: { type: "string" },
        },
        required: ["objective"],
        additionalProperties: false,
      },
    },
  },
  required: ["objective", "brief", "stages"],
  additionalProperties: false,
} as const

/** 点击侧栏「起草交接计划」按钮时注入当前会话的提示词。 */
export const DRAFT_PROMPT = [
  "Create a cross-session staged-goals plan from this conversation for a fresh execution session that will not see this transcript.",
  "",
  "The plan has three parts:",
  "- objective: the overall goal, in one short statement.",
  "- brief: a handoff brief that gives the fresh session the shared context it cannot recover from the workspace. Use these Markdown sections and keep them concise: Background; Decisions made; Constraints and non-goals; Key files, paths and commands; Terms; Overall acceptance criteria; Known risks. Distil this conversation; leave out discarded ideas and later-stage details.",
  "- stages: the ordered stages. Make stages[0] stage 0, \"Understand and verify the context\": it restates the task, constraints, acceptance criteria and assumptions, checks the key facts in the workspace, lists open questions or conflicts, and makes no code changes. Follow it with the implementation stages. Each stage objective must be usable with the brief alone: state what to change and the checkable conditions that show the stage is done, and leave out later-stage details. Write objectives in the user's language, at most " +
    MAX_OBJECTIVE +
    " characters each, with at most " +
    MAX_STAGES +
    " stages including stage 0.",
  "",
  "Also settle whether stage 0 must wait for the user's explicit confirmation before stage 1 begins. Ask the user during the review (a Pinpoint choice point works well). If they want confirmation, write that requirement into stage 0's objective; otherwise stage 0 completing advances to stage 1.",
  "",
  "Review the proposed plan with the user before saving it:",
  "1. Call the `pinpoint` tool with the brief and every stage as review points: one point for the brief or one per brief section, and one point per stage. Use choice points for decisions only the user can make.",
  "2. Treat annotations, answers and `Agreed` points as feedback. Unannotated `undecided` points are not approval. Revise the plan; when the revision needs another look, call `pinpoint` again with the updated plan.",
  "3. When the user is satisfied, call the `draft_staged_goals` tool (namespace `stages`, in Code Mode `tools.stages.draft_staged_goals`) with the final objective, brief and stages. It only saves a draft for this session. Do not create a session or start a goal; the user dispatches the draft from the \"Set staged goals\" sidebar tab with \"Run in new session\".",
  "",
  "Done when `draft_staged_goals` reports the draft is saved. Then tell the user the draft is ready in the \"Set staged goals\" sidebar tab.",
].join("\n")

/** 把模型参数收窄成规范化的交接计划输入，或说明哪里不能用。 */
export function readDraftInput(input: unknown): DraftInput | { readonly problem: string } {
  if (!record(input)) return { problem: "pass an object with objective, brief and stages" }

  const objective = typeof input.objective === "string" ? input.objective.trim() : ""
  if (objective === "") return { problem: "the objective is empty" }
  if (objective.length > MAX_OVERALL)
    return { problem: `the objective is longer than ${MAX_OVERALL} characters` }

  const brief = typeof input.brief === "string" ? input.brief.trim() : ""
  if (brief === "") return { problem: "the brief is empty" }
  if (brief.length > MAX_BRIEF) return { problem: `the brief is longer than ${MAX_BRIEF} characters` }

  if (!Array.isArray(input.stages)) return { problem: "stages must be an array" }
  if (input.stages.length === 0) return { problem: "stages must list at least stage 0" }
  if (input.stages.length > MAX_STAGES) return { problem: `the plan holds at most ${MAX_STAGES} stages` }

  const stages: string[] = []

  for (const [index, entry] of input.stages.entries()) {
    const value = typeof entry === "string" ? entry : record(entry) ? entry.objective : undefined
    const stage = readObjective(value)

    if (!stage) {
      return {
        problem:
          typeof value === "string" && value.trim().length > MAX_OBJECTIVE
            ? `stage ${index} is longer than ${MAX_OBJECTIVE} characters`
            : `stage ${index} has no usable objective`,
      }
    }

    stages.push(stage)
  }

  return { objective, brief, stages }
}

export function createTransferDraft(input: {
  readonly sessionID: string
  readonly directory: string
  readonly objective: string
  readonly brief: string
  readonly stages: readonly string[]
  readonly now: number
}): TransferDraft {
  return {
    sessionID: input.sessionID,
    directory: input.directory,
    objective: input.objective,
    brief: input.brief,
    stages: input.stages.map((objective, index) => ({ id: `s${index + 1}`, objective })),
    createdAt: input.now,
    updatedAt: input.now,
  }
}

/** 草稿派发到新会话时生成它的执行队列：第一个阶段是当前阶段，其余待开始。 */
export function createTransferQueue(input: {
  readonly sessionID: string
  readonly directory: string
  readonly objective: string
  readonly stages: readonly DraftStage[]
  readonly planID: string
  readonly now: number
}): Queue {
  return {
    sessionID: input.sessionID,
    directory: input.directory,
    objective: input.objective,
    status: "running",
    stages: input.stages.map((stage, index) =>
      index === 0
        ? { id: stage.id, objective: stage.objective, status: "active", startedAt: input.now }
        : { id: stage.id, objective: stage.objective, status: "pending" },
    ),
    planID: input.planID,
    createdAt: input.now,
    updatedAt: input.now,
  }
}

/** 新会话开场消息：把交接简报放在最前面，阶段 0 的目标随后交给 /goal。 */
export function briefMessage(brief: string): string {
  return [
    "Shared handoff brief for this cross-session staged plan. Use it as context for every stage.",
    "",
    brief,
  ].join("\n")
}

/** 从总目标生成新会话标题。 */
export function sessionTitleFor(objective: string): string {
  const compact = objective.replace(/\s+/g, " ").trim()
  return compact.length > 80 ? `${compact.slice(0, 79)}…` : compact
}

export function readDispatchTarget(input: unknown): DispatchTarget | { readonly problem: string } {
  if (!record(input)) return { problem: "pass an object with agent and model" }

  const agent = typeof input.agent === "string" ? input.agent.trim() : ""
  if (agent === "") return { problem: "the target agent is required" }

  if (!record(input.model)) return { problem: "the target model is required" }

  const id = typeof input.model.id === "string" ? input.model.id.trim() : ""
  const providerID = typeof input.model.providerID === "string" ? input.model.providerID.trim() : ""
  const variant = typeof input.model.variant === "string" ? input.model.variant.trim() : undefined

  if (id === "" || providerID === "") return { problem: "the target model needs providerID and id" }

  return {
    agent,
    model: variant ? { id, providerID, variant } : { id, providerID },
  }
}

/** 校验派发目标和当前可用的模式、模型是否对得上。 */
export function validateDispatchTarget(options: DraftOptions, target: DispatchTarget): string | undefined {
  if (!options.agents.some((agent) => agent.id === target.agent))
    return `the target mode "${target.agent}" is not available`

  const model = options.models.find(
    (item) => item.id === target.model.id && item.providerID === target.model.providerID,
  )

  if (!model) return `the target model "${target.model.providerID}/${target.model.id}" is not available`
  if (target.model.variant && !model.variants.includes(target.model.variant))
    return `the target model has no variant "${target.model.variant}"`

  return undefined
}

function readObjective(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined

  const objective = value.trim()
  return objective !== "" && objective.length <= MAX_OBJECTIVE ? objective : undefined
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}
