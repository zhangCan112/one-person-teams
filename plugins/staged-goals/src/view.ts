// 纯视图派生函数：把队列/阶段状态映射成胶囊文案、图标、色调和本地化错误文本。
import type { ComposerPillTone, ComposerPillView, Context, IconName } from "@opencode/plugin/gui"
import { currentStage, progress, type Queue, type QueueError, type Stage } from "./stages"
import type { ActionFailure } from "./window-machine"
import type { StageIcons } from "./types"

const SKIPPED_BY_USER = "skipped by the user"

export type QueueMeta = {
  readonly statusKey: string
  readonly icon: IconName
  readonly tone?: ComposerPillTone
}

/** 队列状态对应的标签 key、图标和色调。 */
export function queueStatusMeta(queue: Queue, icons: StageIcons): QueueMeta {
  if (queue.status === "planning") return { statusKey: "status.planning", icon: icons.planning }
  if (queue.status === "stopped") return { statusKey: "status.stopped", icon: icons.stopped, tone: "warning" }
  if (queue.status === "failed") return { statusKey: "status.failed", icon: icons.failed, tone: "danger" }
  if (queue.status === "done") return { statusKey: "status.done", icon: icons.done, tone: "success" }

  const active = currentStage(queue)

  if (active?.live?.status === "paused") return { statusKey: "stage.paused", icon: icons.stopped, tone: "warning" }

  return { statusKey: "status.running", icon: icons.running }
}

/** 输入框上方胶囊展示的内容。 */
export function pillView(ctx: Context, queue: Queue, icons: StageIcons): ComposerPillView {
  const step = progress(queue)

  if (queue.status === "planning") {
    return { label: ctx.t("pill.planning"), icon: icons.planning, title: ctx.t("tab.title") }
  }

  if (queue.status === "failed") {
    return { label: ctx.t("pill.failed"), icon: icons.failed, tone: "danger", title: ctx.t("tab.title") }
  }

  if (queue.status === "done") {
    const label = step
      ? ctx.t("pill.done", { total: step.total })
      : ctx.t("status.done")

    return { label, icon: icons.done, tone: "success", title: ctx.t("tab.title") }
  }

  if (queue.status === "stopped") {
    const label = step
      ? ctx.t("pill.stageStopped", { current: step.current, total: step.total })
      : ctx.t("pill.stopped")

    return { label, icon: icons.stopped, tone: "warning", title: ctx.t("tab.title") }
  }

  const active = currentStage(queue)
  const paused = active?.live?.status === "paused"

  if (step) {
    return {
      label: ctx.t(paused ? "pill.stagePaused" : "pill.stage", { current: step.current, total: step.total }),
      icon: paused ? icons.stopped : icons.running,
      tone: paused ? "warning" : undefined,
      title: ctx.t("tab.title"),
    }
  }

  return { label: ctx.t("status.running"), icon: icons.running, title: ctx.t("tab.title") }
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
