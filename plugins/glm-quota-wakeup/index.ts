import { Plugin } from "@opencode/plugin"
import { normalizeConfig } from "./config"
import { analyzeFailure } from "./failure"
import { Wakeups } from "./wakeup"

/**
 * glm-quota-wakeup：会话因智谱 GLM Coding Plan 额度耗尽而中断后，按错误里的重置时间建一条 Automations 任务，
 * 到点往该会话发一条消息让它继续工作。
 *
 * - 以最终失败为准：OpenCode 自带的重试结束、发出 `session.execution.failed` 之后才判断，中间的重试不处理。
 * - 只看错误文本：业务码 1308/1310/1316/1317/1318/1319 或"限额将在 … 重置"的措辞才算额度耗尽。
 * - 子 Agent 的会话不安排。
 * - 会话正常收尾或被打断后，删掉尚未触发的任务；用户暂停的不动。
 */
export default Plugin.define({
  id: "glm-quota-wakeup",
  async setup(ctx) {
    const config = normalizeConfig(ctx.options)
    const log = {
      info: (message: string) => console.info(`[glm-quota-wakeup] ${message}`),
      warn: (message: string) => console.warn(`[glm-quota-wakeup] ${message}`),
    }
    const wakeups = new Wakeups({ automation: ctx.experimental.automation, storage: ctx.storage, log }, config)

    // 同一会话一次只处理一件事，避免并发时建出重复任务
    const chains = new Map<string, Promise<unknown>>()
    const serialize = (sessionID: string, work: () => Promise<void>): Promise<unknown> => {
      const next = (chains.get(sessionID) ?? Promise.resolve())
        .then(work, work)
        .catch((error: unknown) => log.warn(`处理会话 ${sessionID} 失败：${error instanceof Error ? error.message : String(error)}`))
        .finally(() => {
          if (chains.get(sessionID) === next) chains.delete(sessionID)
        })
      chains.set(sessionID, next)
      return next
    }

    if (config.fastFail) {
      await ctx.session.hook("retry", (event) => {
        if (!event.decision.retry) return
        if (analyzeFailure([event.error.message, event.error.response?.body]).exhausted) event.decision = { retry: false }
      })
    }

    const controller = new AbortController()
    void (async () => {
      try {
        for await (const event of ctx.event.subscribe({
          types: ["session.execution.failed", "session.execution.succeeded", "session.execution.interrupted"],
          signal: controller.signal,
        })) {
          const { sessionID } = event.data
          if (event.type === "session.execution.failed") {
            const { error } = event.data
            void serialize(sessionID, async () => {
              const analysis = analyzeFailure([error.message, error.response?.body])
              if (!analysis.exhausted) return
              const session = await ctx.session.get({ sessionID }).catch(() => undefined)
              if (session === undefined || session.parentID !== undefined) return
              await wakeups.place({ session, analysis })
            })
          } else {
            const directory = event.location?.directory
            void serialize(sessionID, () => wakeups.cancel({ sessionID, directory }))
          }
        }
      } catch (error) {
        if (!controller.signal.aborted) log.warn(`事件流中断：${error instanceof Error ? error.message : String(error)}`)
      }
    })()

    log.info(`已启用：会话因额度耗尽中断时，按重置时间 + ${config.wakeBufferMs / 1000} 秒安排唤醒任务`)
    return () => controller.abort()
  },
})
