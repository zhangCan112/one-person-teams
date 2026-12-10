import { expect, test } from "bun:test"
import { ServerConnection } from "@/runtime/server/registry"
import type { ServerCtx } from "@/runtime/server/runtime"
import { closeProjectTabs } from "./project-sessions"
import { tabKey, type Tab, type TabInfo } from "./tabs"

const LOCAL = ServerConnection.Key.make("http://localhost:4096")

const REMOTE = ServerConnection.Key.make("https://remote.example")

// The members of the server context `tabProjectDirectory` resolves a tab's project through.
const ctx = {
  data: {
    session: { get: (id: string) => (id === "loaded" ? { id, location: { directory: "/repo/linked" } } : undefined) },
    location: { info: () => undefined },
  },
  projects: {
    forSession: (session: { id: string }) => (session.id === "loaded" ? { worktree: "/repo/app" } : undefined),
    forDirectory: (directory: string) => (directory === "/repo/app" ? { worktree: "/repo/app" } : undefined),
  },
} as unknown as ServerCtx

const draft = (draftID: string, directory: string): Tab => ({ type: "draft", server: LOCAL, draftID, directory })

const session = (sessionId: string, server = LOCAL): Tab => ({ type: "session", server, sessionId })

const plan = (store: Tab[], info: Record<string, TabInfo | undefined>, project = "/repo/app") =>
  closeProjectTabs({ store, info, ctx, server: LOCAL, project: { worktree: project } })

test("collects the project's tabs on that server, and the first tab outside them stays as the landing tab", () => {
  const store = [session("mine"), draft("draft", "/repo/app"), session("project"), session("same-directory", REMOTE)]
  const info = {
    [tabKey(store[0]!)]: { directory: "/other" },
    [tabKey(store[2]!)]: { directory: "/repo/app" },
    [tabKey(store[3]!)]: { directory: "/repo/app" },
  }

  const result = plan(store, info)

  expect([...result.keys]).toEqual([tabKey(store[1]!), tabKey(store[2]!)])
  expect(result.keep).toBe(store[0])
})

test("a loaded session whose directory is a linked worktree still counts for its project", () => {
  const store = [session("loaded")]
  const info = { [tabKey(store[0]!)]: { directory: "/elsewhere" } }

  const result = plan(store, info)

  expect([...result.keys]).toEqual([tabKey(store[0]!)])
  expect(result.keep).toBeUndefined()
})

test("with every tab the project's, no landing tab remains", () => {
  const store = [draft("draft", "/repo/app"), session("project")]
  const info = { [tabKey(store[1]!)]: { directory: "/repo/app" } }

  expect(plan(store, info).keep).toBeUndefined()
})
