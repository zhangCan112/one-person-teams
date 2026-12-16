// 界面共用的动作与视图模型：队列状态到可用动作、忙碌与禁用、确认策略、状态文案、警示色调与阶段展示规则
// 都在这里派生。panel.tsx 与 pill.tsx 只消费这些结果，不再各自按队列/阶段状态分支。
import type { ComposerPillTone, ComposerPillView, Context, IconName, MountedSession } from "@opencode/plugin/gui"
import {
  SKIPPED_BY_USER,
  currentStage,
  progress,
  type Queue,
  type QueueError,
  type QueueStatus,
  type Stage,
} from "./stages"
import type { ActionFailure, StagesAction } from "./window-machine"
import type { StageIcons, StagesController } from "./types"

export type QueueMeta = {
  readonly statusKey: string
  readonly icon: IconName
  readonly tone?: ComposerPillTone
}

/** 队列状态对应的标签 key、图标和色调。 */
export function queueStatusMeta(queue: Queue, icons: StageIcons): QueueMeta {
  if (queue.status === "planning") return { statusKey: "status.planning", icon: icons.planning }
  if (queue.status === "awaiting") return { statusKey: "status.awaiting", icon: icons.stopped, tone: "warning" }
  if (queue.status === "stopped") return { statusKey: "status.stopped", icon: icons.stopped, tone: "warning" }
  if (queue.status === "failed") return { statusKey: "status.failed", icon: icons.failed, tone: "danger" }
  if (queue.status === "done") return { statusKey: "status.done", icon: icons.done, tone: "success" }

  const active = currentStage(queue)

  if (active?.live?.status === "paused") return { statusKey: "stage.paused", icon: icons.stopped, tone: "warning" }

  return { statusKey: "status.running", icon: icons.running }
}

export type QueueActionVariant = "danger" | "contrast"

type QueueRunAction = Extract<StagesAction, { type: "skip" | "stop" | "resume" | "confirm" | "retry" }>

/** 队列动作的一个按钮：文案、样式、忙碌/禁用和确认策略都由这里决定。 */
export type QueueAction =
  | {
      readonly id: "skip" | "stop" | "resume" | "confirm" | "retry"
      readonly labelKey: string
      readonly variant?: QueueActionVariant
      readonly busyKey: "skip" | "stop" | "resume" | "confirm" | "retry"
      readonly disabled: boolean
      readonly busy: boolean
      readonly invoke: { readonly kind: "run"; readonly action: QueueRunAction }
    }
  | {
      readonly id: "cancelPlanning" | "discard" | "dismiss"
      readonly labelKey: string
      readonly variant?: QueueActionVariant
      readonly busyKey: "discard"
      readonly disabled: boolean
      readonly busy: boolean
      readonly invoke: { readonly kind: "discard"; readonly confirmFirst: boolean }
    }

/**
 * 队列当前状态可用的动作，按界面顺序排列。
 * `busy` 禁用所有动作；`activeAction` 标出正在执行的那一个（取消规划、清除、关闭都对应 discard）。
 */
