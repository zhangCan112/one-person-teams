// ShadowCloneTools：标准控制工具 send_message / wait_agent。
// 全部 codemode: false 直接工具，始终可见，不随 shadow clone mode 隐藏。

import type { ShadowCloneControl } from "./control"
import { DEFAULT_WAIT_MS } from "./control"
import type { ShadowCloneMembers } from "./members"
import { describeError, shadowCloneErrorCode, ShadowCloneError } from "./types"

export const SEND_MESSAGE_INPUT = {
  type: "object",
  properties: {
    agent: {
      type: "string",
      description: "Session id (or registered name) of another agent in your subagent tree, such as the lead or a fork member.",
    },
    message: { type: "string", description: "The message to deliver to the agent." },
  },
  required: ["agent", "message"],
  additionalProperties: false,
} as const

export const WAIT_AGENT_INPUT = {
  type: "object",
  properties: {
    timeout_ms: {
      type: "integer",
      description: "Wait duration in milliseconds, from 10000 through 3600000. Defaults to 30000.",
    },
  },
  additionalProperties: false,
} as const

export const SEND_MESSAGE_DESCRIPTION =
  "Send a message to another agent in your subagent tree. A working agent receives it as steering input at its next step; " +
  "an idle agent starts a new turn with it. Returns once accepted with a messageId; it does not wait for a reply. " +
  "Use wait_agent to wait for that agent's next input."

export const WAIT_AGENT_DESCRIPTION =
  "Wait for input at your next step: agent messages, completion notifications, or user steering. Returns immediately if new input is pending. " +
  "timedOut: false means new input is pending; pending input is delivered to the model after this tool call finishes. " +
  "Does not consume input or start any agent. Use send_message when another agent needs to act."

export type ToolResult = {
  readonly content: string
  readonly metadata: Record<string, string | number | boolean | undefined>
}

export type ToolExecutionContext = {
  readonly sessionID: string
  readonly signal: AbortSignal
  readonly messageID?: string
}

function success(payload: unknown, metadata: ToolResult["metadata"] = {}): ToolResult {
  return { content: JSON.stringify(payload), metadata: { ok: true, ...metadata } }
}

function failure(error: unknown, signal?: AbortSignal): ToolResult {
  const code = signal?.aborted ? "SHADOW_CLONE_ABORTED" : shadowCloneErrorCode(error)
  const message = signal?.aborted ? "operation was cancelled" : describeError(error)
  return { content: JSON.stringify({ error: { code, message } }), metadata: { ok: false, code } }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function optionalString(input: Record<string, unknown>, key: string): string | undefined {
  const value = input[key]
  if (value === undefined) return undefined
  if (typeof value !== "string") throw new ShadowCloneError("SHADOW_CLONE_INVALID_ARGUMENT", `${key} must be a string`)
  return value
}

function optionalInteger(input: Record<string, unknown>, key: string): number | undefined {
  const value = input[key]
  if (value === undefined) return undefined
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw new ShadowCloneError("SHADOW_CLONE_INVALID_ARGUMENT", `${key} must be a safe integer`)
  }
  return value
}

function parseObject(input: unknown): Record<string, unknown> {
  if (!isRecord(input)) throw new ShadowCloneError("SHADOW_CLONE_INVALID_ARGUMENT", "tool input must be an object")
  return input
}

export type ControlToolRuntime = {
  readonly control: ShadowCloneControl
  readonly members: ShadowCloneMembers
}

function parseSend(input: unknown): { readonly agent: string; readonly message: string } {
  const record = parseObject(input)
  const agent = optionalString(record, "agent") ?? ""
  const message = optionalString(record, "message") ?? ""
  return { agent: agent.trim(), message }
}

function parseWaitTimeout(input: unknown): number {
  const record = parseObject(input)
  const timeout = optionalInteger(record, "timeout_ms")
  return timeout ?? DEFAULT_WAIT_MS
}

export function createControlToolDefinitions(runtime: ControlToolRuntime) {
  const send = {
    name: "send_message",
    options: { codemode: false },
    description: SEND_MESSAGE_DESCRIPTION,
    input: SEND_MESSAGE_INPUT,
    execute: async (input: unknown, context: ToolExecutionContext): Promise<ToolResult> => {
      try {
        const parsed = parseSend(input)
        if (!parsed.agent) throw new ShadowCloneError("SHADOW_CLONE_INVALID_ARGUMENT", "agent is required")
        const resolved = await runtime.members.resolve(context.sessionID, context.signal)
        const result = await runtime.control.sendMessage(
          resolved.rootSessionID,
          context.sessionID,
          parsed,
          context.signal,
        )
        return success(
          { messageId: result.messageId },
          { messageId: result.messageId, targetSessionID: result.targetSessionID },
        )
      } catch (error) {
        return failure(error, context.signal)
      }
    },
  }

  const wait = {
    name: "wait_agent",
    options: { codemode: false },
    description: WAIT_AGENT_DESCRIPTION,
    input: WAIT_AGENT_INPUT,
    execute: async (input: unknown, context: ToolExecutionContext): Promise<ToolResult> => {
      try {
        const timeout = parseWaitTimeout(input)
        const result = await runtime.control.waitAgent(context.sessionID, timeout, context.signal)
        return success({ timedOut: result.timedOut }, { timedOut: result.timedOut })
      } catch (error) {
        return failure(error, context.signal)
      }
    },
  }

  return [send, wait] as const
}
