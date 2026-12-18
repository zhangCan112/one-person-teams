import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createHttpForkAdapter, opencodeCliCommands, parseServiceUrl } from "./delegation"

let server: ReturnType<typeof Bun.serve>
let baseUrl = ""
let lastRequest: { method: string; path: string; auth: string | null; body: unknown } | undefined
let mode: "ok" | "not-found" | "session-not-found" | "slow" = "ok"

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    async fetch(request) {
      const url = new URL(request.url)
      lastRequest = {
        method: request.method,
        path: url.pathname,
        auth: request.headers.get("authorization"),
        body: await request.json().catch(() => undefined),
      }
      if (mode === "slow") {
        await new Promise((resolve) => setTimeout(resolve, 120))
        return Response.json({ id: "fork-slow" })
      }
      if (mode === "not-found") {
        return Response.json({ error: { type: "MessageNotFoundError", message: "message not found" } }, { status: 404 })
      }
      if (mode === "session-not-found") {
        return Response.json(
          { _tag: "SessionNotFoundError", sessionID: "root", message: "Session not found: root" },
          { status: 404 },
        )
      }
      return Response.json({
        data: {
          id: "fork-http",
          parentID: null,
          fork: { sessionID: "root", boundary: { type: "before", messageID: "msg_1" } },
        },
      })
    },
  })
  baseUrl = `http://127.0.0.1:${server.port}`
})

afterAll(() => {
  server.stop(true)
})

describe("HTTP fork adapter", () => {
  test("calls the public session.fork endpoint with before boundary and auth", async () => {
    mode = "ok"
    const adapter = createHttpForkAdapter({ baseUrl, authorization: "Basic abc" })
    const result = await adapter.fork(
      { sessionID: "root", before: "msg_1" },
      { signal: new AbortController().signal },
    )
    expect(result).toEqual({
      sessionID: "fork-http",
      parentID: null,
      fork: { sessionID: "root" },
    })
    expect(lastRequest).toEqual({
      method: "POST",
      path: "/api/session/root/fork",
      auth: "Basic abc",
      body: { before: "msg_1" },
    })
  })

  test("maps missing fork boundary and timeouts to stable codes", async () => {
    mode = "not-found"
    const adapter = createHttpForkAdapter({ baseUrl, authorization: "Basic abc" })
    await expect(
      adapter.fork({ sessionID: "root", before: "msg_missing" }, { signal: new AbortController().signal }),
    ).rejects.toMatchObject({ code: "SHADOW_CLONE_FORK_BOUNDARY_NOT_FOUND" })

    mode = "session-not-found"
    await expect(
      adapter.fork({ sessionID: "root", before: "msg_1" }, { signal: new AbortController().signal }),
    ).rejects.toMatchObject({ code: "SHADOW_CLONE_SESSION_NOT_FOUND" })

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
    expect(result.sessionID).toBe("fork-http")
    expect(calls).toEqual([
      ["service", "status"],
      ["service", "get", "password"],
    ])
    expect(lastRequest).toMatchObject({
      path: "/api/session/root/fork",
      auth: `Basic ${Buffer.from("opencode:secret").toString("base64")}`,
    })
  })

  test("prefers the running OpenCode executable and parses status lines with surrounding noise", () => {
    const commands = opencodeCliCommands({
      execPath: "C:\\Users\\me\\AppData\\Roaming\\npm\\node_modules\\@opencode\\cli\\bin\\opencode.exe",
      env: {},
      platform: "win32",
    })
    expect(commands[0]).toMatchObject({ command: "C:\\Users\\me\\AppData\\Roaming\\npm\\node_modules\\@opencode\\cli\\bin\\opencode.exe", shell: false })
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
