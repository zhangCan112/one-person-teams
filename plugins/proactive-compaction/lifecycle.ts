// proactive-compaction 会话生命周期模块：水位提醒周期、一次性令牌的发放与消费、过期与取消、检查点重置、
// 摘要准备与失败回落都在这里完成；跨 location 实例共享的会话状态、配置缓存、工具重载器和模型窗口缓存也由这里封装。
// index.ts 只把插件 SDK 的存储、模型、会话、生成与定时能力接到这里的端口上。
//
// 隔离（ADR 0007）：只有经 `requestCompaction`（`compact_context` 工具）登记的一次性令牌，才会让
// `compaction` 接管并写入自定义摘要与 `metadata.keepID`；手动 `/compact` 与官方自动压缩没有令牌，原样放行。

import { coord, type Coord } from "./coord"
import {
  buildSoftSummaryPrompt,
  COMPACT_TOOL_NAME,
  requestProactiveCompaction,
  selectKeepMessageId,
  serializeTranscriptForSummary,
  type CompactionMessageLike,
  type ProactiveCompactionToolOutcome,
} from "./compaction"
import { applyConfigPatch, DEFAULT_CONFIG, parseStoredConfig, type ProactiveCompactionConfig } from "./config"
import {
  appendReminderToMessages,
  createSessionCompactionState,
  detectCheckpointId,
  estimateCurrentTokens,
  evaluateReminder,
  hasActivePendingProactiveCompaction,
  isShadowCloneRootSession,
  measureContextChars,
  readStepTokens,
  resetAfterCompaction,
  resolveInputWindow,
  type MutableRequestMessage,
  type SessionCompactionState,
} from "./reminder"

const PLUGIN_ID = "proactive-compaction"
const CONFIG_STORAGE_KEY = "config"
const SHARED_SESSIONS_KEY = "sessions"
const SHARED_MODELS_KEY = "modelWindows"
const SHARED_CONFIG_KEY = "configCache"
const SHARED_RELOADERS_KEY = "toolReloaders"
const MODEL_CACHE_TTL_MS = 5 * 60_000
/** 自定义摘要生成最长等待；超时则不设 result，交回官方默认摘要兜底。 */
const SUMMARY_TIMEOUT_MS = 120_000

export type StoragePort = {
  get(key: string): Promise<unknown>
  set(key: string, value: unknown): Promise<void>
}

export type ModelsPort = {
  list(): Promise<unknown> | unknown
}

export type SessionInfo = {
  readonly parentID?: string | null
  readonly metadata?: Readonly<Record<string, unknown>>
}

export type SessionOptions = { readonly signal?: AbortSignal }

export type SessionPort = {
  get(sessionID: string, options?: SessionOptions): Promise<SessionInfo>
  compact(sessionID: string, options?: SessionOptions): Promise<void>
}

export type GeneratePort = {
  text(
    input: { readonly prompt: string; readonly model: unknown },
    options: { readonly signal: AbortSignal },
  ): Promise<{ readonly text?: string } | undefined>
}

export type Probe = (entry: Record<string, unknown>) => void

export type LifecyclePorts = {
  /** 这个插件实例所属的工作目录；事件流只处理本目录的状态更新。 */
  readonly directory: string
  /** 默认用插件 id 取进程级协调器；测试可以传入独立的协调器，多个实例传同一个即共享状态。 */
  readonly coordinator?: Coord
  readonly storage: StoragePort
  readonly models: ModelsPort
  readonly session: SessionPort
  readonly generate: GeneratePort
  readonly probe?: Probe
  readonly now?: () => number
  readonly setTimer?: (callback: () => void, ms: number) => () => void
}

export type ContextEvent = {
  readonly sessionID?: unknown
  readonly model?: { readonly providerID?: unknown; readonly id?: unknown } | undefined
  readonly system?: readonly unknown[] | undefined
  readonly tools?: Record<string, unknown> | undefined
  readonly messages?: unknown[] | undefined
}

export type CompactionEvent = {
  readonly sessionID?: unknown
  readonly model?: unknown
  readonly messages?: readonly unknown[] | undefined
  result?: unknown
}

export interface SessionLifecycle {
  start(): Promise<void>
  enabledNow(): boolean
  getConfig(): Promise<ProactiveCompactionConfig>
  setConfig(patch: unknown): Promise<ProactiveCompactionConfig>
  addToolReloader(reload: () => Promise<void>): () => void
  requestCompaction(input: unknown, sessionID: string, options?: SessionOptions): Promise<ProactiveCompactionToolOutcome>
  context(event: ContextEvent): Promise<void>
  compaction(event: CompactionEvent): Promise<void>
  event(event: unknown): void
}

interface ModelWindowCache {
  readonly updatedAt: number
  readonly windows: Map<string, number>
}

