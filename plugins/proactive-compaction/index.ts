// proactive-compaction 插件 · server 部件 —— 只把插件 SDK 的存储、模型清单、会话、摘要生成、工具与钩子接到
// 会话生命周期模块（lifecycle.ts）上，并注册 RPC 与事件订阅。生命周期与跨实例共享状态都在 lifecycle.ts。
import { Plugin } from "@opencode/plugin"
import { COMPACT_TOOL_DESCRIPTION, COMPACT_TOOL_INPUT, COMPACT_TOOL_NAME } from "./compaction"
import { createLifecycle, type CompactionEvent, type ContextEvent } from "./lifecycle"
import { createProbe } from "./probe"
import { ProactiveCompaction } from "./rpc"

const PLUGIN_ID = "proactive-compaction"

type Json = Parameters<Plugin.Context["storage"]["set"]>[1]

export default Plugin.define({
  id: PLUGIN_ID,
  async setup(ctx) {
    const probe = createProbe()
    const directory = typeof ctx?.location?.directory === "string" ? ctx.location.directory : ""

    const lifecycle = createLifecycle({
      directory,
      storage: {
        get: async (key) => ctx?.storage?.get?.(key),
        set: async (key, value) => {
          await ctx.storage.set(key, value as Json)
        },
      },
      models: {
        list: () => ctx?.model?.list?.(),
      },
      session: {
        get: (sessionID, options) => ctx.session.get({ sessionID }, options),
        compact: async (sessionID, options) => {
          await ctx.session.compact({ sessionID, delivery: "steer" }, options)
        },
      },
      generate: {
        text: (input, options) =>
          ctx.experimental.generate.text({ prompt: input.prompt, model: input.model } as never, options),
      },
      probe,
    })

    await lifecycle.start()

    const cleanups: Array<() => Promise<void> | void> = []

    // ① 工具注册：模型主动发起主动压缩的唯一入口。
    //    - 仅在总开关开启时注册，开关切换时跨实例触发 ctx.tool.reload()，确保关闭态在普通会话与 Code Mode 目录里均彻底不可见；
    //    - options.codemode = false 让它作为直接工具暴露（进 event.tools），既能让模型直接调用而不用绕道 Code Mode execute，
    //      也能在关闭态由 context 钩子兜底隐藏；开启态对所有会话（含子 Agent）可用。
    try {
      const removeReloader = lifecycle.addToolReloader(async () => {
        try {
          await ctx.tool.reload?.()
        } catch {
          // 重载失败静默，context 钩子仍有兜底隐藏
        }
      })
      cleanups.push(removeReloader)

      const toolReg = await ctx.tool.transform((tools) => {
        if (!lifecycle.enabledNow()) return
        tools.add({
          name: COMPACT_TOOL_NAME,
          options: { codemode: false },
          description: COMPACT_TOOL_DESCRIPTION,
          input: COMPACT_TOOL_INPUT,
          execute: (input, context) =>
            lifecycle.requestCompaction(input, context.sessionID, { signal: context.signal }),
        })
      })
      cleanups.push(() => toolReg.dispose())
    } catch {
      probe({ hook: "tool.register.failed" })
    }

    // ② 主循环 context 钩子：关闭时隐藏工具、零侵入；开启时按水位与冷却在尾部追加提醒
    try {
      const ctxReg = await ctx.session.hook("context", async (event) => {
        await lifecycle.context(event as unknown as ContextEvent)
      })
      cleanups.push(() => ctxReg.dispose())
    } catch {
      probe({ hook: "context.register.failed" })
    }

    // ③ compaction 钩子：严格只接管由 compact_context 工具排入的那一次主动压缩
    try {
      const compactReg = await ctx.session.hook("compaction", async (event) => {
        await lifecycle.compaction(event as unknown as CompactionEvent)
      })
      cleanups.push(() => compactReg.dispose())
    } catch {
      probe({ hook: "compaction.register.failed" })
    }

    // ④ 事件订阅：用步结束真值校准词元锚点，并在压缩完成时重置周期状态
    try {
      const controller = new AbortController()

      void (async () => {
        try {
          const stream = ctx?.event?.subscribe?.({
            types: [
              "session.step.ended",
              "session.step.failed",
              "session.compaction.ended",
              "session.compaction.failed",
              "session.metadata.updated",
            ],
            signal: controller.signal,
          })
          if (!stream) return

          for await (const ev of stream) lifecycle.event(ev)
        } catch {
          // 订阅异常静默降级
        }
      })()
      cleanups.push(() => controller.abort())
    } catch {
      probe({ hook: "event.subscribe.failed" })
    }

    // ⑤ RPC 出口：供自有 Web UI 设置页读取和写入配置（写 storage，跨实例立即可见）
    try {
      const rpcReg = await ctx.rpc.register(ProactiveCompaction, {
        getConfig: async () => (await lifecycle.getConfig()) as never,
        setConfig: async (input) => (await lifecycle.setConfig(input)) as never,
      })
      cleanups.push(() => rpcReg.dispose())
    } catch {
      probe({ hook: "rpc.register.failed" })
    }

    return async () => {
      for (const fn of cleanups) {
        try {
          await fn()
        } catch {
          // 清理失败静默
        }
      }
    }
  },
})
