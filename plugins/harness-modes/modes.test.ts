import { expect, test } from "bun:test"
import { existsSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { creator, minimal, minimalExtendedSystem, referencedFiles, render, switchMinimalSystemPrompt } from "./modes"

const template = await Bun.file(join(import.meta.dir, "references", "instructions.md")).text()

test("两个模式的 id 是英文标识符 minimal 和 creator，id 与描述都不含 CJK 字符", () => {
  const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u
  const modes = [minimal, creator("x")]

  expect(minimal.id).toBe("minimal")
  expect(creator("x").id).toBe("creator")

  for (const mode of modes) {
    expect([mode.id, cjk.test(mode.id)]).toEqual([mode.id, false])
    expect([mode.description, cjk.test(mode.description)]).toEqual([mode.description, false])
  }
})

test("扩展配置的固定提示词不枚举工具，替换基线提示词时保留其他文本段", () => {
  expect(minimalExtendedSystem).not.toContain("exactly two tools")
  expect(minimalExtendedSystem).toContain("Use the tools available to you")

  const parts = [
    { type: "text", text: "prefix " + (minimal.system ?? "") + " suffix" },
    { type: "text", text: "unchanged" },
  ]
  expect(switchMinimalSystemPrompt(parts)).toBe(true)
  expect(parts[0]?.text).toBe("prefix " + minimalExtendedSystem + " suffix")
  expect(parts[1]?.text).toBe("unchanged")
  expect(switchMinimalSystemPrompt([{ type: "text", text: "no match" }])).toBe(false)
})

test("说明模板渲染后不再有占位符，目录占位符换成了实际路径", () => {
  const rendered = render(template, "C:/plugins/harness-modes")

  expect(rendered).not.toContain("{{")
  expect(rendered).toContain("C:/plugins/harness-modes/references/means.md")
})

test("说明模板里不认识的占位符会被拒绝，不会原样进入提示词", () => {
  expect(() => render("见 {{version}}", "C:/x")).toThrow("{{version}}")
})

test("说明里点名的每个路径都在插件目录里：文件非空，模板目录带着宿主要加载的产物", () => {
  const root = import.meta.dir
  const files = referencedFiles(template)

  expect(files.length).toBeGreaterThan(0)

  for (const file of files) {
    const path = join(root, file)

    if (!file.endsWith("/")) {
      expect([file, statSync(path).size > 0]).toEqual([file, true])
      continue
    }

    const manifest = JSON.parse(readFileSync(join(path, "package.json"), "utf8")) as {
      exports: Record<string, string>
    }
    const bundle = manifest.exports["./gui-experimental"]
    const complete = bundle !== undefined && existsSync(join(path, bundle)) && statSync(join(path, bundle)).size > 0

    expect([file, complete]).toEqual([file, true])
  }
})
