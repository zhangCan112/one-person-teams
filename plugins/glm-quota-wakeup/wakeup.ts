import type { Plugin } from "@opencode/plugin"
import type { Config } from "./config"
import type { Analysis } from "./failure"
import { planWake, renderPrompt, type Previous } from "./plan"

/**
 * 每个会话至多一条 Automations 任务：到点往该会话发一条唤醒消息。
 * 任务本身就是事实来源（用户可以在自动化任务页面暂停、删除），每次都先 `list` 再决定；`storage` 只补 Automations
 * 没有的三个字段：是不是每周额度、最近一次安排是第几次短重试、最近一次额度失败是什么时候。
 */

type Automation = Plugin.Context["experimental"]["automation"]
type AutomationInfo = Awaited<ReturnType<Automation["create"]>>
export type SessionInfo = Awaited<ReturnType<Plugin.Context["session"]["get"]>>

/** 本插件建的任务都用这个名字开头，以此和用户、模型自己建的任务区分。 */
export const NAME_PREFIX = "[额度唤醒]"

/** `storage` 里每个会话一条。 */
interface Stored {
  readonly resetAt: number
  readonly wakeAt: number
  readonly weekly: boolean
  readonly shortRetries: number
  /** 最近一次额度失败的时间。紧跟失败而来的收尾事件靠它识别，不算会话恢复。 */
  readonly failedAt?: number
}

/** 会话因额度失败后的这段时长里，收尾事件（succeeded / interrupted）不算会话恢复：OpenCode 会在失败后紧接着补发收尾。 */
export const DRAIN_GRACE_MS = 30_000

export interface Deps {
  readonly automation: Automation
  readonly storage: Plugin.Context["storage"]
  readonly log: {
    info(message: string): void
    warn(message: string): void
  }
}

export function isOurs(info: AutomationInfo, sessionID: string): boolean {
  return info.name.startsWith(NAME_PREFIX) && info.action.type === "prompt" && info.action.to.session === sessionID
}

function instant(value: string): number | undefined {
  const epoch = Date.parse(value)
  return Number.isFinite(epoch) ? epoch : undefined
}

export class Wakeups {
  private readonly deps: Deps
  private readonly config: Config
  private readonly now: () => number

  constructor(deps: Deps, config: Config, now: () => number = Date.now) {
    this.deps = deps
    this.config = config
    this.now = now
  }

  /** 一次额度失败之后，确保该会话有一条对得上当前额度窗口的唤醒任务。 */
  async place(input: { readonly session: SessionInfo; readonly analysis: Analysis }): Promise<void> {
    const { session, analysis } = input
    const { storage, log } = this.deps
    const now = this.now()
    const existing = await this.existing(session)
    const stored = await this.stored(session.id)
    const previous = existing === undefined ? undefined : previousOf(existing, stored, this.config.wakeBufferMs)
    const plan = planWake({ analysis, previous, now, bufferMs: this.config.wakeBufferMs })
    const when = format(plan.action === "place" ? plan.wakeAt : previous?.wakeAt)
    if (plan.action === "keep") {
      // 保留也要记下这次失败的时间：否则紧跟失败而来的收尾 succeeded 会把保留的任务取消掉
      await storage.set(this.key(session.id), {
        resetAt: previous!.resetAt,
        wakeAt: previous!.wakeAt,
        weekly: previous!.weekly,
        shortRetries: previous!.shortRetries,
        failedAt: now,
      } satisfies Stored)
      log.info(`会话 ${session.id} 的唤醒任务保留不动（${plan.reason}）：${when}`)
      return
    }

    // 先建新任务再删旧的：建失败时旧任务仍然有效，不会两头落空
    const created = await this.deps.automation.create({
      name: `${NAME_PREFIX} ${session.title?.trim() || session.id.slice(0, 8)}`,
      trigger: { type: "at", at: new Date(plan.wakeAt).toISOString() },
      action: { type: "prompt", prompt: renderPrompt(this.config.wakePrompt, plan), to: { session: session.id } },
      sessionID: session.id,
      directory: session.location.directory,
    })
    await storage.set(this.key(session.id), {
      resetAt: plan.resetAt,
      wakeAt: plan.wakeAt,
      weekly: plan.weekly,
      shortRetries: plan.shortRetries,
      failedAt: now,
    } satisfies Stored)
    if (existing !== undefined) await this.delete(existing)
    // 建完再查一遍：万一并发的实例也建了一条，existing 只留 id 最小的那条，其余（包括这条）已删掉
    const kept = await this.existing(session)
    if (kept !== undefined && kept.id !== created.id) {
      log.warn(`会话 ${session.id} 的唤醒任务重复了，保留 ${kept.id}，删去 ${created.id}`)
      return
    }
    log.info(
      `会话 ${session.id} 因额度耗尽中断，${format(plan.resetAt)} 重置，${when} 唤醒（来源：${plan.origin}；任务 ${created.id}）`,
    )
  }

