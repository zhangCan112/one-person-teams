// goal-tool 的自动恢复：不碰 SDK，便于测试。
//
// 目标因意外中断（额度耗尽、并发限流、API 报错、脚本把会话跑崩、服务重启……）被官方 goal 插件暂停后，
// 会话重新跑起来（额度唤醒任务、用户点继续、发消息都算）时立刻替用户执行官方 `/goal resume`，让目标跟着
// 继续，不再等这次执行成功收尾：唤醒消息本身可能让模型连续工作很久，甚至以失败告终。
//
// 恢复条件：
// 1. 会话开始执行时目标已经停着，而且不是用户主动暂停：官方把目标胶囊的暂停（`/goal pause`）写成
//    `Paused by the user`，把停止按钮写成 `Stopped by the user`。其他原因（包括没有原因）都算意外。
// 2. 刚失败或被打断后的收尾宽限期内不恢复。OpenCode 失败后会立刻起一次后继执行，并补发一条尾随的
//    `succeeded`；它们不是新的唤醒，额度没恢复时在这里恢复只会立刻再失败一次。
// 3. 宽限期里开始的后继执行如果实际跑够了时间并成功收尾，仍按开始时的暂停快照核对后补一次恢复；
//    中途被手动恢复、清除或换成别的目标，就不插手。
// 4. 会话失败或被打断收尾时丢掉快照，不在失败后补发恢复。
//
// 恢复走官方 `/goal resume`：续行、评审和轮数预算仍归官方 goal 插件；阶段目标的当前阶段也是一条官方
// 目标，所以跟着恢复，队列照常推进。

import type { GoalState, ReadGoal } from "./state"

/** 官方写死的两种用户主动暂停原因（官方 `packages/core/src/plugin/goal.ts`）。 */
export const USER_PAUSE_REASONS = ["Paused by the user", "Stopped by the user"] as const

/** 失败或被打断后的这段时长里，紧接着开始的执行不算新的唤醒（OpenCode 会立刻起后继执行并补发收尾事件）。 */
export const SETTLE_GRACE_MS = 1_000

/** 这次暂停是用户主动操作造成的。只有这两种原因不自动恢复。 */
export function isUserPause(goal: GoalState): boolean {
  if (goal.status !== "paused" || goal.reason === undefined) return false
  return (USER_PAUSE_REASONS as readonly string[]).includes(goal.reason.trim())
}

/** 意外暂停：停着，而且不是用户主动操作的暂停。 */
export function isAutoResumable(goal: GoalState | null): goal is GoalState & { readonly status: "paused" } {
  return goal !== null && goal.status === "paused" && !isUserPause(goal)
}

/** 同一条暂停的快照，用来确认补恢复时目标没被恢复、清除或替换。 */
function pausedSignature(goal: GoalState): string {
  return JSON.stringify([goal.id, goal.reason?.trim() ?? null, goal.updatedAt ?? null])
}

/** 本插件用到的官方接口，由入口接上，测试里换成假的。 */
export type ResumePorts = {
  /** 官方 goal 插件里这个会话的当前目标。 */
  readonly goal: (sessionID: string) => Promise<ReadGoal>
  /** 官方 `/goal resume` 命令。 */
  readonly resume: (sessionID: string) => Promise<unknown>
  /** 后台失败不向调用方抛出，只在这里记录。 */
  readonly log: (where: string, detail: string) => void
  /** 当前时间；测试里换成假时钟。 */
  readonly now?: () => number
}

/** 开始执行时看到的暂停快照：成功收尾时拿来核对是否还是同一条，以及跑了多久。 */
type PausedSnapshot = {
  readonly signature: string
  readonly startedAt: number
}