type SharedState = {
  readonly sessions: Map<string, SessionCompactionState>
  readonly reloaders: Set<() => Promise<void>>
  cachedConfig(): ProactiveCompactionConfig | undefined
  cacheConfig(config: ProactiveCompactionConfig): void
  cachedModels(): ModelWindowCache | undefined
  cacheModels(cache: ModelWindowCache): void
  serial<T>(key: string, critical: () => Promise<T>): Promise<T>
}

function createSharedState(coordinator: Coord): SharedState {
  const getOrCreate = <T>(key: string, make: () => T, isValue: (value: unknown) => value is T): T => {
    const existing = coordinator.shared.get(key)
    if (isValue(existing)) return existing

    const created = make()
    coordinator.shared.set(key, created)
    return created
  }

  return {
    sessions: getOrCreate(
      SHARED_SESSIONS_KEY,
      () => new Map<string, SessionCompactionState>(),
      (value): value is Map<string, SessionCompactionState> => value instanceof Map,
    ),
    reloaders: getOrCreate(
      SHARED_RELOADERS_KEY,
      () => new Set<() => Promise<void>>(),
      (value): value is Set<() => Promise<void>> => value instanceof Set,
    ),
    cachedConfig: () => coordinator.shared.get(SHARED_CONFIG_KEY) as ProactiveCompactionConfig | undefined,
    cacheConfig: (config) => {
      coordinator.shared.set(SHARED_CONFIG_KEY, config)
    },
    cachedModels: () => coordinator.shared.get(SHARED_MODELS_KEY) as ModelWindowCache | undefined,
    cacheModels: (cache) => {
      coordinator.shared.set(SHARED_MODELS_KEY, cache)
    },
    serial: (key, critical) => coordinator.serial(key, critical),
  }
}

const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value))

const str = (value: unknown): string => (typeof value === "string" ? value : "")

const hideCompactTool = (event: ContextEvent) => {
  if (event.tools && COMPACT_TOOL_NAME in event.tools) delete event.tools[COMPACT_TOOL_NAME]
}

