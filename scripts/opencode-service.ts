import { spawnSync } from "node:child_process"
import { existsSync } from "node:fs"
import { homedir } from "node:os"
import { delimiter, join } from "node:path"
import { t } from "./cli-i18n"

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

export function basicAuthorization(password: string): string {
  return `Basic ${Buffer.from(`opencode:${password}`, "utf8").toString("base64")}`
}

type Run = {
  ok: boolean
  status: number | null
  stdout: string
  stderr: string
  missing: boolean
  error: string
}

function runOpencode(args: string[], env: NodeJS.ProcessEnv): Run {
  const result = spawnSync("opencode", args, {
    env,
    encoding: "utf8",
    shell: process.platform === "win32",
    windowsHide: true,
    timeout: 30_000,
  })
  const errno = result.error as NodeJS.ErrnoException | undefined
  const stdout = typeof result.stdout === "string" ? result.stdout : ""
  const stderr = typeof result.stderr === "string" ? result.stderr : ""
  const missing =
    errno?.code === "ENOENT" ||
    result.status === 127 ||
    result.status === 9009 ||
    /'opencode' is not recognized|opencode: command not found/i.test(stderr)
  return {
    ok: !result.error && result.status === 0,
    status: result.status,
    stdout,
    stderr,
    missing,
    error: errno?.message ?? "",
  }
}

function missingOpencode() {
  return new Error(
    t(
      "找不到 opencode 命令。请先安装官方 OpenCode，并确保 opencode 命令在 PATH 中。",
      "Cannot find the opencode command. Install official OpenCode first and make sure opencode is on PATH.",
    ),
  )
}

/**
 * 官方托管服务的 HTTP Basic 凭据；托管服务 2.6.0 起不再接受 `opencode_session` cookie，
 * 本机 UI 托管进程、开发服务器转发请求时要自己带上凭据。用公开 CLI `opencode service get password` 取值，
 * 不直接读官方状态文件；旧版 CLI 没有这个子命令或失败时返回 undefined，转发照旧不带认证头。
 */
export function managedServiceAuthorization(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const result = runOpencode(["service", "get", "password"], opencodeEnv(env))
  if (result.missing || !result.ok) return undefined
  const password = result.stdout.trim()
  if (!password) return undefined
  return basicAuthorization(password)
}

type Probe = { ok: true } | { ok: false; detail: string }

function fetchFailure(error: unknown): string {
  const parts: string[] = []
  const seen = new Set<unknown>()
  const visit = (value: unknown, depth: number) => {
    if (!value || seen.has(value) || depth > 4) return
    seen.add(value)
    if (value instanceof Error) {
      const code = (value as NodeJS.ErrnoException).code
      if (value.message) parts.push(value.message)
      if (code && !value.message.includes(String(code))) parts.push(String(code))
      const aggregate = (value as { errors?: unknown[] }).errors
      if (Array.isArray(aggregate)) for (const item of aggregate) visit(item, depth + 1)
      visit((value as { cause?: unknown }).cause, depth + 1)
    } else {
      parts.push(String(value))
    }
  }
  visit(error, 0)
  const unique = [...new Set(parts)]
  return unique.length > 0 ? unique.join(": ") : String(error)
}

async function probe(url: string): Promise<Probe> {
  try {
    await fetch(`${url}/api/info`, { signal: AbortSignal.timeout(1500) })
    return { ok: true }
  } catch (error) {
    return { ok: false, detail: fetchFailure(error) }
  }
}

function combinedOutput(run: Run): string {
  return [run.stderr, run.stdout, run.error]
    .map((part) => part.trim())
    .filter(Boolean)
    .join("\n")
}

function tail(text: string, limit = 2000): string {
  return text.length > limit ? text.slice(-limit) : text
}

