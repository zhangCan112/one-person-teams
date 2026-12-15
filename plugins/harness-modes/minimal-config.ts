/** 极简模式的会话级测试配置：只记录额外开放的能力，基线 shell/read 始终在。纯数据，界面和插件共用。 */
import type { Rule } from "./modes"

export const MINIMAL_AGENT_ID = "minimal"
export const MINIMAL_CONFIG_METADATA_KEY = "harness-modes.minimal"
export const MINIMAL_CONFIG_VERSION = 2
export const MINIMAL_BASELINE_ACTIONS = ["shell", "read"] as const
export const SKILL_PERMISSION_ACTION = "skill"

const baseline = new Set<string>(MINIMAL_BASELINE_ACTIONS)

export type MinimalSkillSelection = {
  readonly ids: readonly string[]
  readonly names: readonly string[]
}

export type MinimalConfig = {
  /** 额外开放的工具权限动作名；不含基线和 skill。MCP 服务器的动作名也在其中。 */
  readonly tools: readonly string[]
  /** 未设置表示不开放 skill 工具；`all` 表示全部技能；对象表示只允许这些技能。 */
  readonly skills?: "all" | MinimalSkillSelection
  /** 按整台服务器开放的 MCP 服务器名，只用于界面分组和回显；权限规则仍由 `tools` 里的动作名生成。 */
  readonly mcpServers?: readonly string[]
}

export const EMPTY_MINIMAL_CONFIG: MinimalConfig = Object.freeze({ tools: [] })

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function toolAction(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined
  const action = value.trim()
  if (!action || action === "*" || action === SKILL_PERMISSION_ACTION || baseline.has(action)) return undefined
  return action
}

function strings(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return [...new Set(value.flatMap((item) => (typeof item === "string" && item.trim() ? [item.trim()] : [])))].sort()
}

function serverNames(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return [...new Set(strings(value).filter((name) => name !== "*"))].sort()
}

function decodeSkills(value: unknown): MinimalConfig["skills"] {
  if (value === "all") return "all"
  if (!isRecord(value)) return undefined
  const ids = strings(value.ids)
  const names = strings(value.names)
  return ids.length || names.length ? { ids, names } : undefined
}

/** 收窄并规范化一份会话配置；无法识别的内容丢弃，不抛错。 */
export function normalizeMinimalConfig(value: unknown): MinimalConfig {
  if (!isRecord(value)) return EMPTY_MINIMAL_CONFIG
  const tools = [...new Set((Array.isArray(value.tools) ? value.tools : []).flatMap((item) => {
    const action = toolAction(item)
    return action ? [action] : []
  }))].sort()
  const skills = decodeSkills(value.skills)
  const mcpServers = serverNames(value.mcpServers)
  return {
    tools,
    ...(skills === undefined ? {} : { skills }),
    ...(mcpServers.length > 0 ? { mcpServers } : {}),
  }
}

export function isMinimalConfigActive(config: MinimalConfig | undefined): boolean {
  return !!config && (config.tools.length > 0 || config.skills !== undefined || (config.mcpServers?.length ?? 0) > 0)
}

export function encodeMinimalConfig(config: MinimalConfig): Record<string, unknown> {
  const normalized = normalizeMinimalConfig(config)
  return {
    version: MINIMAL_CONFIG_VERSION,
    tools: [...normalized.tools],
    ...(normalized.skills === undefined
      ? {}
      : { skills: normalized.skills === "all" ? "all" : { ids: [...normalized.skills.ids], names: [...normalized.skills.names] } }),
    ...(normalized.mcpServers?.length ? { mcpServers: [...normalized.mcpServers] } : {}),
  }
}

export function decodeMinimalConfig(value: unknown): MinimalConfig | undefined {
  if (!isRecord(value)) return undefined
  return normalizeMinimalConfig(value)
}

export function readMinimalConfig(metadata: unknown): MinimalConfig | undefined {
  if (!isRecord(metadata)) return undefined
  return decodeMinimalConfig(metadata[MINIMAL_CONFIG_METADATA_KEY])
}

export function minimalConfigMetadata(config: MinimalConfig | undefined): Record<string, unknown> | undefined {
  if (!config) return undefined
  const normalized = normalizeMinimalConfig(config)
  if (!isMinimalConfigActive(normalized)) return undefined
  return { [MINIMAL_CONFIG_METADATA_KEY]: encodeMinimalConfig(normalized) }
}

/** 追加到极简 Agent 规则之后的会话级规则；后匹配的覆盖先匹配的，所以只写额外允许的条目。 */
export function minimalSessionPermissions(config: MinimalConfig): Rule[] {
  const normalized = normalizeMinimalConfig(config)
  const rules: Rule[] = normalized.tools.map((action) => ({ action, resource: "*", effect: "allow" }))
  if (normalized.skills !== undefined) rules.push({ action: SKILL_PERMISSION_ACTION, resource: "*", effect: "allow" })
  return rules
}

/** 指定技能名单时，列出这次权限评估里不在名单内的资源；`all` 或未开放技能时为空。 */
export function disallowedSkillResources(config: MinimalConfig | undefined, resources: readonly string[]): string[] {
  if (!config) return []
  const skills = normalizeMinimalConfig(config).skills
  if (!skills || skills === "all") return []
  const allowed = new Set([...skills.ids, ...skills.names])
  return resources.filter((resource) => resource !== "" && resource !== "*" && !allowed.has(resource))
}
