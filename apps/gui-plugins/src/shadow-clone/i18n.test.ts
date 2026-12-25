import { describe, expect, test } from "bun:test"
import en from "./i18n/en"
import zh from "./i18n/zh"
import zht from "./i18n/zht"

describe("shadow clone i18n", () => {
  test("en, zh, and zht expose the same keys", () => {
    expect(Object.keys(zh).sort()).toEqual(Object.keys(en).sort())
    expect(Object.keys(zht).sort()).toEqual(Object.keys(en).sort())
  })

  test("policy copy stays aligned with the current contract", () => {
    for (const catalog of [en, zh, zht]) {
      expect(catalog["policy.control"]).toContain("subagent_fork")
      expect(catalog["policy.workspace"]).toBeTruthy()
      expect(catalog["policy.subagent"]).toBeTruthy()
      expect(JSON.stringify(catalog)).not.toContain("worktree")
      expect(JSON.stringify(catalog)).not.toContain("tools.count")
    }
    expect(zh["workbench.kind.lead"]).not.toBe("Lead")
    expect(zht["workbench.kind.lead"]).not.toBe("Lead")
    expect(JSON.stringify(zht)).not.toContain("工作階段")
  })
})
