// ShadowClonePrompt：按 sessionID 解析所属根会话，读取开始前锁定的模式。
// 开启：system 末尾追加完全固定的 shadow-clone:policy（同树成员一致），保留 subagent_fork 工具（同树工具配置一致以保前缀缓存，非根成员由执行层深度限制拒绝）。
// 关闭：不注入 policy，并从 tools 中隐藏 subagent_fork，工具执行层也再次校验模式。context / compaction / generate 三个请求类型共用同一套处理。

import { SHADOW_CLONE_POLICY_REVISION, SHADOW_CLONE_POLICY } from "./policy"
import type { ShadowCloneModeGate } from "./mode"
import type { ShadowCloneMembers } from "./members"

export const SHADOW_CLONE_POLICY_SOURCE = "shadow-clone:policy"

export type PromptEventLike = {
  readonly sessionID?: unknown
  system?: unknown
  tools?: Record<string, unknown>
}

export class ShadowClonePrompt {
  constructor(
    private readonly members: ShadowCloneMembers,
    private readonly gate: ShadowCloneModeGate,
    private readonly onStarted?: (rootSessionID: string) => void,
    private readonly onModeResolved?: (rootSessionID: string, enabled: boolean) => void,
  ) {}

  async apply(event: PromptEventLike): Promise<void> {
    const sessionID = typeof event.sessionID === "string" ? event.sessionID : ""
    if (!sessionID) return
    // 先同步记录本会话已开始，关闭 root 解析 await 窗口里 setStartMode 抢先写入的竞态。
    const sessionWasStarted = this.gate.startedInProcess(sessionID)
    this.gate.markStarted(sessionID)
    let rootSessionID: string
    try {
      rootSessionID = await this.members.rootOf(sessionID)
    } catch {
      return
    }
    const rootWasStarted = rootSessionID === sessionID ? sessionWasStarted : this.gate.startedInProcess(rootSessionID)
    this.gate.markStarted(rootSessionID)
    let enabled = false
    try {
      const mode = await this.gate.lockIfNeeded(rootSessionID)
      enabled = mode?.enabled === true
      if (mode) this.onModeResolved?.(rootSessionID, mode.enabled)
    } catch {
      // 读不到模式时按关闭处理。
      enabled = false
    }
    if (!rootWasStarted) this.onStarted?.(rootSessionID)
    if (enabled) {
      addPolicy(event.system)
    } else {
      removePolicy(event.system)
      removeForkTool(event.tools)
    }
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function isPolicyPart(value: unknown): boolean {
  if (!isObject(value)) return false
  const metadata = isObject(value.metadata) ? value.metadata : undefined
  return metadata?.source === SHADOW_CLONE_POLICY_SOURCE
}

function addPolicy(system: unknown): void {
  if (!Array.isArray(system)) return
  if (system.some(isPolicyPart)) return
  system.push({
    type: "text",
    text: SHADOW_CLONE_POLICY,
    metadata: { source: SHADOW_CLONE_POLICY_SOURCE, revision: SHADOW_CLONE_POLICY_REVISION },
  })
}

function removePolicy(system: unknown): void {
  if (!Array.isArray(system)) return
  for (let index = system.length - 1; index >= 0; index--) {
    if (isPolicyPart(system[index])) system.splice(index, 1)
  }
}

function removeForkTool(tools: unknown): void {
  if (!isObject(tools)) return
  delete tools["subagent_fork"]
}
