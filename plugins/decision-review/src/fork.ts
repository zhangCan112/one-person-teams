// 通过官方公开 HTTP API 创建整会话的旁路分支：POST /api/session/{sessionID}/fork，body 为 {}。
// 插件 SDK 没有 session.fork；服务地址与凭据的发现方式沿用 shadow-clone 的公开 CLI 方案：
// 显式配置（插件 options / 环境变量）优先，缺省时用 `opencode service status` / `service get password` 查询。
import { execFile } from "node:child_process"
import { existsSync } from "node:fs"
import { join } from "node:path"
import type { ForkAdapter, ForkRequest, ForkResult } from "./types"

export type ForkAdapterConfig = {
  readonly baseUrl?: string
  readonly authorization?: string
  readonly timeoutMs?: number
  readonly env?: Readonly<Record<string, string | undefined>>
  /** 测试用：替换官方 CLI 调用；只接收参数，不含可执行文件名。 */
  readonly cli?: (args: readonly string[]) => string | undefined | Promise<string | undefined>
  /** 测试用：替换当前 OpenCode 可执行文件路径。 */
  readonly execPath?: string
  /** 测试用：替换用于发现 CLI 的平台。 */
  readonly platform?: NodeJS.Platform
}

export class ForkError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = "ForkError"
  }
}

type CliCommand = {
  readonly command: string
  readonly shell: boolean
  readonly env: Readonly<Record<string, string | undefined>>
}

const DEFAULT_FORK_TIMEOUT_MS = 15_000
const CLI_TIMEOUT_MS = 5_000

type CachedService = { url: string; authorization?: string; at: number }

function normalizeUrl(url: string): string {
  return url.trim().replace("//0.0.0.0:", "//127.0.0.1:").replace("//[::]:", "//127.0.0.1:").replace(/\/+$/, "")
}

function basicAuth(password: string): string {
  return `Basic ${Buffer.from(`opencode:${password}`, "utf8").toString("base64")}`
}

function isOpencodeExecutable(path: string): boolean {
  const base = path.replace(/\\/g, "/").split("/").pop()?.toLowerCase() ?? ""
  return /^opencode(?:2)?(?:\.exe|\.cmd|\.bat)?$/.test(base)
}

function extraCliDirs(env: Readonly<Record<string, string | undefined>>, platform: NodeJS.Platform): string[] {
  const home = env.HOME ?? env.USERPROFILE
  const dirs: string[] = []
  if (home) dirs.push(join(home, ".opencode", "bin"), join(home, ".local", "bin"), join(home, ".bun", "bin"))
  if (platform === "win32") {
    if (env.APPDATA) dirs.push(join(env.APPDATA, "npm"))
    if (env.LOCALAPPDATA) dirs.push(join(env.LOCALAPPDATA, "Programs", "opencode", "bin"))
  } else {
    dirs.push("/usr/local/bin", "/opt/homebrew/bin")
  }
  return dirs.filter((dir) => existsSync(dir))
}

function augmentedPath(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform,
): { readonly key: string; readonly value: string } {
  const key = Object.keys(env).find((name) => /^path$/i.test(name)) ?? "PATH"
  const separator = platform === "win32" ? ";" : ":"
  const entries = (env[key] ?? "").split(separator).filter(Boolean)
  const seen = new Set(entries.map((entry) => (platform === "win32" ? entry.toLowerCase() : entry)))
  for (const dir of extraCliDirs(env, platform)) {
    const normalized = platform === "win32" ? dir.toLowerCase() : dir
    if (seen.has(normalized)) continue
    seen.add(normalized)
    entries.push(dir)
  }
  return { key, value: entries.join(separator) }
}

/** 能定位托管服务的 CLI 调用：先试当前 OpenCode 可执行文件，再回退 PATH 上的 opencode。 */
export function opencodeCliCommands(
  input: {
    readonly execPath?: string
    readonly env?: Readonly<Record<string, string | undefined>>
    readonly platform?: NodeJS.Platform
  } = {},
): readonly CliCommand[] {
  const env = input.env ?? process.env
  const platform = input.platform ?? process.platform
  const commands: CliCommand[] = []
  const execPath = input.execPath ?? process.execPath
  if (isOpencodeExecutable(execPath)) commands.push({ command: execPath, shell: false, env })
  const path = augmentedPath(env, platform)
  commands.push({
    command: "opencode",
    shell: platform === "win32",
    env: { ...env, [path.key]: path.value },
  })
  return commands
}