export function createLifecycle(ports: LifecyclePorts): SessionLifecycle {
  const now = ports.now ?? (() => Date.now())
  const setTimer =
    ports.setTimer ??
    ((callback: () => void, ms: number) => {
      const timer = setTimeout(callback, ms)
      return () => clearTimeout(timer)
    })
  const probe = ports.probe ?? (() => {})
  const shared = createSharedState(ports.coordinator ?? coord(PLUGIN_ID))

  const sessionState = (sessionID: string): SessionCompactionState => {
    let state = shared.sessions.get(sessionID)
    if (!state) {
      state = createSessionCompactionState()
      shared.sessions.set(sessionID, state)
    }
    return state
  }

  const loadConfig = async (force = false): Promise<ProactiveCompactionConfig> => {
    if (!force) {
      const cached = shared.cachedConfig()
      if (cached) return cached
    }

    let resolved: ProactiveCompactionConfig
    try {
      const stored = await ports.storage.get(CONFIG_STORAGE_KEY)
      resolved = stored === undefined ? DEFAULT_CONFIG : parseStoredConfig(stored)
    } catch {
      resolved = DEFAULT_CONFIG
    }
    shared.cacheConfig(resolved)
    return resolved
  }

  const saveConfig = (patch: unknown): Promise<ProactiveCompactionConfig> =>
    shared.serial(CONFIG_STORAGE_KEY, async () => {
      const current = await loadConfig(true)
      const next = applyConfigPatch(current, patch)
      await ports.storage.set(CONFIG_STORAGE_KEY, next)
      shared.cacheConfig(next)
      if (next.enabled !== current.enabled) {
        await Promise.allSettled([...shared.reloaders].map((reload) => reload()))
      }
      return next
    })

  const lookupModelWindow = async (providerID: string, modelID: string): Promise<number | undefined> => {
    if (!providerID || !modelID) return undefined
    const key = `${providerID}:${modelID}`
    let cache = shared.cachedModels()
    const at = now()

    if (cache && at - cache.updatedAt < MODEL_CACHE_TTL_MS && cache.windows.has(key)) {
      return cache.windows.get(key)
    }

    try {
      const list = await ports.models.list()
      const windows = new Map<string, number>()
      const items = Array.isArray(list)
        ? list
        : Array.isArray((list as { data?: unknown } | undefined)?.data)
          ? (list as { data: unknown[] }).data
          : []

      for (const item of items) {
        if (item === null || typeof item !== "object") continue
        const m = item as { providerID?: unknown; id?: unknown; modelID?: unknown; limit?: unknown }
        const pid = str(m.providerID)
        const mid = str(m.id) || str(m.modelID)
        const win = resolveInputWindow(m.limit)
        if (pid && mid && win) windows.set(`${pid}:${mid}`, win)
      }
      cache = { updatedAt: at, windows }
      shared.cacheModels(cache)
      return windows.get(key)
    } catch {
      return cache?.windows.get(key)
    }
  }

  const resolveSessionRole = async (
    sessionID: string,
    state: SessionCompactionState,
  ): Promise<{ readonly isSubagent: boolean; readonly shadowCloneRoot: boolean }> => {
    if (state.isSubagent !== undefined && state.shadowCloneRoot !== undefined) {
      return { isSubagent: state.isSubagent, shadowCloneRoot: state.shadowCloneRoot }
    }
    try {
      const info = await ports.session.get(sessionID)
      const isSubagent = Boolean(info?.parentID)
      state.isSubagent = isSubagent
      state.shadowCloneRoot = !isSubagent && isShadowCloneRootSession(sessionID, info?.metadata)
      return { isSubagent, shadowCloneRoot: state.shadowCloneRoot }
    } catch {
      return { isSubagent: state.isSubagent ?? false, shadowCloneRoot: state.shadowCloneRoot ?? false }
    }
  }

  const generateSummary = async (
    prompt: string,
    model: unknown,
  ): Promise<{ readonly text?: string } | undefined> => {
    const controller = new AbortController()
    let cancel: () => void = () => {}
    const timeout = new Promise<never>((_, reject) => {
      cancel = setTimer(() => {
        controller.abort()
        reject(new Error("summary generation timed out"))
      }, SUMMARY_TIMEOUT_MS)
    })

    try {
      return await Promise.race([
        Promise.resolve().then(() => ports.generate.text({ prompt, model }, { signal: controller.signal })),
        timeout,
      ])
    } finally {
      cancel()
    }
  }

  const requestCompaction = (
    input: unknown,
    sessionID: string,
    options: SessionOptions = {},
  ): Promise<ProactiveCompactionToolOutcome> =>
    requestProactiveCompaction(input, {
      isEnabled: async () => (await loadConfig()).enabled,
      session: () => ports.session.get(sessionID, options),
      markPending: ({ focus, reason }) => {
        const state = sessionState(sessionID)
        state.pendingProactiveCompaction = { focus, reason, createdAt: now() }
      },
      clearPending: () => {
        const state = sessionState(sessionID)
        state.pendingProactiveCompaction = undefined
      },
      compact: async () => {
        await ports.session.compact(sessionID, options)
      },
    })

  const context = async (event: ContextEvent): Promise<void> => {
    try {
      const config = await loadConfig()
      if (!config.enabled) {
        hideCompactTool(event)
        return
      }

      const sessionID = str(event.sessionID)
      if (!sessionID) return

      const state = sessionState(sessionID)
      const role = await resolveSessionRole(sessionID, state)
      if (role.isSubagent) {
        hideCompactTool(event)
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
        isSubagent: role.isSubagent,
        shadowCloneRoot: role.shadowCloneRoot,
        now: now(),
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
  }

  const compaction = async (event: CompactionEvent): Promise<void> => {
    try {
      const sessionID = str(event.sessionID)
      if (!sessionID) return

      const state = sessionState(sessionID)
      if (!hasActivePendingProactiveCompaction(state, now())) return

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
      const generated = await generateSummary(prompt, event.model)
      const summary = generated?.text?.trim() ?? ""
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
  }

  const event = (raw: unknown): void => {
    try {
      const payload = raw as {
        type?: unknown
        location?: { directory?: unknown }
        data?: Record<string, unknown>
      }
      const eventDirectory = str(payload.location?.directory)
      if (ports.directory && eventDirectory && eventDirectory !== ports.directory) return

      const sessionID = str(payload.data?.sessionID)
      if (!sessionID) return
      const state = sessionState(sessionID)

      if (payload.type === "session.step.ended" || payload.type === "session.step.failed") {
        const usage = readStepTokens(payload.data?.tokens)
        if (usage) {
          // 本周期第一条带真值的步：它的提示词词元就是官方 precompute 的 cycleStart
          if (state.cycleStart === undefined) state.cycleStart = usage.prompt
          state.measured = {
            tokens: usage.tokens,
            prompt: usage.prompt,
            baseChars: state.lastContextChars,
            at: now(),
          }
        }
      } else if (payload.type === "session.compaction.ended") {
        resetAfterCompaction(state)
        probe({ hook: "event.compaction.ended", sessionID })
      } else if (payload.type === "session.compaction.failed") {
        state.pendingProactiveCompaction = undefined
        probe({ hook: "event.compaction.failed", sessionID })
      } else if (payload.type === "session.metadata.updated") {
        if (state.isSubagent === false) {
          state.shadowCloneRoot = isShadowCloneRootSession(sessionID, payload.data?.metadata)
        }
      }
    } catch {
      // 单事件处理异常静默跳过
    }
  }

  return {
    start: async () => {
      await loadConfig(true)
    },
    enabledNow: () => shared.cachedConfig()?.enabled ?? false,
    getConfig: async () => plain(await loadConfig()),
    setConfig: async (patch) => plain(await saveConfig(patch)),
    addToolReloader: (reload) => {
      shared.reloaders.add(reload)
      return () => {
        shared.reloaders.delete(reload)
      }
    },
    requestCompaction,
    context,
    compaction,
    event,
  }
}
