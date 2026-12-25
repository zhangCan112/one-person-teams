import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createHttpForkAdapter, opencodeCliCommands, parseServiceUrl } from "./delegation"

let server: ReturnType<typeof Bun.serve>
let baseUrl = ""
let requests: Array<{ method: string; path: string; auth: string | null; contentType: string | null; body: unknown }> = []
let mode: "ok" | "export-not-found" | "import-fail" | "invalid-export" | "missing-id" | "slow" = "ok"

function exportResponse() {
  return {
    data: {
      info: {
        id: "root",
        parentID: undefined,
        fork: undefined,
        projectID: "project",
        title: "Fix login",
        agent: "build",
        model: { providerID: "provider", id: "model", variant: "high" },
        cost: 1.25,
        tokens: { input: 10, output: 5, reasoning: 1, cache: { read: 2, write: 3 } },
        time: { created: 1, updated: 2 },
        location: { directory: "/repo" },
        revert: { messageID: "msg_old" },
        outcome: "succeeded",
      },
      messages: [
        { id: "msg_0", type: "user", text: "old", time: { created: 1 } },
        { id: "msg_b", type: "user", text: "boundary", time: { created: 2 } },
      ],
    },
  }
}

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    async fetch(request) {
      const url = new URL(request.url)
      const body = await request.json().catch(() => undefined)
      requests.push({
        method: request.method,
        path: url.pathname + url.search,
        auth: request.headers.get("authorization"),
        contentType: request.headers.get("content-type"),
        body,
      })
      if (mode === "slow") {
        await new Promise((resolve) => setTimeout(resolve, 120))
        return Response.json({ data: exportResponse().data })
      }
      if (url.pathname.startsWith("/api/experimental/session/") && url.pathname.endsWith("/export")) {
        if (mode === "export-not-found") {
          return Response.json(
            { _tag: "SessionNotFoundError", sessionID: "root", message: "Session not found: root" },
            { status: 404 },
          )
        }
        if (mode === "invalid-export") return Response.json({ data: { info: { id: "root" } } })
        return Response.json(exportResponse())
      }
      if (url.pathname === "/api/experimental/session/import") {
        if (mode === "import-fail") {
          return Response.json({ error: { type: "ConflictError", message: "conflict" } }, { status: 409 })
        }
        if (mode === "missing-id") return Response.json({ data: {} })
        const payload = body as { info: { id: string; parentID?: string; fork?: unknown } }
        return Response.json({
          data: {
            id: payload.info.id,
            parentID: payload.info.parentID,
            fork: payload.info.fork,
          },
        })
      }
      return Response.json({ error: { type: "NotFoundError", message: "not found" } }, { status: 404 })
    },
  })
  baseUrl = `http://127.0.0.1:${server.port}`
})

afterAll(() => {
  server.stop(true)
})

