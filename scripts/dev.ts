// `bun dev`：先查出官方托管服务的地址交给环境变量，再启动开发服务器（http://127.0.0.1:3000）。`bun dev:lan` 监听局域网。
//
// 开发服务器本身只读 OPENCODE_SERVER_URL：Vite 加载配置文件时不解析仓库其他位置的相对路径，而把地址查询放在
// 这里，配置文件里就不必再复制一份查询逻辑。
//
// 环境变量 DEV_HOST 是开发服务器监听的地址，默认 127.0.0.1；设为 0.0.0.0 时局域网里的设备也能访问，没有密码。
import { ensureBundledPluginsOrExplain } from "./bundled-plugins"
import { t } from "./cli-i18n"
import { isLoopback, lanArgs, lanWarning, listenHost } from "./listen-address"
import { managedServiceUrl } from "./service-url"

if (!process.env.OPENCODE_SERVER_URL) process.env.OPENCODE_SERVER_URL = managedServiceUrl()
console.log(t(`官方托管服务：${process.env.OPENCODE_SERVER_URL}`, `Managed service: ${process.env.OPENCODE_SERVER_URL}`))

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
