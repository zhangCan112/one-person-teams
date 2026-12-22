// ShadowCloneForkWaiters：subagent_fork 的阻塞等待表（fork-and-return）。
// 完成事件或会话 outcome 轮询都会结束等待；取消、删除或插件卸载时拒绝等待，避免主线永久停在工具调用里。

import { ShadowCloneError, type ForkExecutionOutcome } from "./types"

export type ForkWaitResult = {
  readonly outcome: ForkExecutionOutcome
  /** `session.execution.interrupted` 的公开原因（user / shutdown / superseded / inactivity）。 */
  readonly reason?: string
}

type Waiter = {
  readonly rootSessionID: string
  readonly resolve: (result: ForkWaitResult) => void
  readonly reject: (error: ShadowCloneError) => void
}

export type ForkWaitInput = {
  readonly childSessionID: string
  readonly rootSessionID: string
  readonly signal: AbortSignal
  /** Optional status poll fallback when the execution event is missed. */
  readonly poll?: (signal: AbortSignal) => Promise<ForkWaitResult | undefined>
}

export class ShadowCloneForkWaiters {
  private readonly waiters = new Map<string, Set<Waiter>>()
  private readonly pollIntervalMs: number

  constructor(options: { readonly pollIntervalMs?: number } = {}) {
    this.pollIntervalMs = options.pollIntervalMs ?? 500
  }

  wait(input: ForkWaitInput): Promise<ForkWaitResult> {
    const { childSessionID, rootSessionID, signal, poll } = input
    if (signal.aborted) {
      return Promise.reject(new ShadowCloneError("SHADOW_CLONE_ABORTED", "subagent_fork was cancelled"))
    }
    return new Promise((resolve, reject) => {
      let settled = false
      let timer: ReturnType<typeof setTimeout> | undefined
      let waiter: Waiter
      const cleanup = () => {
        if (timer !== undefined) {
          clearTimeout(timer)
          timer = undefined
        }
        signal.removeEventListener("abort", onAbort)
        const set = this.waiters.get(childSessionID)
        if (!set) return
        set.delete(waiter)
        if (set.size === 0) this.waiters.delete(childSessionID)
      }
      const resolveOnce = (result: ForkWaitResult) => {
        if (settled) return
        settled = true
        cleanup()
        resolve(result)
      }
      const rejectOnce = (error: ShadowCloneError) => {
        if (settled) return
        settled = true
        cleanup()
        reject(error)
      }
      const onAbort = () => rejectOnce(new ShadowCloneError("SHADOW_CLONE_ABORTED", "subagent_fork was cancelled"))
      waiter = { rootSessionID, resolve: resolveOnce, reject: rejectOnce }
      let set = this.waiters.get(childSessionID)
      if (!set) {
        set = new Set()
        this.waiters.set(childSessionID, set)
      }
      set.add(waiter)
      signal.addEventListener("abort", onAbort, { once: true })
      if (poll) {
        const tick = async () => {
          timer = undefined
          if (settled) return
          try {
            const outcome = await poll(signal)
            if (settled) return
            if (outcome) {
              resolveOnce(outcome)
              return
            }
          } catch (error) {
            if (error instanceof ShadowCloneError) {
              rejectOnce(error)
              return
            }
            // 瞬时读取失败继续等待；会话删除由 cleanup 事件拒绝等待。
          }
          if (!settled) {
            timer = setTimeout(() => {
              void tick()
            }, this.pollIntervalMs)
          }
        }
        timer = setTimeout(() => {
          void tick()
        }, this.pollIntervalMs)
      }
    })
  }

  resolve(childSessionID: string, outcome: ForkExecutionOutcome, reason?: string): boolean {
    const set = this.waiters.get(childSessionID)
    if (!set || set.size === 0) return false
    const result: ForkWaitResult = { outcome, ...(reason !== undefined ? { reason } : {}) }
    for (const waiter of [...set]) waiter.resolve(result)
    return true
  }

  cancelSession(sessionID: string, code: string, message: string): void {
    const set = this.waiters.get(sessionID)
    if (!set) return
    for (const waiter of [...set]) waiter.reject(new ShadowCloneError(code, message))
  }

  cancelRoot(rootSessionID: string, code: string, message: string): void {
    for (const set of [...this.waiters.values()]) {
      for (const waiter of [...set]) {
        if (waiter.rootSessionID === rootSessionID) waiter.reject(new ShadowCloneError(code, message))
      }
    }
  }

  cancelAll(code: string, message: string): void {
    for (const set of [...this.waiters.values()]) {
      for (const waiter of [...set]) waiter.reject(new ShadowCloneError(code, message))
    }
  }
}
