import { describe, expect, test } from "bun:test"
import { COMPACT_TOOL_NAME, type CompactionMessageLike } from "./compaction"
import { createCoord, type Coord } from "./coord"
import {
  createLifecycle,
  type CompactionEvent,
  type ContextEvent,
  type GeneratePort,
  type SessionInfo,
} from "./lifecycle"
import { PROACTIVE_COMPACTION_TOKEN_TTL_MS } from "./reminder"

const T0 = 1_000

type TestContextEvent = Omit<ContextEvent, "tools" | "messages"> & {
  readonly tools: Record<string, unknown>
  readonly messages: unknown[]
}

type TestCompactionEvent = CompactionEvent & {
  readonly sessionID: string
  readonly messages: CompactionMessageLike[]
}

const SESSION_MESSAGES: CompactionMessageLike[] = [
  { id: "m1", role: "user", content: [{ type: "text", text: "first task" }] },
  { id: "m2", role: "assistant", content: [{ type: "text", text: "done first" }] },
  { id: "m3", role: "user", content: [{ type: "text", text: "second task" }] },
  { id: "m4", role: "assistant", content: [{ type: "text", text: "done second" }] },
]

function contextEvent(sessionID: string, patch: Partial<TestContextEvent> = {}): TestContextEvent {
  return {
    sessionID,
    model: { providerID: "anthropic", id: "claude-sonnet" },
    system: [{ type: "text", text: "sys" }],
    tools: { [COMPACT_TOOL_NAME]: { description: "compact" }, read: { description: "read" } },
    messages: [{ id: "u1", role: "user", content: [{ type: "text", text: "hello" }] }],
    ...patch,
  }
}

function compactionEvent(sessionID: string): TestCompactionEvent {
  return {
    sessionID,
    model: { providerID: "anthropic", id: "claude-sonnet" },
    messages: SESSION_MESSAGES.map((message) => ({ ...message })),
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })

  return { promise, resolve }
}

function harness(
  options: {
    readonly coordinator?: Coord
    readonly directory?: string
    readonly storage?: Map<string, unknown>
    readonly clock?: { value: number }
  } = {},
) {
  const coordinator = options.coordinator ?? createCoord()
  const storage = options.storage ?? new Map<string, unknown>()
  const clock = options.clock ?? { value: T0 }
  const probes: Array<Record<string, unknown>> = []
  const compactCalls: Array<{ readonly sessionID: string; readonly signal?: AbortSignal }> = []
  const generateCalls: Array<{ readonly prompt: string; readonly model: unknown; readonly signal: AbortSignal }> = []
  const sessionGets: Array<{ readonly sessionID: string; readonly signal?: AbortSignal }> = []
  const timers = new Set<{ readonly ms: number; readonly fn: () => void }>()

  let parentID: string | undefined
  let sessionGet: ((sessionID: string) => Promise<SessionInfo>) | undefined
  let compactImpl: (sessionID: string, options?: { readonly signal?: AbortSignal }) => Promise<void> = async () => {}
  let modelList: () => Promise<unknown> | unknown = async () => [
    {
      providerID: "anthropic",
      id: "claude-sonnet",
      limit: { context: 1_000_000, output: 16_000 },
    },
  ]
  let generateImpl: GeneratePort["text"] = async () => ({ text: "## Summary" })

  const lifecycle = createLifecycle({
    directory: options.directory ?? "/repo/test",
    coordinator,
    storage: {
      get: async (key) => storage.get(key),
      set: async (key, value) => {
        storage.set(key, value)
      },
    },
    models: { list: () => modelList() },
    session: {
      get: async (sessionID, sessionOptions) => {
        sessionGets.push({ sessionID, signal: sessionOptions?.signal })
        return sessionGet ? sessionGet(sessionID) : { parentID }
      },
      compact: async (sessionID, sessionOptions) => {
        compactCalls.push({ sessionID, signal: sessionOptions?.signal })
        await compactImpl(sessionID, sessionOptions)
      },
    },
    generate: {
      text: (input, generateOptions) => {
        generateCalls.push({ prompt: input.prompt, model: input.model, signal: generateOptions.signal })
        return generateImpl(input, generateOptions)
      },
    },
    probe: (entry) => {
      probes.push(entry)
    },
    now: () => clock.value,
    setTimer: (callback, ms) => {
      const timer = { ms, fn: callback }
      timers.add(timer)
      return () => {
        timers.delete(timer)
      }
    },
  })

  return {
    lifecycle,
    coordinator,
    storage,
    clock,
    probes,
    compactCalls,
    generateCalls,
    sessionGets,
    timers,
    setParentID(next: string | undefined) {
      parentID = next
    },
    setSessionGet(next: typeof sessionGet) {
      sessionGet = next
    },
    setCompact(next: typeof compactImpl) {
      compactImpl = next
    },
    setModelList(next: typeof modelList) {
      modelList = next
    },
    setGenerate(next: typeof generateImpl) {
      generateImpl = next
    },
    runTimers() {
      for (const timer of [...timers]) {
        timers.delete(timer)
        timer.fn()
      }
    },
  }
}

