// `bun dev`：先查出官方托管服务的地址交给环境变量，再启动开发服务器（http://127.0.0.1:3000）。
//
// 开发服务器本身只读 OPENCODE_SERVER_URL：Vite 加载配置文件时不解析仓库其他位置的相对路径，而把地址查询放在
// 这里，配置文件里就不必再复制一份查询逻辑。
import { managedServiceUrl } from "./service-url"

if (!process.env.OPENCODE_SERVER_URL) process.env.OPENCODE_SERVER_URL = managedServiceUrl()
console.log(`官方托管服务：${process.env.OPENCODE_SERVER_URL}`)

const child = Bun.spawn(["bun", "run", "--cwd", "apps/app", "dev", "--host", "127.0.0.1"], {
  env: process.env,
  stdin: "inherit",
  stdout: "inherit",
  stderr: "inherit",
})

process.on("SIGINT", () => child.kill())
process.exit(await child.exited)
