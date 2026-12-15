import { expect, test } from "bun:test"
import type { ComposerMinimalSkill, ComposerMinimalTool } from "./types"
import {
  filterMinimalCatalog,
  minimalCatalog,
  minimalHasSkillTool,
  minimalRiskyAdditions,
  minimalServerChecked,
  minimalSkillChecked,
  minimalToolChecked,
  resetMinimalConfig,
  selectMinimalAll,
  setMinimalAllSkills,
  setMinimalMcpServer,
  setMinimalSkill,
  setMinimalTool,
} from "./minimal-setup"

const tools: ComposerMinimalTool[] = [
  { name: "write", permission: "edit", description: "Write a file", source: "official" },
  { name: "edit", permission: "edit", description: "Edit a file", source: "official" },
  { name: "glob", permission: "glob", description: "Coin collecting metaphor", source: "official" },
  { name: "shell", permission: "shell", description: "Shell", source: "official" },
  { name: "read", permission: "read", description: "Read", source: "official" },
  { name: "skill", permission: "skill", description: "Load a skill", source: "official" },
  { name: "subagent", permission: "subagent", description: "Spawn agent", source: "official" },
  { name: "task", permission: "task", description: "Task agent", source: "official" },
  { name: "snapshot", permission: "browser", description: "Snapshot", source: "official" },
  { name: "click", permission: "browser", description: "Click", source: "official" },
  { name: "create", permission: "automation_create", description: "Create automation", source: "official" },
  { name: "list", permission: "automation_list", description: "List automations", source: "official" },
  {
    name: "list",
    permission: "opencode_worktree_list",
    description: "List worktrees",
    source: "official",
  },
  { name: "create_goal", permission: "create_goal", description: "Create goal", source: "plugin" },
  { name: "compact_context", permission: "compact_context", description: "Compact", source: "plugin" },
  {
    name: "animation_create",
    permission: "godot-ai_animation_create",
    description: "Animation",
    source: "mcp",
    namespace: "godot-ai",
    mcpServer: "godot-ai",
    mcpTitle: "Godot AI",
  },
  {
    name: "animation_manage",
    permission: "godot-ai_animation_manage",
    description: "Animation manage",
    source: "mcp",
    namespace: "godot-ai",
    mcpServer: "godot-ai",
    mcpTitle: "Godot AI",
  },
  {
    name: "query",
    permission: "code-review-graph_query",
    description: "Query graph",
    source: "mcp",
    namespace: "code-review-graph",
    mcpServer: "code-review-graph",
  },
]

const skills: ComposerMinimalSkill[] = [
  { id: "code-review", name: "Code review" },
  { id: "tdd", name: "TDD" },
]

test("目录排除基线、skill 和子代理，按权限动作归并官方与插件工具并分组 MCP 服务器", () => {
  const catalog = minimalCatalog(tools, skills)
  expect(catalog.hasSkillTool).toBe(true)
  expect(minimalHasSkillTool([{ name: "glob", permission: "glob", description: "", source: "official" }])).toBe(false)

  expect(catalog.official.map((item) => item.name)).toEqual([
    "automation_create",
    "automation_list",
    "browser",
    "edit",
    "glob",
    "opencode_worktree_list",
  ])
  expect(catalog.official.find((item) => item.name === "edit")).toMatchObject({
    toolNames: ["edit", "write"],
    description: "",
    risky: true,
  })
  expect(catalog.official.find((item) => item.name === "browser")).toMatchObject({
    toolNames: ["click", "snapshot"],
    risky: true,
  })
  expect(catalog.official.find((item) => item.name === "glob")?.risky).toBe(false)
  expect(catalog.official.find((item) => item.name === "automation_create")?.risky).toBe(true)

  expect(catalog.plugin.map((item) => item.name)).toEqual(["compact_context", "create_goal"])
  expect(catalog.plugin.every((item) => item.risky)).toBe(true)

  expect(catalog.mcp).toEqual([
    {
      server: "code-review-graph",
      title: "code-review-graph",
      actions: ["code-review-graph_query"],
      toolNames: ["query"],
      risky: true,
    },
    {
      server: "godot-ai",
      title: "Godot AI",
      actions: ["godot-ai_animation_create", "godot-ai_animation_manage"],
      toolNames: ["animation_create", "animation_manage"],
      risky: true,
    },
  ])
  expect(catalog.skills).toEqual(skills)
})

test("搜索只匹配工具名、MCP 服务器名和技能名，不匹配描述", () => {
  const catalog = minimalCatalog(tools, skills)

  expect(filterMinimalCatalog(catalog, "write").official.map((item) => item.name)).toEqual(["edit"])
  expect(filterMinimalCatalog(catalog, "GO").mcp.map((item) => item.server)).toEqual(["godot-ai"])
  expect(filterMinimalCatalog(catalog, "tdd").skills.map((skill) => skill.id)).toEqual(["tdd"])
  expect(filterMinimalCatalog(catalog, "coin")).toEqual({
    official: [],
    plugin: [],
    mcp: [],
    skills: [],
    hasSkillTool: true,
  })
  expect(filterMinimalCatalog(catalog, "  ")).toBe(catalog)
})

