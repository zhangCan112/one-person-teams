// 队列怎么变：全是纯函数——给它当前的队列和发生的事，它给出下一个队列，以及驱动器（index.ts）接着要做的事。
// 驱动器负责落盘、把阶段的目标交给 `/goal`、通知界面。
//
// 跟随官方目标只认两条：当前阶段的 `goalID`（官方确认过这条目标），或者目标文字和当前阶段一字不差
// （刚交出去、官方还没确认的那一瞬）。别的一律不当成自己的，免得用户自己设的目标被当成阶段。

import { liveOf, type GoalState } from "./official"
import {
  ENDED_TTL_MS,
  MAX_STAGES,
  PLANNING_STALE_MS,
  SKIPPED_BY_USER,
  currentStage,
  nextPending,
  readObjective,
  revise,
  stageList,
  type Queue,
  type QueueError,
  type Stage,
} from "./stages"

/** 官方目标变了一次之后，驱动器要做的事。 */
export type Decision =
  /** 和这个队列无关。 */
  | { readonly type: "ignore" }
  /** 落盘 `queue`：当前阶段的状态、轮数、原因或者 id 变了，或者队列停下了。 */
  | { readonly type: "save"; readonly queue: Queue }
  /** 当前阶段达成了：落盘 `queue`；`objective` 有值时把它交给 `/goal`。 */
  | { readonly type: "advance"; readonly queue: Queue; readonly objective?: string }

export function onGoalChanged(queue: Queue, goal: GoalState | null, now: number): Decision {
  // 只有跟着当前阶段的队列才关心目标：规划中、失败、已结束的都不跟。
  if (queue.status !== "running" && queue.status !== "stopped") return { type: "ignore" }

  const stage = currentStage(queue)

  if (!stage) return { type: "ignore" }

  // 会话里没有目标了。只有官方确认过的那条被清除才算：刚交出去、还没确认的阶段不动。
  if (!goal) {
    return stage.goalID && queue.status === "running"
      ? { type: "save", queue: halt(queue, { code: "goal-cleared" }, now) }
      : { type: "ignore" }
  }

  // 会话里换成了别的目标（用户自己敲了 `/goal`，或者模型在两个阶段之间设了一个）。
  if (stage.goalID && goal.id !== stage.goalID) {
    return queue.status === "running"
      ? { type: "save", queue: halt(queue, { code: "goal-replaced", detail: goal.objective }, now) }
      : { type: "ignore" }
  }

  if (!stage.goalID && goal.objective !== stage.objective) return { type: "ignore" }

  if (goal.status === "complete") return reached(queue, stage, goal, now)

  // 官方确认了这条目标，或者它的状态、轮数变了：跟到阶段上。
  const stages = replace(queue.stages, stage, { ...stage, goalID: goal.id, live: liveOf(goal) })

  return { type: "save", queue: revise(queue, { stages }, now) }
}

export type SkipResult =
  /** 落盘 `queue`；`objective` 有值时把它交给 `/goal`；`clear` 为 true 时清除会话的目标。 */
  | { readonly queue: Queue; readonly objective?: string; readonly clear: boolean }
  | { readonly code: "no-queue" | "nothing-pending" }

/** 用户跳过当前阶段：下一个等待中的阶段接上；没有下一个就结束，并清掉会话里被跳过的那条目标。 */
export function skip(queue: Queue, now: number): SkipResult {
  if (queue.status !== "running" && queue.status !== "stopped") return { code: "no-queue" }

  const stage = currentStage(queue)

  if (!stage) return { code: "no-queue" }

  const skipped = revise(
    queue,
    {
      status: "running",
      stages: replace(queue.stages, stage, {
        ...stage,
        status: "skipped",
        reason: SKIPPED_BY_USER,
        endedAt: now,
        live: undefined,
      }),
    },
    now,
  )
  const pending = nextPending(skipped)

  if (!pending) return { queue: revise(skipped, { status: "done" }, now), clear: true }

  return { ...start(skipped, pending, now), clear: false }
}

/** 用户不再往下走：当前阶段的目标照旧跑，达成后不接下一个。 */
export function stop(queue: Queue, now: number): Queue {
  return queue.status === "running" ? revise(queue, { status: "stopped" }, now) : queue
}

/** 把队列停下并记下原因；当前阶段不再是会话的目标，所以去掉它的进行中状态。 */
export function halt(queue: Queue, error: QueueError, now: number): Queue {
  const stage = currentStage(queue)

  return revise(
    queue,
    { status: "stopped", error, stages: stage ? replace(queue.stages, stage, withoutLive(stage)) : queue.stages },
    now,
  )
}

export type ResumeResult =
  /** 落盘 `queue`；`objective` 有值时把它交给 `/goal`。 */
  | { readonly queue: Queue; readonly objective?: string }
  | { readonly code: "not-stopped" | "nothing-pending" | "goal-active" }

/**
 * 用户让停下的队列继续。当前阶段的目标还在就只是恢复推进；它已经没了（被清除过）就重新交出去；
 * 当前阶段已经达成过，就从下一个等待中的阶段接上。
 */
export function resume(queue: Queue, goal: GoalState | null, now: number): ResumeResult {
  if (queue.status !== "stopped") return { code: "not-stopped" }

  const running = revise(queue, { status: "running", error: undefined }, now)
  const stage = currentStage(queue)

  if (!stage) {
    const pending = nextPending(running)

    if (!pending) return { code: "nothing-pending" }
    if (queue.confirmAfterOpening && queue.stages[0]?.status === "complete")
      return { queue: revise(running, { status: "awaiting" }, now) }
    return start(running, pending, now)
  }

  const mine =
    goal &&
    goal.status !== "complete" &&
    (goal.id === stage.goalID || (!stage.goalID && goal.objective === stage.objective))

  if (mine) return { queue: running }
  if (goal && goal.status !== "complete") return { code: "goal-active" }

  return {
    queue: revise(running, { stages: replace(queue.stages, stage, withoutLive(stage)) }, now),
    objective: stage.objective,
  }
}

