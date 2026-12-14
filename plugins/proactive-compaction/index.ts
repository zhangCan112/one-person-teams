// proactive-compaction 插件 · server 部件 —— 主动压缩与隔离式主动压缩。
//
// 职责：
//   1. 通过 RPC（`proactive-compaction` 的 `getConfig` / `setConfig`）与自有 Web UI 设置页双向同步配置，
//      配置持久化在托管服务的插件 storage（键 `config`，所有 location 实例共享）。默认关闭（enabled: false）。
//   2. 关闭时：在 `context` 钩子里隐藏 `compact_context` 工具且不注入任何提醒，零侵入、零词元开销。
//   3. 开启时：跟踪每个顶层会话的真实词元占用（`session.step.ended` / `session.step.failed` 真值锚 +
//      字符增量估算）与模型输入窗口（`ctx.model.list()`）；越过用户自定义水位线后，按冷却节奏在当次出站
//      请求的 `messages` 尾部追加客观提醒（不改静态前缀，不落库污染会话历史）。
//   4. 主动压缩隔离：模型调用 `compact_context` 时登记一次性令牌，再以 `delivery: "steer"` 调用官方
//      `ctx.session.compact`。steer 压缩在下一个步边界执行（先于下一次模型调用，也先于官方自动压缩检查），
//      所以官方自动压缩不可能插进令牌与钩子之间。`compaction` 钩子只认带该令牌的那次压缩：用用户配置的
//      总结提示词调用 `ctx.experimental.generate.text` 生成摘要，并按 `keepRecentMessages` 计算官方
//      `metadata.keepID` 保留末尾消息。用户手动 `/compact` 和官方到达硬阈值时的自动压缩不带令牌，
//      钩子直接放行，丝毫不改官方默认压缩行为。
import { Plugin } from "@opencode/plugin"
import { appendFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  buildSoftSummaryPrompt,
  COMPACT_TOOL_DESCRIPTION,
  COMPACT_TOOL_INPUT,
  COMPACT_TOOL_NAME,
  requestProactiveCompaction,
  selectKeepMessageId,
  serializeTranscriptForSummary,
  type CompactionMessageLike,
} from "./compaction"
import { DEFAULT_CONFIG, normalizeConfig, type ProactiveCompactionConfig } from "./config"
import { coord } from "./coord"
import {
  appendReminderToMessages,
  createSessionCompactionState,
  detectCheckpointId,
  estimateCurrentTokens,
  evaluateReminder,
  hasActivePendingProactiveCompaction,
  measureContextChars,
  readStepTokens,
  resetAfterCompaction,
  resolveInputWindow,
  type MutableRequestMessage,
  type SessionCompactionState,
} from "./reminder"
import { ProactiveCompaction } from "./rpc"

const PLUGIN_ID = "proactive-compaction"
const CONFIG_STORAGE_KEY = "config"
const PROBE_ENV = "PROACTIVE_COMPACTION_PROBE"
const PROBE_FILE = "opencode-proactive-compaction-probe.jsonl"
const SHARED_SESSIONS_KEY = "sessions"
const SHARED_MODELS_KEY = "modelWindows"
const SHARED_CONFIG_KEY = "configCache"
const SHARED_RELOADERS_KEY = "toolReloaders"
const MODEL_CACHE_TTL_MS = 5 * 60_000
/** 自定义摘要生成最长等待；超时则不设 result，交回官方默认摘要兜底。 */
const SUMMARY_TIMEOUT_MS = 120_000

interface ModelWindowCache {
  updatedAt: number
  windows: Map<string, number>
}

function probe(entry: Record<string, unknown>): void {
  if (process.env[PROBE_ENV] !== "1") return
  try {
    appendFileSync(join(tmpdir(), PROBE_FILE), JSON.stringify({ at: Date.now(), ...entry }) + "\n", "utf8")
  } catch {
    // 探针失败静默，绝不影响主流程
  }
}

function str(value: unknown): string {
  return typeof value === "string" ? value : ""
}

