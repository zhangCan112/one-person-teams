import { mediaHashFromUri, type OpenCodeClient } from "@opencode/client/promise"

export { mediaHashFromUri }

export type MediaCache = {
  peek(uri: string, mime?: string): string | undefined
  load(uri: string, mime?: string, signal?: AbortSignal): Promise<string | undefined>
  dispose(): void
}

// Rendered attachments, image previews and composer drafts keep the URL they were given without releasing it. Keep
// recently used URLs alive, but bound the cache so a long-lived server connection does not retain every image seen.
const MAX_ENTRIES = 512
const MAX_BYTES = 64 * 1024 * 1024

type CachedMedia = {
  readonly url: string
  readonly bytes: number
}

export function createMediaCache(getApi: () => Pick<OpenCodeClient, "experimental">): MediaCache {
  const urls = new Map<string, CachedMedia>()
  const inflight = new Map<string, Promise<string | undefined>>()
  let bytes = 0
  let disposed = false

  const touch = (hash: string, entry: CachedMedia) => {
    urls.delete(hash)
    urls.set(hash, entry)
  }

  const prune = () => {
    while (urls.size > 1 && (urls.size > MAX_ENTRIES || bytes > MAX_BYTES)) {
      const first = urls.entries().next().value

      if (!first) return
      const [hash, entry] = first

      urls.delete(hash)
      bytes -= entry.bytes
      URL.revokeObjectURL(entry.url)
    }
  }

  const store = (hash: string, url: string, size: number) => {
    const existing = urls.get(hash)

    if (existing) {
      touch(hash, existing)

      return existing.url
    }

    urls.set(hash, { url, bytes: size })
    bytes += size
    prune()

    return url
  }

  const fetchObjectUrl = (hash: string, mime: string) =>
    getApi()
      .experimental.media.get({ hash })
      .then((response) => {
        if (disposed) return undefined

        const data = new Uint8Array(response)
        const url =
          urls.get(hash)?.url ??
          URL.createObjectURL(new Blob([data], { type: mime || "application/octet-stream" }))

        return store(hash, url, data.byteLength)
      })
      .finally(() => inflight.delete(hash))

  const read = (hash: string, mime: string) => {
    const pending = inflight.get(hash) ?? fetchObjectUrl(hash, mime)

    inflight.set(hash, pending)

    return pending
  }

  return {
    peek(uri) {
      const hash = mediaHashFromUri(uri)

      if (disposed || !hash) return undefined
      const cached = urls.get(hash)

      if (!cached) return undefined
      touch(hash, cached)

      return cached.url
    },
    load(uri, mime = "application/octet-stream", signal) {
      const hash = mediaHashFromUri(uri)

      if (disposed || signal?.aborted) return Promise.resolve(undefined)

      // A message's attachment or tool result may name a remote URL. Only inline bytes and media refs may reach an
      // element, so rendering a message can never fetch an image or file from another host.
      if (!hash) return Promise.resolve(/^(?:data|blob):/i.test(uri.trim()) ? uri : undefined)
      const cached = urls.get(hash)

      if (cached) {
        touch(hash, cached)

        return Promise.resolve(cached.url)
      }
      const pending = read(hash, mime)

      if (!signal) return pending

      return new Promise<string | undefined>((resolve, reject) => {
        const onAbort = () => resolve(undefined)

        signal.addEventListener("abort", onAbort, { once: true })
        pending.then(
          (url) => {
            signal.removeEventListener("abort", onAbort)
            resolve(signal.aborted ? undefined : url)
          },
          (error) => {
            signal.removeEventListener("abort", onAbort)

            if (signal.aborted) resolve(undefined)
            else reject(error)
          },
        )
      })
    },
    dispose() {
      disposed = true
      inflight.clear()
      urls.forEach((entry) => URL.revokeObjectURL(entry.url))
      urls.clear()
      bytes = 0
    },
  }
}
