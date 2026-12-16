import { describe, expect, test } from "bun:test"
import type { GoalState } from "./official"
import {
  applyPending,
  confirm,
  onGoalChanged,
  planFailed,
  planSucceeded,
  resume,
  skip,
  stop,
  sweep,
  type Decision,
} from "./machine"
import { createQueue, type Queue, type Stage } from "./stages"

const T0 = 1_000
const objective = (n: number) => `Stage ${n}`
const objectives = (count: number) => Array.from({ length: count }, (_, index) => objective(index + 1))

/** 一个规划好、第一个阶段已经是当前阶段的队列。 */
function planned(count = 3, now = T0): Queue {
  const empty = createQueue({ sessionID: "ses_1", directory: "/repo", objective: "Build the shop", planID: "p1", now })
  return planSucceeded(empty, objectives(count), now + 1).queue
}

const stage = (queue: Queue, id: string): Stage => {
  const found = queue.stages.find((item) => item.id === id)

  if (!found) throw new Error(`no stage ${id}`)
  return found
}

/** 官方 goal 插件里这个阶段的目标。 */
const goal = (stage: Stage, patch: Partial<GoalState> = {}): GoalState => ({
  id: "g1",
  objective: stage.objective,
  status: "active",
  rounds: 0,
  maxRounds: 50,
  ...patch,
})

/** 第一个阶段已经被官方确认过的队列。 */
function bound(now = T0): Queue {
  const queue = planned(3, now)
  const decision = onGoalChanged(queue, goal(stage(queue, "s1"), { id: "g1" }), now + 2)

  if (decision.type !== "save") throw new Error("the goal change was not recorded")
  return decision.queue
}

/** `decision` 落盘的那个队列；不是落盘类决定时抛。 */
const saved = (decision: Decision): Queue => {
  if (decision.type === "ignore") throw new Error(`expected a queue, got ${decision.type}`)
  return decision.queue
}