describe("proactive-compaction session lifecycle", () => {
  test("关闭态：隐藏工具、不注入提醒、工具被拒且压缩钩子不接管", async () => {
    const h = harness()
    await h.lifecycle.start()
    expect(h.lifecycle.enabledNow()).toBe(false)

    const context = contextEvent("ses_off")
    await h.lifecycle.context(context)

    expect(COMPACT_TOOL_NAME in context.tools).toBe(false)
    expect("read" in context.tools).toBe(true)
    expect(context.messages).toHaveLength(1)
    expect((context.messages[0] as { content: unknown[] }).content).toHaveLength(1)

    const outcome = await h.lifecycle.requestCompaction({}, "ses_off", {
      signal: new AbortController().signal,
    })
    expect(outcome.metadata.outcome).toBe("disabled")
    expect(h.compactCalls).toHaveLength(0)
    expect(h.sessionGets).toHaveLength(0)

    const compaction = compactionEvent("ses_off")
    await h.lifecycle.compaction(compaction)
    expect(compaction.result).toBeUndefined()
    expect(h.generateCalls).toHaveLength(0)
    expect(h.probes).toHaveLength(0)
  })

  test("子会话：同样保留工具、注入提醒并可发起主动压缩", async () => {
    const h = harness()
    h.setParentID("ses_parent")
    await h.lifecycle.setConfig({ enabled: true, thresholdMode: "tokens", thresholdTokens: 10_000 })

    const context = contextEvent("ses_child", {
      messages: [{ id: "u1", role: "user", content: [{ type: "text", text: "x".repeat(200_000) }] }],
    })
    await h.lifecycle.context(context)

    expect(COMPACT_TOOL_NAME in context.tools).toBe(true)
    expect(context.messages).toHaveLength(1)
    expect((context.messages[0] as { content: unknown[] }).content).toHaveLength(2)
    expect(h.probes[h.probes.length - 1]).toMatchObject({ hook: "context", sessionID: "ses_child", decision: "nudge" })

    const outcome = await h.lifecycle.requestCompaction({}, "ses_child")
    expect(outcome.metadata.outcome).toBe("queued")
    expect(h.compactCalls).toHaveLength(1)
    expect(h.compactCalls[0]).toMatchObject({ sessionID: "ses_child" })

    const compaction = compactionEvent("ses_child")
    await h.lifecycle.compaction(compaction)
    expect(compaction.result).toMatchObject({
      summary: "## Summary",
      metadata: { source: "proactive-compaction" },
    })
    expect(h.generateCalls).toHaveLength(1)
  })

  test("影分身提醒只对根会话生效：根会话按 20% 提示 fork，fork 成员会话不再被提示 fork", async () => {
    const h = harness()
    await h.lifecycle.setConfig({ enabled: true })
    const huge = "x".repeat(900_000)

    h.setSessionGet(async (sessionID) => ({
      parentID: undefined,
      metadata: { shadowClone: { enabled: true, rootSessionID: "ses_shadow_root" } },
    }))
    const root = contextEvent("ses_shadow_root", {
      messages: [{ id: "u1", role: "user", content: [{ type: "text", text: huge }] }],
    })
    await h.lifecycle.context(root)
    expect(h.probes[h.probes.length - 1]).toMatchObject({ hook: "context", decision: "nudge" })
    expect((root.messages[0] as { content: unknown[] }).content).toHaveLength(2)
    const rootContent = (root.messages[0] as { content: Array<{ text?: string }> }).content
    expect(rootContent[1]?.text).toContain("subagent_fork")

    const fork = contextEvent("ses_shadow_fork", {
      messages: [{ id: "u1", role: "user", content: [{ type: "text", text: huge }] }],
    })
    await h.lifecycle.context(fork)
    expect(h.probes[h.probes.length - 1]).toMatchObject({ hook: "context", decision: "skip", reason: "below-threshold" })
    expect((fork.messages[0] as { content: unknown[] }).content).toHaveLength(1)
  })

  test("影分身模式 metadata 更新事件能让旧会话随后获得 fork 提醒", async () => {
    const h = harness()
    await h.lifecycle.setConfig({ enabled: true })
    const huge = "x".repeat(900_000)
    const sessionID = "ses_old_shadow"
    let metadata: Record<string, unknown> | undefined

    h.setSessionGet(async (id) => ({ parentID: undefined, metadata }))
    const first = contextEvent(sessionID, {
      messages: [{ id: "u1", role: "user", content: [{ type: "text", text: huge }] }],
    })
    await h.lifecycle.context(first)
    expect(h.probes[h.probes.length - 1]).toMatchObject({ hook: "context", decision: "skip", reason: "below-threshold" })

    h.lifecycle.event({
      type: "session.metadata.updated",
      location: { directory: "/repo/test" },
      data: { sessionID, metadata: { shadowClone: { enabled: true, rootSessionID: sessionID } } },
    })
    const second = contextEvent(sessionID, {
      messages: [{ id: "u1", role: "user", content: [{ type: "text", text: huge }] }],
    })
    await h.lifecycle.context(second)
    expect(h.probes[h.probes.length - 1]).toMatchObject({ hook: "context", decision: "nudge" })
    expect((second.messages[0] as { content: unknown[] }).content).toHaveLength(2)
  })

  test("摘要超时：中止生成、不设摘要结果并回落官方默认压缩", async () => {
    const h = harness()
    await h.lifecycle.setConfig({ enabled: true })
    const sessionID = "ses_timeout"
    expect((await h.lifecycle.requestCompaction({ focus: "keep notes" }, sessionID)).metadata.outcome).toBe("queued")
    expect(h.compactCalls).toHaveLength(1)

    const started = deferred<void>()
    let signal: AbortSignal | undefined
    h.setGenerate((_input, options) => {
      signal = options.signal
      started.resolve()
      return new Promise(() => {})
    })

    const compaction = compactionEvent(sessionID)
    const pending = h.lifecycle.compaction(compaction)
    await started.promise

    expect(h.timers.size).toBe(1)
    expect([...h.timers][0]?.ms).toBe(120_000)
    h.runTimers()
    await pending

    expect(signal?.aborted).toBe(true)
    expect(compaction.result).toBeUndefined()
    expect(h.timers.size).toBe(0)
    expect(h.probes[h.probes.length - 1]).toMatchObject({
      hook: "compaction.fallback",
      error: "summary generation timed out",
    })
    expect(h.generateCalls).toHaveLength(1)

    // 令牌已消费，之后的手动 /compact 或官方自动压缩不受影响。
    const manual = compactionEvent(sessionID)
    await h.lifecycle.compaction(manual)
    expect(manual.result).toBeUndefined()
    expect(h.generateCalls).toHaveLength(1)
  })

  test("摘要生成失败或为空：回落官方默认压缩并消费令牌", async () => {
    const h = harness()
    await h.lifecycle.setConfig({ enabled: true })
    const sessionID = "ses_fallback"
    expect((await h.lifecycle.requestCompaction({}, sessionID)).metadata.outcome).toBe("queued")

    h.setGenerate(async () => {
      throw new Error("upstream failed")
    })
    const failed = compactionEvent(sessionID)
    await h.lifecycle.compaction(failed)
    expect(failed.result).toBeUndefined()
    expect(h.timers.size).toBe(0)
    expect(h.probes[h.probes.length - 1]).toMatchObject({
      hook: "compaction.fallback",
      error: "upstream failed",
    })

    // 失败已消费令牌，后续手动压缩不再被接管。
    const manual = compactionEvent(sessionID)
    await h.lifecycle.compaction(manual)
    expect(manual.result).toBeUndefined()
    expect(h.generateCalls).toHaveLength(1)

    expect((await h.lifecycle.requestCompaction({}, sessionID)).metadata.outcome).toBe("queued")
    h.setGenerate(async () => ({ text: "   " }))
    const empty = compactionEvent(sessionID)
    await h.lifecycle.compaction(empty)
    expect(empty.result).toBeUndefined()
    expect(h.generateCalls).toHaveLength(2)
  })

  test("一次性令牌：过期、压缩失败取消与下一次上下文请求作废", async () => {
    const h = harness()
    await h.lifecycle.setConfig({ enabled: true })
    const sessionID = "ses_token"

    h.setCompact(async () => {
      throw new Error("busy")
    })
    const rejected = await h.lifecycle.requestCompaction({}, sessionID)
    expect(rejected.metadata.outcome).toBe("failed")
    const afterRejected = compactionEvent(sessionID)
    await h.lifecycle.compaction(afterRejected)
    expect(afterRejected.result).toBeUndefined()
    expect(h.generateCalls).toHaveLength(0)

    h.setCompact(async () => {})
    expect((await h.lifecycle.requestCompaction({}, sessionID)).metadata.outcome).toBe("queued")
    h.clock.value += PROACTIVE_COMPACTION_TOKEN_TTL_MS + 1
    const expired = compactionEvent(sessionID)
    await h.lifecycle.compaction(expired)
    expect(expired.result).toBeUndefined()
    expect(h.generateCalls).toHaveLength(0)

    expect((await h.lifecycle.requestCompaction({}, sessionID)).metadata.outcome).toBe("queued")
    await h.lifecycle.context(contextEvent(sessionID))
    const invalidated = compactionEvent(sessionID)
    await h.lifecycle.compaction(invalidated)
    expect(invalidated.result).toBeUndefined()
    expect(h.generateCalls).toHaveLength(0)

    expect((await h.lifecycle.requestCompaction({}, sessionID)).metadata.outcome).toBe("queued")
    const proactive = compactionEvent(sessionID)
    await h.lifecycle.compaction(proactive)
    expect(proactive.result).toMatchObject({
      summary: "## Summary",
      metadata: { source: "proactive-compaction" },
    })
    expect(h.generateCalls).toHaveLength(1)
  })

  test("检查点变化：重置本周期计数并留出一步宽限期", async () => {
    const h = harness()
    await h.lifecycle.setConfig({ enabled: true, thresholdMode: "tokens", thresholdTokens: 10_000, cooldownSteps: 1 })
    const sessionID = "ses_checkpoint"
    const huge = "x".repeat(120_000)

    const first = contextEvent(sessionID, {
      messages: [{ id: "u1", role: "user", content: [{ type: "text", text: huge }] }],
    })
    await h.lifecycle.context(first)
    expect(h.probes[h.probes.length - 1]).toMatchObject({ hook: "context", decision: "nudge" })

    const checkpointMessages = () => [
      {
        id: "cmp_1",
        role: "user",
        content: [{ type: "text", text: "<conversation-checkpoint>summary</conversation-checkpoint>" }],
      },
      { id: "u2", role: "user", content: [{ type: "text", text: huge }] },
    ]
    const checkpoint = contextEvent(sessionID, { messages: checkpointMessages() })
    await h.lifecycle.context(checkpoint)
    expect(h.probes[h.probes.length - 1]).toMatchObject({
      hook: "context",
      decision: "skip",
      reason: "post-compaction-grace",
    })
    expect((checkpoint.messages[1] as { content: unknown[] }).content).toHaveLength(1)

    const afterGrace = contextEvent(sessionID, { messages: checkpointMessages() })
    await h.lifecycle.context(afterGrace)
    expect(h.probes[h.probes.length - 1]).toMatchObject({ hook: "context", decision: "nudge" })
    expect((afterGrace.messages[1] as { content: unknown[] }).content).toHaveLength(2)
  })

  test("跨实例共享：配置缓存、重载器、会话状态与一次性令牌在实例间共享", async () => {
    const coordinator = createCoord()
    const storage = new Map<string, unknown>()
    const clock = { value: T0 }
    const a = harness({ coordinator, storage, clock, directory: "/repo/a" })
    const b = harness({ coordinator, storage, clock, directory: "/repo/b" })

    await a.lifecycle.setConfig({
      enabled: true,
      thresholdMode: "tokens",
      thresholdTokens: 50_000,
      cooldownSteps: 1,
    })
    expect(b.lifecycle.enabledNow()).toBe(true)
    expect((await b.lifecycle.getConfig()).enabled).toBe(true)

    const reloadsA: string[] = []
    const reloadsB: string[] = []
    a.lifecycle.addToolReloader(async () => {
      reloadsA.push("reload")
    })
    b.lifecycle.addToolReloader(async () => {
      reloadsB.push("reload")
    })
    await a.lifecycle.setConfig({ enabled: false })
    expect(reloadsA).toEqual(["reload"])
    expect(reloadsB).toEqual(["reload"])
    expect(b.lifecycle.enabledNow()).toBe(false)
    await a.lifecycle.setConfig({ enabled: true })
    expect(reloadsA).toHaveLength(2)
    expect(reloadsB).toHaveLength(2)

    const sessionID = "ses_shared"
    const initial = contextEvent(sessionID)
    await a.lifecycle.context(initial)
    expect(a.probes[a.probes.length - 1]).toMatchObject({
      hook: "context",
      decision: "skip",
      reason: "below-threshold",
    })

    const stepEvent = {
      type: "session.step.ended",
      location: { directory: "/repo/b" },
      data: {
        sessionID,
        tokens: { input: 60_000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      },
    }

    // a 不属于 /repo/b，事件被忽略；随后 a 的上下文仍低于水位。
    a.lifecycle.event(stepEvent)
    const ignored = contextEvent(sessionID)
    await a.lifecycle.context(ignored)
    expect(a.probes[a.probes.length - 1]).toMatchObject({
      hook: "context",
      decision: "skip",
      reason: "below-threshold",
    })

    // b 处理该事件，写入共享的会话状态；a 的上下文立刻读到真值锚并注入提醒。
    b.lifecycle.event(stepEvent)
    const sharedContext = contextEvent(sessionID)
    await a.lifecycle.context(sharedContext)
    expect(a.probes[a.probes.length - 1]).toMatchObject({
      hook: "context",
      sessionID,
      decision: "nudge",
      usedTokens: 60_000,
    })
    expect((sharedContext.messages[0] as { content: unknown[] }).content).toHaveLength(2)

    // a 通过工具登记一次性令牌，b 的压缩钩子消费它；a 随后的压缩钩子没有令牌。
    expect((await a.lifecycle.requestCompaction({ focus: "shared" }, sessionID)).metadata.outcome).toBe("queued")
    expect(a.compactCalls).toHaveLength(1)

    const eventB = compactionEvent(sessionID)
    await b.lifecycle.compaction(eventB)
    expect(eventB.result).toMatchObject({
      summary: "## Summary",
      metadata: { source: "proactive-compaction" },
    })
    expect(b.generateCalls).toHaveLength(1)

    const eventA = compactionEvent(sessionID)
    await a.lifecycle.compaction(eventA)
    expect(eventA.result).toBeUndefined()
    expect(a.generateCalls).toHaveLength(0)
  })
})
