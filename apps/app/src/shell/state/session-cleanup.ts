import type { ServerConnection } from "@/runtime/server/registry"

export type DeletedSession = { readonly sessionID: string; readonly directory?: string }

export type DeletedSessions = { readonly server: ServerConnection.Key; readonly sessions: readonly DeletedSession[] }

const listeners = new Set<(detail: DeletedSessions) => void>()

export function notifySessionsDeleted(detail: DeletedSessions): void {
  for (const listener of [...listeners]) {
    try {
      listener(detail)
    } catch (error) {
      console.error("[session-cleanup] listener failed", error)
    }
  }
}

export function onSessionsDeleted(listener: (detail: DeletedSessions) => void): () => void {
  listeners.add(listener)

  return () => {
    listeners.delete(listener)
  }
}
