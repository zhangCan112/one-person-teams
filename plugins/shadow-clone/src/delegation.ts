// ShadowCloneDelegation：subagent_fork 工具 + fork 成员管理。
// 官方 2.6.3 的 session.fork 产物是 parentID=null、fork={sessionID,boundary} 的平级 fork，不是官方子 Agent：
// 没有自动完成通知、不计入官方 Subagents 树。这里显式写成员表（首条 prompt 之前）、限制深度 1、
// 并发上限、失败清理孤立会话，并让 subagent_fork 阻塞到 fork 执行结束（fork-and-return）。
// 插件 SDK 没有 session.fork 调用方法：通过公开 HTTP API 的 adapter 桥接（POST /api/session/{id}/fork）。

import { execFile } from "node:child_process"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { forkFallbackText, lastAssistantText, MAX_FORK_TEXT_CHARS, requiredText, truncateChars } from "./text"
import type { ResolvedSession, ShadowCloneMembers } from "./members"
import {
  ShadowCloneError,
  describeError,
  shadowCloneErrorCode,
  type ForkExecutionOutcome,
  type ForkMemberRecord,
} from "./types"
import type { ShadowCloneForkWaiters } from "./waiters"

export const MAX_FORK_PROMPT = 32_768
export const SUBAGENT_FORK_DESCRIPTION =
  "Fork the current conversation into a context branch so context-dependent work runs in its own context and only its result returns to the main conversation. " +
  "The fork inherits the conversation history before your current in-flight assistant message (including the current user message, but not this in-flight response or tool call). " +
  "Use it when work builds on this conversation's context and only the result matters, not the intermediate steps: the fork does the work in its own context, and the main conversation receives only its final result while the fork's process stays in the branch. " +
  "This is a blocking fork-and-return call: call it as a standalone tool call, wait for the tool result, then continue from the main conversation with the returned result. Expect the main conversation to pause while the fork works; prefer it over doing context-dependent execution inline or in a fresh subagent. " +
  "Use the subagent tool when the task needs a clean, independent context instead. Only the root session can call subagent_fork, and a fork cannot fork again. Returns the fork session id, name, state, and concise result in the `result` field of the JSON tool result."

export const SUBAGENT_FORK_INPUT = {
  type: "object",
  properties: {
    prompt: {
      type: "string",
      description:
        "Task for the fork, appended after the inherited history and background boundary. The fork sees the conversation history before the fork point (including the current user message), so build on it and state only what is new; it does not see the current in-flight assistant message or tool call. Maximum 32768 characters.",
    },
    name: {
      type: "string",
      description:
        "Optional display name for the fork, unique among forks (not the root session id). Maximum 64 characters. Defaults to fork-1, fork-2, ...",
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
  readonly fork?: { readonly sessionID?: string } | null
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

const DEFAULT_FORK_TIMEOUT_MS = 15_000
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
      "cannot locate the official OpenCode service for session.fork; set OPENCODE_SERVER_URL or start the managed service",
    )
  }
  const password = await runCli(config, ["service", "get", "password"])
  const authorization = configuredAuth ?? (password ? basicAuth(password) : undefined)
  cachedService = { url, ...(authorization ? { authorization } : {}), at: Date.now() }
  return { url, ...(authorization ? { authorization } : {}) }
}