export function queueActions(
  queue: Queue,
  input: { readonly busy: boolean; readonly activeAction: StagesAction["type"] | undefined },
): readonly QueueAction[] {
  const isBusy = (key: StagesAction["type"]) => input.activeAction === key
  const base = { disabled: input.busy }

  if (queue.status === "planning")
    return [
      {
        id: "cancelPlanning",
        labelKey: "action.cancelPlanning",
        variant: "danger",
        busyKey: "discard",
        ...base,
        busy: isBusy("discard"),
        invoke: { kind: "discard", confirmFirst: true },
      },
    ]

  if (queue.status === "running") {
    const actions: QueueAction[] = []

    if (currentStage(queue))
      actions.push({
        id: "skip",
        labelKey: "action.skip",
        busyKey: "skip",
        ...base,
        busy: isBusy("skip"),
        invoke: { kind: "run", action: { type: "skip" } },
      })

    actions.push(
      {
        id: "stop",
        labelKey: "action.stop",
        busyKey: "stop",
        ...base,
        busy: isBusy("stop"),
        invoke: { kind: "run", action: { type: "stop" } },
      },
      {
        id: "discard",
        labelKey: "action.discard",
        variant: "danger",
        busyKey: "discard",
        ...base,
        busy: isBusy("discard"),
        invoke: { kind: "discard", confirmFirst: true },
      },
    )
    return actions
  }

  if (queue.status === "awaiting")
    return [
      {
        id: "confirm",
        labelKey: "action.confirm",
        variant: "contrast",
        busyKey: "confirm",
        ...base,
        busy: isBusy("confirm"),
        invoke: { kind: "run", action: { type: "confirm" } },
      },
      {
        id: "discard",
        labelKey: "action.discard",
        variant: "danger",
        busyKey: "discard",
        ...base,
        busy: isBusy("discard"),
        invoke: { kind: "discard", confirmFirst: true },
      },
    ]

  if (queue.status === "stopped") {
    const actions: QueueAction[] = [
      {
        id: "resume",
        labelKey: "action.resume",
        variant: "contrast",
        busyKey: "resume",
        ...base,
        busy: isBusy("resume"),
        invoke: { kind: "run", action: { type: "resume" } },
      },
    ]

    if (currentStage(queue))
      actions.push({
        id: "skip",
        labelKey: "action.skip",
        busyKey: "skip",
        ...base,
        busy: isBusy("skip"),
        invoke: { kind: "run", action: { type: "skip" } },
      })

    actions.push({
      id: "discard",
      labelKey: "action.discard",
      variant: "danger",
      busyKey: "discard",
      ...base,
      busy: isBusy("discard"),
      invoke: { kind: "discard", confirmFirst: true },
    })
    return actions
  }

  if (queue.status === "failed")
    return [
      {
        id: "retry",
        labelKey: "action.retry",
        variant: "contrast",
        busyKey: "retry",
        ...base,
        busy: isBusy("retry"),
        invoke: { kind: "run", action: { type: "retry" } },
      },
      {
        id: "discard",
        labelKey: "action.discard",
        variant: "danger",
        busyKey: "discard",
        ...base,
        busy: isBusy("discard"),
        invoke: { kind: "discard", confirmFirst: false },
      },
    ]

  return [
    {
      id: "dismiss",
      labelKey: "action.dismiss",
      busyKey: "discard",
      ...base,
      busy: isBusy("discard"),
      invoke: { kind: "discard", confirmFirst: false },
    },
  ]
}

/** 按动作的确认策略与调用方式执行它；panel 与 pill 共用同一个入口。 */
export function executeQueueAction(
  controller: Pick<StagesController, "run" | "discard">,
  session: MountedSession,
  action: QueueAction,
): Promise<boolean> {
  return action.invoke.kind === "discard"
    ? controller.discard(session, action.invoke.confirmFirst)
    : controller.run(session, action.invoke.action)
}

/** 输入框上方胶囊展示的内容。 */
export function pillView(ctx: Context, queue: Queue, icons: StageIcons): ComposerPillView {
  const step = progress(queue)

  if (queue.status === "planning") {
    return { label: ctx.t("pill.planning"), icon: icons.planning, title: ctx.t("pill.title") }
  }

  if (queue.status === "failed") {
    return { label: ctx.t("pill.failed"), icon: icons.failed, tone: "danger", title: ctx.t("pill.title") }
  }

  if (queue.status === "done") {
    const label = step
      ? ctx.t("pill.done", { total: step.total })
      : ctx.t("status.done")

    return { label, icon: icons.done, tone: "success", title: ctx.t("pill.title") }
  }

  if (queue.status === "awaiting") {
    return { label: ctx.t("pill.awaiting"), icon: icons.stopped, tone: "warning", title: ctx.t("pill.title") }
  }

  if (queue.status === "stopped") {
    const label = step
      ? ctx.t("pill.stageStopped", { current: step.current, total: step.total })
      : ctx.t("pill.stopped")

    return { label, icon: icons.stopped, tone: "warning", title: ctx.t("pill.title") }
  }

  const active = currentStage(queue)
  const paused = active?.live?.status === "paused"

  if (step) {
    return {
      label: ctx.t(paused ? "pill.stagePaused" : "pill.stage", { current: step.current, total: step.total }),
      icon: paused ? icons.stopped : icons.running,
      tone: paused ? "warning" : undefined,
      title: ctx.t("pill.title"),
    }
  }

  return { label: ctx.t("status.running"), icon: icons.running, title: ctx.t("pill.title") }
}

