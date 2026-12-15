import type { MinimalConfig } from "@opt-harness/plugin-harness-modes/minimal-config"
import type { ComposerMinimalSkill, ComposerMinimalTool } from "./types"

const baseline = new Set(["shell", "read"])
const skillAction = "skill"
// 这一版不把子代理 / task 代理放进可选清单。
const excludedActions = new Set(["subagent", "task"])

// 官方工具里会改文件、访问网络、操作浏览器、自动化或改动工作区/会话运行状态的权限动作。
const riskyOfficialActions = new Set([
  "edit",
  "multiedit",
  "apply_patch",
  "execute",
  "webfetch",
  "websearch",
  "browser",
  "automation_create",
  "automation_delete",
  "automation_pause",
  "automation_resume",
  "opencode_worktree_create",
  "opencode_worktree_remove",
  "opencode_session_move",
  "opencode_session_interrupt",
])

export type MinimalToolCatalogItem = {
  readonly action: string
  readonly name: string
  readonly toolNames: readonly string[]
  readonly description: string
  readonly source: "official" | "plugin"
  readonly risky: boolean
}

export type MinimalMcpServerItem = {
  readonly server: string
  readonly title: string
  readonly actions: readonly string[]
  readonly toolNames: readonly string[]
  readonly risky: true
}

export type MinimalCatalog = {
  readonly official: readonly MinimalToolCatalogItem[]
  readonly plugin: readonly MinimalToolCatalogItem[]
  readonly mcp: readonly MinimalMcpServerItem[]
  readonly skills: readonly ComposerMinimalSkill[]
  readonly hasSkillTool: boolean
}

export type MinimalRiskyAddition =
  | { readonly kind: "tool"; readonly name: string }
  | { readonly kind: "mcp"; readonly name: string }

function actionOf(tool: ComposerMinimalTool) {
  return tool.permission || tool.name
}

function configOf(
  tools: Iterable<string>,
  skills: MinimalConfig["skills"],
  mcpServers: Iterable<string> | undefined,
): MinimalConfig {
  const sortedTools = [...new Set(tools)].sort()
  const servers = mcpServers ? [...new Set(mcpServers)].sort() : []
  return {
    tools: sortedTools,
    ...(skills === undefined ? {} : { skills }),
    ...(servers.length > 0 ? { mcpServers: servers } : {}),
  }
}

export function minimalHasSkillTool(tools: readonly ComposerMinimalTool[]): boolean {
  return tools.some((tool) => tool.permission === skillAction || tool.name === skillAction)
}

function minimalToolAction(action: string): boolean {
  return (
    !!action &&
    action !== "*" &&
    action !== skillAction &&
    !baseline.has(action) &&
    !excludedActions.has(action)
  )
}

function officialRisky(action: string): boolean {
  return riskyOfficialActions.has(action)
}

/** 把 RPC 返回的原始工具清单整理成界面里的官方工具、插件工具、MCP 服务器和技能分组。 */
export function minimalCatalog(
  tools: readonly ComposerMinimalTool[],
  skills: readonly ComposerMinimalSkill[],
): MinimalCatalog {
  const groups = new Map<
    string,
    {
      action: string
      toolNames: Set<string>
      description: string
      official: boolean
      toolCount: number
    }
  >()
  const servers = new Map<
    string,
    {
      server: string
      title: string
      actions: Set<string>
      toolNames: Set<string>
    }
  >()

  for (const tool of tools) {
    const action = actionOf(tool)
    if (!minimalToolAction(action) || excludedActions.has(tool.name)) continue

    if (tool.source === "mcp") {
      const server = tool.mcpServer || tool.namespace
      if (!server) continue
      const entry = servers.get(server) ?? {
        server,
        title: tool.mcpTitle || server,
        actions: new Set<string>(),
        toolNames: new Set<string>(),
      }
      entry.actions.add(action)
      entry.toolNames.add(tool.name)
      if (tool.mcpTitle) entry.title = tool.mcpTitle
      servers.set(server, entry)
      continue
    }

    const entry = groups.get(action) ?? {
      action,
      toolNames: new Set<string>(),
      description: tool.description,
      official: tool.source !== "plugin",
      toolCount: 0,
    }
    entry.official = entry.official || tool.source !== "plugin"
    entry.toolNames.add(tool.name)
    entry.toolCount += 1
    if (entry.toolCount === 1) entry.description = tool.description
    groups.set(action, entry)
  }

  const items = [...groups.values()].map((entry): MinimalToolCatalogItem => {
    const source = entry.official ? "official" : "plugin"
    return {
      action: entry.action,
      name: entry.action,
      toolNames: [...entry.toolNames].sort(),
      description: entry.toolCount === 1 ? entry.description : "",
      source,
      risky: source === "plugin" || officialRisky(entry.action),
    }
  })

  return {
    official: items.filter((item) => item.source === "official").toSorted((a, b) => a.name.localeCompare(b.name)),
    plugin: items.filter((item) => item.source === "plugin").toSorted((a, b) => a.name.localeCompare(b.name)),
    mcp: [...servers.values()]
      .map(
        (entry): MinimalMcpServerItem => ({
          server: entry.server,
          title: entry.title,
          actions: [...entry.actions].sort(),
          toolNames: [...entry.toolNames].sort(),
          risky: true,
        }),
      )
      .toSorted((a, b) => a.title.localeCompare(b.title) || a.server.localeCompare(b.server)),
    skills,
    hasSkillTool: minimalHasSkillTool(tools),
  }
}

