import { expect, test } from "bun:test"
import en from "@/runtime/i18n/en"
import zh from "@/runtime/i18n/zh"
import type { ComposerControls } from "./adapter"
import { agentDescription, modeLabel, type Translate } from "./placeholder"

function agents(current: string, available: { name: string; description?: string }[]): ComposerControls["agents"] {
  return { available: available.map((item) => ({ ...item, mode: "primary" })), options: [], current, visible: true, select: () => {} }
}

const enT: Translate = (key) => en[key]
const zhT: Translate = (key) => zh[key]

test("One Person Teams built-in modes show localized labels and descriptions", () => {
  expect(modeLabel("minimal", enT)).toBe("Minimal")
  expect(modeLabel("minimal", zhT)).toBe("极简模式")
  expect(modeLabel("creator", enT)).toBe("Creator")
  expect(modeLabel("creator", zhT)).toBe("创造模式")
  // 自带模式的说明用 i18n 文案，托管服务返回的原文不进占位符。
  expect(agentDescription(agents("minimal", [{ name: "minimal", description: "upstream copy" }]), enT)).toBe(
    "Only shell and read tools with a fixed system prompt. For benchmarking base model behavior, not daily work.",
  )
  expect(agentDescription(agents("minimal", [{ name: "minimal" }]), zhT)).toBe(
    "只有终端和读文件两种工具，配固定的系统提示词。用来测试和对比模型的基础表现，不适合日常任务。",
  )
  expect(agentDescription(agents("creator", [{ name: "creator", description: "upstream copy" }]), enT)).toBe(
    "Helps you extend One Person Teams: write plugins with pages, add tools and commands, or compose new modes and skills.",
  )
  expect(agentDescription(agents("creator", [{ name: "creator" }]), zhT)).toBe(
    "帮用户扩展 One Person Teams：写带页面的插件、加工具和命令、组合新的模式或技能。",
  )
})

test("the official built-ins keep the standard placeholder although they carry descriptions", () => {
  const build = { name: "build", description: "The default agent." }
  const plan = { name: "plan", description: "Plan mode." }

  expect(modeLabel("build", enT)).toBe("build")
  expect(modeLabel("plan", zhT)).toBe("plan")
  expect(agentDescription(agents("build", [build]), enT)).toBeUndefined()
  expect(agentDescription(agents("plan", [plan]), zhT)).toBeUndefined()
})

test("a name that is not a built-in mode keeps its raw name in modeLabel and follows the generic description behavior", () => {
  expect(modeLabel("review", enT)).toBe("review")
  expect(agentDescription(agents("review", [{ name: "review", description: "Reviews changes." }]), enT)).toBe(
    "Reviews changes.",
  )
  expect(agentDescription(agents("review", [{ name: "review" }]), enT)).toBeUndefined()
  expect(agentDescription(agents("review", []), enT)).toBeUndefined()
})
