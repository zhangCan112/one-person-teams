import { describe, expect, test } from "bun:test"
import plugin from "./index"
import { COMPACT_TOOL_NAME } from "./compaction"

interface RegisteredTool {
  readonly name: string
  readonly options?: { readonly codemode?: boolean }
  readonly execute: (
    input: unknown,
    ctx: { sessionID: string; signal: AbortSignal },
  ) => Promise<{ content: string; metadata?: Record<string, unknown> }>
}

interface FakeHarness {
  storage: Map<string, unknown>
  rpcHandlers: {
    getConfig: (input: unknown, ctx: unknown) => Promise<Record<string, unknown>>
    setConfig: (input: unknown, ctx: unknown) => Promise<Record<string, unknown>>
  }
  contextHook: (event: Record<string, unknown>) => Promise<void>
  compactionHook: (event: Record<string, unknown>) => Promise<void>
  registeredTools: () => Map<string, RegisteredTool>
  toolReloadCount: () => number
  compactCalls: Array<{ sessionID: string; delivery?: string }>
  generateCalls: Array<{ prompt: string; model?: unknown }>
  emitEvent: (ev: Record<string, unknown>) => void
  cleanup: () => Promise<void>
}

async function bootPlugin(opts?: {
  parentID?: string
  modelLimit?: number
  generatedSummary?: string
  initialConfig?: Record<string, unknown>
}): Promise<FakeHarness> {
  const storage = new Map<string, unknown>()
  if (opts?.initialConfig) storage.set("config", opts.initialConfig)
  const compactCalls: Array<{ sessionID: string; delivery?: string }> = []
  const generateCalls: Array<{ prompt: string; model?: unknown }> = []
  const queue: Array<Record<string, unknown>> = []
  let wake: (() => void) | undefined
  let closed = false

  let rpcHandlers!: FakeHarness["rpcHandlers"]
  let contextHook!: FakeHarness["contextHook"]
  let compactionHook!: FakeHarness["compactionHook"]
  let transformCallback: ((editor: { add: (def: RegisteredTool) => void }) => void) | undefined
  let toolsMap = new Map<string, RegisteredTool>()
  let reloads = 0

  const runToolTransform = () => {
    const next = new Map<string, RegisteredTool>()
    transformCallback?.({
      add: (def) => {
        next.set(def.name, def)
      },
    })
    toolsMap = next
  }

  const stream = {
    [Symbol.asyncIterator]() {
      return {
        async next() {
          while (queue.length === 0 && !closed) {
            await new Promise<void>((resolve) => {
              wake = resolve
            })
          }
          if (queue.length > 0) return { value: queue.shift()!, done: false }
          return { value: undefined, done: true }
        },
      }
    },
  }

  const fakeCtx = {
    location: { directory: "/repo/test" },
    storage: {
      get: async (key: string) => storage.get(key),
      set: async (key: string, value: unknown) => {
        storage.set(key, value)
      },
      remove: async (key: string) => {
        storage.delete(key)
      },
      scan: async () => ({ items: [] }),
    },
    model: {
      list: async () => [
        {
          providerID: "anthropic",
          id: "claude-sonnet",
          limit: { context: opts?.modelLimit ?? 1_000_000, output: 16_000 },
        },
      ],
    },
    tool: {
      transform: async (cb: (editor: { add: (def: RegisteredTool) => void }) => void) => {
        transformCallback = cb
        runToolTransform()
        return { dispose: async () => {} }
      },
      reload: async () => {
        reloads += 1
        runToolTransform()
      },
    },
    session: {
      get: async ({ sessionID }: { sessionID: string }) => ({ id: sessionID, parentID: opts?.parentID }),
      compact: async (input: { sessionID: string; delivery?: string }) => {
        compactCalls.push(input)
      },
      hook: async (name: string, cb: (event: Record<string, unknown>) => Promise<void>) => {
        if (name === "context") contextHook = cb
        if (name === "compaction") compactionHook = cb
        return { dispose: async () => {} }
      },
    },
    experimental: {
      generate: {
        text: async (input: { prompt: string; model?: unknown }) => {
          generateCalls.push(input)
          return { text: opts?.generatedSummary ?? "## Objective\n- Ship proactive compaction" }
        },
      },
    },
    event: {
      subscribe: ({ signal }: { signal?: AbortSignal }) => {
        signal?.addEventListener("abort", () => {
          closed = true
          wake?.()
        })
        return stream
      },
    },
    rpc: {
      register: async (_def: unknown, handlers: FakeHarness["rpcHandlers"]) => {
        rpcHandlers = handlers
        return { dispose: async () => {} }
      },
    },
  }

  const cleanup = (await plugin.setup(fakeCtx as never)) as () => Promise<void>

  return {
    storage,
    rpcHandlers,
    contextHook,
    compactionHook,
    registeredTools: () => toolsMap,
    toolReloadCount: () => reloads,
    compactCalls,
    generateCalls,
    emitEvent: (ev) => {
      queue.push(ev)
      wake?.()
    },
    cleanup,
  }
}