/** 简单子串搜索：只匹配工具名（含权限动作覆盖的工具名）、MCP 服务器名/标题和技能名。 */
export function filterMinimalCatalog(catalog: MinimalCatalog, query: string): MinimalCatalog {
  const needle = query.trim().toLowerCase()
  if (!needle) return catalog

  const matches = (...values: readonly (string | undefined)[]) =>
    values.some((value) => !!value && value.toLowerCase().includes(needle))

  return {
    official: catalog.official.filter((item) => matches(item.name, ...item.toolNames)),
    plugin: catalog.plugin.filter((item) => matches(item.name, ...item.toolNames)),
    mcp: catalog.mcp.filter((item) => matches(item.server, item.title, ...item.toolNames)),
    skills: catalog.skills.filter((skill) => matches(skill.name, skill.id)),
    hasSkillTool: catalog.hasSkillTool,
  }
}

export function setMinimalTool(config: MinimalConfig, permission: string, checked: boolean): MinimalConfig {
  if (!minimalToolAction(permission)) return config
  const tools = new Set(config.tools)
  if (checked) tools.add(permission)
  else tools.delete(permission)
  return configOf(tools, config.skills, config.mcpServers)
}

export function minimalToolChecked(config: MinimalConfig, item: MinimalToolCatalogItem): boolean {
  return config.tools.includes(item.action)
}

export function minimalSkillChecked(config: MinimalConfig, skill: ComposerMinimalSkill): boolean {
  if (config.skills === "all") return true
  if (!config.skills) return false
  return config.skills.ids.includes(skill.id) || config.skills.names.includes(skill.name)
}

export function setMinimalAllSkills(config: MinimalConfig, checked: boolean): MinimalConfig {
  return configOf(config.tools, checked ? "all" : undefined, config.mcpServers)
}

export function setMinimalSkill(
  config: MinimalConfig,
  skill: ComposerMinimalSkill,
  allSkills: readonly ComposerMinimalSkill[],
  checked: boolean,
): MinimalConfig {
  if (checked) {
    if (config.skills === "all") return config
    const ids = new Set(config.skills?.ids ?? [])
    const names = new Set(config.skills?.names ?? [])
    ids.add(skill.id)
    names.add(skill.name)
    return configOf(config.tools, { ids: [...ids].sort(), names: [...names].sort() }, config.mcpServers)
  }

  if (config.skills === "all") {
    const remaining = allSkills.filter((item) => item.id !== skill.id && item.name !== skill.name)
    if (remaining.length === 0) return configOf(config.tools, undefined, config.mcpServers)
    return configOf(
      config.tools,
      {
        ids: [...new Set(remaining.map((item) => item.id))].sort(),
        names: [...new Set(remaining.map((item) => item.name))].sort(),
      },
      config.mcpServers,
    )
  }

  if (!config.skills) return config
  const ids = config.skills.ids.filter((id) => id !== skill.id)
  const names = config.skills.names.filter((name) => name !== skill.name)
  if (ids.length === 0 && names.length === 0) return configOf(config.tools, undefined, config.mcpServers)
  return configOf(config.tools, { ids, names }, config.mcpServers)
}

export function minimalServerChecked(config: MinimalConfig, server: MinimalMcpServerItem): boolean {
  if (config.mcpServers?.includes(server.server)) return true
  return server.actions.length > 0 && server.actions.every((action) => config.tools.includes(action))
}

export function setMinimalMcpServer(
  config: MinimalConfig,
  server: MinimalMcpServerItem,
  checked: boolean,
): MinimalConfig {
  const tools = new Set(config.tools)
  for (const action of server.actions) {
    if (checked) tools.add(action)
    else tools.delete(action)
  }
  const servers = new Set(config.mcpServers ?? [])
  if (checked) servers.add(server.server)
  else servers.delete(server.server)
  return configOf(tools, config.skills, servers)
}

/** “全部放开”预设：开放全部可选的官方工具、插件工具、全部 MCP 服务器和全部技能。 */
export function selectMinimalAll(config: MinimalConfig, catalog: MinimalCatalog): MinimalConfig {
  const tools = new Set<string>()
  for (const item of [...catalog.official, ...catalog.plugin]) tools.add(item.action)
  for (const server of catalog.mcp) for (const action of server.actions) tools.add(action)
  const skills = catalog.hasSkillTool || catalog.skills.length > 0 ? ("all" as const) : config.skills
  return configOf(tools, skills, catalog.mcp.map((server) => server.server))
}

/** 这次配置变更新启用了哪些带风险标记的能力，供界面弹确认框。 */
export function minimalRiskyAdditions(
  current: MinimalConfig,
  next: MinimalConfig,
  catalog: MinimalCatalog,
): MinimalRiskyAddition[] {
  const additions: MinimalRiskyAddition[] = []
  for (const item of [...catalog.official, ...catalog.plugin]) {
    if (!item.risky) continue
    if (next.tools.includes(item.action) && !current.tools.includes(item.action)) {
      additions.push({ kind: "tool", name: item.name })
    }
  }
  for (const server of catalog.mcp) {
    if (minimalServerChecked(next, server) && !minimalServerChecked(current, server)) {
      additions.push({ kind: "mcp", name: server.title || server.server })
    }
  }
  return additions
}

export function resetMinimalConfig(): MinimalConfig {
  return { tools: [] }
}
