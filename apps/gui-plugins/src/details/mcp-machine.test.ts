import { describe, expect, test } from "bun:test"
import type { IntegrationInfo, McpServer } from "@opencode/client"
import {
  MCP_TOGGLE_TIMEOUT_MS,
  initialMcpState,
  mcpDialogView,
  mcpRowView,
  mcpSignOutEligible,
  mcpSignOutView,
  signOutMcpCredentials,
  transitionMcp,
  type McpEvent,
  type McpState,
  type McpTransition,
} from "./mcp-machine"

// The state once a popover lists the servers, as every controller starts.
const mounted = transitionMcp(initialMcpState, { type: "mounted" }).state

// Folds the events in order and returns the last transition.
const replay = (events: readonly McpEvent[], state: McpState = mounted) =>
  events.reduce<McpTransition>((last, event) => transitionMcp(last.state, event), { state, effects: [] })

const toggle = (
  name: string,
  enabled: boolean,
  status: "connected" | "disabled" | "failed" = "connected",
): McpEvent => ({
  type: "toggle.requested",
  name,
  enabled,
  status,
})

const opened: McpEvent = { type: "error.opened", name: "playwright", error: "Connection refused" }

describe("transitionMcp", () => {
  test("toggling one server leaves every other row free to toggle", () => {
    const figma = transitionMcp(mounted, toggle("figma", false))

    expect(figma.effects).toEqual([
      { type: "run-toggle", name: "figma", attempt: 1, enabled: false, timeoutMs: MCP_TOGGLE_TIMEOUT_MS },
    ])
    expect(mcpRowView(figma.state, "figma", "connected")).toEqual({ busy: true, pending: true })
    expect(mcpRowView(figma.state, "off", "disabled")).toEqual({ busy: false, pending: false })

    const off = transitionMcp(figma.state, toggle("off", true, "disabled"))

    expect(off.effects).toEqual([
      { type: "run-toggle", name: "off", attempt: 2, enabled: true, timeoutMs: MCP_TOGGLE_TIMEOUT_MS },
    ])

    const settled = transitionMcp(off.state, { type: "toggle.succeeded", name: "off", attempt: 2 })

    expect(settled.effects).toEqual([{ type: "abort-toggle", attempt: 2 }])
    expect(mcpRowView(settled.state, "off", "connected").busy).toBe(false)
    expect(mcpRowView(settled.state, "figma", "connected").busy).toBe(true)
  })

  test("the row and the error dialog share one toggle per server", () => {
    const retrying = replay([opened, toggle("playwright", true, "failed")])

    expect(retrying.effects).toEqual([
      { type: "run-toggle", name: "playwright", attempt: 2, enabled: true, timeoutMs: MCP_TOGGLE_TIMEOUT_MS },
    ])

    const disable = transitionMcp(retrying.state, toggle("playwright", false, "failed"))

    expect(disable).toEqual({ state: retrying.state, effects: [] })
  })

  test("a server that is still connecting takes no toggle", () => {
    const result = transitionMcp(mounted, {
      type: "toggle.requested",
      name: "waiting",
      enabled: false,
      status: "pending",
    })

    expect(result).toEqual({ state: mounted, effects: [] })
    expect(mcpRowView(mounted, "waiting", "pending")).toEqual({ busy: false, pending: true })
  })

  test("the error dialog stays open while a retry connects and shows the retry's new failure", () => {
    const retrying = replay([opened, toggle("playwright", true, "failed")])

    const pending = transitionMcp(retrying.state, {
      type: "server.synced",
      attempt: 1,
      loaded: true,
      status: { status: "pending" },
    })

    expect(pending.effects).toEqual([])
    expect(mcpDialogView(pending.state, 1, "pending")).toEqual({
      name: "playwright",
      error: "Connection refused",
      copied: false,
      busy: true,
    })

    const failed = replay(
      [
        {
          type: "server.synced",
          attempt: 1,
          loaded: true,
          status: { status: "failed", error: "Port 9222 unreachable" },
        },
        { type: "toggle.failed", name: "playwright", attempt: 2, error: "Port 9222 unreachable", server: true },
      ],
      pending.state,
    )

    // The dialog shows the failure, so no toast repeats it.
    expect(failed.effects).toEqual([{ type: "abort-toggle", attempt: 2 }])
    expect(mcpDialogView(failed.state, 1, "failed")).toEqual({
      name: "playwright",
      error: "Port 9222 unreachable",
      copied: false,
      busy: false,
    })

    const connected = replay(
      [
        toggle("playwright", true, "failed"),
        { type: "server.synced", attempt: 1, loaded: true, status: { status: "connected" } },
      ],
      failed.state,
    )

    expect(connected.effects).toEqual([{ type: "close-dialog", attempt: 1 }])
    expect(mcpDialogView(connected.state, 1, "connected")).toBeUndefined()
  })

  test("a retry that succeeds closes the dialog even when the server list did not change", () => {
    const result = replay([
      opened,
      toggle("playwright", true, "failed"),
      { type: "toggle.succeeded", name: "playwright", attempt: 2 },
    ])

    expect(result.effects).toEqual([
      { type: "abort-toggle", attempt: 2 },
      { type: "close-dialog", attempt: 1 },
    ])
  })

  test("a request that throws shows a toast and keeps the dialog's server error", () => {
    const result = replay([
      opened,
      toggle("playwright", true, "failed"),
      { type: "toggle.failed", name: "playwright", attempt: 2, error: "Network error", server: false },
    ])

    expect(result.effects).toEqual([
      { type: "abort-toggle", attempt: 2 },
      { type: "toast-failed", message: "Network error" },
    ])
    expect(mcpDialogView(result.state, 1, "failed")?.error).toBe("Connection refused")
  })

  test("a failed status without a dialog shows a toast that names the server", () => {
    const result = replay([
      toggle("figma", true, "disabled"),
      { type: "toggle.failed", name: "figma", attempt: 1, error: "404 Not Found", server: true },
    ])

    expect(result.effects).toEqual([
      { type: "abort-toggle", attempt: 1 },
      { type: "toast-failed", message: "figma: 404 Not Found" },
    ])
  })

  test("the server list decides when the dialog closes", () => {
    const open = transitionMcp(mounted, opened).state

    expect(open).toMatchObject({ dialog: { status: "open", attempt: 1 } })

    for (const status of [
      { status: "needs_auth", error: "Sign in" },
      { status: "failed", error: "Connection refused" },
    ] as const)
      expect(transitionMcp(open, { type: "server.synced", attempt: 1, loaded: true, status }).state).toBe(open)

    expect(transitionMcp(open, { type: "server.synced", attempt: 1, loaded: false, status: undefined }).state).toBe(
      open,
    )

    for (const status of [{ status: "disabled" }, undefined] as const) {
      const result = transitionMcp(open, { type: "server.synced", attempt: 1, loaded: true, status })

      expect(result.effects).toEqual([{ type: "close-dialog", attempt: 1 }])
      expect(mcpDialogView(result.state, 1, status?.status)).toBeUndefined()
    }
  })

  test("a sign-in hands over from the dialog to the browser before the resources refresh", () => {
    const result = replay([
      opened,
      toggle("playwright", true, "failed"),
      {
        type: "toggle.authorizing",
        name: "playwright",
        attempt: 2,
        url: "https://auth.example/authorize",
        signIn: { integrationID: "oauth", attemptID: "a1", url: "https://auth.example/authorize", lifetime: 60_000 },
      },
    ])

    expect(result.effects).toEqual([
      { type: "close-dialog", attempt: 1 },
      { type: "open-external", url: "https://auth.example/authorize" },
      {
        type: "open-sign-in",
        name: "playwright",
        signIn: { integrationID: "oauth", attemptID: "a1", url: "https://auth.example/authorize", lifetime: 60_000 },
      },
    ])
    expect(mcpRowView(result.state, "playwright", "needs_auth").busy).toBe(true)
  })

  test("results of an attempt that ended change nothing", () => {
    const timedOut = replay([toggle("figma", false), { type: "toggle.timed-out", name: "figma", attempt: 1 }])

    expect(timedOut.effects).toEqual([
      { type: "abort-toggle", attempt: 1 },
      { type: "toast-timed-out", name: "figma" },
    ])

    for (const event of [
      { type: "toggle.succeeded", name: "figma", attempt: 1 },
      { type: "toggle.failed", name: "figma", attempt: 1, error: "late", server: false },
      { type: "toggle.authorizing", name: "figma", attempt: 1, url: "https://auth.example", signIn: undefined },
    ] satisfies McpEvent[])
      expect(transitionMcp(timedOut.state, event)).toEqual({ state: timedOut.state, effects: [] })
  })

  test("a closed or replaced dialog ignores its late events", () => {
    const first = transitionMcp(mounted, opened).state
    const second = transitionMcp(first, { type: "error.opened", name: "figma", error: "Timeout" })

    expect(second.effects).toEqual([
      { type: "close-dialog", attempt: 1 },
      { type: "open-dialog", attempt: 2, name: "figma" },
    ])

    for (const event of [
      { type: "error.dismissed", attempt: 1 },
      { type: "error.copied", attempt: 1, error: "Connection refused" },
      { type: "server.synced", attempt: 1, loaded: true, status: { status: "connected" } },
    ] satisfies McpEvent[])
      expect(transitionMcp(second.state, event).state).toBe(second.state)
  })

  test("the copied mark follows the error text it copied", () => {
    const copied = replay([opened, { type: "error.copied", attempt: 1, error: "Connection refused" }])

    expect(mcpDialogView(copied.state, 1, "failed")?.copied).toBe(true)

    const changed = transitionMcp(copied.state, {
      type: "server.synced",
      attempt: 1,
      loaded: true,
      status: { status: "failed", error: "Port 9222 unreachable" },
    })

    expect(mcpDialogView(changed.state, 1, "failed")).toMatchObject({ error: "Port 9222 unreachable", copied: false })
  })

  test("a popover that closes and reopens keeps the toggle its dialog's retry started", () => {
    const retrying = replay([opened, toggle("playwright", true, "failed"), { type: "error.dismissed", attempt: 1 }])
    const reopened = replay([{ type: "unmounted" }, { type: "mounted" }], retrying.state)

    expect(reopened.state).toMatchObject({ status: "active", mounts: 1, toggles: [{ name: "playwright", attempt: 2 }] })
    expect(mcpRowView(reopened.state, "playwright", "failed")).toEqual({ busy: true, pending: true })

    // The reopened row and a dialog opened again cannot start a second connect for the same server.
    const again = replay([opened, toggle("playwright", true, "failed")], reopened.state)

    expect(again.effects).toEqual([])
    expect(mcpDialogView(again.state, 3, "failed")?.busy).toBe(true)
    expect(transitionMcp(reopened.state, toggle("playwright", false, "failed")).state).toBe(reopened.state)
  })

  test("a list ends once no popover lists it, no toggle runs and no dialog shows", () => {
    const closed = replay([toggle("figma", false), opened, { type: "unmounted" }])

    expect(closed.state).toMatchObject({ status: "active", mounts: 0 })

    const settled = transitionMcp(closed.state, { type: "toggle.succeeded", name: "figma", attempt: 1 })

    expect(settled.state).toMatchObject({ status: "active", mounts: 0 })

    const dismissed = transitionMcp(settled.state, { type: "error.dismissed", attempt: 2 })

    expect(dismissed.state).toEqual({ status: "disposed" })
    expect(transitionMcp(mounted, { type: "unmounted" }).state).toEqual({ status: "disposed" })

    // A second popover or drawer keeps it while the first one closes.
    const both = transitionMcp(mounted, { type: "mounted" }).state

    expect(transitionMcp(both, { type: "unmounted" }).state).toMatchObject({ status: "active", mounts: 1 })
  })

  test("disposal aborts every toggle and closes the dialog", () => {
    const result = replay([toggle("figma", false), toggle("off", true, "disabled"), opened, { type: "disposed" }])

    expect(result).toEqual({
      state: { status: "disposed" },
      effects: [
        { type: "abort-toggle", attempt: 1 },
        { type: "abort-toggle", attempt: 2 },
        { type: "close-dialog", attempt: 3 },
      ],
    })
    expect(transitionMcp(result.state, toggle("figma", true)).state).toBe(result.state)
  })

  test("sign-out asks first, cancels cleanly, and ignores stale events", () => {
    const confirming = transitionMcp(mounted, { type: "sign-out.requested", name: "figma", status: "connected" })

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
    expect(transitionMcp(confirming.state, toggle("figma", false, "connected")).state).toBe(confirming.state)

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
    expect(transitionMcp(failed.state, { type: "sign-out.succeeded", name: "figma", attempt: 1 }).state).toBe(
      failed.state,
    )

    const retry = transitionMcp(failed.state, { type: "sign-out.confirmed", attempt: 1 })
    expect(retry.effects).toEqual([
      { type: "run-sign-out", name: "figma", attempt: 2, timeoutMs: MCP_TOGGLE_TIMEOUT_MS },
    ])
    expect(
      transitionMcp(retry.state, {
        type: "sign-out.failed",
        name: "figma",
        attempt: 1,
        failure: { type: "request", message: "late" },
      }).state,
    ).toBe(retry.state)
    expect(transitionMcp(retry.state, { type: "sign-out.succeeded", name: "figma", attempt: 2 }).state).toMatchObject({
      signOut: { status: "done", attempt: 2 },
    })
  })

  test("a timed-out sign-out fails visibly and closing while running keeps the request tracked", () => {
    const running = replay([
      { type: "sign-out.requested", name: "figma", status: "connected" },
      { type: "sign-out.confirmed", attempt: 1 },
    ])
    const timedOut = transitionMcp(running.state, { type: "sign-out.timed-out", name: "figma", attempt: 1 })
    expect(timedOut.effects).toEqual([{ type: "stop-sign-out", attempt: 1 }])
    expect(mcpSignOutView(timedOut.state)).toMatchObject({ status: "failed", failure: { type: "timed-out" } })

    const closed = transitionMcp(running.state, { type: "sign-out.cancelled", attempt: 1 })
    expect(closed.effects).toEqual([{ type: "close-sign-out", attempt: 1 }])
    expect(mcpSignOutView(closed.state)).toBeUndefined()
    expect(mcpRowView(closed.state, "figma", "connected")).toEqual({ busy: true, pending: true })
    expect(transitionMcp(closed.state, { type: "sign-out.requested", name: "figma", status: "connected" }).state).toBe(
      closed.state,
    )
    expect(transitionMcp(closed.state, toggle("figma", false, "connected")).state).toBe(closed.state)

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

    expect(transitionMcp(running.state, { type: "disposed" }).effects).toEqual([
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
