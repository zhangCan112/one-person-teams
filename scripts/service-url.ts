// 官方托管服务的地址：优先用环境变量，否则问官方 CLI（`opencode service status` 是公开命令，不读它的状态文件）。
import { execSync } from "node:child_process"
import { t } from "./cli-i18n"

export function managedServiceUrl(): string {
  if (process.env.OPENCODE_SERVER_URL) return process.env.OPENCODE_SERVER_URL.replace(/\/+$/, "")

  // 官方 CLI 偶尔会因为自己的日志文件被占用而失败，所以重试几次。
  let lastError: unknown
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const output = execSync("opencode service status", { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim()
      if (/^https?:\/\//.test(output)) {
        // `0.0.0.0` 是监听地址，不是能访问的地址。
        return output.replace("//0.0.0.0:", "//127.0.0.1:").replace(/\/+$/, "")
      }
      lastError = new Error(
        t(
          "`opencode service status` 没有返回地址。请先启动官方托管服务：opencode service start",
          "`opencode service status` returned no address. Start the managed service first: opencode service start",
        ),
      )
    } catch (error) {
      lastError = error
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500)
  }

  throw new Error(
    t(
      `查不到官方托管服务的地址：${String(lastError)}\n可以用环境变量 OPENCODE_SERVER_URL 直接指定，例如 http://127.0.0.1:28766。`,
      `Cannot find the managed service's address: ${String(lastError)}\nSet the OPENCODE_SERVER_URL environment variable to point at it directly, for example http://127.0.0.1:28766.`,
    ),
  )
}
