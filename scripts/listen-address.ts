// UI 托管进程和开发服务器监听的地址。默认只监听本机：UI 托管进程没有密码，监听到局域网后，同一网段里任何人都能通过它驱动官方托管服务。
import { networkInterfaces } from "node:os"
import { t } from "./cli-i18n"

/** `bun run host --lan`、`bun start:lan`：监听局域网。 */
export const lanArgs = () => process.argv.slice(2)

export const loopback = "127.0.0.1"

/** 环境变量没设时返回本机地址；带 `--lan` 时返回 `0.0.0.0`（环境变量仍然优先）。 */
export function listenHost(value: string | undefined, args: string[] = []): string {
  const host = value?.trim()
  if (host) return host
  return args.includes("--lan") ? "0.0.0.0" : loopback
}

export function isLoopback(host: string): boolean {
  return host === loopback || host === "localhost" || host === "::1"
}

/** 监听非本机地址时，列出局域网里可以用来访问的 IPv4 地址；监听 `0.0.0.0` 或 `::` 以外的具体地址时就是那个地址本身。 */
export function lanAddresses(host: string): string[] {
  if (!isLoopback(host) && host !== "0.0.0.0" && host !== "::" && host !== "[::]") return [host]
  return Object.values(networkInterfaces())
    .flatMap((addresses) => addresses ?? [])
    .filter((address) => address.family === "IPv4" && !address.internal)
    .map((address) => address.address)
}

/** 监听局域网时打在启动日志里的提醒。`what` 是监听者的名字，由调用方按终端语言给（"开发服务器"/"the dev server"、"UI 托管进程"/"the UI host"）。 */
export function lanWarning(what: string): string {
  return t(
    `警告：${what}监听的是局域网地址，而且没有密码。同一网段里任何人都能打开它，并通过它驱动官方托管服务（包括执行命令）。只在可信的网络里这样做。`,
    `Warning: ${what} listens on a LAN address and has no password. Anyone on the same network can open it and drive the managed service through it, commands included. Only do this on a network you trust.`,
  )
}
