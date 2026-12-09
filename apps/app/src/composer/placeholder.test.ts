import { expect, test } from "bun:test"
import type { ComposerControls } from "./adapter"
import { agentDescription } from "./placeholder"

function agents(current: string, available: { name: string; description?: string }[]): ComposerControls["agents"] {
  return { available: available.map((item) => ({ ...item, mode: "primary" })), options: [], current, visible: true, select: () => {} }
}

test("a described mode that is not an official built-in replaces the placeholder with its description", () => {
  const described = { name: "极简模式", description: "只有终端和读文件两种工具。" }

  expect(agentDescription(agents("极简模式", [described]))).toBe("只有终端和读文件两种工具。")
})

test("the official built-ins keep the standard placeholder although they carry descriptions", () => {
  const build = { name: "build", description: "The default agent." }
  const plan = { name: "plan", description: "Plan mode." }

  expect(agentDescription(agents("build", [build]))).toBeUndefined()
  expect(agentDescription(agents("plan", [plan]))).toBeUndefined()
})

test("a mode without a description, or one the list does not have yet, keeps the standard placeholder", () => {
  expect(agentDescription(agents("review", [{ name: "review" }]))).toBeUndefined()
  expect(agentDescription(agents("极简模式", []))).toBeUndefined()
})
