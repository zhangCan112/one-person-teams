// ShadowCloneDelegation：subagent_fork 工具 + fork 成员管理。
// 通过官方公开 HTTP API 的 export/import 组合创建“真正”的官方子 Agent：session 同时带 parentID 与 fork 指针。
// subagent_fork 非阻塞：创建并启动子会话后立刻返回，子会话在后台独立运行，完成后由官方子 Agent 回传机制通知主线。
// 显式成员表仍用于面板区分 Fork 分身与 fresh 子 Agent，并限制深度 1、并发上限，失败时清理孤立会话。

import { randomBytes } from "node:crypto"
import { execFile } from "node:child_process"
import { existsSync } from "node:fs"
import { join } from "node:path"
import type { ResolvedSession, ShadowCloneMembers } from "./members"
import { requiredText } from "./text"
import { ShadowCloneError, describeError, shadowCloneErrorCode, type ForkMemberRecord } from "./types"

export const MAX_FORK_PROMPT = 32_768
export const SUBAGENT_FORK_DESCRIPTION =
  "Fork the current conversation into a real child agent that inherits the conversation prefix before the current in-flight assistant message, including the current user message, and works in an isolated branch. The fork boundary sits before that in-flight assistant message, so the current response and tool call begin after the boundary. " +
  "The call returns immediately with the fork's session id and running state while the fork works independently in its own session; multiple forks can run concurrently when useful. " +
  "When a fork finishes, its final reply arrives as a <background-result kind=\"subagent\"> message. " +
  "subagent_fork belongs to the root session; nested child agents follow the configured subagent depth."

export const SUBAGENT_FORK_INPUT = {
  type: "object",
  properties: {
    prompt: {
      type: "string",
      description:
        "Task for the fork, appended after the inherited history and fork boundary. The fork receives the conversation history before the fork point, including the current user message; the current in-flight assistant message and tool call begin after the fork boundary. State the new goal, new or changed constraints, acceptance criteria, write scopes, and required deliverable. Maximum 32768 characters.",
    },
    name: {
      type: "string",
      description:
        "Optional display name for the fork, unique among forks and distinct from the root session id. Maximum 64 characters. Defaults to fork-1, fork-2, ...",
    },
  },
  required: ["prompt"],
  additionalProperties: false,
} as const

export type ForkRequest = {
  readonly sessionID: string
  readonly before: string
}

export type ForkResult = {
  readonly sessionID: string
  readonly parentID?: string | null
  readonly fork?: { readonly sessionID?: string; readonly boundary?: unknown } | null
}

export type ForkAdapter = {
  fork(input: ForkRequest, options: { readonly signal: AbortSignal }): Promise<ForkResult>
}

export type ForkAdapterConfig = {
  readonly baseUrl?: string
  readonly authorization?: string
  readonly timeoutMs?: number
  readonly env?: Readonly<Record<string, string | undefined>>
  /** Test seam: replaces the official CLI invocation; receives arguments without the executable name. */
  readonly cli?: (args: readonly string[]) => string | undefined | Promise<string | undefined>
  /** Test seam: overrides the path of the running OpenCode executable. */
  readonly execPath?: string
  /** Test seam: overrides the platform used for CLI discovery. */
  readonly platform?: NodeJS.Platform
}

export type CliCommand = {
  readonly command: string
  readonly shell: boolean
  readonly env: Readonly<Record<string, string | undefined>>
}

const DEFAULT_FORK_TIMEOUT_MS = 30_000
const CLI_TIMEOUT_MS = 5_000

let cachedService: { url: string; authorization?: string; at: number } | undefined