export function parseServiceUrl(output: string | undefined): string | undefined {
  if (!output) return undefined
  for (const raw of output.split(/\r?\n/)) {
    const line = raw.replace(/^\uFEFF/, "").trim()
    if (/^https?:\/\//i.test(line)) return normalizeUrl(line)
  }
  return undefined
}

function runExecFile(command: CliCommand, args: readonly string[]): Promise<string | undefined> {
  return new Promise((resolve) => {
    try {
      execFile(
        command.command,
        [...args],
        {
          encoding: "utf8",
          timeout: CLI_TIMEOUT_MS,
          windowsHide: true,
          shell: command.shell,
          env: command.env as NodeJS.ProcessEnv,
          maxBuffer: 64 * 1024,
        },
        (error, stdout) => {
          if (error) {
            resolve(undefined)
            return
          }
          const output = typeof stdout === "string" ? stdout.trim() : ""
          resolve(output || undefined)
        },
      )
    } catch {
      resolve(undefined)
    }
  })
}

async function runCli(config: ForkAdapterConfig, args: readonly string[]): Promise<string | undefined> {
  if (config.cli) {
    try {
      return (await config.cli(args))?.trim() || undefined
    } catch {
      return undefined
    }
  }
  for (const command of opencodeCliCommands({
    ...(config.execPath ? { execPath: config.execPath } : {}),
    ...(config.env ? { env: config.env } : {}),
    ...(config.platform ? { platform: config.platform } : {}),
  })) {
    const output = await runExecFile(command, args)
    if (output) return output
  }
  return undefined
}

function serviceCache(): { get(): CachedService | undefined; set(value: CachedService): void } {
  let cached: CachedService | undefined
  return {
    get: () => (cached && Date.now() - cached.at < 30_000 ? cached : undefined),
    set: (value) => {
      cached = value
    },
  }
}

async function resolveEndpoint(
  config: ForkAdapterConfig,
  cache: { get(): CachedService | undefined; set(value: CachedService): void },
): Promise<{ url: string; authorization?: string }> {
  const env = config.env ?? process.env
  const configuredUrl = (
    config.baseUrl ??
    env.DECISION_REVIEW_SERVER_URL ??
    env.SHADOW_CLONE_MODE_SERVER_URL ??
    env.TEAM_MODE_SERVER_URL ??
    env.OPENCODE_SERVER_URL
  )?.trim()
  const configuredPassword = env.DECISION_REVIEW_PASSWORD ?? env.SHADOW_CLONE_MODE_PASSWORD ?? env.TEAM_MODE_PASSWORD
  const configuredAuth =
    config.authorization ??
    env.DECISION_REVIEW_AUTHORIZATION ??
    env.SHADOW_CLONE_MODE_AUTHORIZATION ??
    env.TEAM_MODE_AUTHORIZATION ??
    (configuredPassword ? basicAuth(configuredPassword) : undefined)
  if (configuredUrl) {
    return {
      url: normalizeUrl(configuredUrl),
      ...(configuredAuth ? { authorization: configuredAuth } : {}),
    }
  }
  const cachedService = cache.get()
  if (cachedService) {
    return {
      url: cachedService.url,
      ...(cachedService.authorization ? { authorization: cachedService.authorization } : {}),
    }
  }
  const url = parseServiceUrl(await runCli(config, ["service", "status"]))
  if (!url) {
    throw new ForkError(
      "DECISION_REVIEW_FORK_UNAVAILABLE",
      "cannot locate the official OpenCode service for session.fork; set OPENCODE_SERVER_URL or start the managed service",
    )
  }
  const password = await runCli(config, ["service", "get", "password"])
  const authorization = configuredAuth ?? (password ? basicAuth(password) : undefined)
  cache.set({ url, ...(authorization ? { authorization } : {}), at: Date.now() })
  return { url, ...(authorization ? { authorization } : {}) }
}

function errorTag(raw: string): string {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>
    if (typeof parsed._tag === "string") return parsed._tag
    const nested = parsed.error
    if (typeof nested === "object" && nested !== null) {
      const record = nested as Record<string, unknown>
      if (typeof record.type === "string") return record.type
      if (typeof record.name === "string") return record.name
    }
  } catch {
    // 不是 JSON 时交给调用方按状态码和消息判断
  }
  return ""
}

