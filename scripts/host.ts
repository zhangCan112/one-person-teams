// UI 托管进程：把构建出来的自有 Web UI 提供给浏览器，并把 OpenCode 的 API 请求转交给本机的官方托管服务。
//
//   bun run build           先查出官方托管服务的地址，再构建（scripts/build.ts）
//   bun run host            只启动托管进程（需要先 `bun run build`）
//   bun start               先构建，再启动托管进程
//   bun start:lan           同上，但监听局域网（0.0.0.0）
//
// 环境变量：
//   OPENCODE_SERVER_URL   官方托管服务的地址；不设时用 `opencode service status` 查
//   UI_PORT               托管进程监听的端口，默认 5173
//   UI_OPEN               设为 0 时不自动打开浏览器
//   UI_HOST               监听的地址，默认 127.0.0.1（只有本机）；设为 0.0.0.0 时局域网里的设备也能访问，没有密码
//
// 它只通过官方公开的 HTTP API 和托管服务对话，不读官方的状态文件，也不替用户启停托管服务。

import { existsSync, readFileSync } from "node:fs"
import WebSocket from "ws"
import { ensureBundledPluginsOrExplain } from "./bundled-plugins"
import { t } from "./cli-i18n"
import { isLoopback, lanAddresses, lanArgs, lanWarning, listenHost, loopback } from "./listen-address"
import { managedServiceAuthorization, managedServiceUrl } from "./service-url"
import { storageUsage } from "../apps/app/storage-usage.ts"
import { renderQr } from "./qr"

const hostname = listenHost(process.env.UI_HOST, lanArgs())
const port = Number(process.env.UI_PORT ?? 5173)
const target = managedServiceUrl()
const authorization = managedServiceAuthorization()
const dist = new URL("../apps/app/dist/", import.meta.url)

// 路径以这些前缀开头的请求属于官方 Server，其余都是 Web UI 自己的文件。
const forwarded = ["/api", "/auth"]
// 属于 Web UI 但不能回落到 index.html 的路径。
const notFound = ["/_assets", "/icons"]

const packageJson = JSON.parse(readFileSync(new URL("../apps/app/package.json", import.meta.url), "utf8")) as {
  version: string
}

const isForwarded = (path: string) => forwarded.some((prefix) => path === prefix || path.startsWith(prefix + "/"))

interface Sockets {
  path: string
  search: string
  upstream?: WebSocket
}

if (!existsSync(new URL("index.html", dist))) {
  console.error(
    t(`没有找到构建产物：${dist.pathname}。先执行 bun run build。`, `No build output at ${dist.pathname}. Run bun run build first.`),
  )
  process.exit(1)
}

// 托管服务没在跑时只提示，不替用户启动。任何 HTTP 响应（包括凭据不被接受时的 401）都算"在跑"。
const reachable = await fetch(target + "/api/info", authorization ? { headers: { authorization } } : undefined)
  .then((response) => response.status)
  .catch((error) => {
    console.error(
      t(
        `连不上官方托管服务 ${target}（${error.code ?? error.message}）。`,
        `Cannot reach the managed service at ${target} (${error.code ?? error.message}).`,
      ),
    )
    console.error(t("请先启动它：opencode service start", "Start it first: opencode service start"))
    process.exit(1)
  })

console.log(t(`官方托管服务 ${target} 在运行（/api/info -> ${reachable}）`, `Managed service ${target} is up (/api/info -> ${reachable})`))

// 自带的服务端插件（两个模式）：装好、保持最新，再开始提供界面
await ensureBundledPluginsOrExplain()

