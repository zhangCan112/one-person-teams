// Every path, script and link that an AGENTS.md cites must exist. Prose about the code rots silently: the
// directory moves, the e2e suite is removed, the upstream layout (`packages/`) is pasted in unchanged.
// The feature manual checks its own citations with .agents/skills/opt-harness-manual/scripts/check.ts.
//
//   bun scripts/check-text.ts
import { Glob } from "bun"
import { existsSync, readFileSync } from "node:fs"
import { dirname, join, relative } from "node:path"

const root = join(import.meta.dir, "..")
const UPSTREAM_ONLY = /^packages\//
const ROOTED = /^(apps|plugins|docs|scripts|patches|\.agents|\.opencode|e2e|component-tests|test-browser|perf|packages)\//
const slash = (file: string) => relative(root, file).replaceAll("\\", "/")

function textFiles() {
  // Listed explicitly: a `**` glob would walk every node_modules.
  return [...new Set([...new Glob("AGENTS.md").scanSync({ cwd: root }), ...new Glob("{apps,plugins}/*/AGENTS.md").scanSync({ cwd: root })])].sort()
}

const scripts = new Map<string, Record<string, string>>()
function hasScript(dir: string, name: string) {
  if (!scripts.has(dir)) {
    const path = join(root, dir, "package.json")
    scripts.set(dir, existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")).scripts ?? {}) : {})
  }
  return name in scripts.get(dir)!
}

/** What a backticked span cites, or undefined when it cites nothing this repository can check. */
function cited(span: string): { kind: "path" | "script"; dir: string; name: string } | undefined {
  const value = span.trim().replace(/:\d+(-\d+)?$/, "").replace(/#.*$/, "").replace(/[.,;:]+$/, "")
  const script = /^bun run --cwd (\S+) ([-\w:]+)$/.exec(span.trim())
  if (script) return { kind: "script", dir: script[1]!, name: script[2]! }
  const rootScript = /^bun run ([-\w:]+)$/.exec(span.trim())
  if (rootScript) return { kind: "script", dir: ".", name: rootScript[1]! }
  if (!value || /[\s()<>{}|$]/.test(value)) return undefined
  if (value.startsWith("@") || value.startsWith("~") || value.startsWith("http") || value.startsWith("/api") || value.includes("官方")) return undefined
  const looksLikePath = (value.includes("/") && /\.(ts|tsx|js|mjs|json|jsonc|md|css|py|toml|html|svg|yml)$/.test(value)) || value.endsWith("/") || /^(\.\/|\.\.\/)/.test(value)
  if (!looksLikePath && !/^(AGENTS|README|GLOSSARY|THIRD_PARTY_NOTICES)\.md$|^package\.json$|^bunfig\.toml$/.test(value)) return undefined
  return { kind: "path", dir: "", name: value }
}

/** Whether `value` exists. A relative value is tried against the citing file's directory, the package the file
 *  sits in (`apps/app/AGENTS.md` cites `src/…`) and the repository root. */
function exists(from: string, value: string) {
  const here = join(root, dirname(from))
  const target = value.replace(/\/+$/, "")
  if (value.includes("*")) return [...new Glob(target).scanSync({ cwd: ROOTED.test(value) ? root : here, dot: true })].length > 0
  const bases = ROOTED.test(value) ? [root] : [here, join(here, "../.."), root]
  return bases.some((base) => existsSync(join(base, target)))
}

const problems: string[] = []
let citations = 0
const files = textFiles()
for (const file of files) {
  const text = readFileSync(join(root, file), "utf8")
  text.split(/\r?\n/).forEach((line, index) => {
    const report = (message: string) => problems.push(`${slash(file)}:${index + 1}: ${message}`)
    for (const match of line.matchAll(/\[([^\]]*)\]\(([^)\s]+)\)/g)) {
      const target = match[2]!
      if (/^(https?:|#)/.test(target)) continue
      citations++
      if (!exists(file, target.replace(/#.*$/, ""))) report(`links to ${target}, which does not exist`)
    }
    for (const match of line.matchAll(/`([^`\n]+)`/g)) {
      const span = match[1]!
      const cite = cited(span)
      if (!cite) continue
      citations++
      if (cite.kind === "script") {
        if (!hasScript(cite.dir, cite.name)) report(`cites \`bun run ${cite.name}\`, which ${cite.dir === "." ? "the root package.json" : cite.dir + "/package.json"} does not define`)
      } else if (UPSTREAM_ONLY.test(cite.name)) report(`cites ${cite.name}: this repository has no packages/ directory (its apps/ came from upstream's packages/; see THIRD_PARTY_NOTICES.md)`)
      else if (!exists(file, cite.name)) report(`cites ${cite.name}, which does not exist`)
    }
  })
}

for (const problem of problems) console.error(problem)
console.log(`check-text: ${files.length} files, ${citations} citations, ${problems.length} problems`)
process.exit(problems.length > 0 ? 1 : 0)
