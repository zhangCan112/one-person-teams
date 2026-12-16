import { describe, expect, test } from "bun:test"
import type { Context, MountedSession } from "@opencode/plugin/gui"
import { SKIPPED_BY_USER, type Queue, type Stage } from "./stages"
import type { StagesAction } from "./window-machine"
import type { StageIcons } from "./types"
import {
  executeQueueAction,
  queueActions,
  queueView,
  stageView,
  type QueueAction,
} from "./view"

const icons = {
  planning: "icon-planning",
  running: "icon-running",
  stopped: "icon-stopped",
  failed: "icon-failed",
  done: "icon-done",
  arrowDown: "icon-arrow-down",
} as unknown as StageIcons

function makeContext(translations: Record<string, string> = {}): Context {
  return {
    t: (key: string, params?: Record<string, string>) => {
      const text = translations[key] ?? key
      return params ? `${text}(${Object.values(params).join(",")})` : text
    },
  } as unknown as Context
}

function makeQueue(patch: Partial<Queue> = {}): Queue {
  return {
    sessionID: "ses_1",
    directory: "/repo",
    objective: "Build the shop",
    status: "running",
    stages: [
      { id: "s1", objective: "Stage 1", status: "active", live: { status: "active", rounds: 2, maxRounds: 50 } },
      { id: "s2", objective: "Stage 2", status: "pending" },
    ],
    planID: "p1",
    createdAt: 100,
    updatedAt: 200,
    ...patch,
  }
}

const actionShape = (actions: readonly QueueAction[]) =>
  actions.map(({ id, labelKey, variant, invoke }) => ({ id, labelKey, variant, invoke }))