export function createHttpForkAdapter(config: ForkAdapterConfig = {}): ForkAdapter {
  const cache = serviceCache()
  return {
    async fork(input: ForkRequest, options): Promise<ForkResult> {
      let endpoint: { url: string; authorization?: string }
      try {
        endpoint = await resolveEndpoint(config, cache)
      } catch (error) {
        if (error instanceof ForkError) throw error
        throw new ForkError("DECISION_REVIEW_FORK_UNAVAILABLE", error instanceof Error ? error.message : String(error))
      }
      const timeout = AbortSignal.timeout(config.timeoutMs ?? DEFAULT_FORK_TIMEOUT_MS)
      const signal = AbortSignal.any([options.signal, timeout])
      let response: Response
      try {
        response = await fetch(`${endpoint.url}/api/session/${encodeURIComponent(input.sessionID)}/fork`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...(endpoint.authorization ? { authorization: endpoint.authorization } : {}),
          },
          body: JSON.stringify({}),
          signal,
        })
      } catch (error) {
        const timedOut = timeout.aborted
        throw new ForkError(
          options.signal.aborted
            ? "DECISION_REVIEW_FORK_ABORTED"
            : timedOut
              ? "DECISION_REVIEW_FORK_TIMEOUT"
              : "DECISION_REVIEW_FORK_FAILED",
          options.signal.aborted
            ? "session.fork was cancelled"
            : timedOut
              ? `session.fork timed out after ${config.timeoutMs ?? DEFAULT_FORK_TIMEOUT_MS}ms`
              : `session.fork failed: ${error instanceof Error ? error.message : String(error)}`,
        )
      }
      const raw = await response.text().catch(() => "")
      if (!response.ok) {
        const tag = errorTag(raw)
        if (tag === "SessionNotFoundError" || response.status === 404) {
          throw new ForkError("DECISION_REVIEW_SESSION_NOT_FOUND", `session ${input.sessionID} was not found`)
        }
        throw new ForkError(
          "DECISION_REVIEW_FORK_FAILED",
          `session.fork failed with HTTP ${response.status}${raw ? `: ${raw.slice(0, 200)}` : ""}`,
        )
      }
      let parsed: unknown
      try {
        parsed = raw ? JSON.parse(raw) : undefined
      } catch {
        throw new ForkError("DECISION_REVIEW_FORK_FAILED", "session.fork returned invalid JSON")
      }
      if (typeof parsed !== "object" || parsed === null) {
        throw new ForkError("DECISION_REVIEW_FORK_FAILED", "session.fork returned an unexpected response")
      }
      const record = parsed as Record<string, unknown>
      // 公开 HTTP API 把结果包在 { data: ... } 里；同时容忍裸 SessionInfo，便于测试或代理形态。
      const payload =
        typeof record.data === "object" && record.data !== null && !Array.isArray(record.data)
          ? (record.data as Record<string, unknown>)
          : record
      if (typeof payload.id !== "string" || payload.id === "") {
        throw new ForkError("DECISION_REVIEW_FORK_FAILED", "session.fork response is missing the new session id")
      }
      const fork =
        typeof payload.fork === "object" && payload.fork !== null
          ? {
              sessionID:
                typeof (payload.fork as Record<string, unknown>).sessionID === "string"
                  ? (payload.fork as { sessionID: string }).sessionID
                  : undefined,
            }
          : undefined
      return {
        sessionID: payload.id,
        parentID: typeof payload.parentID === "string" ? payload.parentID : null,
        ...(fork ? { fork } : {}),
      }
    },
  }
}
