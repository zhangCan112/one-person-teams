// `bun run build`：先查出官方托管服务的地址交给环境变量，再构建自有 Web UI（输出到 apps/app/dist）。
//
// 和 `bun dev`（scripts/dev.ts）同一个道理：Vite 加载配置文件时要用这个地址，构建脚本先查好，
// 配置文件里就不必在构建时现查。
import { fileURLToPath } from "node:url"
import { ensureBundledPluginsOrExplain } from "./bundled-plugins"
import { t } from "./cli-i18n"
import { managedServiceUrl } from "./service-url"

if (!process.env.OPENCODE_SERVER_URL) process.env.OPENCODE_SERVER_URL = managedServiceUrl()
console.log(t(`官方托管服务：${process.env.OPENCODE_SERVER_URL}`, `Managed service: ${process.env.OPENCODE_SERVER_URL}`))

// 自带的 GUI 插件包（如 staged-goals）会被打进 Web UI；构建前先确保它们的构建产物存在且是最新的。
await ensureBundledPluginsOrExplain()

// 直接用 Bun 运行 vite.js，而不是 `bun run --cwd apps/app build`：经 `bun run <脚本>`（node_modules/.bin 下的启动垫片）
// 启动时，vite-plugin-pwa 在系统临时目录里建目录会被拒绝（EPERM），生成 sw.js 失败；直接运行 vite.js 没有这个问题。
const child = Bun.spawn(["bun", "node_modules/vite/bin/vite.js", "build"], {
  cwd: fileURLToPath(new URL("../apps/app/", import.meta.url)),
  env: process.env,
  stdin: "inherit",
  stdout: "inherit",
  stderr: "inherit",
})

process.on("SIGINT", () => child.kill())
process.exit(await child.exited)