describe("proactive-compaction plugin integration", () => {
  test("when disabled, does not register compact_context in tool catalog (direct or Code Mode) and injects nothing", async () => {
    const h = await bootPlugin()
    try {
      const cfg = await h.rpcHandlers.getConfig({}, {})
      expect(cfg.enabled).toBe(false)
      expect(h.registeredTools().has(COMPACT_TOOL_NAME)).toBe(false)

      const event = {
        sessionID: "ses_disabled_1",
        model: { providerID: "anthropic", id: "claude-sonnet" },
        system: [{ type: "text", text: "sys" }],
        tools: { [COMPACT_TOOL_NAME]: { description: "d", input: {} }, read: { description: "r", input: {} } },
        messages: [{ id: "u1", role: "user", content: [{ type: "text", text: "x".repeat(300_000) }] }],
      }
      await h.contextHook(event)

      expect(COMPACT_TOOL_NAME in event.tools).toBe(false)
      expect("read" in event.tools).toBe(true)
      expect(event.messages).toHaveLength(1)
      expect(event.messages[0]!.content).toHaveLength(1)
    } finally {
      await h.cleanup()
    }
  })

  test("toggling enabled via RPC reloads tools as direct (codemode: false) and removes them again when turned off", async () => {
    const h = await bootPlugin()
    try {
      expect(h.registeredTools().has(COMPACT_TOOL_NAME)).toBe(false)

      await h.rpcHandlers.setConfig({ enabled: true }, {})
      expect(h.toolReloadCount()).toBe(1)
      const tool = h.registeredTools().get(COMPACT_TOOL_NAME)
      expect(tool).toBeDefined()
      expect(tool?.options?.codemode).toBe(false)

      await h.rpcHandlers.setConfig({ enabled: false }, {})
      expect(h.toolReloadCount()).toBe(2)
      expect(h.registeredTools().has(COMPACT_TOOL_NAME)).toBe(false)
    } finally {
      await h.cleanup()
    }
  })

  test("keeps compact_context visible, injects reminders, and accepts compaction in subagent sessions", async () => {
    const h = await bootPlugin({ parentID: "ses_parent", modelLimit: 1_000_000 })
    try {
      await h.rpcHandlers.setConfig(
        {
          enabled: true,
          thresholdMode: "percent",
          thresholdPercent: 60,
          summaryPreset: "zh-ark",
        },
        {},
      )
      const sessionID = "ses_subagent_1"
      h.emitEvent({
        type: "session.step.ended",
        location: { directory: "/repo/test" },
        data: { sessionID, tokens: { input: 650_000, output: 10_000, reasoning: 0, cache: { read: 0, write: 0 } } },
      })
      await new Promise((r) => setTimeout(r, 10))

      const event = {
        sessionID,
        model: { providerID: "anthropic", id: "claude-sonnet" },
        system: [{ type: "text", text: "sys" }],
        tools: { [COMPACT_TOOL_NAME]: { description: "d", input: {} } },
        messages: [{ id: "m1", role: "user", content: [{ type: "text", text: "hello" }] }],
      }
      await h.contextHook(event)

      expect(COMPACT_TOOL_NAME in event.tools).toBe(true)
      const parts = event.messages[0]!.content as Array<{ text: string }>
      expect(parts).toHaveLength(2)
      expect(parts[1]!.text).toContain("compact_context")

      const tool = h.registeredTools().get(COMPACT_TOOL_NAME)!
      const outcome = await tool.execute({}, { sessionID, signal: new AbortController().signal })
      expect(outcome.metadata?.outcome).toBe("queued")
      expect(h.compactCalls).toEqual([{ sessionID, delivery: "steer" }])
    } finally {
      await h.cleanup()
    }
  })

  test("injects reminder past threshold, isolates proactive compaction, and writes JSON-valid null keepID when keepRecentMessages is 0", async () => {
    const h = await bootPlugin({ modelLimit: 1_000_000 })
    try {
      const updated = await h.rpcHandlers.setConfig(
        {
          enabled: true,
          thresholdMode: "percent",
          thresholdPercent: 60,
          keepRecentMessages: 2,
          summaryPreset: "zh-ark",
        },
        {},
      )
      expect(updated.enabled).toBe(true)
      expect(updated.keepRecentMessages).toBe(2)

      // Feed measured tokens over 60% of 1M
      const sessionID = "ses_soft_isolation_1"
      h.emitEvent({
        type: "session.step.ended",
        location: { directory: "/repo/test" },
        data: { sessionID, tokens: { input: 650_000, output: 10_000, reasoning: 0, cache: { read: 0, write: 0 } } },
      })
      await new Promise((r) => setTimeout(r, 10))

      const ctxEvent = {
        sessionID,
        model: { providerID: "anthropic", id: "claude-sonnet" },
        system: [{ type: "text", text: "sys" }],
        tools: { [COMPACT_TOOL_NAME]: { description: "d", input: {} } },
        messages: [{ id: "m1", role: "user", content: [{ type: "text", text: "hello" }] }],
      }
      await h.contextHook(ctxEvent)

      // Tool stays visible and reminder is appended
      expect(COMPACT_TOOL_NAME in ctxEvent.tools).toBe(true)
      const parts = ctxEvent.messages[0]!.content as Array<{ text: string }>
      expect(parts).toHaveLength(2)
      expect(parts[1]!.text).toContain("66%")
      expect(parts[1]!.text).toContain("compact_context")

      // Model invokes compact_context -> queues official compact with delivery: "steer" (next step boundary)
      const tool = h.registeredTools().get(COMPACT_TOOL_NAME)!
      const outcome = await tool.execute(
        { focus: "keep endpoint contract" },
        { sessionID, signal: new AbortController().signal },
      )
      expect(outcome.metadata?.outcome).toBe("queued")
      expect(h.compactCalls).toEqual([{ sessionID, delivery: "steer" }])

      // First compaction hook -> our proactive compaction takes over with custom summary + keepID
      const softCompactEvent: Record<string, unknown> = {
        sessionID,
        model: { providerID: "anthropic", id: "claude-sonnet" },
        system: [],
        tools: {},
        messages: [
          { id: "m1", role: "user", content: [{ type: "text", text: "first task" }] },
          { id: "m2", role: "assistant", content: [{ type: "text", text: "done first" }] },
          { id: "m3", role: "user", content: [{ type: "text", text: "second task" }] },
          { id: "m4", role: "assistant", content: [{ type: "text", text: "done second" }] },
        ],
      }
      await h.compactionHook(softCompactEvent)
      expect(h.generateCalls).toHaveLength(1)
      expect(h.generateCalls[0]!.prompt).toContain("请将以上对话历史压缩")
      expect(h.generateCalls[0]!.prompt).toContain("keep endpoint contract")
      expect(softCompactEvent.result).toMatchObject({
        summary: "## Objective\n- Ship proactive compaction",
        metadata: {
          keepID: "m3",
          source: "proactive-compaction",
          summaryPreset: "zh-ark",
          keepRecentMessages: 2,
        },
      })

      // Subsequent manual /compact or official auto-compaction -> NO token -> untouched!
      const defaultCompactEvent: Record<string, unknown> = {
        sessionID,
        model: { providerID: "anthropic", id: "claude-sonnet" },
        system: [],
        tools: {},
        messages: softCompactEvent.messages,
      }
      await h.compactionHook(defaultCompactEvent)
      expect(defaultCompactEvent.result).toBeUndefined()
      expect(h.generateCalls).toHaveLength(1)

      // keepRecentMessages = 0 -> metadata.keepID is explicit JSON null (overrides official keepID and survives JSON)
      await h.rpcHandlers.setConfig({ keepRecentMessages: 0 }, {})
      await tool.execute({}, { sessionID, signal: new AbortController().signal })
      const zeroTailEvent: Record<string, unknown> = {
        sessionID,
        model: { providerID: "anthropic", id: "claude-sonnet" },
        system: [],
        tools: {},
        messages: softCompactEvent.messages,
      }
      await h.compactionHook(zeroTailEvent)
      const wire = JSON.parse(JSON.stringify(zeroTailEvent.result)) as { metadata: Record<string, unknown> }
      expect("keepID" in wire.metadata).toBe(true)
      expect(wire.metadata.keepID).toBeNull()
    } finally {
      await h.cleanup()
    }
  })
})
