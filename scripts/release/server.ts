// 发布版 Web 服务（Node 版）。由 `bun run release` 打包成 server.mjs，随 release 一起分发；
// 开发时的 scripts/host.ts 保持不变。只用 Node 内置模块和打包进来的 ws。
import { spawn } from "node:child_process"
import { createReadStream, existsSync, statSync } from "node:fs"
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http"
import { request as httpsRequest } from "node:https"
import { homedir } from "node:os"
import { dirname, extname, join, resolve, sep } from "node:path"
import type { Duplex } from "node:stream"
import { fileURLToPath } from "node:url"
import WebSocket, { WebSocketServer } from "ws"
import { t } from "../cli-i18n"
import { storageUsage } from "../../apps/app/storage-usage.ts"
import { ensureManagedServiceUrl, managedServiceAuthorization } from "../opencode-service"

const root = dirname(fileURLToPath(import.meta.url))
const dist = resolve(root, "web")
const hostname = process.env.UI_HOST?.trim() || "127.0.0.1"
const envPort = process.env.UI_PORT?.trim()
const requestedPort = envPort ? Number(envPort) : 5173
const openBrowserEnabled = process.env.UI_OPEN !== "0"

if (!existsSync(join(dist, "index.html"))) {
  console.error(
    t(
      `没有找到发布包里的 Web 资源：${join(dist, "index.html")}。请重新执行 bun run release。`,
      `No web assets found at ${join(dist, "index.html")}. Run bun run release again.`,
    ),
  )
  process.exit(1)
}
if (!Number.isInteger(requestedPort) || requestedPort <= 0 || requestedPort > 65535) {
  console.error(t(`UI_PORT 不是有效端口：${envPort}`, `UI_PORT is not a valid port: ${envPort}`))
  process.exit(1)
}

const forwarded = ["/api", "/auth"]
const notFound = ["/_assets", "/icons"]
const isForwarded = (path: string) => forwarded.some((prefix) => path === prefix || path.startsWith(prefix + "/"))
const hopByHop = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
])

const securityHeaders: Record<string, string> = {
  "content-security-policy":
    "img-src 'self' data: blob:; media-src 'self' data: blob:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "x-one-person-teams": "1",
}

const mime: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".wasm": "application/wasm",
  ".pdf": "application/pdf",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
}

function secure(res: ServerResponse) {
  for (const [name, value] of Object.entries(securityHeaders)) res.setHeader(name, value)
}

function plain(res: ServerResponse, status: number, body: string, contentType = "text/plain; charset=utf-8") {
  const payload = Buffer.from(body)
  res.writeHead(status, { "content-type": contentType, "content-length": payload.length })
  res.end(payload)
}

function resolveAsset(pathname: string): string | undefined {
  let decoded: string
  try {
    decoded = decodeURIComponent(pathname)
  } catch {
    return undefined
  }
  const safe = decoded.replace(/\\/g, "/")
  if (safe.includes("\0") || safe.split("/").includes("..")) return undefined
  if (safe === "/" || safe === "") return resolve(dist, "index.html")
  const candidate = resolve(dist, safe.replace(/^\/+/, ""))
  if (candidate !== dist && !candidate.startsWith(dist + sep)) return undefined
  try {
    if (statSync(candidate).isFile()) return candidate
  } catch {
    // fall through to SPA fallback
  }
  if (notFound.some((prefix) => safe.startsWith(prefix))) return undefined
  if (!/\.[a-z0-9]+$/i.test(safe)) return resolve(dist, "index.html")
  return undefined
}

function serveAsset(req: IncomingMessage, res: ServerResponse, pathname: string) {
  const file = resolveAsset(pathname)
  if (!file) {
    plain(res, 404, "Not Found")
    return
  }
  const info = statSync(file)
  res.writeHead(200, {
    "content-type": mime[extname(file).toLowerCase()] ?? "application/octet-stream",
    "content-length": info.size,
    "cache-control": "no-cache",
  })
  if (req.method === "HEAD") {
    res.end()
    return
  }
  createReadStream(file).on("error", () => res.destroy()).pipe(res)
}

