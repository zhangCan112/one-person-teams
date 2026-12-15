import { expect, test } from "bun:test"
import {
  decodeMinimalConfig,
  disallowedSkillResources,
  encodeMinimalConfig,
  isMinimalConfigActive,
  minimalConfigMetadata,
  minimalSessionPermissions,
  normalizeMinimalConfig,
  readMinimalConfig,
  MINIMAL_CONFIG_METADATA_KEY,
} from "./minimal-config"

test("规范化配置时去重排序，并忽略基线、通配符与 skill 工具本身", () => {
  expect(
    normalizeMinimalConfig({
      tools: ["write", "shell", "read", "skill", "*", "edit", "write", " ", 42],
      skills: { ids: ["b", "a", "a"], names: ["B", "A"] },
      mcpServers: ["godot-ai", "godot-ai", " ", "*", 42],
    }),
  ).toEqual({
    tools: ["edit", "write"],
    skills: { ids: ["a", "b"], names: ["A", "B"] },
    mcpServers: ["godot-ai"],
  })
  expect(normalizeMinimalConfig({ tools: [], skills: { ids: [], names: [] }, mcpServers: [] })).toEqual({ tools: [] })
  expect(normalizeMinimalConfig(null)).toEqual({ tools: [] })
})

test("编码、解码和读取会话 metadata 保留配置，空配置不写 metadata", () => {
  const config = { tools: ["edit"], skills: "all" as const }
  expect(decodeMinimalConfig(encodeMinimalConfig(config))).toEqual(config)
  expect(encodeMinimalConfig(config)).toEqual({ version: 2, tools: ["edit"], skills: "all" })
  expect(readMinimalConfig({ [MINIMAL_CONFIG_METADATA_KEY]: encodeMinimalConfig(config) })).toEqual(config)
  expect(readMinimalConfig({})).toBeUndefined()
  expect(minimalConfigMetadata({ tools: [] })).toBeUndefined()
  expect(minimalConfigMetadata(config)).toEqual({ [MINIMAL_CONFIG_METADATA_KEY]: encodeMinimalConfig(config) })
  expect(isMinimalConfigActive({ tools: [] })).toBe(false)
  expect(isMinimalConfigActive({ tools: [], skills: "all" })).toBe(true)
})

test("MCP 服务器名单随配置编码和解码，旧版配置没有该字段也能读", () => {
  const config = { tools: ["godot-ai_animation_create"], mcpServers: ["godot-ai"] }
  expect(encodeMinimalConfig(config)).toEqual({ version: 2, tools: ["godot-ai_animation_create"], mcpServers: ["godot-ai"] })
  expect(decodeMinimalConfig(encodeMinimalConfig(config))).toEqual(config)
  expect(decodeMinimalConfig({ version: 1, tools: ["edit"] })).toEqual({ tools: ["edit"] })
  expect(isMinimalConfigActive({ tools: [], mcpServers: ["godot-ai"] })).toBe(true)
})

test("会话权限只包含额外工具的 allow 规则和 skill 工具的 allow 规则", () => {
  expect(minimalSessionPermissions({ tools: ["edit", "write"], skills: "all" })).toEqual([
    { action: "edit", resource: "*", effect: "allow" },
    { action: "write", resource: "*", effect: "allow" },
    { action: "skill", resource: "*", effect: "allow" },
  ])
  expect(minimalSessionPermissions({ tools: ["edit"], mcpServers: ["godot-ai"] })).toEqual([
    { action: "edit", resource: "*", effect: "allow" },
  ])
  expect(minimalSessionPermissions({ tools: [] })).toEqual([])
})

test("指定技能名单时只拦截名单外的技能资源，全部技能或未开放时不拦截", () => {
  const config = { tools: [], skills: { ids: ["code-review", "tdd"], names: ["Code review", "TDD"] } }
  expect(disallowedSkillResources(config, ["tdd", "TDD"])).toEqual([])
  expect(disallowedSkillResources(config, ["code-review", "deploy"])).toEqual(["deploy"])
  expect(disallowedSkillResources({ tools: [], skills: "all" }, ["deploy"])).toEqual([])
  expect(disallowedSkillResources({ tools: [] }, ["deploy"])).toEqual([])
  expect(disallowedSkillResources(config, ["*", ""])).toEqual([])
})
