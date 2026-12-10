import { expect, test } from "bun:test"
import { listProblems } from "./check-text.ts"

const prompt = `## 只能用界面提供的模块

产物里只能 \`require\` 下面这些：

- \`@opencode/plugin/gui\`、\`effect\`
- \`solid-js\`、\`solid-js/web\`

引用 \`@opencode/plugin/gui/host\` 会让构建失败。

## 能注册什么

- 插件的 id 不能和内置插件的相同。内置插件的 id：\`context\`、\`file\`，也不能落在 \`opencode\` 下。
`
const renderer = `export const builtins = compose({
  context: { ...context, windowEntry: eager(contextRenderer) },
  file: { ...file, windowEntry: eager(fileRenderer) },
})`
const modules = `export const pluginWindowModules = ["solid-js", "solid-js/web", "@opencode/plugin/gui"] as const
export const pluginSharedModules = ["effect"] as const`

test("lists the mode prompt copies from the code pass only while they equal the code", () => {
  expect(listProblems(prompt, renderer, modules)).toEqual([])
  expect(listProblems(prompt, renderer.replace("file: {", "files: {"), modules)).toEqual([expect.stringContaining("composes [context, files]")])
  expect(listProblems(prompt, renderer, modules.replace('"solid-js/web", ', ""))).toEqual([expect.stringContaining("lists the provided modules as")])
  expect(listProblems(prompt, renderer, modules.replace('"effect"', '"effect@4"'))).toEqual([expect.stringContaining("provides [")])
  expect(listProblems("nothing here", "", "")).toEqual([expect.stringContaining("cannot read")])
})
