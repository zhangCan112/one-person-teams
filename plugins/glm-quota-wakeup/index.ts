import { Plugin } from "@opencode/plugin"
import { appendFileSync, mkdirSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { normalizeConfig } from "./config"
import { analyzeFailure } from "./failure"
import { sameDirectory } from "./location"
import { Wakeups } from "./wakeup"

/**
 * glm-quota-wakeup：会话因智谱 GLM Coding Plan 额度耗尽而中断后，按错误里的重置时间建一条 Automations 任务，
 * 到点往该会话发一条消息让它继续工作。
 *
 * - 以最终失败为准：OpenCode 自带的重试结束、发出 `session.execution.failed` 之后才判断，中间的重试不处理。
 * - 只看错误文本：业务码 1308/1310/1316/1317/1318/1319 或"限额将在 … 重置"的措辞才算额度耗尽。
 * - 子 Agent 的会话不安排。
 * - 托管服务给每个位置各加载一份本插件，每份只处理自己位置上的会话；建完任务后再查一遍，重复的只留一条。
 * - 会话正常收尾或被打断后，删掉尚未触发的任务；用户暂停的不动。刚因额度失败后紧跟的收尾事件不算恢复（OpenCode 会在失败后补发收尾），那 30 秒内不取消。
 */
export default Plugin.define({
  id: "glm-quota-wakeup",
  async setup(ctx) {
    const config = normalizeConfig(ctx.options)
    // 插件的 console 输出不进托管服务的日志，所以自己写一个日志文件
    const logFile = join(tmpdir(), "opencode", "glm-quota-wakeup.log")
    const log = {
      info: (message: string) => write(`${new Date().toISOString()} INFO ${message}`),
      warn: (message: string) => write(`${new Date().toISOString()} WARN ${message}`),
    }
    function write(line: string): void {
      try {
        mkdirSync(dirname(logFile), { recursive: true })
        appendFileSync(logFile, `${line}\n`)
      } catch {
        // 日志写不进去也不影响正事
      }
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
    // 托管服务给每个位置各加载一份本插件，每份都收到所有会话的事件；只处理自己位置上的会话，否则会各建一条任务
    const own = (directory: string | undefined) => sameDirectory(directory, ctx.location.directory)
    void (async () => {
      try {
        for await (const event of ctx.event.subscribe({
          types: ["session.execution.failed", "session.execution.succeeded", "session.execution.interrupted", "session.deleted"],
          signal: controller.signal,
        })) {
          const { sessionID } = event.data
          if (event.type === "session.deleted") {
            const eventDirectory = (event as { location?: { directory?: unknown } }).location?.directory
            if (typeof eventDirectory === "string" && !own(eventDirectory)) continue
            void serialize(sessionID, async () => {
              await wakeups.forget({ sessionID, directory: typeof eventDirectory === "string" ? eventDirectory : undefined })
            })
            continue
          }
          if (event.type === "session.execution.failed") {
            const { error } = event.data
            void serialize(sessionID, async () => {
              const analysis = analyzeFailure([error.message, error.response?.body])
              if (!analysis.exhausted) return
              const session = await ctx.session.get({ sessionID }).catch(() => undefined)
              if (session === undefined || session.parentID !== undefined) return
              if (!own(session.location.directory)) {
                log.info(`会话 ${sessionID} 在位置 ${session.location.directory}，不归本实例处理`)
                return
              }
              await wakeups.place({ session, analysis })
            })
          } else {
            void serialize(sessionID, async () => {
              const session = await ctx.session.get({ sessionID }).catch(() => undefined)
              if (session === undefined || !own(session.location.directory)) return
              await wakeups.cancel({ sessionID, directory: session.location.directory })
            })
          }
        }
      } catch (error) {
        if (!controller.signal.aborted) log.warn(`事件流中断：${error instanceof Error ? error.message : String(error)}`)
      }
    })()

    log.info(`已启用（位置 ${ctx.location.directory}）：会话因额度耗尽中断时，按重置时间 + ${config.wakeBufferMs / 1000} 秒安排唤醒任务`)
    return () => controller.abort()
  },
})
