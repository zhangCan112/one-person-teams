import { describe, expect, test } from "bun:test"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

const root = join(import.meta.dir, "..")
const readJson = <T>(path: string) => JSON.parse(readFileSync(join(root, path), "utf8")) as T

type PackageJson = {
  name?: string
  version?: string
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
  optionalDependencies?: Record<string, string>
}

function workspaceManifests() {
  return ["apps", "plugins"].flatMap((dir) =>
    readdirSync(join(root, dir), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => `${dir}/${entry.name}/package.json`)
      .filter((file) => existsSync(join(root, file))),
  )
}

function copiedApps() {
  const notices = readFileSync(join(root, "THIRD_PARTY_NOTICES.md"), "utf8")
  return [...notices.matchAll(/^\|\s*`(apps\/[^`]+)`\s*\|/gm)].map((match) => match[1]!)
}

describe("workspace contracts", () => {
  test("@opencode/plugin resolves to the local workspace package, never the npm catalog", () => {
    const offenders: string[] = []
    for (const file of workspaceManifests()) {
      const pkg = readJson<PackageJson>(file)
      if (pkg.name === "@opencode/plugin") continue
      for (const section of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"] as const) {
        const spec = pkg[section]?.["@opencode/plugin"]
        if (spec !== undefined && spec !== "workspace:*")
          offenders.push(`${file} ${section} uses ${spec}; change it to workspace:*`)
      }
    }
    expect(offenders).toEqual([])
  })

  test("the copied workspace packages track the catalog's @opencode/* version", () => {
    const catalog =
      readJson<{ workspaces?: { catalog?: Record<string, string> } }>("package.json").workspaces?.catalog ?? {}
    const opencode = Object.fromEntries(Object.entries(catalog).filter(([name]) => name.startsWith("@opencode/")))
    const versions = [...new Set(Object.values(opencode))]
    if (versions.length !== 1)
      throw new Error(
        `Root catalog @opencode/* versions must share one version; found ${JSON.stringify(opencode)}. Bump all @opencode/* entries together.`,
      )
    const expected = versions[0]!
    const copied = copiedApps()
    if (copied.length === 0)
      throw new Error("Could not read the copied apps from the THIRD_PARTY_NOTICES.md mapping table.")
    const mismatched = copied
      .map((dir) => {
        const file = join(root, dir, "package.json")
        const version = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as { version?: string }).version : undefined
        return { dir, version }
      })
      .filter(({ version }) => version !== expected)
    if (mismatched.length > 0)
      throw new Error(
        `Copied workspace packages must match the catalog @opencode/* version ${expected}: ` +
          mismatched.map(({ dir, version }) => `${dir}=${version ?? "missing"}`).join(", ") +
          ". Bump catalog and every copied package.json version together.",
      )
    expect(mismatched).toEqual([])
  })
})
