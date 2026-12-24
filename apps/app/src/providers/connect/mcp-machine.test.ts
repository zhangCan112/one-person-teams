import { describe, expect, test } from "bun:test"
import type { IntegrationInfo, McpServer } from "@opencode/client/promise"
import {
  createMcpState,
  isMcpToggling,
  MCP_TOGGLE_TIMEOUT_MS,
  mcpDetailView,
  mcpRowView,
  mcpSignOutEligible,
  mcpSignOutView,
  signOutMcpCredentials,
  transitionMcp,
  type McpEffect,
  type McpEvent,
  type McpState,
} from "./mcp-machine"

function replay(events: McpEvent[], state = transitionMcp(createMcpState(), { type: "mounted" }).state) {
  return events.reduce<{ state: McpState; effects: readonly McpEffect[] }>(
    (step, event) => transitionMcp(step.state, event),
    { state, effects: [] },
  )
}

const failed = (error: string) => ({ status: "failed", error }) as const

const run = (name: string, attempt: number, enabled: boolean): McpEffect => ({
  type: "run-toggle",
  name,
  attempt,
  enabled,
  timeoutMs: MCP_TOGGLE_TIMEOUT_MS,
})

describe("MCP machine", () => {
  test("a retry from the error view stays on it while connecting and shows the new error in place", () => {
    const retrying = replay([
      { type: "detail.opened", name: "playwright", loaded: true, status: failed("Connection refused"), focus: true },
      { type: "detail.copied", attempt: 1, error: "Connection refused" },
      { type: "toggle.requested", name: "playwright", enabled: true, status: "failed" },
    ])

    expect(retrying.effects).toEqual([run("playwright", 2, true)])

    // The server reports that it is connecting; the old auto-back closed the view here.
    const connecting = transitionMcp(retrying.state, {
      type: "server.synced",
      attempt: 1,
      loaded: true,
      status: { status: "pending" },
    })

    expect(connecting.state).toBe(retrying.state)
    expect(mcpDetailView(connecting.state, "pending")).toEqual({
      attempt: 1,
      name: "playwright",
      error: "Connection refused",
      copied: true,
      busy: true,
    })

    const refailed = replay(
      [
        { type: "server.synced", attempt: 1, loaded: true, status: failed("503") },
        { type: "toggle.failed", name: "playwright", attempt: 2, error: "503", server: true },
      ],
      connecting.state,
    )

    expect(refailed.effects).toEqual([{ type: "end-toggle", attempt: 2, ok: false }])
    expect(mcpDetailView(refailed.state, "failed")).toEqual({
      attempt: 1,
      name: "playwright",
      error: "503",
      copied: false,
      busy: false,
    })

    const connected = transitionMcp(refailed.state, {
      type: "server.synced",
      attempt: 1,
      loaded: true,
      status: { status: "connected" },
    })

    expect(connected.effects).toEqual([{ type: "focus-list", attempt: 1 }])
    expect(mcpDetailView(connected.state, "connected")).toBeUndefined()
  })

  test("toggling one server leaves every other server free", () => {
    const figma = replay([{ type: "toggle.requested", name: "figma", enabled: false, status: "connected" }])

    expect(mcpRowView(figma.state, "figma", "connected")).toEqual({ busy: true, pending: true })
    expect(mcpRowView(figma.state, "other", "disabled")).toEqual({ busy: false, pending: false })
    expect(
      transitionMcp(figma.state, { type: "toggle.requested", name: "figma", enabled: true, status: "connected" }).state,
    ).toBe(figma.state)

    const both = transitionMcp(figma.state, {
      type: "toggle.requested",
      name: "other",
      enabled: true,
      status: "disabled",
    })

    expect(both.effects).toEqual([run("other", 2, true)])

    const done = transitionMcp(both.state, { type: "toggle.succeeded", name: "other", attempt: 2 })
    expect(done.effects).toEqual([{ type: "end-toggle", attempt: 2, ok: true }])
    expect(mcpRowView(done.state, "figma", "connected").busy).toBe(true)
    expect(isMcpToggling(done.state)).toBe(true)
  })

  test("a row skips a connecting server, but the composer's explicit request still runs", () => {
    const start = replay([])

    // A row passes the server's status, and a connecting server takes no new toggle.
    expect(
      transitionMcp(start.state, { type: "toggle.requested", name: "figma", enabled: true, status: "pending" }).state,
    ).toBe(start.state)
    // Starting a session sets the draft's state on a server that may still be connecting, so it passes no status.
    expect(
      transitionMcp(start.state, { type: "toggle.requested", name: "figma", enabled: false, status: undefined })
        .effects,
    ).toEqual([run("figma", 1, false)])
  })

  test("the error view opens only on a failed server, and waits for the list when it is not loaded", () => {
    const start = replay([])

    const ok = transitionMcp(start.state, {
      type: "detail.opened",
      name: "ok",
      loaded: true,
      status: { status: "connected" },
      focus: false,
    })

    expect(mcpDetailView(ok.state, "connected")).toBeUndefined()

    const opening = transitionMcp(start.state, {
      type: "detail.opened",
      name: "figma",
      loaded: false,
      status: undefined,
      focus: false,
    })

    expect(mcpDetailView(opening.state, undefined)).toBeUndefined()
    expect(
      transitionMcp(opening.state, { type: "server.synced", attempt: 1, loaded: false, status: undefined }).state,
    ).toBe(opening.state)

    const open = transitionMcp(opening.state, {
      type: "server.synced",
      attempt: 1,
      loaded: true,
      status: failed("boom"),
    })

    expect(mcpDetailView(open.state, "failed")).toMatchObject({ name: "figma", error: "boom" })

    const gone = transitionMcp(opening.state, { type: "server.synced", attempt: 1, loaded: true, status: undefined })
    expect(gone.state).toMatchObject({ detail: { status: "closed" } })
  })

  test("a failure elsewhere toasts, a timeout ends the toggle, and stale results are ignored", () => {
    const toggling = replay([{ type: "toggle.requested", name: "figma", enabled: true, status: "disabled" }])

    expect(
      transitionMcp(toggling.state, { type: "toggle.failed", name: "figma", attempt: 1, error: "boom", server: true })
        .effects,
    ).toEqual([
      { type: "end-toggle", attempt: 1, ok: false },
      { type: "toast-failed", message: "figma: boom" },
    ])
    expect(
      transitionMcp(toggling.state, {
        type: "toggle.failed",
        name: "figma",
        attempt: 1,
        error: "offline",
        server: false,
      }).effects,
    ).toEqual([
      { type: "end-toggle", attempt: 1, ok: false },
      { type: "toast-failed", message: "offline" },
    ])

    const timedOut = transitionMcp(toggling.state, { type: "toggle.timed-out", name: "figma", attempt: 1 })
    expect(timedOut.effects).toEqual([
      { type: "end-toggle", attempt: 1, ok: false },
      { type: "toast-timed-out", name: "figma" },
    ])
    expect(transitionMcp(timedOut.state, { type: "toggle.succeeded", name: "figma", attempt: 1 }).state).toBe(
      timedOut.state,
    )
  })

  test("sign-in hands the error view over to the browser", () => {
    const signIn = { integrationID: "figma-oauth", attemptID: "a", url: "https://auth", lifetime: 1000 }

    const authorizing = replay([
      { type: "detail.opened", name: "figma", loaded: true, status: failed("Sign in"), focus: false },
      { type: "toggle.requested", name: "figma", enabled: true, status: "failed" },
      { type: "toggle.authorizing", name: "figma", attempt: 2, url: "https://auth", signIn },
    ])

    expect(authorizing.effects).toEqual([
      { type: "focus-list", attempt: 1 },
      { type: "open-external", url: "https://auth" },
      { type: "open-sign-in", name: "figma", signIn },
    ])
    expect(mcpRowView(authorizing.state, "figma", "needs_auth").busy).toBe(true)
  })

  test("Back returns focus to the list; unmounting closes without focusing", () => {
    const open = replay([{ type: "detail.opened", name: "figma", loaded: true, status: failed("boom"), focus: true }])
    expect(open.effects).toEqual([{ type: "focus-detail", attempt: 1 }])

    expect(transitionMcp(open.state, { type: "detail.dismissed", attempt: 1 }).effects).toEqual([
      { type: "focus-list", attempt: 1 },
    ])
    expect(transitionMcp(open.state, { type: "detail.closed", attempt: 1 }).effects).toEqual([])
    expect(transitionMcp(open.state, { type: "detail.closed", attempt: 0 }).state).toBe(open.state)
  })

  test("the controller ends once nothing lists it, no toggle runs and no error shows", () => {
    const toggling = replay([
      { type: "toggle.requested", name: "figma", enabled: true, status: "disabled" },
      { type: "unmounted" },
    ])

    expect(toggling.state.status).toBe("active")
    expect(transitionMcp(toggling.state, { type: "toggle.succeeded", name: "figma", attempt: 1 }).state).toEqual({
      status: "disposed",
    })

    expect(transitionMcp(toggling.state, { type: "disposed" }).effects).toEqual([
      { type: "end-toggle", attempt: 1, ok: false },
    ])
  })

  test("sign-out asks first, cancels cleanly, and ignores stale events", () => {
    const confirming = replay([{ type: "sign-out.requested", name: "figma", status: "connected" }])

    expect(confirming.effects).toEqual([{ type: "open-sign-out", attempt: 1, name: "figma" }])
    expect(mcpSignOutView(confirming.state)).toEqual({
      attempt: 1,
      name: "figma",
      status: "confirming",
      busy: false,
      failure: undefined,
    })
    expect(mcpRowView(confirming.state, "figma", "connected")).toEqual({ busy: true, pending: true })
    expect(
      transitionMcp(confirming.state, { type: "sign-out.requested", name: "other", status: "connected" }).state,
    ).toBe(confirming.state)
    expect(transitionMcp(confirming.state, { type: "toggle.requested", name: "figma", enabled: false, status: "connected" }).state).toBe(
      confirming.state,
    )

    const cancelled = transitionMcp(confirming.state, { type: "sign-out.cancelled", attempt: 1 })

    expect(cancelled.effects).toEqual([{ type: "close-sign-out", attempt: 1 }])
    expect(mcpSignOutView(cancelled.state)).toBeUndefined()
    expect(transitionMcp(cancelled.state, { type: "sign-out.cancelled", attempt: 0 }).state).toBe(cancelled.state)
  })

  test("confirmed sign-out runs once, succeeds, toasts, and starts the next attempt fresh", () => {
    const running = replay([
      { type: "sign-out.requested", name: "figma", status: "connected" },
      { type: "sign-out.confirmed", attempt: 1 },
    ])

    expect(running.effects).toEqual([
      { type: "run-sign-out", name: "figma", attempt: 1, timeoutMs: MCP_TOGGLE_TIMEOUT_MS },
    ])
    expect(mcpSignOutView(running.state)).toMatchObject({ attempt: 1, status: "running", busy: true })
    expect(transitionMcp(running.state, { type: "sign-out.confirmed", attempt: 1 }).state).toBe(running.state)

    const done = transitionMcp(running.state, { type: "sign-out.succeeded", name: "figma", attempt: 1 })

    expect(done.effects).toEqual([
      { type: "stop-sign-out", attempt: 1 },
      { type: "close-sign-out", attempt: 1 },
      { type: "toast-signed-out", name: "figma" },
    ])
    expect(done.state).toMatchObject({ signOut: { status: "done", attempt: 1, name: "figma" } })
    expect(mcpSignOutView(done.state)).toBeUndefined()

    const next = transitionMcp(done.state, { type: "sign-out.requested", name: "figma", status: "connected" })
    expect(next.effects).toEqual([{ type: "open-sign-out", attempt: 2, name: "figma" }])
  })

  test("a failed sign-out stays visible and retries under a new attempt; stale results are ignored", () => {
    const running = replay([
      { type: "sign-out.requested", name: "figma", status: "connected" },
      { type: "sign-out.confirmed", attempt: 1 },
    ])
    const failed = transitionMcp(running.state, {
      type: "sign-out.failed",
      name: "figma",
      attempt: 1,
      failure: { type: "request", message: "denied" },
    })

    expect(failed.effects).toEqual([{ type: "stop-sign-out", attempt: 1 }])
    expect(mcpSignOutView(failed.state)).toEqual({
      attempt: 1,
      name: "figma",
      status: "failed",
      busy: false,
      failure: { type: "request", message: "denied" },
    })
    expect(
      transitionMcp(failed.state, { type: "sign-out.succeeded", name: "figma", attempt: 1 }).state,
    ).toBe(failed.state)

    const retry = transitionMcp(failed.state, { type: "sign-out.confirmed", attempt: 1 })

    expect(retry.effects).toEqual([
      { type: "run-sign-out", name: "figma", attempt: 2, timeoutMs: MCP_TOGGLE_TIMEOUT_MS },
    ])
    expect(mcpSignOutView(retry.state)).toMatchObject({ attempt: 2, status: "running" })

    const late = transitionMcp(retry.state, {
      type: "sign-out.failed",
      name: "figma",
      attempt: 1,
      failure: { type: "request", message: "late" },
    })
    expect(late.state).toBe(retry.state)

    const done = transitionMcp(retry.state, { type: "sign-out.succeeded", name: "figma", attempt: 2 })
    expect(done.state).toMatchObject({ signOut: { status: "done", attempt: 2 } })
    expect(done.effects).toContainEqual({ type: "toast-signed-out", name: "figma" })
  })

  test("a timed-out sign-out fails visibly and closing while running keeps the request tracked", () => {
    const running = replay([
      { type: "sign-out.requested", name: "figma", status: "connected" },
      { type: "sign-out.confirmed", attempt: 1 },
    ])
    const timedOut = transitionMcp(running.state, { type: "sign-out.timed-out", name: "figma", attempt: 1 })

    expect(timedOut.effects).toEqual([{ type: "stop-sign-out", attempt: 1 }])
    expect(mcpSignOutView(timedOut.state)).toMatchObject({
      status: "failed",
      failure: { type: "timed-out" },
    })

    const closed = transitionMcp(running.state, { type: "sign-out.cancelled", attempt: 1 })

    expect(closed.effects).toEqual([{ type: "close-sign-out", attempt: 1 }])
    expect(mcpSignOutView(closed.state)).toBeUndefined()
    expect(mcpRowView(closed.state, "figma", "connected")).toEqual({ busy: true, pending: true })
    expect(
      transitionMcp(closed.state, { type: "sign-out.requested", name: "figma", status: "connected" }).state,
    ).toBe(closed.state)
    expect(
      transitionMcp(closed.state, { type: "toggle.requested", name: "figma", enabled: false, status: "connected" })
        .state,
    ).toBe(closed.state)
    expect(transitionMcp(closed.state, { type: "sign-out.cancelled", attempt: 1 }).state).toBe(closed.state)

    const lateSuccess = transitionMcp(closed.state, { type: "sign-out.succeeded", name: "figma", attempt: 1 })

    expect(lateSuccess.state).toMatchObject({ signOut: { status: "done", attempt: 1 } })
    expect(lateSuccess.effects).toContainEqual({ type: "toast-signed-out", name: "figma" })

    const closedFailure = transitionMcp(closed.state, {
      type: "sign-out.failed",
      name: "figma",
      attempt: 1,
      failure: { type: "request", message: "late" },
    })

    expect(closedFailure.state).toMatchObject({ signOut: { status: "closed" } })
    expect(closedFailure.effects).toEqual([
      { type: "stop-sign-out", attempt: 1 },
      { type: "toast-sign-out-failed", name: "figma", failure: { type: "request", message: "late" } },
    ])

    const disposed = transitionMcp(running.state, { type: "disposed" })
    expect(disposed.effects).toEqual([
      { type: "stop-sign-out", attempt: 1 },
      { type: "close-sign-out", attempt: 1 },
    ])
  })

  test("a sign-out confirmation holds the list until it closes", () => {
    const confirming = replay([
      { type: "sign-out.requested", name: "figma", status: "connected" },
      { type: "unmounted" },
    ])

    expect(confirming.state.status).toBe("active")
    expect(transitionMcp(confirming.state, { type: "sign-out.cancelled", attempt: 1 }).state).toEqual({
      status: "disposed",
    })
  })

  test("only an OAuth MCP integration with a stored credential offers sign-out", () => {
    const server = { name: "figma", status: { status: "connected" }, integrationID: "figma-oauth" } as const
    const integration: IntegrationInfo = {
      id: "figma-oauth",
      name: "Figma",
      methods: [{ id: "oauth", type: "oauth", label: "OAuth" }],
      connections: [{ type: "credential", id: "cred-1", label: "Personal", method: "oauth" }],
    }

    expect(mcpSignOutEligible(server, [integration])).toBe(true)
    expect(mcpSignOutEligible(server, undefined)).toBe(false)
    expect(mcpSignOutEligible({ ...server, integrationID: undefined }, [integration])).toBe(false)
    expect(
      mcpSignOutEligible(server, [
        { ...integration, connections: [{ type: "env", name: "TOKEN" }] },
      ]),
    ).toBe(false)
    expect(
      mcpSignOutEligible(server, [{ ...integration, methods: [{ type: "key", label: "API key" }] }]),
    ).toBe(false)
  })

  test("sign-out deletes each stored credential in turn and then refreshes the lists", async () => {
    const calls: string[] = []
    const server: McpServer = {
      name: "figma",
      status: { status: "connected" },
      integrationID: "figma-oauth",
    }
    const integration: IntegrationInfo = {
      id: "figma-oauth",
      name: "Figma",
      methods: [{ id: "oauth", type: "oauth", label: "OAuth" }],
      connections: [
        { type: "credential", id: "cred-1", label: "Personal", method: "oauth" },
        { type: "env", name: "TOKEN" },
        { type: "credential", id: "cred-2", label: "Work", method: "oauth" },
      ],
    }
    const signal = new AbortController().signal
    const result = await signOutMcpCredentials(
      {
        listServers: async () => [server],
        getIntegration: async (integrationID) => {
          expect(integrationID).toBe("figma-oauth")

          return integration
        },
        removeCredential: async (credentialID) => {
          calls.push(`start:${credentialID}`)
          await Promise.resolve()
          calls.push(`end:${credentialID}`)
        },
        refresh: async () => void calls.push("refresh"),
      },
      "figma",
      signal,
    )

    expect(result).toEqual({ status: "signed-out", name: "figma" })
    expect(calls).toEqual(["start:cred-1", "end:cred-1", "start:cred-2", "end:cred-2", "refresh"])
  })

  test("sign-out does nothing without stored credentials and stops at a failed removal", async () => {
    const calls: string[] = []
    const server: McpServer = {
      name: "figma",
      status: { status: "connected" },
      integrationID: "figma-oauth",
    }
    const integration: IntegrationInfo = {
      id: "figma-oauth",
      name: "Figma",
      methods: [{ id: "oauth", type: "oauth", label: "OAuth" }],
      connections: [{ type: "env", name: "TOKEN" }],
    }
    const signal = new AbortController().signal
    const deps = {
      listServers: async () => [server],
      getIntegration: async () => integration,
      removeCredential: async (credentialID: string) => void calls.push(credentialID),
      refresh: async () => void calls.push("refresh"),
    }

    expect(await signOutMcpCredentials(deps, "figma", signal)).toEqual({ status: "no-credentials" })
    expect(calls).toEqual([])
    expect(await signOutMcpCredentials(deps, "missing", signal)).toEqual({ status: "not-found" })
    expect(
      await signOutMcpCredentials(
        { ...deps, listServers: async () => [{ name: "figma", status: { status: "connected" } }] },
        "figma",
        signal,
      ),
    ).toEqual({ status: "no-credentials" })

    const failing = {
      ...deps,
      getIntegration: async (): Promise<IntegrationInfo> => ({
        ...integration,
        connections: [
          { type: "credential", id: "cred-1", label: "Personal", method: "oauth" },
          { type: "credential", id: "cred-2", label: "Work", method: "oauth" },
        ],
      }),
      removeCredential: async (credentialID: string) => {
        calls.push(credentialID)
        if (credentialID === "cred-2") throw new Error("denied")
      },
    }

    await expect(signOutMcpCredentials(failing, "figma", signal)).rejects.toThrow("denied")
    expect(calls).toEqual(["cred-1", "cred-2"])
  })
})
