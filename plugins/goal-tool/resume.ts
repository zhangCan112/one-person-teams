// goal-tool 的自动恢复：不碰 SDK，便于测试。
//
// 目标因意外中断（额度耗尽、并发限流、API 报错、脚本把会话跑崩、服务重启……）被官方 goal 插件暂停后，
// 会话重新跑起来的那次执行如果成功收尾，就替用户执行官方 `/goal resume`，让目标接着走。不依赖提示词或模型。
//
// 恢复条件有三条，缺一不可：
// 1. 这次会话开始时目标已经停着（记下暂停的快照）。会话开始时目标还在进行，是这一轮跑完（到空闲）才被
//    官方停下的（评审受阻、用户用提示词叫停、轮数用完、连续几轮没进展），属于这一轮的结论，不在这轮
//    结束后立刻撤销；等下一次会话再跑起来并成功收尾才恢复。
// 2. 暂停原因不是用户主动操作：官方把目标胶囊的暂停（`/goal pause`）写成 `Paused by the user`，把停止
//    按钮写成 `Stopped by the user`。其他原因都算意外。
// 3. 会话成功收尾时，目标还是开始时停着的那一条（id、原因、更新时间都没变）：中途被用户手动恢复、清除
//    或换成别的目标，就不再插手。会话失败或被中断收尾时丢掉快照，不会在下一次成功的运行里补发。
//
// 恢复走官方 `/goal resume`：续行、评审和轮数预算仍归官方 goal 插件；阶段目标的当前阶段也是一条官方
// 目标，所以跟着恢复，队列照常推进。

import type { GoalState, ReadGoal } from "./state"

/** 官方写死的两种用户主动暂停原因（官方 `packages/core/src/plugin/goal.ts`）。 */
export const USER_PAUSE_REASONS = ["Paused by the user", "Stopped by the user"] as const

/** 这次暂停是用户主动操作造成的。只有这两种原因不自动恢复。 */
export function isUserPause(goal: GoalState): boolean {
  if (goal.status !== "paused" || goal.reason === undefined) return false
  return (USER_PAUSE_REASONS as readonly string[]).includes(goal.reason.trim())
}

/** 意外暂停：停着，而且不是用户主动操作的暂停。 */
export function isAutoResumable(goal: GoalState | null): goal is GoalState & { readonly status: "paused" } {
  return goal !== null && goal.status === "paused" && !isUserPause(goal)
}

/** 同一条暂停的快照，用来确认跑完时目标没被恢复、清除或替换。 */
function pausedSignature(goal: GoalState): string {
  return JSON.stringify([goal.id, goal.reason?.trim() ?? null, goal.updatedAt ?? null])
}

/** 本插件用到的三个官方接口，由入口接上，测试里换成假的。 */
export type ResumePorts = {
  /** 官方 goal 插件里这个会话的当前目标。 */
  readonly goal: (sessionID: string) => Promise<ReadGoal>
  /** 官方 `/goal resume` 命令。 */
  readonly resume: (sessionID: string) => Promise<unknown>
  /** 后台失败不向调用方抛出，只在这里记录。 */
  readonly log: (where: string, detail: string) => void
}

/** 按会话串行处理会话执行事件：开始时记快照，成功收尾时按快照决定是否恢复。 */
export class AutoResumer {
  private readonly ports: ResumePorts
  /** 每个会话一条链，事件按到达顺序处理，RPC 往返不会让后面的结束事件抢在前面。 */
  private readonly chains = new Map<string, Promise<void>>()
  /** 这次执行开始时目标已经意外停着：会话 id → 暂停快照。 */
  private readonly pausedAtStart = new Map<string, string>()

  constructor(ports: ResumePorts) {
    this.ports = ports
  }

  /** 会话开始执行一轮。 */
  started(sessionID: string): Promise<void> {
    return this.serial(sessionID, () => this.onStarted(sessionID))
  }

  /** 会话这一轮成功收尾。 */
  succeeded(sessionID: string): Promise<void> {
    return this.serial(sessionID, () => this.onSucceeded(sessionID))
  }

  /** 会话这一轮失败或被中断收尾：丢掉快照，不做恢复。 */
  ended(sessionID: string): Promise<void> {
    return this.serial(sessionID, async () => {
      this.pausedAtStart.delete(sessionID)
    })
  }

  /** 会话被删除。 */
  deleted(sessionID: string): Promise<void> {
    return this.serial(sessionID, async () => {
      this.pausedAtStart.delete(sessionID)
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

    if (goal !== null && isAutoResumable(goal)) this.pausedAtStart.set(sessionID, pausedSignature(goal))
    else this.pausedAtStart.delete(sessionID)
  }

  private async onSucceeded(sessionID: string): Promise<void> {
    const expected = this.pausedAtStart.get(sessionID)
    this.pausedAtStart.delete(sessionID)
    if (expected === undefined) return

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
    if (pausedSignature(goal) !== expected) return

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