test("工具、技能与 MCP 服务器勾选互不丢失字段", () => {
  const empty = resetMinimalConfig()
  const withTool = setMinimalTool(empty, "edit", true)
  expect(withTool).toEqual({ tools: ["edit"] })
  expect(minimalToolChecked(withTool, minimalCatalog(tools, skills).official[3]!)).toBe(true)
  expect(setMinimalTool(withTool, "shell", true)).toBe(withTool)

  const withSkill = setMinimalAllSkills(withTool, true)
  expect(withSkill).toEqual({ tools: ["edit"], skills: "all" })
  expect(minimalSkillChecked(withSkill, skills[0]!)).toBe(true)

  const godot = minimalCatalog(tools, skills).mcp.find((server) => server.server === "godot-ai")!
  const withServer = setMinimalMcpServer(withSkill, godot, true)
  expect(withServer).toEqual({
    tools: ["edit", "godot-ai_animation_create", "godot-ai_animation_manage"],
    skills: "all",
    mcpServers: ["godot-ai"],
  })
  expect(minimalServerChecked(withServer, godot)).toBe(true)
  expect(minimalServerChecked({ tools: godot.actions }, godot)).toBe(true)
  expect(setMinimalMcpServer(withServer, godot, false)).toEqual({ tools: ["edit"], skills: "all" })
  expect(setMinimalTool(withServer, "edit", false)).toEqual({
    tools: ["godot-ai_animation_create", "godot-ai_animation_manage"],
    skills: "all",
    mcpServers: ["godot-ai"],
  })
})

test("取消一项技能从全部技能中移除，取消最后一项关闭技能能力", () => {
  const all = { tools: [], skills: "all" as const, mcpServers: ["godot-ai"] }
  const one = setMinimalSkill(all, skills[0]!, skills, false)
  expect(one).toEqual({
    tools: [],
    skills: { ids: ["tdd"], names: ["TDD"] },
    mcpServers: ["godot-ai"],
  })
  expect(minimalSkillChecked(one, skills[0]!)).toBe(false)
  expect(minimalSkillChecked(one, skills[1]!)).toBe(true)
  expect(setMinimalSkill(one, skills[1]!, skills, false)).toEqual({ tools: [], mcpServers: ["godot-ai"] })
  expect(setMinimalSkill(one, skills[0]!, skills, true)).toEqual({
    tools: [],
    skills: { ids: ["code-review", "tdd"], names: ["Code review", "TDD"] },
    mcpServers: ["godot-ai"],
  })
})

test("“全部放开”预设开放全部可选工具、MCP 服务器和所有技能，不含子代理", () => {
  const catalog = minimalCatalog(tools, skills)
  expect(selectMinimalAll({ tools: ["custom"], skills: { ids: ["tdd"], names: ["TDD"] } }, catalog)).toEqual({
    tools: [
      "automation_create",
      "automation_list",
      "browser",
      "code-review-graph_query",
      "compact_context",
      "create_goal",
      "edit",
      "glob",
      "godot-ai_animation_create",
      "godot-ai_animation_manage",
      "opencode_worktree_list",
    ],
    skills: "all",
    mcpServers: ["code-review-graph", "godot-ai"],
  })
})

test("风险确认只列出这次新启用的高风险工具和 MCP 服务器", () => {
  const catalog = minimalCatalog(tools, skills)
  expect(minimalRiskyAdditions({ tools: [] }, setMinimalTool({ tools: [] }, "glob", true), catalog)).toEqual([])
  expect(minimalRiskyAdditions({ tools: [] }, setMinimalTool({ tools: [] }, "edit", true), catalog)).toEqual([
    { kind: "tool", name: "edit" },
  ])
  const godot = catalog.mcp.find((server) => server.server === "godot-ai")!
  expect(minimalRiskyAdditions({ tools: [] }, setMinimalMcpServer({ tools: [] }, godot, true), catalog)).toEqual([
    { kind: "mcp", name: "Godot AI" },
  ])
  expect(
    minimalRiskyAdditions(
      { tools: ["edit", "godot-ai_animation_create", "godot-ai_animation_manage"], mcpServers: ["godot-ai"] },
      selectMinimalAll({ tools: ["edit"], mcpServers: ["godot-ai"] }, catalog),
      catalog,
    ),
  ).toEqual(
    expect.arrayContaining([
      { kind: "tool", name: "automation_create" },
      { kind: "tool", name: "browser" },
      { kind: "tool", name: "compact_context" },
      { kind: "tool", name: "create_goal" },
      { kind: "mcp", name: "code-review-graph" },
    ]),
  )
  expect(
    minimalRiskyAdditions(
      { tools: ["edit", "godot-ai_animation_create", "godot-ai_animation_manage"], mcpServers: ["godot-ai"] },
      selectMinimalAll({ tools: ["edit"], mcpServers: ["godot-ai"] }, catalog),
      catalog,
    ),
  ).toHaveLength(5)
})
