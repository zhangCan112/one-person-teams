import { sentryVitePlugin } from "@sentry/vite-plugin"
import { execSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { defineConfig, type Plugin, type UserConfig } from "vite"
import desktopPlugin, { channel } from "./vite.js"
import { icons } from "./vite.icons"
import { serviceWorker } from "./vite.pwa"

// 官方托管服务的地址：`bun dev`（scripts/dev.ts）会先用 scripts/service-url.ts 查好放进 OPENCODE_SERVER_URL；
// 直接在 apps/app 里跑 `bun dev` 时才在这里现查（`opencode service status` 是公开命令，不读它的状态文件）。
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
      lastError = new Error("`opencode service status` 没有返回地址。请先启动官方托管服务：opencode service start")
    } catch (error) {
      lastError = error
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500)
  }

  throw new Error(
    `查不到官方托管服务的地址：${String(lastError)}\n请从仓库根目录用 bun dev 启动，或用环境变量 OPENCODE_SERVER_URL 直接指定，例如 http://127.0.0.1:28766。`,
  )
}

const sentry =
  process.env.SENTRY_AUTH_TOKEN && process.env.SENTRY_ORG && process.env.SENTRY_PROJECT
    ? sentryVitePlugin({
        authToken: process.env.SENTRY_AUTH_TOKEN,
        org: process.env.SENTRY_ORG,
        project: process.env.SENTRY_PROJECT,
        telemetry: false,
        release: {
          name: process.env.SENTRY_RELEASE ?? process.env.VITE_SENTRY_RELEASE,
        },
        sourcemaps: {
          assets: "./dist/**",
          filesToDeleteAfterUpload: "./dist/**/*.map",
        },
      })
    : false

// The app is built for the root by default; `vite build --base=/opencode/` serves it under that path. A base without
// its trailing slash would reach `import.meta.env.BASE_URL` and `%BASE_URL%` as is and glue paths onto it.
const basePath: Plugin = {
  name: "opencode-app:base-path",
  config(config) {
    if (config.base?.startsWith("/") && !config.base.endsWith("/")) return { base: `${config.base}/` }
  },
}

// The e2e build also emits the fixture pages the tests open beside the app.
const testFixtureInput = [
  "index.html",
  "e2e/utils/settings-wsl.html",
  "e2e/utils/app-direction.html",
  "e2e/utils/windows-menu.html",
]

const build: UserConfig["build"] = { assetsDir: "_assets", target: "esnext", sourcemap: true }

if (process.env.VITE_OPENCODE_TEST_FIXTURES === "1") build.rolldownOptions = { input: testFixtureInput }

export default defineConfig({
  // SAFETY: the plugins are typed against the different Vite versions their packages depend on, but all of them only
  // use hooks this Vite runs.
  plugins: [
    basePath,
    desktopPlugin,
    icons(channel),
    serviceWorker(fileURLToPath(new URL("./dist", import.meta.url))),
    sentry,
  ] as any,
  server: {
    host: "0.0.0.0",
    allowedHosts: true,
    port: 3000,
    // `bun dev` 把 OpenCode 的请求转交给本机的官方托管服务，和 `bun run host` 是同一种连接方式。
    proxy: Object.fromEntries(
      ["/api", "/auth"].map((prefix) => {
        const target = managedServiceUrl()
        return [
          prefix,
          {
            target,
            ws: true,
            // 让官方 Server 把开发服务器的请求看成同源。
            headers: { origin: target },
          },
        ]
      }),
    ),
  },
  build,
})