/** 按会话串行处理会话执行事件：开始时恢复意外暂停的目标，成功收尾时只为宽限期里开始的后继执行补恢复。 */
export class AutoResumer {
  private readonly ports: ResumePorts
  private readonly now: () => number
  /** 每个会话一条链，事件按到达顺序处理，RPC 往返不会让后面的结束事件抢在前面。 */
  private readonly chains = new Map<string, Promise<void>>()
  /** 这次执行开始时目标已经意外停着：会话 id → 暂停快照。 */
  private readonly pausedAtStart = new Map<string, PausedSnapshot>()
  /** 最近一次失败或被打断的时间：会话 id → 毫秒时间戳。 */
  private readonly failedAt = new Map<string, number>()

  constructor(ports: ResumePorts) {
    this.ports = ports
    this.now = ports.now ?? Date.now
  }

  /** 会话开始执行一轮。 */
  started(sessionID: string): Promise<void> {
    return this.serial(sessionID, () => this.onStarted(sessionID))
  }

  /** 会话这一轮成功收尾。 */
  succeeded(sessionID: string): Promise<void> {
    return this.serial(sessionID, () => this.onSucceeded(sessionID))
  }

  /** 会话这一轮失败或被中断收尾：丢掉快照，不立刻恢复，并记下宽限期起点。 */
  ended(sessionID: string): Promise<void> {
    return this.serial(sessionID, async () => {
      this.pausedAtStart.delete(sessionID)
      this.failedAt.set(sessionID, this.now())
    })
  }

  /** 会话被删除。 */
  deleted(sessionID: string): Promise<void> {
    return this.serial(sessionID, async () => {
      this.pausedAtStart.delete(sessionID)
      this.failedAt.delete(sessionID)
    })
  }

  private async onStarted(sessionID: string): Promise<void> {
    let goal: ReadGoal
    try {
      goal = await this.ports.goal(sessionID)
    } catch (error) {
      this.pausedAtStart.delete(sessionID)
      this.ports.log("reading the goal when a session started", describe(error))
      return
    }

    if (goal === "unknown") {
      this.pausedAtStart.delete(sessionID)
      this.ports.log("reading the goal when a session started", "the goal plugin answered with an unexpected shape")
      return
    }

    if (!isAutoResumable(goal)) {
      this.pausedAtStart.delete(sessionID)
      return
    }

    const signature = pausedSignature(goal)
    const startedAt = this.now()
    this.pausedAtStart.set(sessionID, { signature, startedAt })

    const failedAt = this.failedAt.get(sessionID)
    if (failedAt !== undefined && startedAt - failedAt < SETTLE_GRACE_MS) return

    try {
      await this.ports.resume(sessionID)
    } catch (error) {
      this.ports.log("resuming the goal when a session started", describe(error))
    }
  }

  private async onSucceeded(sessionID: string): Promise<void> {
    const snapshot = this.pausedAtStart.get(sessionID)
    this.pausedAtStart.delete(sessionID)
    if (snapshot === undefined) return
    // 失败后紧跟着起来的后继执行常常几十毫秒就收尾（包括尾随的 succeeded），不算真正跑起来的一轮。
    if (this.now() - snapshot.startedAt < SETTLE_GRACE_MS) return

    let goal: ReadGoal
    try {
      goal = await this.ports.goal(sessionID)
    } catch (error) {
      this.ports.log("reading the goal after a session succeeded", describe(error))
      return
    }

    if (goal === "unknown") {
      this.ports.log("reading the goal after a session succeeded", "the goal plugin answered with an unexpected shape")
      return
    }
    if (goal === null || !isAutoResumable(goal)) return
    if (pausedSignature(goal) !== snapshot.signature) return

    try {
      await this.ports.resume(sessionID)
    } catch (error) {
      this.ports.log("resuming the goal after a session succeeded", describe(error))
    }
  }

  private serial(sessionID: string, work: () => Promise<void>): Promise<void> {
    const next = (this.chains.get(sessionID) ?? Promise.resolve())
      .then(work, work)
      .catch((error: unknown) => this.ports.log("handling a session event", describe(error)))
      .finally(() => {
        if (this.chains.get(sessionID) === next) this.chains.delete(sessionID)
      })
    this.chains.set(sessionID, next)
    return next
  }
}

function describe(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 300) || "unknown error"
}