function statusDetail(status: Run): string {
  const output = combinedOutput(status)
  if (output) return output
  if (status.status !== null) {
    return t(`opencode service status 退出码 ${status.status}`, `opencode service status exited with code ${status.status}`)
  }
  return t("opencode service status 没有输出", "opencode service status produced no output")
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

type Poll = {
  url?: string
  lastUrl?: string
  detail?: string
  missing?: boolean
}

async function pollService(env: NodeJS.ProcessEnv, timeoutMs: number): Promise<Poll> {
  const deadline = Date.now() + timeoutMs
  let lastUrl: string | undefined
  let detail: string | undefined
  for (;;) {
    const status = runOpencode(["service", "status"], env)
    if (status.missing) return { missing: true, lastUrl, detail }
    const url = normalizeServiceUrl(status.stdout)
    if (url) {
      lastUrl = url
      const result = await probe(url)
      if (result.ok) return { url }
      detail = result.detail
    } else {
      detail = statusDetail(status)
    }
    const remaining = deadline - Date.now()
    if (remaining <= 0) break
    await sleep(Math.min(500, remaining))
  }
  return { lastUrl, detail }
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
    const result = await probe(url)
    if (result.ok) return url
    throw new Error(
      t(
        `连不上官方托管服务 ${url}（${result.detail}）。请确认它已经启动（opencode service start），或去掉 OPENCODE_SERVER_URL 让启动器自动查找。`,
        `Cannot reach the managed OpenCode service at ${url} (${result.detail}). Start it first (opencode service start), or unset OPENCODE_SERVER_URL to let the launcher find it.`,
      ),
    )
  }

  const runtimeEnv = opencodeEnv(env)
  const status = runOpencode(["service", "status"], runtimeEnv)
  if (status.missing) throw missingOpencode()
  const current = normalizeServiceUrl(status.stdout)
  if (current && (await probe(current)).ok) return current

  log(
    t(
      "官方托管服务没有在运行，正在启动：opencode service start",
      "Managed OpenCode service is not running; starting it with: opencode service start",
    ),
  )
  const started = runOpencode(["service", "start"], runtimeEnv)
  if (started.missing) throw missingOpencode()

  if (!started.ok) {
    const converged = await pollService(runtimeEnv, 2000)
    if (converged.missing) throw missingOpencode()
    if (converged.url) return converged.url
    const reason =
      started.status === null
        ? started.error || t("没有输出", "no output")
        : t(`退出码 ${started.status}`, `exit code ${started.status}`)
    const prefix = t(`opencode service start 启动失败（${reason}）`, `opencode service start failed (${reason})`)
    const detail = [combinedOutput(started), converged.detail].filter(Boolean).join("\n")
    throw new Error(detail ? `${prefix}\n${tail(detail)}` : prefix)
  }

  const waited = await pollService(runtimeEnv, 30_000)
  if (waited.missing) throw missingOpencode()
  if (waited.url) return waited.url

  let message: string
  if (waited.lastUrl) {
    message = waited.detail
      ? t(
          `官方托管服务没有响应：${waited.lastUrl}（${waited.detail}）。请检查官方 OpenCode 的状态（opencode service status）。`,
          `The managed OpenCode service did not respond at ${waited.lastUrl} (${waited.detail}). Check it with: opencode service status`,
        )
      : t(
          `官方托管服务没有响应：${waited.lastUrl}。请检查官方 OpenCode 的状态（opencode service status）。`,
          `The managed OpenCode service did not respond at ${waited.lastUrl}. Check it with: opencode service status`,
        )
  } else {
    message = waited.detail
      ? t(
          `等待官方托管服务启动超时（${waited.detail}）。请检查官方 OpenCode 的状态（opencode service status）。`,
          `Timed out waiting for the managed OpenCode service (${waited.detail}). Check it with: opencode service status`,
        )
      : t(
          "等待官方托管服务启动超时。请检查官方 OpenCode 的状态（opencode service status）。",
          "Timed out waiting for the managed OpenCode service. Check it with: opencode service status",
        )
  }
  const startOutput = combinedOutput(started)
  throw new Error(startOutput ? `${message}\n${tail(startOutput)}` : message)
}