describe("onGoalChanged", () => {
  test("官方确认了刚交出去的那条目标：记下它的 id 和进行中的状态", () => {
    const queue = planned()

    const decision = onGoalChanged(queue, goal(stage(queue, "s1"), { id: "g1", rounds: 2 }), T0 + 5)

    expect(decision.type).toBe("save")
    expect(stage(saved(decision), "s1")).toMatchObject({
      status: "active",
      goalID: "g1",
      live: { status: "active", rounds: 2, maxRounds: 50 },
    })
  })

  test("官方确认之前，会话里别的发展不关这个队列的事", () => {
    const queue = planned()

    expect(onGoalChanged(queue, { ...goal(stage(queue, "s1")), objective: "Something else" }, T0 + 5)).toEqual({
      type: "ignore",
    })
  })

  test("当前阶段达成：记下评审的理由，下一个阶段成为当前阶段，它的目标等着交出去", () => {
    const decision = onGoalChanged(bound(), goal(stage(bound(), "s1"), { status: "complete", reason: "tests pass" }), T0 + 9)

    expect(decision.type).toBe("advance")
    if (decision.type !== "advance") return

    expect(decision.objective).toBe(objective(2))
    expect(decision.queue.status).toBe("running")
    expect(decision.queue.stages.map((item) => item.status)).toEqual(["complete", "active", "pending"])
    expect(decision.queue.stages[0]).toMatchObject({ goalID: "g1", reason: "tests pass", endedAt: T0 + 9 })
    expect(decision.queue.stages[0]?.live).toBeUndefined()
    expect(decision.queue.stages[1]?.startedAt).toBe(T0 + 9)
  })

  test("confirmAfterOpening 的计划在阶段 0 达成后停在等待确认，不接阶段 1", () => {
    const queue = { ...planned(), confirmAfterOpening: true }
    const first = stage(queue, "s1")
    const confirmed = saved(onGoalChanged(queue, goal(first), T0 + 2))

    const decision = onGoalChanged(confirmed, goal(first, { status: "complete", reason: "understood" }), T0 + 9)

    expect(decision.type).toBe("save")
    expect(saved(decision).status).toBe("awaiting")
    expect(saved(decision).stages.map((item) => item.status)).toEqual(["complete", "pending", "pending"])
    expect(stage(saved(decision), "s1")).toMatchObject({ status: "complete", reason: "understood" })
  })

  test("最后一个阶段达成：队列结束", () => {
    const queue = planned(1)
    const first = stage(queue, "s1")
    const confirmed = saved(onGoalChanged(queue, goal(first), T0 + 2))

    const decision = onGoalChanged(confirmed, goal(first, { status: "complete" }), T0 + 9)

    expect(decision.type).toBe("save")
    expect(saved(decision).status).toBe("done")
    expect(saved(decision).stages.map((item) => item.status)).toEqual(["complete"])
  })

  test("目标被暂停：跟着显示暂停和原因，队列照常在跑", () => {
    const queue = bound()
    const decision = onGoalChanged(queue, goal(stage(queue, "s1"), { status: "paused", rounds: 7, reason: "stalled" }), T0 + 5)

    expect(decision.type).toBe("save")
    expect(saved(decision).status).toBe("running")
    expect(stage(saved(decision), "s1").live).toEqual({ status: "paused", rounds: 7, maxRounds: 50, reason: "stalled" })
  })

  test("目标被清除：队列停下，记下原因", () => {
    const decision = onGoalChanged(bound(), null, T0 + 5)

    expect(decision.type).toBe("save")
    expect(saved(decision).status).toBe("stopped")
    expect(saved(decision).error?.code).toBe("goal-cleared")
    expect(stage(saved(decision), "s1")).toMatchObject({ status: "active", goalID: "g1" })
    expect(stage(saved(decision), "s1").live).toBeUndefined()
  })

  test("用户自己换了目标：队列停下，不把它当成阶段", () => {
    const queue = bound()
    const decision = onGoalChanged(queue, { ...goal(stage(queue, "s1"), { id: "g9" }), objective: "Write the docs" }, T0 + 5)

    expect(saved(decision).status).toBe("stopped")
    expect(saved(decision).error).toEqual({ code: "goal-replaced", detail: "Write the docs" })
    expect(saved(decision).stages.map((item) => item.status)).toEqual(["active", "pending", "pending"])
  })

  test("停下的队列只记账：当前阶段达成时记下，但不接下一个", () => {
    const queue = stop(bound(), T0 + 4)

    const decision = onGoalChanged(queue, goal(stage(queue, "s1"), { status: "complete" }), T0 + 9)

    expect(decision.type).toBe("save")
    expect(saved(decision).status).toBe("stopped")
    expect(saved(decision).stages.map((item) => item.status)).toEqual(["complete", "pending", "pending"])
  })

  test("停下的队列不理会会话里换上的别的目标", () => {
    const queue = stop(bound(), T0 + 4)

    expect(onGoalChanged(queue, { ...goal(stage(queue, "s1"), { id: "g9" }), objective: "Write the docs" }, T0 + 5)).toEqual({
      type: "ignore",
    })
  })

  test("推进之后，用户把已达成的那条目标关掉，不关队列的事", () => {
    const queue = bound()
    const advanced = saved(onGoalChanged(queue, goal(stage(queue, "s1"), { status: "complete" }), T0 + 9))

    expect(onGoalChanged(advanced, null, T0 + 20)).toEqual({ type: "ignore" })
  })

  test("停下的队列在阶段 0 达成后继续推进时也要先等确认", () => {
    const queue = { ...planned(), confirmAfterOpening: true }
    const first = stage(queue, "s1")
    const stopped = stop(saved(onGoalChanged(queue, goal(first), T0 + 2)), T0 + 3)
    const finished = saved(onGoalChanged(stopped, goal(first, { status: "complete" }), T0 + 9))

    const resumed = resume(finished, null, T0 + 10)

    expect(resumed).toMatchObject({ queue: { status: "awaiting" } })
    expect("objective" in resumed).toBe(false)
  })

  test("规划中、规划失败、已结束的队列不跟目标", () => {
    const empty = createQueue({ sessionID: "ses_1", directory: "", objective: "x", planID: "p", now: T0 })
    const failed = planFailed(empty, { code: "planning-failed" }, T0 + 1)
    const done = planned(1)
    const first = stage(done, "s1")
    const finished = saved(
      onGoalChanged(
        saved(onGoalChanged(done, goal(first), T0 + 2)),
        goal(first, { status: "complete" }),
        T0 + 3,
      ),
    )

    for (const queue of [empty, failed, finished]) {
      expect(onGoalChanged(queue, null, T0 + 5)).toEqual({ type: "ignore" })
      expect(onGoalChanged(queue, goal(first), T0 + 5)).toEqual({ type: "ignore" })
    }
  })
})

