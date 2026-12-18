// 发布版运行时：找到官方托管服务的地址；没在运行就通过公开命令 `opencode service start` 启动它，再等它就绪。
// 这个模块会被打进 Node 版发布服务（scripts/release.ts），所以只能用 Node 内置模块。
import { spawnSync } from "node:child_process"
import { existsSync } from "node:fs"
import { homedir } from "node:os"
import { delimiter, join } from "node:path"
import { t } from "../cli-i18n"

/** `opencode service status` 的输出里取服务地址；`0.0.0.0` 是监听地址，换成能访问的本机地址。 */
export function normalizeServiceUrl(output: string): string | undefined {
  for (const line of output.split(/\r?\n/)) {
    const value = line.trim()
    if (!/^https?:\/\//i.test(value)) continue
    return value.replace("//0.0.0.0:", "//127.0.0.1:").replace(/\/+$/, "")
  }
  return undefined
}

function extraPath() {
  const home = homedir()
  const dirs = [
    join(home, ".opencode", "bin"),
    join(home, ".npm-global", "bin"),
    join(home, ".local", "bin"),
    join(home, ".bun", "bin"),
    "/usr/local/bin",
    "/opt/homebrew/bin",
  ]
  if (process.platform === "win32") {
    if (process.env.APPDATA) dirs.unshift(join(process.env.APPDATA, "npm"))
    if (process.env.LOCALAPPDATA) dirs.push(join(process.env.LOCALAPPDATA, "Programs", "opencode", "bin"))
  }
  return dirs.filter((dir) => existsSync(dir))
}

/** 从 Finder 或快捷方式启动时 PATH 可能很精简，把常见的官方 OpenCode 安装目录补进 PATH。 */
export function opencodeEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const key = Object.keys(env).find((name) => /^path$/i.test(name)) ?? "PATH"
  const current = env[key] ?? ""
  const present = new Set(current.split(delimiter).filter(Boolean))
  const additions = extraPath().filter((dir) => !present.has(dir))
  return { ...env, [key]: [...current.split(delimiter).filter(Boolean), ...additions].join(delimiter) }
}

type Run = { ok: boolean; stdout: string; stderr: string; missing: boolean }

function runOpencode(args: string[], env: NodeJS.ProcessEnv): Run {
  const result = spawnSync("opencode", args, {
    env,
    encoding: "utf8",
    shell: process.platform === "win32",
    windowsHide: true,
    timeout: 30_000,
  })
  const errno = (result.error as NodeJS.ErrnoException | undefined)?.code
  const stdout = typeof result.stdout === "string" ? result.stdout : ""
  const stderr = typeof result.stderr === "string" ? result.stderr : ""
  const missing =
    errno === "ENOENT" ||
    result.status === 127 ||
    result.status === 9009 ||
    /'opencode' is not recognized|opencode: command not found/i.test(stderr)
  return { ok: !result.error && result.status === 0, stdout, stderr, missing }
}

function missingOpencode() {
  return new Error(
    t(
      "找不到 opencode 命令。请先安装官方 OpenCode，并确保 opencode 命令在 PATH 中。",
      "Cannot find the opencode command. Install official OpenCode first and make sure opencode is on PATH.",
    ),
  )
}

/** 官方托管服务的 HTTP Basic 凭据；用公开 CLI `opencode service get password` 取值，失败时不带认证头。 */
export function managedServiceAuthorization(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const result = runOpencode(["service", "get", "password"], opencodeEnv(env))
  if (result.missing || !result.ok) return undefined
  const password = result.stdout.trim()
  if (!password) return undefined
  return `Basic ${Buffer.from(`opencode:${password}`, "utf8").toString("base64")}`
}

async function reachable(url: string): Promise<boolean> {
  try {
    await fetch(`${url}/api/info`, { signal: AbortSignal.timeout(1500) })
    return true
  } catch {
    return false
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function waitForService(env: NodeJS.ProcessEnv, timeoutMs: number): Promise<string> {
  const deadline = Date.now() + timeoutMs
  let lastUrl: string | undefined
  while (Date.now() < deadline) {
    const status = runOpencode(["service", "status"], env)
    if (status.missing) throw missingOpencode()
    const url = normalizeServiceUrl(status.stdout)
    if (url) {
      lastUrl = url
      if (await reachable(url)) return url
    }
    await sleep(500)
  }
  throw new Error(
    lastUrl
      ? t(
          `官方托管服务没有响应：${lastUrl}。请检查官方 OpenCode 的状态（opencode service status）。`,
          `The managed OpenCode service did not respond at ${lastUrl}. Check it with: opencode service status`,
        )
      : t(
          "等待官方托管服务启动超时。请检查官方 OpenCode 的状态（opencode service status）。",
          "Timed out waiting for the managed OpenCode service. Check it with: opencode service status",
        ),
  )
}

/**
 * 返回官方托管服务的地址。没有设置 `OPENCODE_SERVER_URL` 时，用 `opencode service status` 查询；
 * 查不到或连不上就执行 `opencode service start`，再轮询直到服务响应。只启动，不停止或重启已有服务。
 */
export async function ensureManagedServiceUrl(
  env: NodeJS.ProcessEnv = process.env,
  log: (message: string) => void = console.log,
): Promise<string> {
  const override = env.OPENCODE_SERVER_URL?.trim()
  if (override) {
    const url = normalizeServiceUrl(override) ?? override.replace(/\/+$/, "")
    if (await reachable(url)) return url
    throw new Error(
      t(
        `连不上官方托管服务 ${url}。请确认它已经启动（opencode service start），或去掉 OPENCODE_SERVER_URL 让启动器自动查找。`,
        `Cannot reach the managed OpenCode service at ${url}. Start it first (opencode service start), or unset OPENCODE_SERVER_URL to let the launcher find it.`,
      ),
    )
  }

  const runtimeEnv = opencodeEnv(env)
  const status = runOpencode(["service", "status"], runtimeEnv)
  if (status.missing) throw missingOpencode()
  const current = normalizeServiceUrl(status.stdout)
  if (current && (await reachable(current))) return current

  log(
    t(
      "官方托管服务没有在运行，正在启动：opencode service start",
      "Managed OpenCode service is not running; starting it with: opencode service start",
    ),
  )
  const started = runOpencode(["service", "start"], runtimeEnv)
  if (started.missing) throw missingOpencode()
  try {
    return await waitForService(runtimeEnv, 30_000)
  } catch (error) {
    const detail = (started.stderr || started.stdout).trim()
    const suffix = detail ? `\n${detail.slice(-600)}` : ""
    throw new Error(`${error instanceof Error ? error.message : String(error)}${suffix}`)
  }
}