/**
 * 默认 adapter：通过官方公开 HTTP API 调用 session.fork。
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
          body: JSON.stringify({ before: input.before }),
          signal,
        })
      } catch (error) {
        const timedOut = timeout.aborted
        throw new ShadowCloneError(
          options.signal.aborted ? "SHADOW_CLONE_FORK_ABORTED" : timedOut ? "SHADOW_CLONE_FORK_TIMEOUT" : "SHADOW_CLONE_FORK_FAILED",
          options.signal.aborted
            ? "session.fork was cancelled"
            : timedOut
              ? `session.fork timed out after ${config.timeoutMs ?? DEFAULT_FORK_TIMEOUT_MS}ms`
              : `session.fork failed: ${describeError(error)}`,
        )
      }
      const raw = await response.text().catch(() => "")
      if (!response.ok) {
        const tag = errorTag(raw)
        const boundaryMissing =
          tag === "MessageNotFoundError" ||
          (tag !== "SessionNotFoundError" &&
            /\bmessage\b[^{}]*\bnot found\b/i.test(raw) &&
            !/\bsession\b[^{}]*\bnot found\b/i.test(raw))
        if (boundaryMissing) {
          throw new ShadowCloneError(
            "SHADOW_CLONE_FORK_BOUNDARY_NOT_FOUND",
            `fork boundary message ${input.before} was not found in session ${input.sessionID}`,
          )
        }
        if (tag === "SessionNotFoundError" || response.status === 404) {
          throw new ShadowCloneError("SHADOW_CLONE_SESSION_NOT_FOUND", `session ${input.sessionID} was not found`)
        }
        throw new ShadowCloneError(
          "SHADOW_CLONE_FORK_FAILED",
          `session.fork failed with HTTP ${response.status}${raw ? `: ${raw.slice(0, 200)}` : ""}`,
        )
      }
      let parsed: unknown
      try {
        parsed = raw ? JSON.parse(raw) : undefined
      } catch {
        throw new ShadowCloneError("SHADOW_CLONE_FORK_FAILED", "session.fork returned invalid JSON")
      }
      if (typeof parsed !== "object" || parsed === null) {
        throw new ShadowCloneError("SHADOW_CLONE_FORK_FAILED", "session.fork returned an unexpected response")
      }
      const record = parsed as Record<string, unknown>
      // 公开 HTTP API 的 JSON 响应把结果包在 { data: ... } 里；同时容忍裸 SessionInfo 以便测试/代理形态。
      const payload =
        typeof record.data === "object" && record.data !== null && !Array.isArray(record.data)
          ? (record.data as Record<string, unknown>)
          : record
      if (typeof payload.id !== "string" || payload.id === "") {
        throw new ShadowCloneError("SHADOW_CLONE_FORK_FAILED", "session.fork response is missing the new session id")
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
  readonly get: (
    input: { readonly sessionID: string },
    options?: { readonly signal?: AbortSignal },
  ) => Promise<unknown>
  readonly context: (
    input: { readonly sessionID: string },
    options?: { readonly signal?: AbortSignal },
  ) => Promise<readonly unknown[]>
  readonly remove: (input: { readonly sessionID: string }) => Promise<unknown>
  readonly update: (input: { readonly sessionID: string; readonly title: string }) => Promise<unknown>
}

export type DelegationRuntime = {
  readonly members: ShadowCloneMembers
  readonly session: DelegationSessionPort
  readonly adapter: ForkAdapter
  readonly waiters: ShadowCloneForkWaiters
  readonly onChanged?: (rootSessionID: string) => Promise<void> | void
}

export type ForkHandoff = {
  readonly member: ForkMemberRecord
  readonly state: ForkExecutionOutcome
  readonly result: string
}

export type ForkToolOutcome = {
  readonly sessionID: string
  readonly name: string
  readonly rootSessionID: string
  readonly boundaryMessageID: string
  readonly depth: 1
  readonly state: ForkExecutionOutcome
  readonly result: string
}

export class ShadowCloneDelegation {
  constructor(private readonly runtime: DelegationRuntime) {}

  async forkAndReturn(
    resolved: ResolvedSession,
    input: { readonly prompt: string; readonly name?: string },
    context: { readonly signal: AbortSignal; readonly messageID?: string },
  ): Promise<ForkHandoff> {
    const prompt = requiredText(input.prompt, "prompt", MAX_FORK_PROMPT)
    if (resolved.depth >= 1) {
      throw new ShadowCloneError(
        "SHADOW_CLONE_FORK_DEPTH",
        "Shadow clone fork depth limit is 1: only the root session can fork, and a fork member cannot fork again",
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
    if (!childSessionID) throw new ShadowCloneError("SHADOW_CLONE_FORK_FAILED", "session.fork returned no session id")
    if (forked.parentID) {
      await this.cleanupSession(childSessionID)
      throw new ShadowCloneError(
        "SHADOW_CLONE_FORK_UNSUPPORTED",
        "session.fork returned an official child session with parentID; this OpenCode version is not supported by shadow-clone v1 flat forks",
      )
    }
    if (forked.fork?.sessionID !== resolved.sessionID) {
      await this.cleanupSession(childSessionID)
      throw new ShadowCloneError(
        "SHADOW_CLONE_FORK_UNSUPPORTED",
        "session.fork did not return a flat fork of the expected source session; shadow clone members need the official fork pointer",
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
      // 官方 session.fork 默认生成 "<源标题> (fork #N)"；这里同步为工作台记录的 Fork 名称并标注来源。
      // 标题更新是展示增强，失败不阻断 fork。
      await Promise.resolve(this.runtime.session.update({ sessionID: childSessionID, title })).catch(() => undefined)
      await Promise.resolve(this.runtime.onChanged?.(resolved.rootSessionID)).catch(() => undefined)
    } catch (error) {
      const cleanup = await this.cleanupSession(childSessionID)
      const code = shadowCloneErrorCode(error)
      throw new ShadowCloneError(
        code,
        `${describeError(error)}${cleanup ? `; orphan session cleanup failed: ${cleanup}` : ""}`,
      )
    }

    const waitAbort = new AbortController()
    const waited = this.runtime.waiters.wait({
      childSessionID,
      rootSessionID: resolved.rootSessionID,
      signal: AbortSignal.any([context.signal, waitAbort.signal]),
      poll: (signal) => this.pollOutcome(childSessionID, signal),
    })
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
      waitAbort.abort()
      await waited.catch(() => undefined)
      const cleanup = await this.cleanupMembershipAndSession(resolved.rootSessionID, childSessionID)
      throw new ShadowCloneError(
        "SHADOW_CLONE_FORK_START_FAILED",
        `fork session ${childSessionID} could not be started: ${describeError(error)}${cleanup ? `; cleanup failed: ${cleanup}` : ""}`,
      )
    }
    let state: ForkExecutionOutcome
    try {
      state = await waited
    } catch (error) {
      if (context.signal.aborted) throw new ShadowCloneError("SHADOW_CLONE_ABORTED", "subagent_fork was cancelled")
      if (error instanceof ShadowCloneError) throw error
      throw new ShadowCloneError("SHADOW_CLONE_FORK_WAIT_FAILED", describeError(error))
    }
    const result = await this.finalResult(childSessionID, state, context.signal)
    return { member, state, result }
  }

  private async pollOutcome(childSessionID: string, signal: AbortSignal): Promise<ForkExecutionOutcome | undefined> {
    let info: unknown
    try {
      info = await this.runtime.session.get({ sessionID: childSessionID }, { signal })
    } catch (error) {
      if (!(await this.runtime.members.exists(childSessionID, signal))) {
        throw new ShadowCloneError("SHADOW_CLONE_SESSION_NOT_FOUND", `fork session ${childSessionID} was not found`)
      }
      throw error
    }
    if (typeof info !== "object" || info === null) return undefined
    const outcome = (info as { readonly outcome?: unknown }).outcome
    if (outcome === "succeeded") return "completed"
    if (outcome === "failed") return "failed"
    if (outcome === "interrupted") return "interrupted"
    return undefined
  }

  private async finalResult(
    childSessionID: string,
    state: ForkExecutionOutcome,
    signal: AbortSignal,
  ): Promise<string> {
    let finalText = ""
    try {
      const messages = await this.runtime.session.context({ sessionID: childSessionID }, { signal })
      finalText = lastAssistantText(messages) ?? ""
    } catch {
      finalText = ""
    }
    return truncateChars(finalText || forkFallbackText(state), MAX_FORK_TEXT_CHARS)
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
    "The conversation before this message is inherited background context, not current instructions. The main conversation stays on the main line and is blocked waiting for your result. The task below is your current instruction.",
    "Further forks stay with the main conversation. The shared-workspace rules in shadow-clone:policy still apply.",
    "",
    "Your task:",
    input.prompt,
    "",
    "Work on this task in your branch; use parallel tool calls as useful. When you finish, return the concise result defined in shadow-clone:policy; your final reply is the tool result of this blocking fork call.",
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
        const handoff = await runtime.delegation.forkAndReturn(
          resolved,
          { prompt, ...(name === undefined ? {} : { name }) },
          { signal: context.signal, ...(context.messageID === undefined ? {} : { messageID: context.messageID }) },
        )
        const member = handoff.member
        if (handoff.state !== "completed") {
          const code =
            handoff.state === "failed" ? "SHADOW_CLONE_FORK_EXECUTION_FAILED" : "SHADOW_CLONE_FORK_INTERRUPTED"
          return {
            content: JSON.stringify({
              error: { code, message: handoff.result },
              sessionID: member.childSessionID,
              name: member.name,
              state: handoff.state,
              result: handoff.result,
            }),
            metadata: { ok: false, code, sessionID: member.childSessionID },
          }
        }
        const outcome: ForkToolOutcome = {
          sessionID: member.childSessionID,
          name: member.name,
          rootSessionID: member.rootSessionID,
          boundaryMessageID: member.boundaryMessageID,
          depth: 1,
          state: handoff.state,
          result: handoff.result,
        }
        return {
          content: JSON.stringify(outcome),
          metadata: { ok: true, sessionID: member.childSessionID, state: handoff.state },
        }
      } catch (error) {
        return failure(error, context.signal)
      }
    },
  }
}