describe("confirm", () => {
  test("等待确认的队列在确认后接上下一个阶段并交出它的目标", () => {
    const awaited: Queue = { ...planned(), status: "awaiting", stages: [
      { id: "s1", objective: objective(1), status: "complete", reason: "understood" },
      { id: "s2", objective: objective(2), status: "pending" },
      { id: "s3", objective: objective(3), status: "pending" },
    ] }

    const next = confirm(awaited, T0 + 20)

    expect(next).toMatchObject({ objective: objective(2), queue: { status: "running" } })
    if ("code" in next) return
    expect(next.queue.stages.map((item) => item.status)).toEqual(["complete", "active", "pending"])
  })

  test("不是等待确认的队列拒绝确认；只剩阶段 0 时确认即结束", () => {
    expect(confirm(planned(), T0 + 20)).toEqual({ code: "not-awaiting" })

    const only: Queue = {
      ...planned(1),
      status: "awaiting",
      stages: [{ id: "s1", objective: objective(1), status: "complete" }],
    }

    expect(confirm(only, T0 + 20)).toEqual({ queue: expect.objectContaining({ status: "done" }) })
  })

  test("等待确认时也可以改待开始阶段", () => {
    const awaited: Queue = {
      ...planned(),
      status: "awaiting",
      stages: [
        { id: "s1", objective: objective(1), status: "complete" },
        { id: "s2", objective: objective(2), status: "pending" },
        { id: "s3", objective: objective(3), status: "pending" },
      ],
    }

    const next = applyPending(awaited, ["New stage"], T0 + 21)

    expect(next).toMatchObject({ status: "awaiting", stages: [{ id: "s1", status: "complete" }, { objective: "New stage", status: "pending" }] })
  })
})

describe("skip", () => {
  test("跳过当前阶段：记下原因，下一个阶段接上", () => {
    const next = skip(bound(), T0 + 5)

    expect("objective" in next && next.objective).toBe(objective(2))
    expect("queue" in next && next.queue.status).toBe("running")
    expect("queue" in next && next.clear).toBe(false)
    expect("queue" in next && next.queue.stages.map((item) => item.status)).toEqual(["skipped", "active", "pending"])
    expect("queue" in next && next.queue.stages[0]).toMatchObject({ reason: "skipped by the user", endedAt: T0 + 5 })
  })

  test("跳过最后一个阶段：队列结束，并要清除会话里被跳过的那条目标", () => {
    const queue = planned(1)

    const next = skip(queue, T0 + 5)

    expect(next).toMatchObject({ clear: true })
    expect("objective" in next).toBe(false)
    expect(next).toMatchObject({ queue: { status: "done" } })
  })

  test("没有当前阶段的队列无从跳过", () => {
    const queue = planned(1)
    const first = stage(queue, "s1")
    const finished = saved(
      onGoalChanged(
        saved(onGoalChanged(queue, goal(first), T0 + 2)),
        goal(first, { status: "complete" }),
        T0 + 3,
      ),
    )

    expect(skip(finished, T0 + 5)).toEqual({ code: "no-queue" })
  })
})

