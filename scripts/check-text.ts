// Agent text has to match the repository. A path, script or link that an AGENTS.md or a skill cites must exist,
// and a list the mode prompt copies out of the code must equal the code's. Prose rots silently: the directory
// moves, the e2e suite is removed, the upstream layout (`packages/`) is pasted in unchanged, a plugin is renamed.
//
//   bun scripts/check-text.ts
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
  return [
    ...new Set([
      ...new Glob("AGENTS.md").scanSync({ cwd: root }),
      ...new Glob("{apps,plugins}/*/AGENTS.md").scanSync({ cwd: root }),
      ...new Glob(".agents/**/*.md").scanSync({ cwd: root, dot: true }),
    ]),
  ].sort()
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

/** Every citation in the AGENTS.md files, with the ones that do not resolve. */
function scan() {
  const problems: string[] = []
  let citations = 0
  const files = textFiles()
  for (const file of files) {
    const rules = file.endsWith("AGENTS.md")
    // A template's links resolve from the document it becomes, not from the template's own directory.
    const template = slash(file).includes("/assets/")
    read(file)
      .split(/\r?\n/)
      .forEach((line, index) => {
        const report = (message: string) => problems.push(`${slash(file)}:${index + 1}: ${message}`)
        for (const match of line.matchAll(/\[([^\]]*)\]\(([^)\s]+)\)/g)) {
          const target = match[2]!
          if (template || /^(https?:|#)/.test(target)) continue
          citations++
          if (!exists(file, target.replace(/#.*$/, ""))) report(`links to ${target}, which does not exist`)
        }
        for (const match of line.matchAll(/`([^`\n]+)`/g)) {
          const cite = cited(match[1]!)
          if (!cite) continue
          citations++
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
  return { files: files.length, citations, problems }
}

/** Lists the mode prompt copies out of the code: the built-in plugins and the modules a plugin bundle may require.
 *  Prose cannot be trusted to follow a rename, so the two lists must equal the code's. */
export function listProblems(prompt: string, rendererSource: string, modulesSource: string): string[] {
  const same = (stated: string[], actual: string[]) => [...new Set(stated)].sort().join(" ") === [...new Set(actual)].sort().join(" ")
  const isModule = /^(?:@opencode\/[\w/.-]+|solid-js(?:\/[\w-]+)?|effect)$/
  const section = prompt.split(/^## /m).find((part) => part.startsWith("只能用界面提供的模块")) ?? ""
  // Only the bullets state the list; the paragraph below names modules a plugin must not require.
  const bullets = section.split("\n").filter((line) => line.startsWith("- `")).join("\n")
  const statedModules = [...bullets.matchAll(/`([^`]+)`/g)].map((match) => match[1]!).filter((name) => isModule.test(name))
  const actualModules = [...modulesSource.matchAll(/"((?:@opencode\/|solid-js|effect)[^"]*)"/g)].map((match) => match[1]!)
  const idLine = prompt.split("\n").find((line) => line.includes("内置插件的 id")) ?? ""
  const statedIds = [...idLine.matchAll(/`([a-z][a-z0-9-]*)`/g)].map((match) => match[1]!).filter((id) => id !== "opencode")
  const renderer = rendererSource.split("compose({")[1]?.split(/^\}\)/m)[0] ?? ""
  const actualIds = [...renderer.matchAll(/^\s+"?([a-z][a-z0-9-]*)"?:\s*\{/gm)].map((match) => match[1]!)
  const prompt_ = "plugins/harness-modes/references/gui-rules.md"
  if (!statedModules.length || !actualModules.length || !statedIds.length || !actualIds.length) return [`${prompt_}: cannot read the built-in plugin list or the provided module list`]
  const stale: string[] = []
  if (!same(statedIds, actualIds)) stale.push(`${prompt_} lists the built-in plugins as [${statedIds.join(", ")}]; apps/gui-plugins/src/renderer.ts composes [${actualIds.join(", ")}]`)
  if (!same(statedModules, actualModules)) stale.push(`${prompt_} lists the provided modules as [${statedModules.join(", ")}]; apps/plugin/src/gui/modules.ts provides [${actualModules.join(", ")}]`)
  return stale
}

function staleLists() {
  return listProblems(
    read("plugins/harness-modes/references/gui-rules.md"),
    read("apps/gui-plugins/src/renderer.ts"),
    read("apps/plugin/src/gui/modules.ts"),
  )
}

if (import.meta.main) {
  const { files, citations, problems } = scan()
  const stale = staleLists()
  for (const problem of [...problems, ...stale]) console.error(problem)
  console.log(`check-text: ${files} files, ${citations} citations, ${problems.length + stale.length} problems`)
  process.exit(problems.length + stale.length > 0 ? 1 : 0)
}
