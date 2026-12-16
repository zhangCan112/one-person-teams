// 阶段目标的形状和两半共用的规则：队列和阶段是什么、上限、界面要用的选择器。不碰 SDK、存储和网络，
// GUI 那一半的构建产物可以原样带上它。

/** 官方 `/goal` 给目标定的长度上限。每个阶段的目标原样交给它。 */
export const MAX_OBJECTIVE = 4_000

/** 用户写的总目标的上限，规划器按它拆分。 */
export const MAX_OVERALL = 8_000

export const MAX_STAGES = 12

/** 用户跳过阶段时写进 `reason` 的固定值；服务端写入，界面按它显示本地化文案。 */
export const SKIPPED_BY_USER = "skipped by the user"

/** 停在 `planning` 超过这么久，说明规划器没了下文（实例重载或被回收），按规划失败处理。 */
export const PLANNING_STALE_MS = 10 * 60_000

/** 已经结束的队列保留这么久，之后清掉。 */
export const ENDED_TTL_MS = 30 * 24 * 3_600_000

export type StageStatus = "pending" | "active" | "complete" | "skipped"

/** 一个阶段。它是会话的当前目标期间，`live` 跟着官方目标走。 */
export type Stage = {
  readonly id: string
  readonly objective: string
  readonly status: StageStatus
  /** 会话接下这个阶段之后，官方目标的 id。 */
  readonly goalID?: string
  /** 目标达成时评审给的理由；被跳过时写为什么跳过。 */
  readonly reason?: string
  readonly startedAt?: number
  readonly endedAt?: number
  readonly live?: Live
}

/** 阶段是会话目标期间，官方目标的状态。 */
export type Live = {
  readonly status: "active" | "paused"
  readonly rounds: number
  readonly maxRounds: number
  /** 官方目标最近一次变化的原因：评审的意见，或者是什么让它暂停。 */
  readonly reason?: string
}

/**
 * - `planning`：侧通道正在拆分总目标。
 * - `running`：有一个阶段是会话的目标，评审判定达成后自动接下一个。
 * - `stopped`：还跟着当前阶段，但不再往下走：用户停的，或者目标被清除、被替换。
 * - `awaiting`：开场阶段已达成，按计划等用户确认后才进入下一阶段。
 * - `failed`：规划没成功，`error` 说明原因。
 * - `done`：每个阶段都已达成或跳过。
 */
export type QueueStatus = "planning" | "running" | "stopped" | "awaiting" | "failed" | "done"

export type QueueErrorCode =
  /** 规划器的回复读不出来，或者它没答上来。 */
  | "planning-failed"
  /** 规划没跑完：实例重载或被回收。 */
  | "interrupted"
  /** 当前阶段的目标被清除了。 */
  | "goal-cleared"
  /** 会话里换成了别的目标。 */
  | "goal-replaced"
  /** `/goal` 没有收下这个阶段的目标。 */
  | "goal-refused"

export type QueueError = { readonly code: QueueErrorCode; readonly detail?: string }

export type Queue = {
  readonly sessionID: string
  /** 规划时这个会话所在的目录。 */
  readonly directory: string
  readonly objective: string
  readonly status: QueueStatus
  readonly stages: readonly Stage[]
  readonly error?: QueueError
  /** 每次重新规划都会变：迟到的规划器结果对不上号，就覆盖不了更新的队列。 */
  readonly planID: string
  /** 开场阶段达成后是否要等用户确认才进入下一阶段；跨会话交接计划按评审约定设置。 */
  readonly confirmAfterOpening?: boolean
  readonly createdAt: number
  readonly updatedAt: number
}

export type ActionErrorCode =
  /** 子会话不能带阶段目标。 */
  | "subagent"
  /** 会话里已经有一个别的目标。 */
  | "goal-active"
  /** 这个会话已经有一个队列在规划或进行中。 */
  | "queue-active"
  | "no-queue"
  /** 只有停下的队列能继续。 */
  | "not-stopped"
  /** 只有等待确认的队列能确认继续。 */
  | "not-awaiting"
  /** 没有可以接上去的阶段了。 */
  | "nothing-pending"
  /** 当前会话没有可派发的跨会话交接计划草稿。 */
  | "no-draft"
  /** 这份草稿已经派发到新会话了。 */
  | "already-dispatched"
  | "invalid"
  | "internal"

/** 界面每做一个动作拿到的回答：成功时带上最新的队列（清除之后是 null）。 */
export type ActionResult =
  | { readonly ok: true; readonly queue: Queue | null }
  | { readonly ok: false; readonly code: ActionErrorCode; readonly detail?: string }

export function createQueue(input: {
  readonly sessionID: string
  readonly directory: string
  readonly objective: string
  readonly planID: string
  readonly now: number
}): Queue {
  return {
    sessionID: input.sessionID,
    directory: input.directory,
    objective: input.objective,
    status: "planning",
    stages: [],
    planID: input.planID,
    createdAt: input.now,
    updatedAt: input.now,
  }
}

/** 队列改了一次。 */
export function revise(queue: Queue, patch: Partial<Omit<Queue, "sessionID" | "createdAt">>, now: number): Queue {
  return { ...queue, ...patch, updatedAt: now }
}

/** 一次拆分出来的目标清单 → 按顺序排好的、等待中的阶段。 */
export function stageList(objectives: readonly string[]): Stage[] {
  return objectives.map((objective, index) => ({ id: `s${index + 1}`, objective, status: "pending" }))
}

/** 目标文字是否可用：非空，不超过上限。返回裁掉首尾空白的文字，不可用返回 undefined。 */
export function readObjective(value: unknown, max = MAX_OBJECTIVE): string | undefined {
  if (typeof value !== "string") return undefined
  const objective = value.trim()
  return objective !== "" && objective.length <= max ? objective : undefined
}

/** 当前阶段：状态是 `active` 的那一个，至多一个。 */
export function currentStage(queue: Queue): Stage | undefined {
  return queue.stages.find((stage) => stage.status === "active")
}

/** 下一个等待中的阶段。 */
export function nextPending(queue: Queue): Stage | undefined {
  return queue.stages.find((stage) => stage.status === "pending")
}

/** 队列走到了哪：当前阶段在全部阶段里排第几（从 1 数），以及阶段总数。还没有阶段时没有进度。 */
export function progress(queue: Queue): { readonly current: number; readonly total: number } | undefined {
  const total = queue.stages.length
  if (total === 0) return undefined

  const active = queue.stages.findIndex((stage) => stage.status === "active")
  const pending = queue.stages.findIndex((stage) => stage.status === "pending")

  return { current: active !== -1 ? active + 1 : pending !== -1 ? pending + 1 : total, total }
}