export default Plugin.define({
  id: PLUGIN_ID,
  async setup(ctx: Plugin.Context) {
    const shared = coord(PLUGIN_ID).shared

    const sessions = (() => {
      const existing = shared.get(SHARED_SESSIONS_KEY)
      if (existing instanceof Map) return existing as Map<string, SessionCompactionState>
      const map = new Map<string, SessionCompactionState>()
      shared.set(SHARED_SESSIONS_KEY, map)
      return map
    })()

    const sessionState = (sessionID: string): SessionCompactionState => {
      let state = sessions.get(sessionID)
      if (!state) {
        state = createSessionCompactionState()
        sessions.set(sessionID, state)
      }
      return state
    }

    // 配置缓存挂在进程共享表 SHARED_CONFIG_KEY 上（ADR 0003 所有 location 实例共用同一 JS realm 与 storage），
    // 写路径只有本插件的 setConfig，写时更新缓存并跨实例触发 tool.reload()。
    const reloaders = (() => {
      const existing = shared.get(SHARED_RELOADERS_KEY)
      if (existing instanceof Set) return existing as Set<() => Promise<void>>
      const set = new Set<() => Promise<void>>()
      shared.set(SHARED_RELOADERS_KEY, set)
      return set
    })()

    const loadConfig = async (force = false): Promise<ProactiveCompactionConfig> => {
      if (!force) {
        const cached = shared.get(SHARED_CONFIG_KEY) as ProactiveCompactionConfig | undefined
        if (cached) return cached
      }
      let resolved: ProactiveCompactionConfig
      try {
        const stored = await ctx?.storage?.get?.(CONFIG_STORAGE_KEY)
        resolved = stored === undefined ? DEFAULT_CONFIG : normalizeConfig(stored, DEFAULT_CONFIG)
      } catch {
        resolved = DEFAULT_CONFIG
      }
      shared.set(SHARED_CONFIG_KEY, resolved)
      return resolved
    }

    const saveConfig = async (patch: unknown): Promise<ProactiveCompactionConfig> =>
      coord(PLUGIN_ID).serial(CONFIG_STORAGE_KEY, async () => {
        const current = await loadConfig(true)
        const next = normalizeConfig(patch, current)
        await ctx.storage.set(CONFIG_STORAGE_KEY, next as unknown as Record<string, never>)
        shared.set(SHARED_CONFIG_KEY, next)
        if (next.enabled !== current.enabled) {
          await Promise.allSettled([...reloaders].map((reload) => reload()))
        }
        return next
      })

    // 启动时从 storage 强制刷新一次配置，让下面的同步 tool.transform 立刻按真实开关决定是否向模型暴露工具。
    await loadConfig(true)

    const lookupModelWindow = async (providerID: string, modelID: string): Promise<number | undefined> => {
      if (!providerID || !modelID) return undefined
      const key = `${providerID}:${modelID}`
      let cache = shared.get(SHARED_MODELS_KEY) as ModelWindowCache | undefined
      const now = Date.now()

      if (cache && now - cache.updatedAt < MODEL_CACHE_TTL_MS && cache.windows.has(key)) {
        return cache.windows.get(key)
      }

      try {
        const list = await ctx?.model?.list?.()
        const windows = new Map<string, number>()
        const items = Array.isArray(list)
          ? list
          : Array.isArray((list as { data?: unknown } | undefined)?.data)
            ? ((list as { data: unknown[] }).data)
            : []

        for (const item of items) {
          if (item === null || typeof item !== "object") continue
          const m = item as { providerID?: unknown; id?: unknown; modelID?: unknown; limit?: unknown }
          const pid = str(m.providerID)
          const mid = str(m.id) || str(m.modelID)
          const win = resolveInputWindow(m.limit)
          if (pid && mid && win) windows.set(`${pid}:${mid}`, win)
        }
        cache = { updatedAt: now, windows }
        shared.set(SHARED_MODELS_KEY, cache)
        return windows.get(key)
      } catch {
        return cache?.windows.get(key)
      }
    }

    const resolveIsSubagent = async (sessionID: string, state: SessionCompactionState): Promise<boolean> => {
      if (state.isSubagent !== undefined) return state.isSubagent
      try {
        const info = await ctx.session.get({ sessionID })
        state.isSubagent = Boolean(info?.parentID)
        return state.isSubagent
      } catch {
        return false
      }
    }

    const cleanups: Array<() => Promise<void> | void> = []

    // ① 工具注册：模型主动发起主动压缩的唯一入口。
    //    - 仅在总开关开启时注册，开关切换时跨实例触发 ctx.tool.reload()，确保关闭态在普通会话与 Code Mode 目录里均彻底不可见；
    //    - options.codemode = false 让它作为直接工具暴露（进 event.tools），既能让模型直接调用而不用绕道 Code Mode execute，
    //      也能让 context 钩子在子会话中精准隐藏。
    try {
      const reloadTools = async () => {
        try {
          await ctx.tool.reload?.()
        } catch {
          // 重载失败静默，context 钩子仍有兜底隐藏
        }
      }
      reloaders.add(reloadTools)
      cleanups.push(() => {
        reloaders.delete(reloadTools)
      })

      const toolReg = await ctx.tool.transform((tools) => {
        const active = (shared.get(SHARED_CONFIG_KEY) as ProactiveCompactionConfig | undefined)?.enabled ?? false
        if (!active) return
        tools.add({
          name: COMPACT_TOOL_NAME,
          options: { codemode: false },
          description: COMPACT_TOOL_DESCRIPTION,
          input: COMPACT_TOOL_INPUT,
          execute: async (input, context) => {
            const sessionID = context.sessionID
            const options = { signal: context.signal }
            const state = sessionState(sessionID)

            return requestProactiveCompaction(input, {
              isEnabled: async () => (await loadConfig()).enabled,
              session: () => ctx.session.get({ sessionID }, options),
              markPending: ({ focus, reason }) => {
                state.pendingProactiveCompaction = { focus, reason, createdAt: Date.now() }
              },
              clearPending: () => {
                state.pendingProactiveCompaction = undefined
              },
              compact: async () => {
                await ctx.session.compact({ sessionID, delivery: "steer" }, options)
              },
            })
          },
        })
      })
      cleanups.push(() => toolReg.dispose())
    } catch {
      probe({ hook: "tool.register.failed" })
    }

    // ② 主循环 context 钩子：关闭时隐藏工具、零侵入；开启时按水位与冷却在尾部追加提醒
    try {
      const ctxReg = await ctx.session.hook("context", async (event) => {
        try {
          const config = await loadConfig()
          if (!config.enabled) {
            if (event.tools && COMPACT_TOOL_NAME in event.tools) delete event.tools[COMPACT_TOOL_NAME]
            return
          }

          const sessionID = str(event.sessionID)
          if (!sessionID) return

          const state = sessionState(sessionID)
          const isSubagent = await resolveIsSubagent(sessionID, state)
          if (isSubagent) {
            if (event.tools && COMPACT_TOOL_NAME in event.tools) delete event.tools[COMPACT_TOOL_NAME]
            return
          }

          // steer 压缩必然先于下一次模型调用；主循环请求到来时令牌仍在，说明那次压缩没送达，令牌作废。
          if (state.pendingProactiveCompaction) state.pendingProactiveCompaction = undefined

          // 若检查点消息发生变化，说明期间发生过压缩，同步重置本周期计数
          const checkpointId = detectCheckpointId(event.messages)
          if (checkpointId && checkpointId !== state.lastCheckpointId) {
            state.lastCheckpointId = checkpointId
            resetAfterCompaction(state)
          }

          const chars = measureContextChars({
            system: event.system,
            tools: event.tools,
            messages: event.messages,
          })
          state.lastContextChars = chars

          const current = estimateCurrentTokens(state, chars)
          const limitTokens = await lookupModelWindow(str(event.model?.providerID), str(event.model?.id))
          const decision = evaluateReminder({
            config,
            state,
            usedTokens: current.tokens,
            limitTokens,
            isSubagent,
          })

          probe({
            hook: "context",
            sessionID,
            usedTokens: current.tokens,
            estimated: current.estimated,
            limitTokens,
            decision: decision.action,
            reason: decision.action === "skip" ? decision.reason : undefined,
          })

          if (decision.action === "nudge") {
            appendReminderToMessages(event.messages as unknown as MutableRequestMessage[], decision.text)
          }
        } catch {
          // 水位提醒失败绝不影响正常会话请求
        }
      })
      cleanups.push(() => ctxReg.dispose())
    } catch {
      probe({ hook: "context.register.failed" })
    }

    // ③ compaction 钩子：严格只接管由本插件 compact_context 工具排入的那一次主动压缩
    try {
      const compactReg = await ctx.session.hook("compaction", async (event) => {
        try {
          const sessionID = str(event.sessionID)
          if (!sessionID) return

          const state = sessionState(sessionID)
          if (!hasActivePendingProactiveCompaction(state)) return

          // 一次性消费令牌：无论下面成败，都不再影响后续手动 /compact 或官方自动压缩
          const pending = state.pendingProactiveCompaction!
          state.pendingProactiveCompaction = undefined

          const config = await loadConfig()
          if (!config.enabled) return

          const messages = event.messages as unknown as readonly CompactionMessageLike[]
          const keepID = selectKeepMessageId(messages, config.keepRecentMessages)
          const transcript = serializeTranscriptForSummary(messages, keepID ?? "")
          if (!transcript) return

          const prompt = buildSoftSummaryPrompt(config, transcript, pending.focus)
          const controller = new AbortController()
          const timer = setTimeout(() => controller.abort(), SUMMARY_TIMEOUT_MS)
          let summary = ""
          try {
            const generated = await ctx.experimental.generate.text(
              { prompt, model: event.model },
              { signal: controller.signal },
            )
            summary = generated?.text?.trim() ?? ""
          } finally {
            clearTimeout(timer)
          }
          if (!summary) return

          // metadata.keepID 覆盖官方按全局 compaction.keep.tokens 算出的保留起点（官方源码注释：
          // "A compaction hook may choose its own kept range."）。
          // 当 keepRecentMessages 为 0 时传 null（合法 JSON 值），显式覆盖官方默认 keepID，
          // 官方 history.ts 校验 Schema.is(SessionMessage.ID)(null) 为 false 从而不附加 <recent-context>。
          event.result = {
            summary,
            metadata: {
              keepID: keepID ?? null,
              source: PLUGIN_ID,
              summaryPreset: config.summaryPreset,
              keepRecentMessages: config.keepRecentMessages,
            },
          }

          probe({
            hook: "compaction.applied",
            sessionID,
            keepID,
            keepRecentMessages: config.keepRecentMessages,
            summaryPreset: config.summaryPreset,
            summaryChars: summary.length,
          })
        } catch (error) {
          // 生成摘要失败或超时：不设 result，交回官方默认摘要兜底
          probe({ hook: "compaction.fallback", error: error instanceof Error ? error.message : String(error) })
        }
      })
      cleanups.push(() => compactReg.dispose())
    } catch {
      probe({ hook: "compaction.register.failed" })
    }

    // ④ 事件订阅：用步结束真值校准词元锚点，并在压缩完成时重置周期状态
    try {
      const controller = new AbortController()
      const myDir = str(ctx?.location?.directory)

      void (async () => {
        try {
          const stream = ctx?.event?.subscribe?.({
            types: ["session.step.ended", "session.step.failed", "session.compaction.ended", "session.compaction.failed"],
            signal: controller.signal,
          })
          if (!stream) return

          for await (const ev of stream) {
            try {
              const event = ev as {
                type?: unknown
                location?: { directory?: unknown }
                data?: Record<string, unknown>
              }
              const evDir = str(event.location?.directory)
              if (myDir && evDir && evDir !== myDir) continue

              const sessionID = str(event.data?.sessionID)
              if (!sessionID) continue
              const state = sessionState(sessionID)

              if (event.type === "session.step.ended" || event.type === "session.step.failed") {
                const usage = readStepTokens(event.data?.tokens)
                if (usage) {
                  // 本周期第一条带真值的步：它的提示词词元就是官方 precompute 的 cycleStart
                  if (state.cycleStart === undefined) state.cycleStart = usage.prompt
                  state.measured = {
                    tokens: usage.tokens,
                    prompt: usage.prompt,
                    baseChars: state.lastContextChars,
                    at: Date.now(),
                  }
                }
              } else if (event.type === "session.compaction.ended") {
                resetAfterCompaction(state)
                probe({ hook: "event.compaction.ended", sessionID })
              } else if (event.type === "session.compaction.failed") {
                state.pendingProactiveCompaction = undefined
                probe({ hook: "event.compaction.failed", sessionID })
              }
            } catch {
              // 单事件处理异常静默跳过
            }
          }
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
        getConfig: async () => {
          const config = await loadConfig()
          return JSON.parse(JSON.stringify(config)) as never
        },
        setConfig: async (input) => {
          const next = await saveConfig(input)
          return JSON.parse(JSON.stringify(next)) as never
        },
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
