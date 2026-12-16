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
  /** 开场阶段达成后是否要停下来等用户明确确认。 */
  readonly confirmAfterOpening: boolean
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
  readonly confirmAfterOpening: boolean
}

export const DRAFT_TOOL_SHORT_DESCRIPTION =
  "Save a reviewed cross-session staged-goals draft for the user to dispatch in a new session."

export const DRAFT_TOOL_DESCRIPTION =
  "Save a cross-session staged-goals draft for the current session once the user has agreed on a plan for a fresh execution session. " +
  "The draft carries a handoff brief (the shared background a fresh session cannot recover from this conversation) and the ordered stage goals for that session. " +
  "Write stage objectives without stage numbers or references to other stages; the execution session sees only the brief and one current stage goal at a time. " +
  "It only stores the draft for the current session; it does not create a session or start a goal. " +
  "The user chooses the target mode and model and runs the draft from the \"Set staged goals\" sidebar tab. " +
  "Pass confirmAfterOpening with the user's answer about whether the queue should pause after the first stage for their explicit confirmation. " +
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
        "The handoff brief for the fresh execution session: the shared background it needs because it cannot see this conversation. At most " +
        MAX_BRIEF +
        " characters.",
    },
    stages: {
      type: "array",
      minItems: 1,
      maxItems: MAX_STAGES,
      description:
        "Ordered stage goals for the execution session; the first item is the first stage to run. Each objective is a standalone goal without stage numbers, ordinals, or references to other stages; order is carried only by this array. The execution session sees only the brief and the current stage objective at a time. At most " +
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
    confirmAfterOpening: {
      type: "boolean",
      description:
        "Whether the queue pauses after the first stage until the user explicitly confirms before continuing. Ask the user during planning and pass their answer.",
    },
  },
  required: ["objective", "brief", "stages", "confirmAfterOpening"],
  additionalProperties: false,
} as const

/** 点击侧栏「起草交接计划」按钮时注入当前会话的提示词。 */
export const DRAFT_PROMPT = [
  "Turn the current conversation into a cross-session staged-goals plan for a fresh execution session that will not see this transcript.",
  "",
  "Work out the plan with the user in the conversation. You know how to plan staged work; keep the discussion open and let the user shape what the stages are and how the plan is organized.",
  "",
  "When you and the user have settled the plan, save it with the `draft_staged_goals` tool (namespace `stages`, in Code Mode `tools.stages.draft_staged_goals`) as a draft for this session:",
  "- objective: the overall goal.",
  "- brief: the handoff brief — the shared background the fresh session needs because it cannot see this conversation.",
  "- stages: the ordered stage goals for the execution session.",
  "- confirmAfterOpening: whether the queue should pause after the first stage for the user's explicit confirmation before continuing. Ask the user and record their answer.",
  "",
  "The execution session will see the brief and only the current stage goal at a time. Write stage objectives as standalone goals without stage numbers or references to other stages; order is carried by the stages array and the sidebar.",
  "",
  "You may use the `pinpoint` tool during the discussion or to let the user review the proposed brief and stages before saving. The tool only saves the draft for this session: it does not create a new session or start a goal. The user dispatches the draft from the \"Set staged goals\" sidebar tab with \"Run in new session\".",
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
  if (input.stages.length === 0) return { problem: "stages must list at least one stage" }
  if (input.stages.length > MAX_STAGES) return { problem: `the plan holds at most ${MAX_STAGES} stages` }

  if (typeof input.confirmAfterOpening !== "boolean") return { problem: "pass confirmAfterOpening as true or false" }

  const stages: string[] = []

  for (const [index, entry] of input.stages.entries()) {
    const value = typeof entry === "string" ? entry : record(entry) ? entry.objective : undefined
    const stage = readObjective(value)

    if (!stage) {
      return {
        problem:
          typeof value === "string" && value.trim().length > MAX_OBJECTIVE
            ? `stage ${index + 1} is longer than ${MAX_OBJECTIVE} characters`
            : `stage ${index + 1} has no usable objective`,
      }
    }

    stages.push(stage)
  }

  return { objective, brief, stages, confirmAfterOpening: input.confirmAfterOpening }
}

export function createTransferDraft(input: {
  readonly sessionID: string
  readonly directory: string
  readonly objective: string
  readonly brief: string
  readonly stages: readonly string[]
  readonly confirmAfterOpening: boolean
  readonly now: number
}): TransferDraft {
  return {
    sessionID: input.sessionID,
    directory: input.directory,
    objective: input.objective,
    brief: input.brief,
    stages: input.stages.map((objective, index) => ({ id: `s${index + 1}`, objective })),
    confirmAfterOpening: input.confirmAfterOpening,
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
  readonly confirmAfterOpening: boolean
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
    ...(input.confirmAfterOpening ? { confirmAfterOpening: true } : {}),
    createdAt: input.now,
    updatedAt: input.now,
  }
}

/** 新会话开场消息：把交接简报放在最前面，开场阶段的目标随后交给 /goal。 */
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