function forward(req: IncomingMessage, res: ServerResponse, target: string, url: URL, authorization?: string) {
  const targetUrl = new URL(target)
  const headers: Record<string, string | string[]> = {}
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined) continue
    const lower = name.toLowerCase()
    if (hopByHop.has(lower) || lower === "host" || lower === "accept-encoding") continue
    headers[name] = value
  }
  // 官方托管服务 2.6.0 起不再接受浏览器会话 cookie，发布版服务替浏览器带上托管服务的凭据。
  if (authorization && headers.authorization === undefined) headers.authorization = authorization
  headers.origin = target
  if (req.headers.referer) headers.referer = target + url.pathname + url.search

  const requestFn = targetUrl.protocol === "https:" ? httpsRequest : httpRequest
  const upstreamReq = requestFn(
    {
      protocol: targetUrl.protocol,
      hostname: targetUrl.hostname,
      port: targetUrl.port || undefined,
      method: req.method,
      path: url.pathname + url.search,
      headers,
    },
    (upstreamRes) => {
      const out: Record<string, string | string[]> = {}
      for (const [name, value] of Object.entries(upstreamRes.headers)) {
        if (value === undefined) continue
        const lower = name.toLowerCase()
        if (hopByHop.has(lower) || lower in securityHeaders || lower === "x-one-person-teams") continue
        out[name] = value
      }
      for (const [name, value] of Object.entries(securityHeaders)) out[name] = value
      res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.statusMessage, out)
      if (req.method === "HEAD") {
        upstreamRes.resume()
        res.end()
        return
      }
      upstreamRes.pipe(res)
    },
  )
  upstreamReq.on("error", () => {
    if (!res.headersSent) plain(res, 502, t("官方托管服务连接失败", "Cannot reach the managed OpenCode service"))
    else res.destroy()
  })
  req.on("aborted", () => upstreamReq.destroy())
  req.pipe(upstreamReq)
}

function closeCode(code: number): number {
  if (code === 1000 || (code >= 1001 && code <= 1012 && code !== 1004 && code !== 1005 && code !== 1006)) return code
  if (code >= 3000 && code <= 4999) return code
  return 1000
}

function openBrowser(url: string) {
  if (!openBrowserEnabled) return
  const command: [string, string[]] =
    process.platform === "win32"
      ? ["cmd", ["/c", "start", "", url]]
      : process.platform === "darwin"
        ? ["open", [url]]
        : ["xdg-open", [url]]
  try {
    const child = spawn(command[0], command[1], { stdio: "ignore", detached: true, windowsHide: true })
    child.on("error", () => {})
    child.unref()
  } catch {
    // 打不开浏览器时用户仍可手动打开终端里打印的地址
  }
}

type PluginManifest = { plugins?: Record<string, string> }

/** 把发布包里预构建好的自带服务端插件拷到官方全局插件目录；不运行 bun install，也不需要联网。 */
async function syncBundledPlugins(target?: string) {
  const pluginsDir = join(root, "plugins")
  const manifestFile = join(pluginsDir, "manifest.json")
  if (!existsSync(manifestFile)) return
  let manifest: PluginManifest
  try {
    manifest = JSON.parse(await readFile(manifestFile, "utf8")) as PluginManifest
  } catch {
    return
  }
  const globalDir = target ?? join(homedir(), ".config", "opencode", "plugins")
  for (const [name, hash] of Object.entries(manifest.plugins ?? {})) {
    const source = join(pluginsDir, name)
    if (!existsSync(source)) continue
    const dest = join(globalDir, name)
    try {
      const stampFile = join(dest, ".source-hash")
      const stamp = existsSync(stampFile) ? (await readFile(stampFile, "utf8")).trim() : ""
      if (stamp === hash) continue
      await mkdir(globalDir, { recursive: true })
      await rm(dest, { recursive: true, force: true })
      await mkdir(dest, { recursive: true })
      await cp(source, dest, { recursive: true })
      await writeFile(stampFile, `${hash}\n`)
      console.log(
        t(
          `已装上自带的服务端插件 ${name}（全局插件目录，对所有项目的会话生效）。`,
          `Installed the bundled server plugin ${name} (in the global plugin directory; it applies to every project's sessions).`,
        ),
      )
    } catch (error) {
      console.warn(
        t(
          `自带的服务端插件 ${name} 没装上：${error instanceof Error ? error.message : String(error)}。对应功能可能不可用；下次启动会再试。`,
          `Bundled server plugin ${name} did not install: ${error instanceof Error ? error.message : String(error)}. Its features may be unavailable; it will try again next start.`,
        ),
      )
    }
  }
}