describe("queueActions", () => {
  test("每个队列状态对应原有的动作顺序、文案、样式与确认策略", () => {
    expect(actionShape(queueActions(makeQueue({ status: "planning", stages: [] }), { busy: false, activeAction: undefined }))).toEqual([
      {
        id: "cancelPlanning",
        labelKey: "action.cancelPlanning",
        variant: "danger",
        invoke: { kind: "discard", confirmFirst: true },
      },
    ])

    expect(actionShape(queueActions(makeQueue(), { busy: false, activeAction: undefined }))).toEqual([
      { id: "skip", labelKey: "action.skip", variant: undefined, invoke: { kind: "run", action: { type: "skip" } } },
      { id: "stop", labelKey: "action.stop", variant: undefined, invoke: { kind: "run", action: { type: "stop" } } },
      { id: "discard", labelKey: "action.discard", variant: "danger", invoke: { kind: "discard", confirmFirst: true } },
    ])

    expect(actionShape(queueActions(makeQueue({ status: "stopped" }), { busy: false, activeAction: undefined }))).toEqual([
      { id: "resume", labelKey: "action.resume", variant: "contrast", invoke: { kind: "run", action: { type: "resume" } } },
      { id: "skip", labelKey: "action.skip", variant: undefined, invoke: { kind: "run", action: { type: "skip" } } },
      { id: "discard", labelKey: "action.discard", variant: "danger", invoke: { kind: "discard", confirmFirst: true } },
    ])

    expect(actionShape(queueActions(makeQueue({ status: "awaiting" }), { busy: false, activeAction: undefined }))).toEqual([
      { id: "confirm", labelKey: "action.confirm", variant: "contrast", invoke: { kind: "run", action: { type: "confirm" } } },
      { id: "discard", labelKey: "action.discard", variant: "danger", invoke: { kind: "discard", confirmFirst: true } },
    ])

    expect(actionShape(queueActions(makeQueue({ status: "failed" }), { busy: false, activeAction: undefined }))).toEqual([
      { id: "retry", labelKey: "action.retry", variant: "contrast", invoke: { kind: "run", action: { type: "retry" } } },
      { id: "discard", labelKey: "action.discard", variant: "danger", invoke: { kind: "discard", confirmFirst: false } },
    ])

    expect(actionShape(queueActions(makeQueue({ status: "done" }), { busy: false, activeAction: undefined }))).toEqual([
      { id: "dismiss", labelKey: "action.dismiss", variant: undefined, invoke: { kind: "discard", confirmFirst: false } },
    ])
  })

  test("没有当前阶段时不显示跳过", () => {
    const stages: Stage[] = [{ id: "s1", objective: "Stage 1", status: "complete" }]

    expect(queueActions(makeQueue({ stages }), { busy: false, activeAction: undefined }).map((action) => action.id)).toEqual([
      "stop",
      "discard",
    ])
    expect(
      queueActions(makeQueue({ status: "stopped", stages }), { busy: false, activeAction: undefined }).map(
        (action) => action.id,
      ),
    ).toEqual(["resume", "discard"])
  })

  test("忙碌时禁用所有动作，只标出正在执行的那一个", () => {
    const running = queueActions(makeQueue(), { busy: true, activeAction: "skip" })

    expect(running.every((action) => action.disabled)).toBe(true)
    expect(running.map((action) => [action.id, action.busy])).toEqual([
      ["skip", true],
      ["stop", false],
      ["discard", false],
    ])

    const discarding = queueActions(makeQueue(), { busy: true, activeAction: "discard" })
    expect(discarding.map((action) => [action.id, action.busy])).toEqual([
      ["skip", false],
      ["stop", false],
      ["discard", true],
    ])

    const cancel = queueActions(makeQueue({ status: "planning", stages: [] }), { busy: true, activeAction: "discard" })[0]
    expect(cancel).toMatchObject({ id: "cancelPlanning", disabled: true, busy: true })

    const dismiss = queueActions(makeQueue({ status: "done" }), { busy: false, activeAction: "discard" })[0]
    expect(dismiss).toMatchObject({ id: "dismiss", disabled: false, busy: true })
  })

  test("按动作的调用方式与确认策略执行", async () => {
    const calls: unknown[] = []
    const controller = {
      run: async (_session: MountedSession, action: StagesAction) => {
        calls.push(["run", action])
        return true
      },
      discard: async (_session: MountedSession, confirmFirst: boolean) => {
        calls.push(["discard", confirmFirst])
        return true
      },
    }
    const session = { key: "session" } as unknown as MountedSession
    const actions = queueActions(makeQueue(), { busy: false, activeAction: undefined })
    const skip = actions.find((action) => action.id === "skip")!
    const discard = actions.find((action) => action.id === "discard")!

    await executeQueueAction(controller, session, skip)
    await executeQueueAction(controller, session, discard)

    expect(calls).toEqual([
      ["run", { type: "skip" }],
      ["discard", true],
    ])
  })
})

describe("stageView", () => {
  const ctx = makeContext()

  test("当前阶段的进行中、暂停与等待目标派生图标、文案、轮数和原因", () => {
    const active = stageView(
      ctx,
      { id: "s1", objective: "Stage 1", status: "active", live: { status: "active", rounds: 2, maxRounds: 50, reason: "review note" } },
      1,
      icons,
    )

    expect(active).toMatchObject({
      id: "s1",
      objective: "Stage 1",
      status: "active",
      index: 1,
      active: true,
      paused: false,
      icon: icons.running,
      statusKey: "stage.active",
      waitingGoal: false,
      rounds: { used: 2, max: 50 },
      reasonText: "review note",
    })

    const paused = stageView(
      ctx,
      { id: "s1", objective: "Stage 1", status: "active", live: { status: "paused", rounds: 3, maxRounds: 50, reason: "stalled" } },
      1,
      icons,
    )

    expect(paused).toMatchObject({
      active: true,
      paused: true,
      icon: icons.stopped,
      statusKey: "stage.paused",
      waitingGoal: false,
      rounds: { used: 3, max: 50 },
      reasonText: "stalled",
    })

    const waiting = stageView(ctx, { id: "s1", objective: "Stage 1", status: "active" }, 1, icons)

    expect(waiting).toMatchObject({
      active: true,
      paused: false,
      icon: icons.running,
      statusKey: "stage.active",
      waitingGoal: true,
    })
    expect(waiting.rounds).toBeUndefined()
    expect(waiting.reasonText).toBeUndefined()
  })

  test("结束阶段保留记录的原因，服务端跳过值使用共用的常量做本地化", () => {
    const localized = makeContext({ "stage.skippedByUser": "已由用户跳过" })
    const complete = stageView(ctx, { id: "s1", objective: "Stage 1", status: "complete", reason: "tests pass" }, 2, icons)

    expect(complete).toMatchObject({
      index: 2,
      active: false,
      paused: false,
      icon: "circle-check",
      statusKey: "stage.complete",
      waitingGoal: false,
      reasonText: "tests pass",
    })
    expect(complete.rounds).toBeUndefined()

    const skipped = stageView(
      localized,
      { id: "s2", objective: "Stage 2", status: "skipped", reason: SKIPPED_BY_USER },
      3,
      icons,
    )

    expect(skipped).toMatchObject({
      icon: "circle-ban-sign",
      statusKey: "stage.skipped",
      reasonText: "已由用户跳过",
    })

    const pending = stageView(ctx, { id: "s3", objective: "Stage 3", status: "pending" }, 4, icons)
    expect(pending).toMatchObject({
      active: false,
      paused: false,
      icon: "clock",
      statusKey: "stage.pending",
      waitingGoal: false,
    })
  })
})

