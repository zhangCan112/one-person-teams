import type { OpenCodeClient, SessionMessageInfo } from "@opencode/client/promise"
import type { MediaCache } from "@/runtime/server/media"

/** A file in a call's result, by the message it is in, the call's ID and its position in the call's content. */
export type ToolFileInput = {
  sessionID: string
  messageID: string
  callID: string
  index: number
  mime: string
}

export type ToolFileCache = {
  peek(callID: string, index: number): string | undefined
  load(input: ToolFileInput, signal?: AbortSignal): Promise<string | undefined>
  dispose(): void
}

const MAX_ENTRIES = 512
const MAX_BYTES = 64 * 1024 * 1024

type CachedFile = {
  readonly url: string
  readonly bytes: number
  readonly owned: boolean
}

/**
 * Reads tool-result files the store keeps without their bytes (`omitToolFileData`) again from their message, one at a
 * time as they show. A file comes back as a `media:` ref when the server stores media in blobs, and otherwise inline;
 * the inline bytes become an object URL, so the message read is the only copy of them on the heap, and only until it
 * is collected.
 */
export function createToolFileCache(getApi: () => Pick<OpenCodeClient, "session">, media: MediaCache): ToolFileCache {
  const urls = new Map<string, CachedFile>()
  const reads = new Map<string, Promise<SessionMessageInfo>>()

  let bytes = 0
  let disposed = false

  const touch = (key: string, entry: CachedFile) => {
    urls.delete(key)
    urls.set(key, entry)
  }

  const prune = () => {
    while (urls.size > 1 && (urls.size > MAX_ENTRIES || bytes > MAX_BYTES)) {
      const first = urls.entries().next().value

      if (!first) return
      const [key, entry] = first

      urls.delete(key)
      bytes -= entry.bytes
      if (entry.owned) URL.revokeObjectURL(entry.url)
    }
  }

  // Tiles of one message ask together, so they share its read.
  const read = (sessionID: string, messageID: string) => {
    const key = `${sessionID}:${messageID}`

    const pending =
      reads.get(key) ??
      getApi()
        .session.message.get({ sessionID, messageID })
        .finally(() => reads.delete(key))

    reads.set(key, pending)

    return pending
  }

  return {
    peek(callID, index) {
      if (disposed) return undefined
      const key = `${callID}:${index}`
      const cached = urls.get(key)

      if (!cached) return undefined
      touch(key, cached)

      return cached.url
    },
    load(input, signal) {
      const key = `${input.callID}:${input.index}`
      const cached = urls.get(key)

      if (disposed || signal?.aborted) return Promise.resolve(undefined)

      if (cached) {
        touch(key, cached)

        return Promise.resolve(cached.url)
      }

      return read(input.sessionID, input.messageID).then((message) => {
        const file = toolFile(message, input.callID, input.index)

        if (!file || disposed || signal?.aborted) return undefined

        if (!file.uri.startsWith("data:")) {
          return media.load(file.uri, file.mime, signal).then((url) => {
            if (!url || disposed) return url

            const existing = urls.get(key)

            if (existing) {
              touch(key, existing)
            } else {
              urls.set(key, { url, bytes: 0, owned: false })
              prune()
            }

            return url
          })
        }

        const existing = urls.get(key)

        if (existing) {
          touch(key, existing)

          return existing.url
        }

        const blob = dataBlob(file.uri, file.mime)
        const url = URL.createObjectURL(blob)

        urls.set(key, { url, bytes: blob.size, owned: true })
        bytes += blob.size
        prune()

        return url
      })
    },
    dispose() {
      disposed = true
      reads.clear()
      urls.forEach((entry) => {
        if (entry.owned) URL.revokeObjectURL(entry.url)
      })
      urls.clear()
      bytes = 0
    },
  }
}

function toolFile(message: SessionMessageInfo, callID: string, index: number) {
  if (message.type !== "assistant") return undefined
  const tool = message.content.findLast((part) => part.type === "tool" && part.id === callID)

  if (tool?.type !== "tool" || !("content" in tool.state)) return undefined
  const item = tool.state.content?.[index]

  return item?.type === "file" ? item : undefined
}

function dataBlob(uri: string, mime: string) {
  const comma = uri.indexOf(",")
  const body = uri.slice(comma + 1)

  if (!uri.slice(0, comma).endsWith(";base64")) return new Blob([decodeURIComponent(body)], { type: mime })

  return new Blob([Uint8Array.from(atob(body), (char) => char.charCodeAt(0))], { type: mime })
}
