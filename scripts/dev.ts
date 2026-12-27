import { ensureBundledPluginsOrExplain } from "./bundled-plugins"
import { t } from "./cli-i18n"
import { isLoopback, lanArgs, lanWarning, listenHost } from "./listen-address"
import { ensureManagedServiceUrl } from "./opencode-service"

let target: string
try {
  target = await ensureManagedServiceUrl()
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
}
process.env.OPENCODE_SERVER_URL = target
console.log(t(`官方托管服务：${target}`, `Managed service: ${target}`))

// 自带的服务端插件（两个模式）：装好、保持最新，再起界面
await ensureBundledPluginsOrExplain()

const hostname = listenHost(process.env.DEV_HOST, lanArgs())
if (!isLoopback(hostname)) console.warn(lanWarning(t("开发服务器", "the dev server")))

const child = Bun.spawn(["bun", "run", "--cwd", "apps/app", "dev", "--host", hostname], {
  env: process.env,
  stdin: "inherit",
  stdout: "inherit",
  stderr: "inherit",
})

process.on("SIGINT", () => child.kill())
process.exit(await child.exited)