function createApp(target: string, authorization?: string) {
  const server = createServer((req, res) => {
    secure(res)
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`)
    if (url.pathname.endsWith("/local/storage-usage")) {
      if (req.method !== "GET" && req.method !== "HEAD") {
        plain(res, 405, "Method Not Allowed")
        return
      }
      void storageUsage(url.searchParams.has("refresh")).then(
        (usage) => {
          const body = Buffer.from(JSON.stringify(usage))
          res.writeHead(200, {
            "content-type": "application/json; charset=utf-8",
            "cache-control": "no-store",
            "content-length": body.length,
          })
          if (req.method === "HEAD") res.end()
          else res.end(body)
        },
        () => plain(res, 502, "Storage usage unavailable"),
      )
      return
    }
    if (isForwarded(url.pathname)) {
      forward(req, res, target, url, authorization)
      return
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
      plain(res, 405, "Method Not Allowed")
      return
    }
    serveAsset(req, res, url.pathname)
  })
  server.timeout = 0
  server.requestTimeout = 0
  return server
}

function createWebSockets(target: string, authorization?: string) {
  const wss = new WebSocketServer({ noServer: true })
  return {
    handle(req: IncomingMessage, socket: Duplex, head: Buffer) {
      const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`)
      if (!isForwarded(url.pathname)) {
        socket.destroy()
        return
      }
      wss.handleUpgrade(req, socket, head, (client) => {
        const upstream = new WebSocket(target.replace(/^http/, "ws") + url.pathname + url.search, {
          headers: { origin: target, ...(authorization ? { authorization } : {}) },
        })
        const pending: Array<{ data: WebSocket.RawData; isBinary: boolean }> = []
        client.on("message", (data, isBinary) => {
          if (upstream.readyState === WebSocket.OPEN) upstream.send(data, { binary: isBinary })
          else if (upstream.readyState === WebSocket.CONNECTING) pending.push({ data, isBinary })
        })
        upstream.on("open", () => {
          for (const item of pending.splice(0)) {
            if (upstream.readyState === WebSocket.OPEN) upstream.send(item.data, { binary: item.isBinary })
          }
        })
        upstream.on("message", (data, isBinary) => {
          if (client.readyState === WebSocket.OPEN) client.send(data, { binary: isBinary })
        })
        upstream.on("close", (code, reason) => {
          if (client.readyState === WebSocket.OPEN || client.readyState === WebSocket.CONNECTING)
            client.close(closeCode(code), reason.toString())
        })
        upstream.on("error", () => {
          if (client.readyState === WebSocket.OPEN || client.readyState === WebSocket.CONNECTING)
            client.close(1011, "upstream error")
        })
        client.on("close", (code, reason) => {
          if (upstream.readyState === WebSocket.OPEN || upstream.readyState === WebSocket.CONNECTING)
            upstream.close(closeCode(code), reason.toString())
        })
        client.on("error", () => {
          if (upstream.readyState === WebSocket.OPEN || upstream.readyState === WebSocket.CONNECTING)
            upstream.close(1011, "client error")
        })
      })
    },
  }
}

const loopbackHost = hostname === "0.0.0.0" || hostname === "::" || hostname === "[::]" ? "127.0.0.1" : hostname

async function isOurServer(port: number): Promise<boolean> {
  try {
    const response = await fetch(`http://${loopbackHost}:${port}/`, {
      method: "GET",
      signal: AbortSignal.timeout(1000),
    })
    return response.headers.get("x-one-person-teams") === "1"
  } catch {
    return false
  }
}

async function main() {
  if (await isOurServer(requestedPort)) {
    const origin = `http://${loopbackHost}:${requestedPort}`
    console.log(t(`自有 Web UI 已经在运行：${origin}`, `One Person Teams Web UI is already running: ${origin}`))
    openBrowser(origin)
    return
  }

  let target: string
  try {
    target = await ensureManagedServiceUrl()
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  }
  console.log(t(`官方托管服务：${target}`, `Managed service: ${target}`))
  const authorization = managedServiceAuthorization()

  await syncBundledPlugins()

  const server = createApp(target, authorization)
  const sockets = createWebSockets(target, authorization)
  server.on("upgrade", (req, socket, head) => sockets.handle(req, socket, head))

  const tryListen = (port: number) =>
    new Promise<boolean>((resolveListen, rejectListen) => {
      const onError = (error: NodeJS.ErrnoException) => {
        server.off("listening", onListening)
        if (error.code === "EADDRINUSE" || error.code === "EACCES") resolveListen(false)
        else rejectListen(error)
      }
      const onListening = () => {
        server.off("error", onError)
        resolveListen(true)
      }
      server.once("error", onError)
      server.once("listening", onListening)
      server.listen(port, hostname)
    })

  const maxPort = envPort ? requestedPort : Math.min(65535, requestedPort + 10)
  let boundPort: number | undefined
  for (let port = requestedPort; port <= maxPort; port++) {
    if (port !== requestedPort && (await isOurServer(port))) {
      const origin = `http://${loopbackHost}:${port}`
      console.log(t(`自有 Web UI 已经在运行：${origin}`, `One Person Teams Web UI is already running: ${origin}`))
      openBrowser(origin)
      return
    }
    if (await tryListen(port)) {
      boundPort = port
      break
    }
  }
  if (boundPort === undefined) {
    console.error(
      t(
        `端口 ${requestedPort} 已被占用；可以用环境变量 UI_PORT 指定别的端口。`,
        `Port ${requestedPort} is in use; set UI_PORT to another port.`,
      ),
    )
    process.exit(1)
  }

  const origin = `http://${loopbackHost}:${boundPort}`
  console.log(t(`自有 Web UI：${origin}  （Ctrl+C 停止）`, `One Person Teams Web UI: ${origin}  (Ctrl+C to stop)`))
  openBrowser(origin)
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
})
