// decision-review 插件入口：把官方公开插件 SDK 接到 createReviewDriver 上。
// 注册 RPC（get / start / cancel / discuss 与 changed 事件），注册模型工具 read_decision_review，
// 启动时把本目录下上次服务重载遗留的 running 快照记为失败；旁路分支通过公开 HTTP API fork 创建。
import { Plugin } from "@opencode/plugin"
import { DecisionReviewRpc } from "./rpc"
import { createReviewDriver } from "./src/driver"
import { createHttpForkAdapter } from "./src/fork"
import { createReadDecisionReviewTool, READ_TOOL_NAMESPACE, READ_TOOL_SHORT_DESCRIPTION } from "./src/tool"
import type { ReviewSessionPort, Snapshot } from "./src/types"

type Json = Parameters<Plugin.Context["storage"]["set"]>[1]

export default Plugin.define({
  id: "decision-review",
  async setup(ctx) {
    const directory = ctx.location.directory
    const log = (where: string, detail: string) => console.error(`[decision-review] ${where}: ${detail}`)

    const io = {
      get: (key: string) => ctx.storage.get(key),
      set: (key: string, value: unknown) => ctx.storage.set(key, value as Json),
      remove: (key: string) => ctx.storage.remove(key),
      scan: (query: { prefix: string; after?: string }) => ctx.storage.scan(query),
    }

    const session: ReviewSessionPort = {
      get: (input, options) => ctx.session.get(input, options),
      context: async (input, options) => {
        const messages = await ctx.session.context(input, options)
        return Array.isArray(messages) ? messages : []
      },
      prompt: (input, options) => ctx.session.prompt(input as never, options),
      create: async (input, options) => {
        const created = await ctx.session.create(input as never, options)
        return { id: String(created.id) }
      },
      remove: (input, options) => ctx.session.remove(input as never, options),
      interrupt: (input, options) => ctx.session.interrupt(input as never, options),
      archive: (input, options) => ctx.session.update({ sessionID: input.sessionID, archived: true } as never, options),
    }

    const pluginOptions = (ctx.options ?? {}) as Record<string, unknown>
    const fork = createHttpForkAdapter({
      ...(typeof pluginOptions.serverUrl === "string" ? { baseUrl: pluginOptions.serverUrl } : {}),
      ...(typeof pluginOptions.authorization === "string" ? { authorization: pluginOptions.authorization } : {}),
    })

    let notify: (snapshot: Snapshot) => Promise<void> | void = () => {}
    const driver = createReviewDriver({
      directory,
      io,
      session,
      fork,
      notify: (snapshot) => notify(snapshot),
      log,
    })

    const registration = await ctx.rpc.register(DecisionReviewRpc, {
      get: (input) => driver.get(input),
      start: (input) => driver.start(input),
      cancel: (input) => driver.cancel(input),
      discuss: (input) => driver.discuss(input),
    })
    notify = async (snapshot) => {
      await registration.events.emit("changed", { sessionID: snapshot.sessionID, snapshot })
    }

    const toolRegistration = await ctx.tool.transform((tools) => {
      tools.namespace({ name: READ_TOOL_NAMESPACE, description: READ_TOOL_SHORT_DESCRIPTION })
      tools.add(
        createReadDecisionReviewTool({
          read: (sessionID) => driver.readResult(sessionID),
        }),
      )
    })

    await driver.reconcileStale()

    const deleted = new AbortController()
    void (async () => {
      try {
        for await (const event of ctx.event.subscribe({
          types: ["session.deleted"],
          signal: deleted.signal,
        })) {
          const sessionID = (event as { data?: { sessionID?: unknown } }).data?.sessionID
          if (typeof sessionID !== "string" || sessionID === "") continue
          void driver.forgetSession(sessionID).catch((error) =>
            log("forgetting the session", error instanceof Error ? error.message : String(error)),
          )
        }
      } catch {}
    })()

    return () => {
      deleted.abort()
      driver.dispose()
      void toolRegistration.dispose()
      void registration.dispose()
    }
  },
})
