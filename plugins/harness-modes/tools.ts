/** 把官方注册的工具清单整理成极简模式配置界面能用的来源信息；纯数据，便于测试。 */

export type MinimalToolSource = "official" | "plugin" | "mcp"

/** `ctx.tool.list()` 里界面关心的字段。 */
export type ListedTool = {
  readonly name: string
  readonly id: string
  readonly description: string
  readonly options?: {
    readonly namespace?: string
    readonly permission?: string
  }
}

export type ListedMcpServer = {
  readonly name: string
  readonly title?: string
}

export type MinimalToolRecord = {
  readonly name: string
  readonly permission: string
  readonly description: string
  readonly source: MinimalToolSource
  readonly namespace?: string
  readonly mcpServer?: string
  readonly mcpTitle?: string
}

// 官方核心与内置插件使用的命名空间根（`opencode.session`、`browser.tabs` 等以第一段为准）。
const OFFICIAL_NAMESPACE_ROOTS = new Set(["opencode", "automation", "browser", "machine"])

// 不带命名空间的官方内置工具名。
const OFFICIAL_TOOL_NAMES = new Set([
  "read",
  "write",
  "edit",
  "patch",
  "multiedit",
  "apply_patch",
  "list",
  "glob",
  "grep",
  "shell",
  "bash",
  "webfetch",
  "websearch",
  "question",
  "skill",
  "subagent",
  "task",
  "execute",
  "lsp",
  "todowrite",
  "classify",
])

/** MCP 服务器名到工具命名空间的转换规则与官方 `Tool.id` 一致：非字母数字、下划线、连字符换成下划线。 */
export function toolNamespacePart(name: string): string {
  return name.replace(/[^a-zA-Z0-9_-]/g, "_")
}

function officialNamespace(namespace: string): boolean {
  return OFFICIAL_NAMESPACE_ROOTS.has(namespace.split(".")[0] ?? "")
}

/**
 * 官方对一次工具调用评估的权限动作：`tool.options.permission`，否则是工具的 `id`（带命名空间时为
 * `${namespace.replaceAll(".", "_")}_${name}`）。RPC 里对外只暴露这个动作名，配置生成权限规则时直接使用。
 */
export function toolPermission(tool: ListedTool): string {
  return tool.options?.permission ?? tool.id
}

/** 判断工具属于 MCP 服务器、官方工具还是插件工具，并为 MCP 工具带上所属服务器信息。 */
export function classifyTool(tool: ListedTool, mcpServers: readonly ListedMcpServer[]): MinimalToolRecord {
  const namespace = tool.options?.namespace
  const permission = toolPermission(tool)

  const server = namespace
    ? mcpServers.find((item) => item.name === namespace || toolNamespacePart(item.name) === namespace)
    : mcpServers.find((item) => tool.id.startsWith(`${toolNamespacePart(item.name)}_`))

  if (server) {
    return {
      name: tool.name,
      permission,
      description: tool.description,
      source: "mcp",
      ...(namespace ? { namespace } : {}),
      mcpServer: server.name,
      ...(server.title ? { mcpTitle: server.title } : {}),
    }
  }

  const source: MinimalToolSource = namespace
    ? officialNamespace(namespace)
      ? "official"
      : "plugin"
    : OFFICIAL_TOOL_NAMES.has(tool.name)
      ? "official"
      : "plugin"

  return {
    name: tool.name,
    permission,
    description: tool.description,
    source,
    ...(namespace ? { namespace } : {}),
  }
}

export function listMinimalTools(
  tools: readonly ListedTool[],
  mcpServers: readonly ListedMcpServer[],
): MinimalToolRecord[] {
  return tools
    .map((tool) => classifyTool(tool, mcpServers))
    .toSorted((a, b) => a.permission.localeCompare(b.permission) || a.name.localeCompare(b.name))
}
