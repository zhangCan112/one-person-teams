import { execSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { defineConfig, type Plugin, type UserConfig } from "vite"
import desktopPlugin, { channel } from "./vite.js"
import { icons } from "./vite.icons"
import { serviceWorker } from "./vite.pwa"
import { storageUsage } from "./storage-usage"

// 官方托管服务的地址：`bun dev`（scripts/dev.ts）和 `bun run build`（scripts/build.ts）会先用 scripts/service-url.ts
// 查好放进 OPENCODE_SERVER_URL；直接在 apps/app 里跑 `vite` 时才在这里现查（`opencode service status` 是公开命令，
// 不读它的状态文件）。
// 终端提示用中文还是英文：与 scripts/cli-i18n.ts 相同的探测，在这里内联一份。Vite 加载配置文件时不解析仓库其他
// 位置的相对路径（scripts/dev.ts 顶部的注释同理），所以配置文件保持自包含。只有简体中文算中文，其余一律英文。
const localeTag =
  ["ONE_PERSON_TEAMS_LANG", "LC_ALL", "LC_MESSAGES", "LANG"].map((name) => process.env[name]).find((value) => value?.trim()) ??
  Intl.DateTimeFormat().resolvedOptions().locale
const isZh = /^zh($|[-_](cn|sg|hans)\b)/i.test(localeTag.trim().replace(/_/g, "-").replace(/[.@].*$/, ""))

function managedServiceAuthorization(): string | undefined {
  try {
    const password = execSync("opencode service get password", {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim()
    if (!password) return undefined
    return `Basic ${Buffer.from(`opencode:${password}`, "utf8").toString("base64")}`
  } catch {
    return undefined
  }
}

function managedServiceUrl(): string {
  if (process.env.OPENCODE_SERVER_URL) return process.env.OPENCODE_SERVER_URL.replace(/\/+$/, "")

  let lastError: unknown
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const output = execSync("opencode service status", { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim()
      if (/^https?:\/\//.test(output)) {
        // `0.0.0.0` 是监听地址，不是能访问的地址。
        return output.replace("//0.0.0.0:", "//127.0.0.1:").replace(/\/+$/, "")
      }
      lastError = new Error(
        isZh
          ? "`opencode service status` 没有返回地址。请先启动官方托管服务：opencode service start"
          : "`opencode service status` returned no address. Start the managed service first: opencode service start",
      )
    } catch (error) {
      lastError = error
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500)
  }

  throw new Error(
    isZh
      ? `查不到官方托管服务的地址：${String(lastError)}\n请从仓库根目录用 bun dev 或 bun start 启动，或用环境变量 OPENCODE_SERVER_URL 直接指定，例如 http://127.0.0.1:28766。`
      : `Cannot find the managed service's address: ${String(lastError)}\nStart bun dev or bun start from the repository root, or set the OPENCODE_SERVER_URL environment variable directly, for example http://127.0.0.1:28766.`,
  )
}

// The app is built for the root by default; `vite build --base=/opencode/` serves it under that path. A base without
// its trailing slash would reach `import.meta.env.BASE_URL` and `%BASE_URL%` as is and glue paths onto it.
const basePath: Plugin = {
  name: "opencode-app:base-path",
  config(config) {
    if (config.base?.startsWith("/") && !config.base.endsWith("/")) return { base: `${config.base}/` }
  },
}

const storageUsageEndpoint: Plugin = {
  name: "opencode-app:storage-usage",
  configureServer(server) {
    server.middlewares.use((request, response, next) => {
      const url = new URL(request.url ?? "/", "http://localhost")
      if (!url.pathname.endsWith("/local/storage-usage")) return next()
      if (request.method !== "GET" && request.method !== "HEAD") {
        response.statusCode = 405
        response.end("Method Not Allowed")
        return
      }
      void storageUsage(url.searchParams.has("refresh")).then(
        (usage) => {
          response.statusCode = 200
          response.setHeader("content-type", "application/json; charset=utf-8")
          response.setHeader("cache-control", "no-store")
          response.end(request.method === "HEAD" ? undefined : JSON.stringify(usage))
        },
        () => {
          response.statusCode = 502
          response.end("Storage usage unavailable")
        },
      )
    })
  },
}

const build: UserConfig["build"] = { assetsDir: "_assets", target: "esnext", sourcemap: true }

export default defineConfig({
  // SAFETY: the plugins are typed against the different Vite versions their packages depend on, but all of them only
  // use hooks this Vite runs.
  plugins: [
    basePath,
    storageUsageEndpoint,
    desktopPlugin,
    icons(channel),
    serviceWorker(fileURLToPath(new URL("./dist", import.meta.url))),
  ] as any,
  server: {
    host: "0.0.0.0",
    allowedHosts: true,
    port: 3000,
    // `bun dev` 把 OpenCode 的请求转交给本机的官方托管服务，和 `bun run host` 是同一种连接方式。
    proxy: (() => {
      const target = managedServiceUrl()
      const authorization = managedServiceAuthorization()
      return Object.fromEntries(
        ["/api", "/auth"].map((prefix) => [
          prefix,
          {
            target,
            ws: true,
            // 让官方 Server 把开发服务器的请求看成同源，并带上官方托管服务 2.6.0 起要求的凭据。
            headers: { origin: target, ...(authorization ? { authorization } : {}) },
          },
        ]),
      )
    })(),
  },
  build,
})