/** 单个阶段行的状态图标。 */
export function stageStatusIcon(stage: Stage, icons: StageIcons): IconName {
  if (stage.status === "complete") return "circle-check"
  if (stage.status === "skipped") return "circle-ban-sign"
  if (stage.status === "active") return stage.live?.status === "paused" ? icons.stopped : icons.running

  return "clock"
}

/** 单个阶段的状态标签 key。 */
export function stageStatusKey(stage: Stage): string {
  if (stage.status === "active" && stage.live?.status === "paused") return "stage.paused"

  return `stage.${stage.status}`
}

/** 阶段结束后记录的原因（对服务端固定英文短语做本地化）。 */
export function stageReasonText(ctx: Context, stage: Stage): string | undefined {
  if (!stage.reason) return undefined

  return stage.reason === SKIPPED_BY_USER ? ctx.t("stage.skippedByUser") : stage.reason
}

/** 单个阶段的展示模型：状态图标/文案、暂停/等待目标、轮数与原因都由这里派生。 */
export type StageView = {
  readonly id: string
  readonly objective: string
  readonly status: Stage["status"]
  readonly index: number
  readonly active: boolean
  readonly paused: boolean
  readonly icon: IconName
  readonly statusKey: string
  readonly waitingGoal: boolean
  readonly rounds?: { readonly used: number; readonly max: number }
  readonly reasonText?: string
}

export function stageView(ctx: Context, stage: Stage, index: number, icons: StageIcons): StageView {
  const active = stage.status === "active"
  const live = active ? stage.live : undefined

  return {
    id: stage.id,
    objective: stage.objective,
    status: stage.status,
    index,
    active,
    paused: live?.status === "paused",
    icon: stageStatusIcon(stage, icons),
    statusKey: stageStatusKey(stage),
    waitingGoal: active && live === undefined,
    rounds: live ? { used: live.rounds, max: live.maxRounds } : undefined,
    reasonText: active ? live?.reason : stageReasonText(ctx, stage),
  }
}

/** 队列页签与弹出层共用的视图模型。 */
export type QueueView = {
  readonly status: QueueStatus
  readonly statusKey: string
  readonly icon: IconName
  readonly tone?: ComposerPillTone
  readonly progress: { readonly current: number; readonly total: number } | undefined
  readonly editable: boolean
  readonly planning: boolean
  readonly alertTone: "danger" | "warning"
  readonly stages: readonly StageView[]
}

export function queueView(ctx: Context, queue: Queue, icons: StageIcons): QueueView {
  const meta = queueStatusMeta(queue, icons)

  return {
    status: queue.status,
    statusKey: meta.statusKey,
    icon: meta.icon,
    tone: meta.tone,
    progress: progress(queue),
    editable: queue.status === "running" || queue.status === "stopped" || queue.status === "awaiting",
    planning: queue.status === "planning",
    alertTone: queue.status === "failed" ? "danger" : "warning",
    stages: queue.stages.map((stage, index) => stageView(ctx, stage, index + 1, icons)),
  }
}

/** 队列异常提示文案。 */
export function queueErrorText(ctx: Context, error: QueueError): string {
  return ctx.t(`queueError.${error.code}`)
}

/** 动作失败后的 toast 描述。 */
export function actionFailureText(ctx: Context, failure: ActionFailure): string {
  const base = ctx.t(`error.${failure.code}`)

  if (failure.detail && (failure.code === "invalid" || failure.code === "internal" || failure.code === "transport")) {
    return `${base} (${failure.detail})`
  }

  return base
}