  /**
   * 会话不再需要唤醒（正常收尾、被打断）时，删掉尚未触发的任务。用户暂停的不动。
   * 刚因额度失败过的会话除外：OpenCode 会在失败后紧接着补发一条收尾事件，那不算恢复。
   */
  async cancel(input: { readonly sessionID: string; readonly directory?: string }): Promise<void> {
    const { log } = this.deps
    const existing = await this.existing({ id: input.sessionID, directory: input.directory })
    if (existing === undefined) return
    if (existing.status === "paused") {
      log.info(`会话 ${input.sessionID} 的唤醒任务已被用户暂停，保留`)
      return
    }
    const stored = await this.stored(input.sessionID)
    if (stored?.failedAt !== undefined && this.now() - stored.failedAt < DRAIN_GRACE_MS) {
      log.info(`会话 ${input.sessionID} 刚在 ${format(stored.failedAt)} 因额度失败，紧跟其后的收尾事件不算恢复，唤醒任务保留`)
      return
    }
    await this.delete(existing)
    log.info(`会话 ${input.sessionID} 已正常收尾或被打断，删掉唤醒任务 ${existing.id}`)
  }

  /** 会话被删除：删掉该会话的唤醒任务（含暂停的）并清掉存储记录。 */
  async forget(input: { readonly sessionID: string; readonly directory?: string }): Promise<void> {
    const { log } = this.deps

    try {
      const ours = (await this.deps.automation.list({ directory: input.directory }))
        .filter((info) => isOurs(info, input.sessionID))

      for (const info of ours) await this.delete(info)
    } catch (error) {
      log.warn(`清理会话 ${input.sessionID} 的唤醒任务失败：${describe(error)}`)
    }

    try {
      await this.deps.storage.remove(this.key(input.sessionID))
    } catch (error) {
      log.warn(`清理会话 ${input.sessionID} 的唤醒记录失败：${describe(error)}`)
    }
  }

  /** 该会话属于本插件的任务；多于一条时只留 id 最小的那条，其余删掉。 */
  private async existing(input: { readonly id: string; readonly directory?: string }): Promise<AutomationInfo | undefined> {
    const ours = (await this.deps.automation.list({ directory: input.directory }))
      .filter((info) => isOurs(info, input.id))
      .sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
    for (const extra of ours.slice(1)) await this.delete(extra)
    return ours[0]
  }

  private async delete(info: AutomationInfo): Promise<void> {
    try {
      await this.deps.automation.delete({ automationID: info.id })
    } catch (error) {
      this.deps.log.warn(`删除唤醒任务 ${info.id} 失败：${describe(error)}`)
    }
  }

  private async stored(sessionID: string): Promise<Stored | undefined> {
    const value = await this.deps.storage.get(this.key(sessionID))
    if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined
    const record = value as Record<string, unknown>
    const numbers = [record.resetAt, record.wakeAt, record.shortRetries]
    if (numbers.some((n) => typeof n !== "number")) return undefined
    return {
      resetAt: record.resetAt as number,
      wakeAt: record.wakeAt as number,
      weekly: record.weekly === true,
      shortRetries: record.shortRetries as number,
      failedAt: typeof record.failedAt === "number" ? record.failedAt : undefined,
    }
  }

  private key(sessionID: string): string {
    return `wake/${sessionID}`
  }
}

function previousOf(info: AutomationInfo, stored: Stored | undefined, bufferMs: number): Previous {
  const at = info.trigger.type === "at" ? instant(info.trigger.at) : undefined
  return {
    resetAt: stored?.resetAt ?? (at === undefined ? 0 : at - bufferMs),
    wakeAt: at ?? stored?.wakeAt ?? 0,
    weekly: stored?.weekly ?? false,
    shortRetries: stored?.shortRetries ?? 0,
    active: info.status === "active",
    paused: info.status === "paused",
  }
}

function format(epoch: number | undefined): string {
  if (epoch === undefined) return "未知时间"
  const date = new Date(epoch)
  const pad = (text: string) => text.padStart(2, "0")
  return `${date.getFullYear()}-${pad(String(date.getMonth() + 1))}-${pad(String(date.getDate()))} ${pad(String(date.getHours()))}:${pad(String(date.getMinutes()))}`
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
