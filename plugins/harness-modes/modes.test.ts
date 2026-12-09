import { expect, test } from "bun:test"
import { existsSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { referencedFiles, render } from "./modes"

const template = await Bun.file(join(import.meta.dir, "references", "instructions.md")).text()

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