export type ConfirmResult =
  | { readonly queue: Queue; readonly objective?: string }
  | { readonly code: "not-awaiting" }

/** 用户在开场阶段完成后确认继续：接上下一个等待中的阶段；没有剩余阶段就结束。 */
export function confirm(queue: Queue, now: number): ConfirmResult {
  if (queue.status !== "awaiting") return { code: "not-awaiting" }

  const running = revise(queue, { status: "running", error: undefined }, now)
  const pending = nextPending(running)

  if (!pending) return { queue: revise(running, { status: "done" }, now) }

  return start(running, pending, now)
}

/** 规划成功：阶段排好，第一个阶段成为当前阶段，它的目标等着交给 `/goal`。 */
export function planSucceeded(
  queue: Queue,
  objectives: readonly string[],
  now: number,
): { readonly queue: Queue; readonly objective?: string } {
  const planned = revise(queue, { status: "running", stages: stageList(objectives), error: undefined }, now)
  const first = nextPending(planned)

  return first ? start(planned, first, now) : { queue: revise(planned, { status: "done" }, now) }
}

export function planFailed(queue: Queue, error: QueueError, now: number): Queue {
  return revise(queue, { status: "failed", error }, now)
}

/** 用户改了还没开始的阶段：整份替换，顺序以用户排的为准。已经发生过的阶段不动，排在前面。 */
export function applyPending(
  queue: Queue,
  pending: unknown,
  now: number,
): Queue | { readonly code: "invalid"; readonly detail: string } {
  if (queue.status !== "running" && queue.status !== "stopped" && queue.status !== "awaiting")
    return { code: "invalid", detail: "the queue cannot be edited now" }
  if (!Array.isArray(pending)) return { code: "invalid", detail: "pending must be an array of stages" }

  const kept = queue.stages.filter((stage) => stage.status !== "pending")

  if (kept.length + pending.length > MAX_STAGES)
    return { code: "invalid", detail: `a queue holds at most ${MAX_STAGES} stages` }

  // 已经发生过的阶段的 id 占着；还没开始的阶段整份换掉，它们用过的 id 可以被沿用。
  const taken = new Set(kept.map((stage) => stage.id))
  const stages: Stage[] = []
  let serial = queue.stages.length

  for (const [index, entry] of pending.entries()) {
    const objective = readObjective(typeof entry === "string" ? entry : field(entry, "objective"))

    if (!objective) return { code: "invalid", detail: `stage ${index + 1} has no usable objective` }

    // 沿用界面给的 id（它还没被占），否则新起一个。
    const wanted = field(entry, "id")
    let id = typeof wanted === "string" && wanted !== "" && !taken.has(wanted) ? wanted : ""

    while (id === "") {
      serial += 1
      if (!taken.has(`s${serial}`)) id = `s${serial}`
    }

    taken.add(id)
    stages.push({ id, objective, status: "pending" })
  }

  return revise(queue, { stages: [...kept, ...stages] }, now)
}

/**
 * 加载和清理时过一遍。停在 `planning` 的队列，只要这个实例一启动就说明规划器没了下文（`interrupted` 为 true），
 * 或者过了很久没动，按规划中断处理；结束了很久的队列返回 null，表示可以忘掉。`undefined` 是不用动。
 */
export function sweep(queue: Queue, now: number, interrupted: boolean): Queue | null | undefined {
  if (queue.status === "planning") {
    return interrupted || now - queue.updatedAt > PLANNING_STALE_MS ? planFailed(queue, { code: "interrupted" }, now) : undefined
  }

  if (queue.status === "running" || queue.status === "awaiting") return undefined
  return now - queue.updatedAt > ENDED_TTL_MS ? null : undefined
}

/** 把 `pending` 设为当前阶段。调用方保证队列在 `running`。 */
function start(queue: Queue, pending: Stage, now: number): { readonly queue: Queue; readonly objective: string } {
  const stages = replace(queue.stages, pending, { ...pending, status: "active", startedAt: now })

  return { queue: revise(queue, { stages }, now), objective: pending.objective }
}

/** 当前阶段达成：记下评审的理由；队列在跑就接下一个，停着的队列只记账。 */
function reached(queue: Queue, stage: Stage, goal: GoalState, now: number): Decision {
  const tracked = revise(
    queue,
    {
      stages: replace(queue.stages, stage, {
        ...stage,
        status: "complete",
        goalID: goal.id,
        reason: goal.reason,
        endedAt: now,
        live: undefined,
      }),
    },
    now,
  )

  if (tracked.status !== "running") return { type: "save", queue: tracked }

  const pending = nextPending(tracked)

  if (!pending) return { type: "save", queue: revise(tracked, { status: "done" }, now) }

  if (tracked.confirmAfterOpening && tracked.stages[0]?.id === stage.id)
    return { type: "save", queue: revise(tracked, { status: "awaiting" }, now) }

  return { type: "advance", ...start(tracked, pending, now) }
}

function withoutLive(stage: Stage): Stage {
  return { ...stage, live: undefined }
}

/** `stages` 里把 `stage`（同一个对象）换成 `next`。 */
function replace(stages: readonly Stage[], stage: Stage, next: Stage): Stage[] {
  return stages.map((item) => (item === stage ? next : item))
}

function field(value: unknown, name: string): unknown {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>)[name] : undefined
}
