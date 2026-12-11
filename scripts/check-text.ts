// The text that instructs agents working in this repository has to match the repository: a path, script or link
// that an AGENTS.md file or an internal skill cites must exist. Prose rots silently: a directory is renamed, the
// e2e suite is removed, the upstream layout (`packages/`) is pasted in unchanged.
//
//   bun scripts/check-text.ts
//
// The feature manual is left out: it ships to other projects and has its own checker.
import { Glob } from "bun"
import { existsSync, readFileSync } from "node:fs"
import { dirname, join, relative } from "node:path"

const root = join(import.meta.dir, "..")
const UPSTREAM_ONLY = /^packages\//
const ROOTED = /^(apps|plugins|docs|scripts|patches|\.agents|\.opencode|e2e|component-tests|test-browser|perf|packages)\//
const slash = (file: string) => relative(root, file).replaceAll("\\", "/")
const read = (file: string) => readFileSync(join(root, file), "utf8")

function textFiles() {
  // Listed explicitly: a `**` glob would walk every node_modules.
  const skills = [...new Glob(".agents/**/*.md").scanSync({ cwd: root, dot: true })].filter((file) => !file.includes("opt-harness-manual"))
  return [...new Set([...new Glob("AGENTS.md").scanSync({ cwd: root }), ...new Glob("{apps,plugins}/*/AGENTS.md").scanSync({ cwd: root }), ...skills])].sort()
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
  if (script) return /[<>]/.test(script[1]!) ? undefined : { kind: "script", dir: script[1]!, name: script[2]! }
  const rootScript = /^bun run ([-\w:]+)$/.exec(span.trim())
  if (rootScript) return { kind: "script", dir: ".", name: rootScript[1]! }
  if (!value || /[\s()<>{}|$]/.test(value)) return undefined
  if (value.startsWith("@") || value.startsWith("~") || value.startsWith("http") || value.startsWith("/api") || value.includes("官方")) return undefined
  const looksLikePath = (value.includes("/") && /\.(ts|tsx|js|mjs|json|jsonc|md|css|py|toml|html|svg|yml)$/.test(value)) || value.endsWith("/") || /^(\.\/|\.\.\/)/.test(value)
  if (!looksLikePath && !/^(AGENTS|README|GLOSSARY|THIRD_PARTY_NOTICES)\.md$|^package\.json$|^bunfig\.toml$/.test(value)) return undefined
  return { kind: "path", dir: "", name: value }
}

/** Whether `value` exists. A relative value is tried against the citing file's directory, the directory above it
 *  (`apps/app/AGENTS.md` cites `src/…`; a skill's references link to each other from the skill root) and the
 *  repository root. */
function exists(file: string, value: string) {
  const here = join(root, dirname(file))
  const target = value.replace(/\/+$/, "")
  if (value.includes("*")) return [...new Glob(target).scanSync({ cwd: ROOTED.test(value) ? root : here, dot: true })].length > 0
  const bases = ROOTED.test(value) ? [root] : [here, join(here, "../.."), root]
  return bases.some((base) => existsSync(join(base, target)))
}

type Entry = { file: string; citations: number; problems: number }

/** Every citation, with the ones that do not resolve. */
function scan() {
  const problems: string[] = []
  const perFile: Entry[] = []
  for (const file of textFiles()) {
    const rules = file.endsWith("AGENTS.md")
    // A template's links resolve from the document it becomes, not from the template's own directory.
    const template = slash(file).includes("/assets/")
    const entry: Entry = { file: slash(file), citations: 0, problems: 0 }
    perFile.push(entry)
    read(file)
      .split(/\r?\n/)
      .forEach((line, index) => {
        const report = (message: string) => {
          entry.problems++
          problems.push(`${slash(file)}:${index + 1}: ${message}`)
        }
        for (const match of line.matchAll(/\[([^\]]*)\]\(([^)\s]+)\)/g)) {
          const target = match[2]!
          if (template || /^(https?:|#)/.test(target)) continue
          entry.citations++
          if (!exists(file, target.replace(/#.*$/, ""))) report(`links to ${target}, which does not exist`)
        }
        for (const match of line.matchAll(/`([^`\n]+)`/g)) {
          const cite = cited(match[1]!)
          if (!cite) continue
          entry.citations++
          if (cite.kind === "script") {
            if (!hasScript(cite.dir, cite.name)) report(`cites \`bun run ${cite.name}\`, which ${cite.dir === "." ? "the root package.json" : cite.dir + "/package.json"} does not define`)
          } else if (UPSTREAM_ONLY.test(cite.name)) {
            // A skill about upstream cites upstream's layout on purpose. A rule for this repository must not.
            if (rules) report(`cites ${cite.name}: this repository has no packages/ directory (its apps/ came from upstream's packages/; see THIRD_PARTY_NOTICES.md)`)
          } else if (ROOTED.test(cite.name) || rules) {
            if (!exists(file, cite.name)) report(`cites ${cite.name}, which does not exist`)
          }
          // A path a skill writes without a repository root (`settings/secrets/`) may sit in upstream's tree.
        }
      })
  }
  return { perFile, problems }
}

if (import.meta.main) {
  const { perFile, problems } = scan()
  for (const problem of problems) console.error(problem)
  for (const entry of perFile) console.log(`  ${entry.file}: ${entry.citations} citations, ${entry.problems} problems`)
  console.log(`check-text: ${perFile.length} files, ${perFile.reduce((total, entry) => total + entry.citations, 0)} citations, ${problems.length} problems`)
  process.exit(problems.length > 0 ? 1 : 0)
}
