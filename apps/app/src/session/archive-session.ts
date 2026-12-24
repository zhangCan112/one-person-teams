import type { QueryClient } from "@tanstack/solid-query"
import type { SessionInfo } from "@opencode/client/promise"
import type { ServerConnection } from "@/runtime/server/registry"
import type { ServerCtx } from "@/runtime/server/runtime"
import { notifySessionTabsRemoved } from "@/shell/titlebar/session-events"

type ArchivableSession = Pick<SessionInfo, "id" | "location" | "parentID"> & {
  readonly time?: { readonly archived?: number }
}

/**
 * Archives a root session from a row menu: calls the public API, drops it from the cached Home list, refreshes the
 * cached session lists, and closes its tab. Returns false without calling the API when the session is not archivable.
 */
export async function archiveSessionFromMenu(input: {
  ctx: Pick<ServerCtx, "sdk">
  server: ServerConnection.Key
  session: ArchivableSession
  conn?: unknown
  queryClient?: Pick<QueryClient, "setQueryData" | "invalidateQueries">
}): Promise<boolean> {
  if (input.session.parentID || input.session.time?.archived !== undefined) return false

  await input.ctx.sdk.api.session.update({ sessionID: input.session.id, archived: true })

  if (input.conn !== undefined && input.queryClient) {
    input.queryClient.setQueryData<SessionInfo[]>(["home-sessions", input.conn], (sessions) =>
      sessions?.filter((session) => session.id !== input.session.id),
    )
    for (const queryKey of ["home-sessions", "inbox-sessions", "inbox-archived-sessions"] as const) {
      void input.queryClient.invalidateQueries({ queryKey: [queryKey, input.conn], exact: true })
    }
  }

  notifySessionTabsRemoved({
    server: input.server,
    directory: input.session.location.directory,
    sessionIDs: [input.session.id],
  })
  return true
}