describe("HTTP fork adapter", () => {
  test("exports the source, imports a real child with rewritten message ids, parentID, fork pointer and reset accounting", async () => {
    mode = "ok"
    requests = []
    const adapter = createHttpForkAdapter({ baseUrl, authorization: "Basic abc" })
    const result = await adapter.fork(
      { sessionID: "root", before: "msg_current" },
      { signal: new AbortController().signal },
    )
    expect(requests).toHaveLength(2)
    expect(requests[0]).toMatchObject({
      method: "GET",
      path: "/api/experimental/session/root/export?sanitize=false",
      auth: "Basic abc",
    })
    expect(requests[1]).toMatchObject({
      method: "POST",
      path: "/api/experimental/session/import",
      auth: "Basic abc",
      contentType: "application/json",
    })
    const imported = requests[1]!.body as {
      info: Record<string, unknown>
      messages: Array<Record<string, unknown>>
      location: unknown
    }
    expect(result).toMatchObject({
      sessionID: imported.info.id,
      parentID: "root",
      fork: { sessionID: "root" },
    })
    expect(String(imported.info.id)).toMatch(/^ses_/)
    expect(imported.info).toMatchObject({
      parentID: "root",
      fork: { sessionID: "root", boundary: { type: "before", messageID: "msg_current" } },
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      location: { directory: "/repo" },
    })
    expect(imported.info.revert).toBeUndefined()
    expect(imported.info.outcome).toBeUndefined()
    expect(imported.location).toEqual({ directory: "/repo" })
    expect(imported.messages).toHaveLength(2)
    expect(imported.messages.map((message) => message.text)).toEqual(["old", "boundary"])
    expect(imported.messages.every((message) => typeof message.id === "string" && message.id.startsWith("msg_"))).toBe(
      true,
    )
    expect(imported.messages.map((message) => message.id)).not.toContain("msg_0")
    expect(imported.messages.map((message) => message.id)).not.toContain("msg_b")
  })

  test("filters exported messages strictly before the boundary when the boundary is present", async () => {
    mode = "ok"
    requests = []
    const adapter = createHttpForkAdapter({ baseUrl, authorization: "Basic abc" })
    const result = await adapter.fork({ sessionID: "root", before: "msg_b" }, { signal: new AbortController().signal })
    const imported = requests[1]!.body as { info: { fork?: unknown }; messages: Array<Record<string, unknown>> }
    expect(result.parentID).toBe("root")
    expect(imported.info.fork).toEqual({
      sessionID: "root",
      boundary: { type: "before", messageID: "msg_b" },
    })
    expect(imported.messages.map((message) => message.text)).toEqual(["old"])
  })

  test("maps export/import errors and timeouts to stable codes", async () => {
    const adapter = createHttpForkAdapter({ baseUrl, authorization: "Basic abc" })

    mode = "export-not-found"
    await expect(
      adapter.fork({ sessionID: "root", before: "msg_1" }, { signal: new AbortController().signal }),
    ).rejects.toMatchObject({ code: "SHADOW_CLONE_SESSION_NOT_FOUND" })

    mode = "import-fail"
    await expect(
      adapter.fork({ sessionID: "root", before: "msg_1" }, { signal: new AbortController().signal }),
    ).rejects.toMatchObject({ code: "SHADOW_CLONE_FORK_FAILED" })

    mode = "invalid-export"
    await expect(
      adapter.fork({ sessionID: "root", before: "msg_1" }, { signal: new AbortController().signal }),
    ).rejects.toMatchObject({ code: "SHADOW_CLONE_FORK_FAILED" })

    mode = "missing-id"
    await expect(
      adapter.fork({ sessionID: "root", before: "msg_1" }, { signal: new AbortController().signal }),
    ).rejects.toMatchObject({ code: "SHADOW_CLONE_FORK_FAILED" })

    mode = "slow"
    const slow = createHttpForkAdapter({ baseUrl, authorization: "Basic abc", timeoutMs: 20 })
    await expect(
      slow.fork({ sessionID: "root", before: "msg_1" }, { signal: new AbortController().signal }),
    ).rejects.toMatchObject({ code: "SHADOW_CLONE_FORK_TIMEOUT" })
  })

  test("reports SHADOW_CLONE_FORK_UNAVAILABLE when the CLI cannot locate a managed service", async () => {
    const adapter = createHttpForkAdapter({
      env: {},
      cli: () => undefined,
    })
    await expect(
      adapter.fork({ sessionID: "root", before: "msg_1" }, { signal: new AbortController().signal }),
    ).rejects.toMatchObject({ code: "SHADOW_CLONE_FORK_UNAVAILABLE" })
  })

  test("discovers the service URL and password through the public CLI commands", async () => {
    mode = "ok"
    requests = []
    const calls: string[][] = []
    const adapter = createHttpForkAdapter({
      env: {},
      cli: async (args) => {
        calls.push([...args])
        await Promise.resolve()
        if (args.join(" ") === "service status") return `notice\nhttp://0.0.0.0:${server.port}/\n`
        if (args.join(" ") === "service get password") return "secret"
        return undefined
      },
    })
    const result = await adapter.fork({ sessionID: "root", before: "msg_1" }, { signal: new AbortController().signal })
    expect(result.sessionID).toMatch(/^ses_/)
    expect(calls).toEqual([
      ["service", "status"],
      ["service", "get", "password"],
    ])
    expect(requests.map((request) => request.path)).toEqual([
      "/api/experimental/session/root/export?sanitize=false",
      "/api/experimental/session/import",
    ])
    expect(requests[0]?.auth).toBe(`Basic ${Buffer.from("opencode:secret").toString("base64")}`)
  })

  test("prefers the running OpenCode executable and parses status lines with surrounding noise", () => {
    const commands = opencodeCliCommands({
      execPath: "C:\\Users\\me\\AppData\\Roaming\\npm\\node_modules\\@opencode\\cli\\bin\\opencode.exe",
      env: {},
      platform: "win32",
    })
    expect(commands[0]).toMatchObject({
      command: "C:\\Users\\me\\AppData\\Roaming\\npm\\node_modules\\@opencode\\cli\\bin\\opencode.exe",
      shell: false,
    })
    expect(commands.at(-1)).toMatchObject({ command: "opencode", shell: true })

    const runtimeCommands = opencodeCliCommands({
      execPath: "C:\\Program Files\\nodejs\\node.exe",
      env: { PATH: "C:\\Windows\\System32" },
      platform: "win32",
    })
    expect(runtimeCommands).toHaveLength(1)
    expect(runtimeCommands[0]).toMatchObject({ command: "opencode", shell: true })

    expect(parseServiceUrl("warning\r\nhttp://0.0.0.0:28894/\r\n")).toBe("http://127.0.0.1:28894")
    expect(parseServiceUrl("http://[::]:28894")).toBe("http://127.0.0.1:28894")
    expect(parseServiceUrl("no url here")).toBeUndefined()
  })
})
