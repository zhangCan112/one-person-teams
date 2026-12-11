// 校验功能手册：条目引用的仓库路径存在，features/ 与索引一一对应，条目结构完整。
// 运行：bun .agents/skills/opt-harness-manual/scripts/check.ts
import { Glob } from "bun"
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join, resolve } from "node:path"

const skillDir = resolve(import.meta.dir, "..")
const repoRoot = resolve(skillDir, "../../..")
const featuresDir = join(skillDir, "features")
const indexPath = join(skillDir, "references/index.md")

const manifest = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")) as { name?: string }
if (manifest.name !== "opt-harness") {
  console.error(`找不到仓库根目录：${repoRoot} 不是 opt-harness`)
  process.exit(1)
}

const problems: string[] = []
let cited = 0

const featureFiles = readdirSync(featuresDir)
  .filter((name) => name.endsWith(".md"))
  .sort()

const index = readFileSync(indexPath, "utf8")
const referenced = new Set(
  [...index.matchAll(/features\/([a-z0-9-]+)\.md/g)].map((match) => `${match[1]}.md`),
)

for (const file of featureFiles) {
  if (!referenced.has(file)) problems.push(`索引缺少条目：features/${file}`)
}
for (const file of referenced) {
  if (!featureFiles.includes(file)) problems.push(`索引指向不存在的条目：features/${file}`)
}

const requiredHeadings = ["入口", "代码地图", "数据", "规则", "官方对应", "测试"]
const repoPrefixes = ["apps/", "plugins/", "scripts/", "docs/", "patches/", ".opencode/", ".agents/"]
const rootFiles = new Set([
  "AGENTS.md",
  "GLOSSARY.md",
  "README.md",
  "package.json",
  "bunfig.toml",
  "THIRD_PARTY_NOTICES.md",
])

function candidate(span: string) {
  let value = span.trim().replace(/:[\d-]+$/, "")
  if (!value) return
  if (/[\s()<>{}|$]/.test(value)) return
  if (value.includes("官方")) return
  if (value.startsWith("/api") || value.startsWith("http") || value.startsWith("@") || value.startsWith("~")) return

  const prefixed = repoPrefixes.some((prefix) => value.startsWith(prefix))
  if (!prefixed && !rootFiles.has(value)) return

  return value.replace(/[.,;:]+$/, "")
}

function exists(pattern: string) {
  if (pattern.includes("*")) {
    return [...new Glob(pattern).scanSync({ cwd: repoRoot })].length > 0
  }
  return existsSync(join(repoRoot, pattern))
}

const markdownFiles = [...new Glob("**/*.md").scanSync({ cwd: skillDir })].sort()

for (const relative of markdownFiles) {
  const text = readFileSync(join(skillDir, relative), "utf8")
  const lines = text.split(/\r?\n/)

  for (const [index, line] of lines.entries()) {
    for (const match of line.matchAll(/`([^`\n]+)`/g)) {
      const path = candidate(match[1])
      if (!path) continue
      cited += 1
      if (!exists(path)) problems.push(`${relative}:${index + 1} 引用不存在的路径：${path}`)
    }
  }

  if (!relative.startsWith("features/")) continue

  const headings = lines.filter((line) => line.startsWith("## ")).map((line) => line.slice(3).trim())
  for (const heading of requiredHeadings) {
    if (!headings.includes(heading)) problems.push(`${relative} 缺少「## ${heading}」`)
  }
  if (!lines[0]?.startsWith("# ")) problems.push(`${relative} 第一行必须是功能标题`)
}

if (problems.length > 0) {
  console.error(`功能手册校验失败（${problems.length} 项）：`)
  for (const problem of problems) console.error(`- ${problem}`)
  process.exit(1)
}

console.log(`功能手册校验通过：${featureFiles.length} 个条目，${cited} 处路径引用，索引一一对应。`)