function normalizeUrl(url: string): string {
  return url
    .trim()
    .replace("//0.0.0.0:", "//127.0.0.1:")
    .replace("//[::]:", "//127.0.0.1:")
    .replace(/\/+$/, "")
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

/**
 * CLI invocations that can locate the managed service. The running OpenCode executable comes first: a service
 * process can be started without the npm/bun global bin directory on PATH. Its `service status` / `service get
 * password` commands are the same public CLI answers as `opencode ...`.
 */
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
    // Not JSON; callers fall back to status and message patterns.
  }
  return ""
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function unwrapData(value: unknown): Record<string, unknown> | undefined {
  if (!isRecord(value)) return undefined
  return isRecord(value.data) ? value.data : value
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

// Async on purpose: `opencode service status` checks the running service over HTTP, so a synchronous child
// process would block this service's event loop and make the check report "stopped".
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

async function resolveEndpoint(config: ForkAdapterConfig): Promise<{ url: string; authorization?: string }> {
  const env = config.env ?? process.env
  const configuredUrl = (
    config.baseUrl ??
    env.SHADOW_CLONE_MODE_SERVER_URL ??
    env.TEAM_MODE_SERVER_URL ??
    env.OPENCODE_SERVER_URL
  )?.trim()
  const configuredPassword = env.SHADOW_CLONE_MODE_PASSWORD ?? env.TEAM_MODE_PASSWORD
  const configuredAuth =
    config.authorization ??
    env.SHADOW_CLONE_MODE_AUTHORIZATION ??
    env.TEAM_MODE_AUTHORIZATION ??
    (configuredPassword ? basicAuth(configuredPassword) : undefined)
  if (configuredUrl) {
    return {
      url: normalizeUrl(configuredUrl),
      ...(configuredAuth ? { authorization: configuredAuth } : {}),
    }
  }
  if (cachedService && Date.now() - cachedService.at < 30_000) {
    return {
      url: cachedService.url,
      ...(cachedService.authorization ? { authorization: cachedService.authorization } : {}),
    }
  }
  const url = parseServiceUrl(await runCli(config, ["service", "status"]))
  if (!url) {
    throw new ShadowCloneError(
      "SHADOW_CLONE_FORK_UNAVAILABLE",
      "cannot locate the official OpenCode service for fork import; set OPENCODE_SERVER_URL or start the managed service",
    )
  }
  const password = await runCli(config, ["service", "get", "password"])
  const authorization = configuredAuth ?? (password ? basicAuth(password) : undefined)
  cachedService = { url, ...(authorization ? { authorization } : {}), at: Date.now() }
  return { url, ...(authorization ? { authorization } : {}) }
}

/**
 * 默认 adapter：通过官方公开 HTTP API 组合 export + import 创建真正的子 Agent fork。
 * 子会话带 parentID 指向源会话、带 fork = { sessionID, boundary }，并复制分叉点之前已结算的消息（消息 ID 全部重写）。
 * 服务地址/凭据来自 SHADOW_CLONE_MODE_SERVER_URL / OPENCODE_SERVER_URL / SHADOW_CLONE_MODE_AUTHORIZATION，
 * 缺省时用公开 CLI 命令 `service status` / `service get password` 查询（不读状态文件）：
 * 优先直接调用当前 OpenCode 可执行文件，再回退 PATH 上的 `opencode`。
 */
export function createHttpForkAdapter(config: ForkAdapterConfig = {}): ForkAdapter {
  return {
    async fork(input, options) {
      let endpoint: { url: string; authorization?: string }
      try {
        endpoint = await resolveEndpoint(config)
      } catch (error) {
        if (error instanceof ShadowCloneError) throw error
        throw new ShadowCloneError("SHADOW_CLONE_FORK_UNAVAILABLE", describeError(error))
      }
      const timeoutMs = config.timeoutMs ?? DEFAULT_FORK_TIMEOUT_MS
      const timeout = AbortSignal.timeout(timeoutMs)
      const signal = AbortSignal.any([options.signal, timeout])
      const headers: Record<string, string> = {
        ...(endpoint.authorization ? { authorization: endpoint.authorization } : {}),
      }
      const transportFailure = (label: string, error: unknown): ShadowCloneError => {
        const timedOut = timeout.aborted
        return new ShadowCloneError(
          options.signal.aborted
            ? "SHADOW_CLONE_ABORTED"
            : timedOut
              ? "SHADOW_CLONE_FORK_TIMEOUT"
              : "SHADOW_CLONE_FORK_FAILED",
          options.signal.aborted
            ? "session fork was cancelled"
            : timedOut
              ? `session fork timed out after ${timeoutMs}ms`
              : `session fork ${label} failed: ${describeError(error)}`,
        )
      }
      const request = async (
        path: string,
        init: { readonly method?: string; readonly body?: unknown; readonly label: string },
      ): Promise<{ readonly response: Response; readonly raw: string }> => {
        let response: Response
        try {
          response = await fetch(`${endpoint.url}${path}`, {
            method: init.method ?? "GET",
            headers: {
              ...headers,
              ...(init.body === undefined ? {} : { "content-type": "application/json" }),
            },
            body: init.body === undefined ? undefined : JSON.stringify(init.body),
            signal,
          })
        } catch (error) {
          throw transportFailure(init.label, error)
        }
        const raw = await response.text().catch(() => "")
        return { response, raw }
      }
      const parseJson = (raw: string, label: string): unknown => {
        try {
          return raw ? JSON.parse(raw) : undefined
        } catch {
          throw new ShadowCloneError("SHADOW_CLONE_FORK_FAILED", `session ${label} returned invalid JSON`)
        }
      }

      const exported = await request(
        `/api/experimental/session/${encodeURIComponent(input.sessionID)}/export?sanitize=false`,
        { label: "export" },
      )
      if (!exported.response.ok) {
        const tag = errorTag(exported.raw)
        if (tag === "SessionNotFoundError" || exported.response.status === 404) {
          throw new ShadowCloneError("SHADOW_CLONE_SESSION_NOT_FOUND", `session ${input.sessionID} was not found`)
        }
        throw new ShadowCloneError(
          "SHADOW_CLONE_FORK_FAILED",
          `session export failed with HTTP ${exported.response.status}${exported.raw ? `: ${exported.raw.slice(0, 200)}` : ""}`,
        )
      }
      const exportedPayload = unwrapData(parseJson(exported.raw, "export"))
      if (
        !exportedPayload ||
        !isRecord(exportedPayload.info) ||
        !Array.isArray(exportedPayload.messages) ||
        typeof exportedPayload.info.id !== "string"
      ) {
        throw new ShadowCloneError("SHADOW_CLONE_FORK_FAILED", "session export returned an unexpected response")
      }
      const sourceInfo = exportedPayload.info
      const exportedMessages = exportedPayload.messages.filter(isRecord)
      const boundaryIndex = exportedMessages.findIndex((message) => message.id === input.before)
      const sourceMessages = boundaryIndex >= 0 ? exportedMessages.slice(0, boundaryIndex) : exportedMessages
      const location = sourceInfo.location
      if (!isRecord(location) || typeof location.directory !== "string") {
        throw new ShadowCloneError("SHADOW_CLONE_FORK_FAILED", "session export is missing its location")
      }

      const token = `${Date.now().toString(36)}${randomBytes(6).toString("hex")}`
      const childSessionID = `ses_${token}`
      const copiedMessages = sourceMessages.map((message, index) => {
        const clone = structuredClone(message) as Record<string, unknown>
        clone.id = `msg_${token}_${index.toString(36)}`
        return clone
      })
      const now = Date.now()
      const childInfo = structuredClone(sourceInfo) as Record<string, unknown>
      childInfo.id = childSessionID
      childInfo.parentID = input.sessionID
      childInfo.fork = {
        sessionID: input.sessionID,
        boundary: { type: "before", messageID: input.before },
      }
      childInfo.time = { created: now, updated: now }
      childInfo.cost = 0
      childInfo.tokens = { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }
      delete childInfo.revert
      delete childInfo.outcome

      const imported = await request("/api/experimental/session/import", {
        method: "POST",
        label: "import",
        body: { info: childInfo, messages: copiedMessages, location },
      })
      if (!imported.response.ok) {
        throw new ShadowCloneError(
          "SHADOW_CLONE_FORK_FAILED",
          `session import failed with HTTP ${imported.response.status}${imported.raw ? `: ${imported.raw.slice(0, 200)}` : ""}`,
        )
      }
      const importedPayload = unwrapData(parseJson(imported.raw, "import"))
      if (!importedPayload || typeof importedPayload.id !== "string" || importedPayload.id === "") {
        throw new ShadowCloneError("SHADOW_CLONE_FORK_FAILED", "session import response is missing the new session id")
      }
      const forkRecord = isRecord(importedPayload.fork)
        ? {
            sessionID:
              typeof importedPayload.fork.sessionID === "string" ? importedPayload.fork.sessionID : undefined,
            ...(importedPayload.fork.boundary !== undefined ? { boundary: importedPayload.fork.boundary } : {}),
          }
        : undefined
      return {
        sessionID: importedPayload.id,
        parentID: typeof importedPayload.parentID === "string" ? importedPayload.parentID : null,
        ...(forkRecord ? { fork: forkRecord } : {}),
      }
    },
  }
}

export type DelegationSessionPort = {
  readonly prompt: (
    input: {
      readonly sessionID: string
      readonly id?: string
      readonly text: string
      readonly delivery?: "steer" | "queue"
      readonly resume?: boolean
      readonly metadata?: Record<string, unknown>
    },
    options?: { readonly signal?: AbortSignal },
  ) => Promise<{ readonly id?: string } | undefined>
  readonly remove: (input: { readonly sessionID: string }) => Promise<unknown>
  readonly update: (input: {
    readonly sessionID: string
    readonly title?: string
    readonly archived?: boolean
  }) => Promise<unknown>
}

export type DelegationRuntime = {
  readonly members: ShadowCloneMembers
  readonly session: DelegationSessionPort
  readonly adapter: ForkAdapter
  readonly onChanged?: (rootSessionID: string) => Promise<void> | void
}

export type ForkStart = {
  readonly member: ForkMemberRecord
  readonly parentID: string
}

export type ForkToolOutcome = {
  readonly sessionID: string
  readonly name: string
  readonly rootSessionID: string
  readonly parentID: string
  readonly boundaryMessageID: string
  readonly depth: 1
  readonly state: "running"
}

export class ShadowCloneDelegation {
  constructor(private readonly runtime: DelegationRuntime) {}

  async fork(
    resolved: ResolvedSession,
    input: { readonly prompt: string; readonly name?: string },
    context: { readonly signal: AbortSignal; readonly messageID?: string },
  ): Promise<ForkStart> {
    const prompt = requiredText(input.prompt, "prompt", MAX_FORK_PROMPT)
    if (resolved.depth >= 1) {
      throw new ShadowCloneError(
        "SHADOW_CLONE_FORK_DEPTH",
        "Shadow clone fork depth limit is 1: subagent_fork belongs to the root session",
      )
    }
    const boundaryMessageID = context.messageID?.trim() ?? ""
    if (!boundaryMessageID) {
      throw new ShadowCloneError(
        "SHADOW_CLONE_FORK_BOUNDARY_MISSING",
        "subagent_fork requires the current assistant message id so the fork boundary is before the in-flight assistant message",
      )
    }

    let forked: ForkResult
    try {
      forked = await this.runtime.adapter.fork(
        { sessionID: resolved.sessionID, before: boundaryMessageID },
        { signal: context.signal },
      )
    } catch (error) {
      if (error instanceof ShadowCloneError) throw error
      throw new ShadowCloneError("SHADOW_CLONE_FORK_FAILED", describeError(error))
    }
    const childSessionID = forked.sessionID
    if (!childSessionID) throw new ShadowCloneError("SHADOW_CLONE_FORK_FAILED", "fork import returned no session id")
    if (forked.parentID !== resolved.sessionID) {
      await this.cleanupSession(childSessionID)
      throw new ShadowCloneError(
        "SHADOW_CLONE_FORK_UNSUPPORTED",
        "fork import did not return an official child session with parentID pointing to the source session",
      )
    }
    if (forked.fork?.sessionID !== resolved.sessionID) {
      await this.cleanupSession(childSessionID)
      throw new ShadowCloneError(
        "SHADOW_CLONE_FORK_UNSUPPORTED",
        "fork import did not preserve the official fork pointer to the source session",
      )
    }

    // 显式成员记录必须在发送首条 prompt 之前落盘。
    let member: ForkMemberRecord
    try {
      member = await this.runtime.members.registerFork(resolved.rootSessionID, {
        childSessionID,
        forkOfSessionID: resolved.sessionID,
        boundaryMessageID,
        ...(typeof input.name === "string" ? { name: input.name } : {}),
      })
      const title = forkSessionTitle({
        name: member.name,
        sourceTitle: resolved.session.title,
        sourceSessionID: resolved.sessionID,
      })
      // 标题更新是展示增强，失败不阻断 fork。
      await Promise.resolve(this.runtime.session.update({ sessionID: childSessionID, title })).catch(() => undefined)
      // fork 会话从创建起即归档：归档只影响活动列表可见性，不阻断首条 prompt、执行或回传。
      await this.archiveFork(childSessionID)
      await Promise.resolve(this.runtime.onChanged?.(resolved.rootSessionID)).catch(() => undefined)
    } catch (error) {
      const cleanup = await this.cleanupSession(childSessionID)
      const code = shadowCloneErrorCode(error)
      throw new ShadowCloneError(
        code,
        `${describeError(error)}${cleanup ? `; orphan session cleanup failed: ${cleanup}` : ""}`,
      )
    }

    const taskPrompt = forkTaskPrompt({
      name: member.name,
      childSessionID,
      delegatingSessionID: resolved.sessionID,
      prompt,
    })
    try {
      await this.runtime.session.prompt(
        {
          sessionID: childSessionID,
          text: taskPrompt,
          delivery: "steer",
          resume: true,
          metadata: {
            source: "shadow-clone-fork",
            rootSessionID: resolved.rootSessionID,
            parentSessionID: resolved.sessionID,
            boundaryMessageID,
            memberName: member.name,
          },
        },
        { signal: context.signal },
      )
    } catch (error) {
      const cleanup = await this.cleanupMembershipAndSession(resolved.rootSessionID, childSessionID)
      throw new ShadowCloneError(
        "SHADOW_CLONE_FORK_START_FAILED",
        `fork session ${childSessionID} could not be started: ${describeError(error)}${cleanup ? `; cleanup failed: ${cleanup}` : ""}`,
      )
    }
    return { member, parentID: resolved.sessionID }
  }

  private async archiveFork(childSessionID: string): Promise<void> {
    await Promise.resolve(this.runtime.session.update({ sessionID: childSessionID, archived: true })).catch(
      () => undefined,
    )
  }

  private async cleanupSession(sessionID: string): Promise<string | undefined> {
    try {
      await this.runtime.session.remove({ sessionID })
      return undefined
    } catch (error) {
      return describeError(error)
    }
  }

  private async cleanupMembershipAndSession(rootSessionID: string, childSessionID: string): Promise<string | undefined> {
    const problems: string[] = []
    try {
      await this.runtime.members.removeFork(rootSessionID, childSessionID)
    } catch (error) {
      problems.push(`membership: ${describeError(error)}`)
    }
    const sessionProblem = await this.cleanupSession(childSessionID)
    if (sessionProblem) problems.push(`session: ${sessionProblem}`)
    return problems.length ? problems.join("; ") : undefined
  }

  async removeMember(rootSessionID: string, childSessionID: string): Promise<void> {
    await this.runtime.members.removeFork(rootSessionID, childSessionID)
    await Promise.resolve(this.runtime.onChanged?.(rootSessionID)).catch(() => undefined)
  }
}

export function forkSessionTitle(input: {
  readonly name: string
  readonly sourceTitle?: string | null
  readonly sourceSessionID: string
}): string {
  const source =
    typeof input.sourceTitle === "string" && input.sourceTitle.trim() ? input.sourceTitle.trim() : input.sourceSessionID
  return `${input.name} (fork from ${source})`
}

export function forkTaskPrompt(input: {
  readonly name: string
  readonly childSessionID: string
  readonly delegatingSessionID: string
  readonly prompt: string
}): string {
  return [
    `You are fork "${input.name}" (session id: ${input.childSessionID}) of conversation "${input.delegatingSessionID}".`,
    "The conversation before this message is inherited background context. The task below is your current instruction.",
    "",
    "Your task:",
    input.prompt,
  ].join("\n")
}

export type ForkToolRuntime = {
  readonly members: ShadowCloneMembers
  readonly delegation: ShadowCloneDelegation
  readonly isEnabled: (rootSessionID: string) => Promise<boolean>
}

function failure(error: unknown, signal: AbortSignal): { content: string; metadata: Record<string, unknown> } {
  const code = signal.aborted ? "SHADOW_CLONE_ABORTED" : shadowCloneErrorCode(error)
  const message = signal.aborted ? "operation was cancelled" : describeError(error)
  return { content: JSON.stringify({ error: { code, message } }), metadata: { ok: false, code } }
}

export function createForkToolDefinition(runtime: ForkToolRuntime) {
  return {
    name: "subagent_fork",
    options: { codemode: false },
    description: SUBAGENT_FORK_DESCRIPTION,
    input: SUBAGENT_FORK_INPUT,
    execute: async (
      input: unknown,
      context: { readonly sessionID: string; readonly signal: AbortSignal; readonly messageID?: string },
    ) => {
      try {
        const record = typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {}
        const prompt = typeof record.prompt === "string" ? record.prompt : ""
        const name = typeof record.name === "string" ? record.name : undefined
        const resolved = await runtime.members.resolve(context.sessionID, context.signal)
        if (!(await runtime.isEnabled(resolved.rootSessionID))) {
          throw new ShadowCloneError("SHADOW_CLONE_MODE_DISABLED", "Shadow clone mode is not enabled for this session")
        }
        const started = await runtime.delegation.fork(
          resolved,
          { prompt, ...(name === undefined ? {} : { name }) },
          { signal: context.signal, ...(context.messageID === undefined ? {} : { messageID: context.messageID }) },
        )
        const member = started.member
        const outcome: ForkToolOutcome = {
          sessionID: member.childSessionID,
          name: member.name,
          rootSessionID: member.rootSessionID,
          parentID: started.parentID,
          boundaryMessageID: member.boundaryMessageID,
          depth: 1,
          state: "running",
        }
        return {
          content: JSON.stringify(outcome),
          metadata: { ok: true, sessionID: member.childSessionID, state: "running" },
        }
      } catch (error) {
        return failure(error, context.signal)
      }
    },
  }
}
