import { describe, expect, test } from "bun:test"
import plugin from "./index"
import { SHADOW_CLONE_POLICY_REVISION } from "./src/policy"
import { SHADOW_CLONE_POLICY_SOURCE } from "./src/prompt"
import { MemoryStorage } from "./src/test-support"

type RegisteredTool = {
  readonly name: string
  readonly options?: { readonly codemode?: boolean }
  readonly description: string
  readonly input: unknown
  readonly execute: (
    input: unknown,
    context: { readonly sessionID: string; readonly signal: AbortSignal; readonly messageID?: string },
  ) => Promise<{ content: string; metadata?: Record<string, unknown> }>
}

type Hook = (event: Record<string, unknown>) => Promise<void> | void

async function boot() {
  const storage = new MemoryStorage()
  const sessions = new Map<string, Record<string, unknown>>()
  sessions.set("root", { id: "root", location: { directory: "/repo" }, messages: [] })
  sessions.set("child", { id: "child", parentID: "root", location: { directory: "/repo" }, messages: [] })
  const prompts: Array<Record<string, unknown>> = []
  const synthetics: Array<Record<string, unknown>> = []
  const tools = new Map<string, RegisteredTool>()
  const hooks = new Map<string, Hook>()
  const disposals: string[] = []
  let rpcHandlers: Record<string, (input: unknown, call: { signal: AbortSignal }) => Promise<unknown>> = {}
  const changedEvents: unknown[] = []

  const ctx = {
    location: { directory: "/repo" },
    options: {},
    storage: {
      get: (key: string) => storage.get(key),
      set: (key: string, value: unknown) => storage.set(key, value),
      remove: (key: string) => storage.remove(key),
      scan: (options: { prefix: string; after?: string; limit?: number }) => storage.scan(options),
    },
    tool: {
      transform: async (callback: (editor: { add: (definition: RegisteredTool) => void }) => void) => {
        callback({ add: (definition) => tools.set(definition.name, definition) })
        return { dispose: async () => void disposals.push("tools") }
      },
    },
    session: {
      get: async (input: { readonly sessionID: string }) => {
        const info = sessions.get(input.sessionID)
        if (!info) throw new Error("not found")
        return info
      },
      update: async (input: { readonly sessionID: string; readonly metadata?: Record<string, unknown> }) => {
        const info = sessions.get(input.sessionID)
        if (!info) throw new Error("not found")
        if (input.metadata !== undefined) info.metadata = { ...(info.metadata as Record<string, unknown> | undefined), ...input.metadata }
      },
      context: async (input: { readonly sessionID: string }) => {
        const info = sessions.get(input.sessionID)
        if (!info) throw new Error("not found")
        return (info.messages as unknown[]) ?? []
      },
      prompt: async (input: Record<string, unknown>) => {
        prompts.push(input)
        return { id: input.id }
      },
      synthetic: async (input: Record<string, unknown>) => {
        synthetics.push(input)
        return { id: input.id }
      },
      remove: async (input: { readonly sessionID: string }) => {
        sessions.delete(input.sessionID)
      },
      list: async () => [...sessions.values()],
      hook: async (name: string, callback: Hook) => {
        hooks.set(name, callback)
        return { dispose: async () => void disposals.push(`hook:${name}`) }
      },
    },
    rpc: {
      register: async (
        _definition: unknown,
        handlers: Record<string, (input: unknown, call: { signal: AbortSignal }) => Promise<unknown>>,
      ) => {
        rpcHandlers = handlers
        return {
          events: { emit: async (_name: string, payload: unknown) => void changedEvents.push(payload) },
          dispose: async () => void disposals.push("rpc"),
        }
      },
    },
    event: {
      subscribe: () => ({
        async *[Symbol.asyncIterator]() {
          // 测试只验证装配；事件处理由 control/cleanup 单测覆盖。
        },
      }),
    },
  }

  const cleanup = await plugin.setup(ctx as never)
  return { storage, sessions, prompts, synthetics, tools, hooks, rpcHandlers, changedEvents, cleanup, disposals }
}

