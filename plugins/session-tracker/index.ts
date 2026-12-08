import { Plugin } from "@opencode/plugin"
import { fromContext } from "./capture"
import { normalizeConfig } from "./config"
import { definition } from "./rpc"
import { Recorder } from "./recorder"

function requireString(input: unknown, field: string): string {
  const value = (input as Record<string, unknown> | null | undefined)?.[field]
  if (typeof value !== "string" || value === "") throw new Error(`${field} 必须是非空字符串`)
  return value
}

/**
 * session-tracker：记下每次发给大模型的请求，供轨迹页回答"这一步上下文里有什么"。
 *
 * 官方 OpenCode 保存会话消息，不保存拼装后的请求。本插件记托管服务没有的三样：
 *
 * - 头部：系统提示词（按来源分开）、工具定义、请求选项。按内容哈希去重，带引用计数。
 * - 每次请求一条不到 1 KiB 的小记录：用的哪个头部、发了几条消息、消息内容哈希、消息在哪份快照里。
 * - 消息快照：每个会话某一刻发出的全部消息，含注入的内容。消息只增不减时覆盖同一份，压缩后另存一份。
 *
 * 界面通过官方公开接口 `rpc.call` 读取：`list` 给某个会话的请求记录，`head` 给一份头部的全文，
 * `messages` 给一份消息快照的全文。本插件不修改任何请求，也不改会话。
 */
export default Plugin.define({
  id: definition.id,
  async setup(ctx) {
    const config = normalizeConfig(ctx.options)
    const log = {
      warn: (message: string) => console.warn(`[${definition.id}] ${message}`),
    }
    const recorder = new Recorder({ storage: ctx.storage, keepPerSession: config.keepPerSession, log })

    const registration = await ctx.session.hook("context", (event) =>
      Promise.resolve()
        .then(() => recorder.record(fromContext(event, Date.now())))
        .catch((error: unknown) => log.warn(error instanceof Error ? error.message : String(error))),
    )

    await ctx.rpc.register(definition, {
      list: (input) => recorder.list(requireString(input, "sessionID")),
      head: (input) => recorder.head(requireString(input, "hash")),
      messages: (input) => {
        const seq = (input as Record<string, unknown> | null | undefined)?.seq
        if (typeof seq !== "number" || !Number.isSafeInteger(seq)) throw new Error("seq 必须是整数")
        return recorder.messages(requireString(input, "sessionID"), seq)
      },
    })

    console.info(`[${definition.id}] 已启用：记录发给模型的请求头部和消息快照，每个会话保留 ${config.keepPerSession} 条`)
    return async () => {
      await registration.dispose()
    }
  },
})