// 版本提示：UI 托管进程没有密码，拿不到版本，所以只观察浏览器成功取回的那一次 /api/info。
let versionChecked = false
async function noteVersion(response: Response) {
  if (versionChecked || response.status !== 200) return
  versionChecked = true
  const version = (await response.clone().json().catch(() => undefined))?.version
  if (typeof version !== "string") return
  if (version === packageJson.version)
    console.log(t(`托管服务版本 v${version}，与 Web UI 期望的一致。`, `Managed service is v${version}, the version this Web UI expects.`))
  else
    console.warn(
      t(
        `托管服务是 v${version}，Web UI 是对着 v${packageJson.version} 写的。用起来有问题时，先升级全局 OpenCode 或调整仓库里的版本。`,
        `Managed service is v${version}, but this Web UI was written against v${packageJson.version}. If anything misbehaves, upgrade the global OpenCode first or adjust the version in the repository.`,
      ),
    )
}

const hopByHop = ["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade"]

// Browser-side guardrails: the interface only loads media from itself or inline data. This blocks remote images and
// media at the browser layer even if a future change regresses, and keeps local URLs out of external sites.
const securityHeaders = {
  "content-security-policy":
    "img-src 'self' data: blob:; media-src 'self' data: blob:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
}

function secure(headers: Headers) {
  for (const [name, value] of Object.entries(securityHeaders)) headers.set(name, value)

  return headers
}

function plainResponse(body: string, status: number) {
  return new Response(body, { status, headers: secure(new Headers()) })
}

// 转发响应体，并接住上游中途断开（例如托管服务重启）时的读错误，避免它变成 Bun 的未处理异常日志。
function relayBody(body: ReadableStream<Uint8Array> | null): ReadableStream<Uint8Array> | null {
  if (!body) return null
  const reader = body.getReader()
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read()
        if (done) controller.close()
        else controller.enqueue(value)
      } catch {
        // 上游中途断开时正常结束这条流，浏览器端的事件流会自行重连。
        try {
          controller.close()
        } catch {
          // 浏览器已经取消这条流。
        }
      }
    },
    cancel(reason) {
      return reader.cancel(reason)
    },
  })
}

async function forward(request: Request, url: URL) {
  const headers = new Headers(request.headers)
  headers.delete("host")
  // 让官方 Server 把这次请求看成同源：浏览器里的来源是本进程，和托管服务不同端口。
  if (headers.has("origin")) headers.set("origin", target)
  if (headers.has("referer")) headers.set("referer", target + url.pathname + url.search)
  // 本进程原样转发响应体，所以不要压缩，免得解压后和头不一致。
  headers.delete("accept-encoding")
  // 官方托管服务 2.6.0 起不再接受浏览器会话 cookie，本进程替浏览器带上托管服务的凭据。
  if (authorization && !headers.has("authorization")) headers.set("authorization", authorization)

  let upstream: Response
  try {
    upstream = await fetch(target + url.pathname + url.search, {
      method: request.method,
      headers,
      body: request.body ?? undefined,
      // SAFETY: Bun 接受流式请求体，`duplex` 只是 TS 类型要求。
      duplex: "half",
      signal: request.signal,
      // SAFETY: 重定向由浏览器处理，这里原样透传。
      redirect: "manual",
    } as RequestInit)
  } catch {
    // 托管服务没在运行、正在重启，或本次请求被浏览器取消。
    return plainResponse(t("官方托管服务连接失败", "Cannot reach the managed OpenCode service"), 502)
  }

  if (url.pathname === "/api/info") await noteVersion(upstream)

  const responseHeaders = new Headers(upstream.headers)
  for (const name of [...hopByHop, "content-encoding", "content-length"]) responseHeaders.delete(name)
  return new Response(relayBody(upstream.body), {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: secure(responseHeaders),
  })
}

function serveFile(path: string) {
  const file = Bun.file(new URL("./" + path, dist))
  return new Response(file, { headers: secure(new Headers({ "cache-control": "no-cache" })) })
}

function asset(path: string) {
  const safe = path.replace(/\\/g, "/")
  // 不允许逃出 dist 目录。
  if (safe.includes("..") || safe.includes("\0")) return plainResponse("Not Found", 404)
  if (safe === "/" || safe === "") return serveFile("index.html")
  if (existsSync(new URL("./" + safe, dist))) return serveFile(safe)
  // 单页应用的路由没有后缀，回落到 index.html；带后缀的找不到就是 404。
  if (!notFound.some((prefix) => safe.startsWith(prefix)) && !/\.[a-z0-9]+$/i.test(safe)) return serveFile("index.html")
  return plainResponse("Not Found", 404)
}