describe("stop and resume", () => {
  test("停下：队列不再往下走，当前阶段照旧", () => {
    const queue = stop(bound(), T0 + 4)

    expect(queue.status).toBe("stopped")
    expect(stage(queue, "s1").status).toBe("active")
    expect(stop(queue, T0 + 5)).toBe(queue)
  })

  test("继续：当前阶段的目标还在，就只是恢复推进", () => {
    const queue = stop(bound(), T0 + 4)

    const next = resume(queue, goal(stage(queue, "s1"), { status: "paused" }), T0 + 9)

    expect(next).toMatchObject({ queue: { status: "running" } })
    expect("objective" in next).toBe(false)
  })

  test("继续：当前阶段的目标被清除过，重新交出去", () => {
    const queue = stop(bound(), T0 + 4)

    expect(resume(queue, null, T0 + 9)).toMatchObject({ objective: objective(1), queue: { status: "running" } })
  })

  test("继续：会话里有别的目标在进行，拒绝", () => {
    const queue = stop(bound(), T0 + 4)

    expect(resume(queue, { ...goal(stage(queue, "s1"), { id: "g9" }), objective: "Write the docs" }, T0 + 9)).toEqual({
      code: "goal-active",
    })
  })

  test("继续：当前阶段在停下期间达成过，从下一个接上", () => {
    const queue = stop(bound(), T0 + 4)
    const tracked = saved(onGoalChanged(queue, goal(stage(queue, "s1"), { status: "complete" }), T0 + 6))

    expect(resume(tracked, null, T0 + 9)).toMatchObject({ objective: objective(2), queue: { status: "running" } })
  })

  test("继续：已经达成的官方目标不算在进行中", () => {
    const queue = stop(bound(), T0 + 4)
    const other = { ...goal(stage(queue, "s1"), { id: "g9", status: "complete" as const }), objective: "Write the docs" }

    expect(resume(queue, other, T0 + 9)).toMatchObject({ objective: objective(1) })
  })

  test("不是停下的队列谈不上继续", () => {
    expect(resume(bound(), null, T0 + 9)).toEqual({ code: "not-stopped" })
  })
})

describe("applyPending", () => {
  test("整份替换还没开始的阶段，顺序以给的为准；已经发生过的排在前面不动", () => {
    const queue = bound()
    const advanced = saved(onGoalChanged(queue, goal(stage(queue, "s1"), { status: "complete" }), T0 + 9))

    const next = applyPending(
      advanced,
      [
        { id: "s3", objective: "Stage three, edited" },
        { id: "", objective: "A new stage" },
        { id: "s2", objective: "Stage two, edited" },
      ],
      T0 + 20,
    )

    expect(next).toMatchObject({
      status: "running",
      stages: [
        { id: "s1", status: "complete" },
        { id: "s2", status: "active", objective: objective(2) },
        { id: "s3", objective: "Stage three, edited" },
        { id: "s4", objective: "A new stage" },
        { id: "s5", objective: "Stage two, edited" },
      ],
    })
  })

  test("清空还没开始的阶段是可以的", () => {
    const next = applyPending(bound(), [], T0 + 20)

    expect(next).toMatchObject({ stages: [{ id: "s1", status: "active" }] })
  })

  test("总数超过上限、阶段没有可用目标、入参不是数组，都不改", () => {
    const queue = bound()
    const tooMany = Array.from({ length: 12 }, () => ({ objective: "x" }))

    expect(applyPending(queue, tooMany, T0 + 20)).toMatchObject({ code: "invalid" })
    expect(applyPending(queue, [{ objective: "  " }], T0 + 20)).toMatchObject({ code: "invalid" })
    expect(applyPending(queue, "x", T0 + 20)).toMatchObject({ code: "invalid" })
  })

  test("规划中和已结束的队列不能改", () => {
    const empty = createQueue({ sessionID: "ses_1", directory: "", objective: "x", planID: "p", now: T0 })

    expect(applyPending(empty, [], T0 + 20)).toMatchObject({ code: "invalid" })
  })
})

describe("sweep", () => {
  const empty = createQueue({ sessionID: "ses_1", directory: "", objective: "x", planID: "p", now: T0 })

  test("实例刚启动：停在规划中的队列，规划器已经没了", () => {
    expect(sweep(empty, T0 + 1, true)).toMatchObject({ status: "failed", error: { code: "interrupted" } })
  })

  test("别处正在规划的队列，只要还新就不管；很久没动才当中断", () => {
    expect(sweep(empty, T0 + 1, false)).toBeUndefined()
    expect(sweep(empty, T0 + 11 * 60_000, false)).toMatchObject({ status: "failed", error: { code: "interrupted" } })
  })

  test("进行中的队列一直留着；结束了很久的才忘掉", () => {
    expect(sweep(planned(), T0 + 400 * 24 * 3_600_000, true)).toBeUndefined()
    expect(sweep(stop(planned(), T0 + 2), T0 + 31 * 24 * 3_600_000, true)).toBeNull()
    expect(sweep(stop(planned(), T0 + 2), T0 + 29 * 24 * 3_600_000, true)).toBeUndefined()
  })
})
