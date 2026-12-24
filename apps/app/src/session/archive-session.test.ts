import { expect, test } from "bun:test"
import type { QueryClient } from "@tanstack/solid-query"
import type { ServerConnection } from "@/runtime/server/registry"
import type { ServerCtx } from "@/runtime/server/runtime"
import { SESSION_TABS_REMOVED_EVENT, readSessionTabsRemovedDetail } from "@/shell/titlebar/session-events"
import { archiveSessionFromMenu } from "./archive-session"

const remote = "remote" as ServerConnection.Key
const location = { directory: "/workspace" }

function fakeContext(updates: unknown[]): Pick<ServerCtx, "sdk"> {
  return {
    sdk: {
      api: {
        session: {
          update: async (input: unknown) => {
            updates.push(input)
          },
        },
      },
    },
  } as unknown as Pick<ServerCtx, "sdk">
}

test("archives a root session, removes it from cached lists, invalidates list queries, and closes its tab", async () => {
  const updates: unknown[] = []
  const invalidated: unknown[] = []
  let filtered: unknown
  let detail: ReturnType<typeof readSessionTabsRemovedDetail>
  window.addEventListener(
    SESSION_TABS_REMOVED_EVENT,
    (event) => {
      detail = readSessionTabsRemovedDetail(event)
    },
    { once: true },
  )
  const conn = { key: "conn" }

  const archived = await archiveSessionFromMenu({
    ctx: fakeContext(updates),
    server: remote,
    session: { id: "ses_1", location, time: {} },
    conn,
    queryClient: {
      setQueryData: (_key: unknown, update: (current: unknown) => unknown) => {
        filtered = update([{ id: "ses_0" }, { id: "ses_1" }])
      },
      invalidateQueries: async (input: unknown) => {
        invalidated.push(input)
      },
    } as unknown as Pick<QueryClient, "setQueryData" | "invalidateQueries">,
  })

  expect(archived).toBe(true)
  expect(updates).toEqual([{ sessionID: "ses_1", archived: true }])
  expect(filtered).toEqual([{ id: "ses_0" }])
  expect(invalidated).toEqual([
    { queryKey: ["home-sessions", conn], exact: true },
    { queryKey: ["inbox-sessions", conn], exact: true },
    { queryKey: ["inbox-archived-sessions", conn], exact: true },
  ])
  expect(detail).toEqual({ server: remote, directory: "/workspace", sessionIDs: ["ses_1"] })
})

test("skips the API for subagent and already archived sessions", async () => {
  const updates: unknown[] = []
  const ctx = fakeContext(updates)

  expect(
    await archiveSessionFromMenu({
      ctx,
      server: remote,
      session: { id: "child", parentID: "root", location },
    }),
  ).toBe(false)
  expect(
    await archiveSessionFromMenu({
      ctx,
      server: remote,
      session: { id: "old", location, time: { archived: 1 } },
    }),
  ).toBe(false)
  expect(updates).toEqual([])
})