const server = Bun.serve({
  hostname,
  port,
  idleTimeout: 0,
  async fetch(request, server) {
    const url = new URL(request.url)
    const path = url.pathname

    if (path.endsWith("/local/storage-usage")) {
      if (request.method !== "GET" && request.method !== "HEAD") return plainResponse("Method Not Allowed", 405)
      try {
        const body = JSON.stringify(await storageUsage(url.searchParams.has("refresh")))
        return new Response(request.method === "HEAD" ? null : body, {
          headers: secure(
            new Headers({ "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }),
          ),
        })
      } catch {
        return plainResponse("Storage usage unavailable", 502)
      }
    }

    if (isForwarded(path)) {
      // 终端走 WebSocket（/api/experimental/persistent-pty/:id/connect），在 open 里接到托管服务。
      if (request.headers.get("upgrade")?.toLowerCase() === "websocket") {
        if (server.upgrade(request, { data: { path, search: url.search } satisfies Sockets })) return
      }
      return forward(request, url)
    }

    if (request.method !== "GET" && request.method !== "HEAD") return plainResponse("Method Not Allowed", 405)
    return asset(path)
  },
  websocket: {
    // 每个浏览器连接配一个到托管服务的上游连接，两个方向原样转发。
    open(ws) {
      const data = ws.data as Sockets
      const upstream = new WebSocket(target.replace(/^http/, "ws") + data.path + data.search, {
        headers: { origin: target, ...(authorization ? { authorization } : {}) },
      })
      data.upstream = upstream

      upstream.on("message", (data, isBinary) => {
        if (ws.readyState === 1) ws.send(data as Buffer, isBinary)
      })
      upstream.on("close", (code, reason) => ws.close(code, reason.toString()))
      upstream.on("error", () => ws.close(1011, "upstream error"))
    },
    message(ws, data) {
      const upstream = (ws.data as Sockets).upstream
      if (upstream?.readyState === 1) upstream.send(data as Buffer)
    },
    close(ws) {
      const upstream = (ws.data as Sockets).upstream
      if (upstream && upstream.readyState <= 1) upstream.close(1000, "client closed")
    },
  },
})

// 监听 0.0.0.0 或 :: 时这个地址打不开浏览器，打开本机的。
const origin = `http://${isLoopback(hostname) ? hostname : loopback}:${server.port}`
console.log(t(`自有 Web UI：${origin}  （Ctrl+C 停止）`, `One Person Teams Web UI: ${origin}  (Ctrl+C to stop)`))

if (!isLoopback(hostname)) {
  console.warn(lanWarning(t("UI 托管进程", "the UI host")))
  if (process.platform === "win32")
    console.log(
      t("别的设备连不上时，检查 Windows 防火墙是否放行了 Bun。", "If other devices cannot connect, check that the Windows firewall lets Bun through."),
    )
  // 二维码里就是这个局域网地址，手机扫了直接打开浏览器。
  const addresses = lanAddresses(hostname)
  if (addresses.length === 0)
    console.log(t("没有找到局域网地址：这台机器没有连着网络。", "No LAN address found: this machine is not connected to a network."))
  for (const [index, address] of addresses.entries()) {
    console.log(
      t(
        `局域网访问 ${index + 1}/${addresses.length}：http://${address}:${server.port}`,
        `LAN access ${index + 1}/${addresses.length}: http://${address}:${server.port}`,
      ),
    )
    console.log(renderQr(`http://${address}:${server.port}`))
  }
}

if (process.env.UI_OPEN !== "0") {
  const command = process.platform === "win32" ? ["cmd", "/c", "start", "", origin] : process.platform === "darwin" ? ["open", origin] : ["xdg-open", origin]
  Bun.spawn(command, { stdout: "ignore", stderr: "ignore" })
}