describe("shadow-clone plugin wiring", () => {
  test("registers direct fork tool, prompt hooks, start-locked RPC and token-consistent policy gating", async () => {
    const booted = await boot()
    const { tools, hooks, rpcHandlers, sessions, changedEvents } = booted
    expect([...tools.keys()].sort()).toEqual(["subagent_fork"])
    for (const tool of tools.values()) expect(tool.options?.codemode).toBe(false)
    for (const name of ["context", "compaction", "generate", "prompt"]) expect(hooks.has(name)).toBe(true)

    const call = { signal: new AbortController().signal }
    const initial = (await rpcHandlers.snapshot!({ sessionID: "root" }, call)) as {
      ok: boolean
      snapshot?: { mode: { enabled: boolean; locked: boolean } }
    }
    expect(initial).toMatchObject({ ok: true, snapshot: { mode: { enabled: false, locked: false } } })

    // 开始前：关闭模式的会话不注入 policy。
    sessions.set("off-root", { id: "off-root", location: { directory: "/repo" }, messages: [] })
    const offEvent: Record<string, unknown> = {
      sessionID: "off-root",
      system: [{ type: "text", text: "base" }],
      tools: {
        read: {},
        subagent_fork: {},
      },
    }
    await hooks.get("context")!(offEvent)
    expect(offEvent.system).toEqual([{ type: "text", text: "base" }])
    expect(Object.keys(offEvent.tools as object)).toEqual(["read"])

    // 开始前写模式成功。
    const set = (await rpcHandlers.setStartMode!({ sessionID: "root", enabled: true }, call)) as {
      ok: boolean
      snapshot?: { mode: { enabled: boolean; locked: boolean } }
    }
    expect(set.ok).toBe(true)
    expect(set.snapshot?.mode).toMatchObject({ enabled: true, locked: false })
    expect(changedEvents.length).toBeGreaterThanOrEqual(1)
    expect(sessions.get("root")?.metadata).toEqual({
      shadowClone: { enabled: true, rootSessionID: "root" },
    })

    // 首个请求注入 policy 并锁定模式。
    const onEvent: Record<string, unknown> = {
      sessionID: "root",
      system: [{ type: "text", text: "base" }],
      tools: {
        read: {},
        subagent_fork: {},
      },
    }
    await hooks.get("context")!(onEvent)
    const injected = onEvent.system as Array<{ metadata?: { source?: string; revision?: number } }>
    expect(injected).toHaveLength(2)
    expect(injected[1]?.metadata).toMatchObject({
      source: SHADOW_CLONE_POLICY_SOURCE,
      revision: SHADOW_CLONE_POLICY_REVISION,
    })
    expect((onEvent.tools as Record<string, unknown>).subagent_fork).toBeDefined()

    // context / compaction / generate 三个请求类型统一注入同一 policy 与 revision。
    for (const hookName of ["compaction", "generate"]) {
      const event: Record<string, unknown> = {
        sessionID: "root",
        system: [{ type: "text", text: "base" }],
        tools: { read: {}, subagent_fork: {} },
      }
      await hooks.get(hookName)!(event)
      expect(event.system).toHaveLength(2)
      expect((event.system as Array<{ metadata?: unknown }>)[1]?.metadata).toMatchObject({
        source: SHADOW_CLONE_POLICY_SOURCE,
        revision: SHADOW_CLONE_POLICY_REVISION,
      })
    }

    const locked = (await rpcHandlers.setStartMode!({ sessionID: "root", enabled: false }, call)) as {
      ok: boolean
      code?: string
    }
    expect(locked).toMatchObject({ ok: false, code: "SHADOW_CLONE_MODE_LOCKED" })

    // 快照包含显式成员，不再包含已移除的任务板字段。
    const snap = (await rpcHandlers.snapshot!({ sessionID: "root" }, call)) as {
      ok: boolean
      snapshot?: {
        mode: { enabled: boolean; locked: boolean }
        tasks?: unknown
        policyRevision?: number
        members: Array<{ sessionID: string; kind: string; parentSessionID?: string }>
      }
    }
    expect(snap.snapshot?.mode).toMatchObject({ enabled: true, locked: true })
    expect(snap.snapshot?.tasks).toBeUndefined()
    expect(snap.snapshot?.policyRevision).toBe(SHADOW_CLONE_POLICY_REVISION)
    expect(snap.snapshot?.members).toEqual([
      expect.objectContaining({ sessionID: "root", kind: "lead" }),
      expect.objectContaining({ sessionID: "child", kind: "subagent", parentSessionID: "root" }),
    ])

    // 另一个未选择模式的新会话被首条 prompt 接纳后立刻锁定为关闭，不能事后开启。
    sessions.set("new-root", { id: "new-root", location: { directory: "/repo" }, messages: [] })
    await hooks.get("prompt")!({ sessionID: "new-root", messageID: "msg_1", prompt: { text: "hi" }, delivery: "steer" })
    const late = (await rpcHandlers.setStartMode!({ sessionID: "new-root", enabled: true }, call)) as {
      ok: boolean
      code?: string
    }
    expect(late).toMatchObject({ ok: false, code: "SHADOW_CLONE_MODE_LOCKED" })

    // fork 缺 boundary 时直接报错、不发 HTTP 请求；控制消息工具已移除。
    expect(tools.get("send_message")).toBeUndefined()
    expect(tools.get("wait_agent")).toBeUndefined()
    const badFork = await tools.get("subagent_fork")!.execute(
      { prompt: "do it" },
      { sessionID: "root", signal: call.signal },
    )
    expect(badFork.metadata).toMatchObject({ ok: false, code: "SHADOW_CLONE_FORK_BOUNDARY_MISSING" })

    // worktree 预留接口默认关闭。
    const worktree = (await rpcHandlers.assignWorktree!(
      { sessionID: "root", memberSessionID: "root" },
      call,
    )) as { ok: boolean; code?: string }
    expect(worktree).toMatchObject({ ok: false, code: "SHADOW_CLONE_WORKTREE_DISABLED" })

    const delta = (await rpcHandlers.getPolicyDelta!({}, call)) as {
      policy: string
      policyRevision: number
      controlTools: string[]
    }
    expect(delta.policyRevision).toBe(SHADOW_CLONE_POLICY_REVISION)
    expect("tools" in delta).toBe(false)
    expect(delta.controlTools).toEqual(["subagent_fork"])

    await booted.cleanup?.()
    expect(booted.disposals).toContain("tools")
    expect(booted.disposals).toContain("rpc")
  })
})
