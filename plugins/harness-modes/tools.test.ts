import { expect, test } from "bun:test"
import { classifyTool, listMinimalTools, type ListedTool } from "./tools"

const servers = [{ name: "godot-ai", title: "Godot AI" }, { name: "code.graph" }]

function tool(input: Partial<ListedTool> & Pick<ListedTool, "name">): ListedTool {
  return { id: input.name, description: "", ...input }
}

test("权限动作按官方规则取 permission 字段，否则取工具 id", () => {
  expect(classifyTool(tool({ name: "write", id: "write", options: { permission: "edit" } }), [])).toMatchObject({
    permission: "edit",
    source: "official",
  })
  expect(
    classifyTool(
      tool({ name: "animation_create", id: "godot-ai_animation_create", options: { namespace: "godot-ai" } }),
      servers,
    ),
  ).toEqual({
    name: "animation_create",
    permission: "godot-ai_animation_create",
    description: "",
    source: "mcp",
    namespace: "godot-ai",
    mcpServer: "godot-ai",
    mcpTitle: "Godot AI",
  })
  expect(
    classifyTool(tool({ name: "create", id: "automation_create", options: { namespace: "automation" } }), servers),
  ).toMatchObject({ permission: "automation_create", source: "official", namespace: "automation" })
})

test("按命名空间把 MCP 工具归到服务器，官方命名空间和非官方命名空间分为官方与插件", () => {
  expect(
    classifyTool(tool({ name: "query", id: "code_graph_query", options: { namespace: "code_graph" } }), servers),
  ).toMatchObject({ source: "mcp", mcpServer: "code.graph" })
  expect(
    classifyTool(tool({ name: "rename", id: "opencode_session_rename", options: { namespace: "opencode.session" } }), []),
  ).toMatchObject({ source: "official", permission: "opencode_session_rename" })
  expect(
    classifyTool(tool({ name: "snapshot", id: "browser_snapshot", options: { namespace: "browser", permission: "browser" } }), []),
  ).toMatchObject({ source: "official", permission: "browser" })
  expect(classifyTool(tool({ name: "create_goal", id: "create_goal" }), [])).toMatchObject({
    source: "plugin",
    permission: "create_goal",
  })
  expect(classifyTool(tool({ name: "glob", id: "glob" }), [])).toMatchObject({ source: "official" })
})

test("工具清单按权限动作和工具名排序", () => {
  const listed = listMinimalTools(
    [
      tool({ name: "write", id: "write", options: { permission: "edit" } }),
      tool({ name: "glob", id: "glob" }),
      tool({ name: "animation_create", id: "godot-ai_animation_create", options: { namespace: "godot-ai" } }),
    ],
    servers,
  )
  expect(listed.map((item) => `${item.permission}:${item.name}`)).toEqual([
    "edit:write",
    "glob:glob",
    "godot-ai_animation_create:animation_create",
  ])
})