describe("queueView", () => {
  const ctx = makeContext({ "stage.skippedByUser": "Skipped by user" })

  test("队列状态文案、色调、进度、可编辑与阶段列表一次派生", () => {
    const running = queueView(ctx, makeQueue(), icons)

    expect(running).toMatchObject({
      status: "running",
      statusKey: "status.running",
      icon: icons.running,
      tone: undefined,
      progress: { current: 1, total: 2 },
      editable: true,
      planning: false,
      alertTone: "warning",
    })
    expect(running.stages).toHaveLength(2)
    expect(running.stages[0]).toMatchObject({
      index: 1,
      active: true,
      statusKey: "stage.active",
      rounds: { used: 2, max: 50 },
    })
    expect(running.stages[1]).toMatchObject({ index: 2, status: "pending", statusKey: "stage.pending" })

    const paused = queueView(
      ctx,
      makeQueue({
        stages: [
          { id: "s1", objective: "Stage 1", status: "active", live: { status: "paused", rounds: 1, maxRounds: 50 } },
        ],
      }),
      icons,
    )
    expect(paused).toMatchObject({
      status: "running",
      statusKey: "stage.paused",
      icon: icons.stopped,
      tone: "warning",
      editable: true,
    })

    const planning = queueView(ctx, makeQueue({ status: "planning", stages: [] }), icons)
    expect(planning).toMatchObject({
      status: "planning",
      statusKey: "status.planning",
      icon: icons.planning,
      tone: undefined,
      progress: undefined,
      editable: false,
      planning: true,
      alertTone: "warning",
    })

    const failed = queueView(ctx, makeQueue({ status: "failed", error: { code: "planning-failed" } }), icons)
    expect(failed).toMatchObject({
      status: "failed",
      statusKey: "status.failed",
      icon: icons.failed,
      tone: "danger",
      alertTone: "danger",
      editable: false,
    })

    const stopped = queueView(ctx, makeQueue({ status: "stopped" }), icons)
    expect(stopped).toMatchObject({
      statusKey: "status.stopped",
      icon: icons.stopped,
      tone: "warning",
      editable: true,
    })

    const awaiting = queueView(ctx, makeQueue({ status: "awaiting" }), icons)
    expect(awaiting).toMatchObject({
      statusKey: "status.awaiting",
      icon: icons.stopped,
      tone: "warning",
      editable: true,
    })

    const done = queueView(ctx, makeQueue({ status: "done", stages: [] }), icons)
    expect(done).toMatchObject({
      statusKey: "status.done",
      icon: icons.done,
      tone: "success",
      editable: false,
      planning: false,
    })
  })
})
