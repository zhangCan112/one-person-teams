import { describe, expect, test } from "bun:test"
import plugin from "./index"
import { keyOf, load, save, type ReviewIO } from "./src/store"
import { memoryIO, sampleStoredReview } from "./src/test-support"
import type { Snapshot } from "./src/types"

type RegisteredTool = {
  readonly name: string
  readonly options?: { readonly namespace?: string; readonly permission?: string }
  readonly description: string
  readonly input: unknown
  readonly execute: (
    input: unknown,
    context: unknown,
  ) => Promise<{ content: string; metadata?: Record<string, unknown> }>
}

type ChangedEvent = {
  readonly sessionID: string
  readonly snapshot?: {
    readonly run?: unknown
    readonly error?: { readonly message: string }
    readonly result?: unknown
  }
}

async function waitFor(check: () => boolean | Promise<boolean>, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    if (await check()) return
    if (Date.now() >= deadline) throw new Error("timed out waiting for condition")
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

async function boot(initial: Snapshot[] = [], pluginOptions: Record<string, unknown> = {}) {
  const memory = memoryIO()
  for (const snapshot of initial) await save(memory.io, snapshot)
  const tools = new Map<string, RegisteredTool>()
  const namespaces: Array<{ name: string; description: string }> = []
  const rpc: Record<string, (input: unknown, call: { signal: AbortSignal }) => Promise<unknown>> = {}
  const changed: ChangedEvent[] = []
  const disposals: string[] = []
  const sessionUpdates: Array<{ input: unknown; options?: { signal?: AbortSignal } }> = []
  const eventSubscriptions: Array<{ types: readonly string[]; signal?: AbortSignal }> = []
  const eventListeners = new Set<(event: unknown) => void>()

  const io: ReviewIO = memory.io
  const ctx = {
    location: { directory: "/repo" },
    options: pluginOptions,
    event: {
      subscribe: (query: { types: readonly string[]; signal?: AbortSignal }) => {
        eventSubscriptions.push({
          types: query.types,
          ...(query.signal ? { signal: query.signal } : {}),
        })
        const queue: unknown[] = []
        let wake: (() => void) | undefined
        let closed = false
        const listener = (event: unknown) => {
          queue.push(event)
          wake?.()
        }
        const onAbort = () => {
          closed = true
          eventListeners.delete(listener)
          wake?.()
        }
        query.signal?.addEventListener("abort", onAbort, { once: true })
        eventListeners.add(listener)
        return {
          async *[Symbol.asyncIterator]() {
            try {
              while (!closed) {
                if (queue.length > 0) {
                  yield queue.shift()
                  continue
                }
                await new Promise<void>((resolve) => {
                  wake = resolve
                  if (queue.length > 0 || closed) resolve()
                })
                wake = undefined
              }
            } finally {
              eventListeners.delete(listener)
              query.signal?.removeEventListener("abort", onAbort)
            }
          },
        }
      },
    },
    storage: {
      get: (key: string) => io.get(key),
      set: (key: string, value: unknown) => io.set(key, value),
      remove: (key: string) => io.remove(key),
      scan: (query: { prefix: string; after?: string }) => io.scan(query),
    },
    session: {
      get: async () => {
        throw new Error("not used")
      },
      context: async () => [],
      prompt: async () => ({}),
      create: async () => ({ id: "ses_new" }),
      remove: async () => undefined,
      interrupt: async () => ({ interrupted: false }),
      update: async (input: unknown, options?: { signal?: AbortSignal }) => {
        sessionUpdates.push({ input, ...(options ? { options } : {}) })
        return {}
      },
    },
    tool: {
      transform: async (
        callback: (editor: {
          namespace: (namespace: { name: string; description: string }) => void
          add: (tool: RegisteredTool) => void
        }) => void,
      ) => {
        callback({
          namespace: (namespace) => namespaces.push(namespace),
          add: (tool) => tools.set(tool.name, tool),
        })
        return {
          dispose: async () => {
            disposals.push("tools")
          },
        }
      },
    },
    rpc: {
      register: async (
        _definition: unknown,
        handlers: Record<string, (input: unknown, call: { signal: AbortSignal }) => Promise<unknown>>,
      ) => {
        Object.assign(rpc, handlers)
        return {
          events: {
            emit: async (_name: string, payload: ChangedEvent) => {
              changed.push(payload)
            },
          },
          dispose: async () => {
            disposals.push("rpc")
          },
        }
      },
    },
  }

  const cleanup = await plugin.setup(ctx as never)
  const emit = (event: unknown) => {
    for (const listener of [...eventListeners]) listener(event)
  }
  return {
    io,
    tools,
    namespaces,
    rpc,
    changed,
    disposals,
    cleanup,
    sessionUpdates,
    eventSubscriptions,
    deleteSession: (sessionID: string) => emit({ type: "session.deleted", data: { sessionID } }),
  }
}

describe("decision-review plugin wiring", () => {
  test("registers the RPC and review tool, reconciles stale runs per directory and exposes the saved report", async () => {
    const booted = await boot([
      {
        sessionID: "ses_repo",
        directory: "/repo",
        updatedAt: 1,
        result: { ...sampleStoredReview, sessionID: "ses_repo", branchSessionID: "fork-repo" },
        run: { attempt: 1, step: 0, startedAt: 1, branchSessionID: "fork-repo" },
      },
      {
        sessionID: "ses_other",
        directory: "/other",
        updatedAt: 1,
        run: { attempt: 1, step: 0, startedAt: 1, branchSessionID: "fork-other" },
      },
    ])

    expect(plugin.id).toBe("decision-review")
    expect(booted.namespaces).toEqual([
      { name: "review", description: "Read the saved decision review report for a session." },
    ])
    const tool = booted.tools.get("read_decision_review")
    expect(tool).toBeDefined()
    expect(tool?.options).toEqual({ namespace: "review", permission: "read_decision_review" })
    expect(Object.keys(booted.rpc).sort()).toEqual(["cancel", "discuss", "get", "start"])

    const repo = await load(booted.io, "ses_repo")
    expect(repo?.run).toBeUndefined()
    expect(repo?.error).toMatchObject({
      code: "stale",
      step: 0,
      branchSessionID: "fork-repo",
      message: expect.stringContaining("interrupted"),
    })
    expect(repo?.result).toMatchObject({ sessionID: "ses_repo", branchSessionID: "fork-repo" })
    const other = await load(booted.io, "ses_other")
    expect(other?.run).toMatchObject({ branchSessionID: "fork-other" })
    expect(other?.error).toBeUndefined()
    expect(booted.changed).toEqual([
      {
        sessionID: "ses_repo",
        snapshot: expect.objectContaining({
          sessionID: "ses_repo",
          error: expect.objectContaining({
            code: "stale",
            step: 0,
            branchSessionID: "fork-repo",
            message: expect.stringContaining("interrupted"),
          }),
        }),
      },
    ])

    const call = { signal: new AbortController().signal }
    const invalid = await booted.rpc.get!({}, call)
    expect(invalid).toEqual({ ok: false, code: "invalid", detail: "sessionID is required" })

    const got = await booted.rpc.get!({ sessionID: "ses_repo" }, call)
    expect(got).toMatchObject({
      ok: true,
      snapshot: {
        sessionID: "ses_repo",
        result: { sessionID: "ses_repo", branchSessionID: "fork-repo" },
      },
    })

    const missing = await booted.rpc.get!({ sessionID: "ses_missing" }, call)
    expect(missing).toMatchObject({ ok: true, snapshot: { sessionID: "ses_missing", directory: "/repo" } })

    const toolResult = await tool!.execute({ sessionID: "ses_repo" }, {})
    expect(toolResult.metadata).toEqual({ ok: true, sourceSessionID: "ses_repo" })
    const payload = JSON.parse(toolResult.content)
    expect(payload).toMatchObject({
      sourceSessionID: "ses_repo",
      analyzedAt: sampleStoredReview.analyzedAt,
      decisionRecord: {
        reviewedBy: sampleStoredReview.reviewedBy,
        audit: sampleStoredReview.audit,
        attention: sampleStoredReview.attention,
        rows: sampleStoredReview.rows,
      },
      reviewReport: sampleStoredReview.report,
    })
    expect(Object.keys(payload)).not.toContain("branchSessionID")
    expect(toolResult.content).not.toContain("fork-repo")

    const toolMissing = await tool!.execute({ sessionID: "ses_missing" }, {})
    expect(toolMissing.metadata).toEqual({ ok: false, code: "not-found" })
    expect(toolMissing.content).toContain("No decision review is saved for session ses_missing")

    await booted.cleanup?.()
    expect(booted.disposals).toContain("rpc")
    expect(booted.disposals).toContain("tools")
    expect(await load(booted.io, "ses_repo")).toBeDefined()
    expect(keyOf("ses_repo")).toBe("review/ses_repo")
  })

  test("removes the stored review when a session.deleted event arrives and aborts the subscription on cleanup", async () => {
    const booted = await boot([
      {
        sessionID: "ses_1",
        directory: "/repo",
        updatedAt: 1,
        result: { ...sampleStoredReview, sessionID: "ses_1" },
      },
      {
        sessionID: "ses_other",
        directory: "/other",
        updatedAt: 1,
        result: { ...sampleStoredReview, sessionID: "ses_other" },
      },
    ])
    expect(booted.eventSubscriptions.map((entry) => entry.types)).toContainEqual(["session.deleted"])

    booted.deleteSession("ses_1")
    await waitFor(async () => (await load(booted.io, "ses_1")) === undefined)
    expect(await load(booted.io, "ses_other")).toMatchObject({ sessionID: "ses_other", directory: "/other" })

    await booted.cleanup?.()
    expect(booted.eventSubscriptions[0]?.signal?.aborted).toBe(true)
  })

  test("start archives the forked branch through session.update", async () => {
    const server = Bun.serve({
      port: 0,
      fetch() {
        return Response.json({
          data: { id: "fork-wired", parentID: null, fork: { sessionID: "ses_1" } },
        })
      },
    })
    try {
      const booted = await boot([], { serverUrl: `http://127.0.0.1:${server.port}` })
      const started = await booted.rpc.start!({ sessionID: "ses_1" }, { signal: new AbortController().signal })
      expect(started).toMatchObject({
        ok: true,
        snapshot: { run: { branchSessionID: "fork-wired" } },
      })
      expect(booted.sessionUpdates).toHaveLength(1)
      expect(booted.sessionUpdates[0]?.input).toEqual({ sessionID: "fork-wired", archived: true })
      expect(booted.sessionUpdates[0]?.options?.signal).toBeInstanceOf(AbortSignal)
      await booted.cleanup?.()
    } finally {
      server.stop(true)
    }
  })
})
