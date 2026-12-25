import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createHttpForkAdapter, opencodeCliCommands, parseServiceUrl } from "./fork"

let server: ReturnType<typeof Bun.serve>
let baseUrl = ""
let lastRequest: { method: string; path: string; auth: string | null; body: unknown } | undefined
let mode: "ok" | "not-found" | "server-error" | "slow" | "bare" = "ok"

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
        return Response.json(
          { _tag: "SessionNotFoundError", sessionID: "ses_root", message: "Session not found: ses_root" },
          { status: 404 },
        )
      }
      if (mode === "server-error") {
        return Response.json({ error: { type: "UnknownError", message: "boom" } }, { status: 500 })
      }
      if (mode === "bare") {
        return Response.json({ id: "fork-bare", parentID: null, fork: { sessionID: "ses_root" } })
      }
      return Response.json({
        data: {
          id: "fork-http",
          parentID: null,
          fork: { sessionID: "ses_root", boundary: { type: "through", messageID: "msg_last" } },
        },
      })
    },
  })
  baseUrl = `http://127.0.0.1:${server.port}`
})

afterAll(() => {
  server.stop(true)
})

describe("decision-review HTTP fork adapter", () => {
  test("posts an empty body for a whole-session fork with auth and parses the fork pointer", async () => {
    mode = "ok"
    const adapter = createHttpForkAdapter({ baseUrl, authorization: "Basic abc" })
    const result = await adapter.fork({ sessionID: "ses_root" }, { signal: new AbortController().signal })
    expect(result).toEqual({
      sessionID: "fork-http",
      parentID: null,
      fork: { sessionID: "ses_root" },
    })
    expect(lastRequest).toEqual({
      method: "POST",
      path: "/api/session/ses_root/fork",
      auth: "Basic abc",
      body: {},
    })
  })

  test("accepts a bare session payload for proxy and test shapes", async () => {
    mode = "bare"
    const adapter = createHttpForkAdapter({ baseUrl })
    const result = await adapter.fork({ sessionID: "ses_root" }, { signal: new AbortController().signal })
    expect(result).toEqual({ sessionID: "fork-bare", parentID: null, fork: { sessionID: "ses_root" } })
  })

  test("maps missing sessions, server errors, timeouts and aborts to stable errors", async () => {
    mode = "not-found"
    const adapter = createHttpForkAdapter({ baseUrl })
    await expect(
      adapter.fork({ sessionID: "ses_root" }, { signal: new AbortController().signal }),
    ).rejects.toMatchObject({ code: "DECISION_REVIEW_SESSION_NOT_FOUND" })

    mode = "server-error"
    await expect(
      adapter.fork({ sessionID: "ses_root" }, { signal: new AbortController().signal }),
    ).rejects.toMatchObject({ code: "DECISION_REVIEW_FORK_FAILED" })

    mode = "slow"
    const slow = createHttpForkAdapter({ baseUrl, timeoutMs: 20 })
    await expect(slow.fork({ sessionID: "ses_root" }, { signal: new AbortController().signal })).rejects.toMatchObject({
      code: "DECISION_REVIEW_FORK_TIMEOUT",
    })

    const controller = new AbortController()
    controller.abort()
    await expect(adapter.fork({ sessionID: "ses_root" }, { signal: controller.signal })).rejects.toMatchObject({
      code: "DECISION_REVIEW_FORK_ABORTED",
    })
  })

  test("reports unavailable when no service URL or CLI answer exists", async () => {
    const adapter = createHttpForkAdapter({ env: {}, cli: () => undefined })
    await expect(
      adapter.fork({ sessionID: "ses_root" }, { signal: new AbortController().signal }),
    ).rejects.toMatchObject({ code: "DECISION_REVIEW_FORK_UNAVAILABLE" })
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
    const result = await adapter.fork({ sessionID: "ses_root" }, { signal: new AbortController().signal })
    expect(result.sessionID).toBe("fork-http")
    expect(calls).toEqual([
      ["service", "status"],
      ["service", "get", "password"],
    ])
    expect(lastRequest).toMatchObject({
      path: "/api/session/ses_root/fork",
      auth: `Basic ${Buffer.from("opencode:secret").toString("base64")}`,
    })
  })

  test("parses service URLs and prefers the running OpenCode executable", () => {
    expect(parseServiceUrl("warning\r\nhttp://0.0.0.0:28894/\r\n")).toBe("http://127.0.0.1:28894")
    expect(parseServiceUrl("http://[::]:28894")).toBe("http://127.0.0.1:28894")
    expect(parseServiceUrl("no url here")).toBeUndefined()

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
  })
})
