import { afterAll, describe, expect, test } from "bun:test"
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { cited, runsIn } from "./check-text.ts"

describe("cited", () => {
  test("a relative span cites a path only when it names a file or a directory", () => {
    expect(cited("./gui-experimental")).toBeUndefined()
    expect(cited("./gui/*")).toBeUndefined()
    expect(cited("./src/gui/")).toEqual({ kind: "path", name: "./src/gui/" })
    expect(cited("../AGENTS.md")).toEqual({ kind: "path", name: "../AGENTS.md" })
  })
  test("a bare `bun run` leaves the directory to the line; `--cwd` fixes it", () => {
    expect(cited("bun run lint")).toEqual({ kind: "script", dir: "", name: "lint" })
    expect(cited("bun run --cwd apps/app test")).toEqual({ kind: "script", dir: "apps/app", name: "test" })
    expect(cited("bun run --cwd <package> test")).toBeUndefined()
  })
})

describe("runsIn", () => {
  test("a bare `bun run` runs where the reader is unless the line moves it", () => {
    expect(runsIn(" enforces these rules.", "apps/gui-plugins")).toBe("apps/gui-plugins")
    expect(runsIn(" from the repository root must pass.", "apps/gui-plugins")).toBe(".")
    expect(runsIn(" in `apps/plugin`); `src/icon-name.typecheck.ts` fails", "apps/gui-plugins")).toBe("apps/plugin")
  })
  test("words that merely follow the span do not move it", () => {
    expect(runsIn(" and `bun run test` pass in every package you touched", ".")).toBe(".")
    expect(runsIn("", "apps/plugin")).toBe("apps/plugin")
  })
})

describe("the scan", () => {
  // The checker reads paths and scripts from disk, so its contract needs a tree: a miniature of this repository.
  const root = mkdtempSync(join(tmpdir(), "check-text-"))
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  write("package.json", JSON.stringify({ scripts: { lint: "oxlint", host: "bun scripts/host.ts" } }))
  write("apps/gui-plugins/package.json", JSON.stringify({ scripts: { test: "bun test" } }))
  write("apps/plugin/package.json", JSON.stringify({ scripts: { generate: "bun script/icon-name.ts" } }))
  write("apps/gui-plugins/src/terminal/i18n/en.ts", "")
  write("apps/gui-plugins/src/terminal/machine.ts", "")
  mkdirSync(join(root, "scripts"), { recursive: true })
  copyFileSync(join(import.meta.dir, "check-text.ts"), join(root, "scripts/check-text.ts"))
  afterAll(() => rmSync(root, { recursive: true, force: true }))

  /** What the checker says about a nested AGENTS.md made of `lines`: its exit code and all it printed. */
  const scan = (lines: string[]) => {
    write("apps/gui-plugins/AGENTS.md", lines.join("\n") + "\n")
    const result = Bun.spawnSync([process.execPath, "scripts/check-text.ts"], { cwd: root, stdout: "pipe", stderr: "pipe" })
    return { code: result.exitCode, text: result.stdout.toString() + result.stderr.toString() }
  }

  test("passes the text a correct nested AGENTS.md holds", () => {
    const { code, text } = scan([
      "- `bun run lint` from the repository root must pass.",
      "- `bun run test` covers pure logic (`bun run generate` in `apps/plugin` writes the icon names).",
      "- Each plugin owns its copy in `i18n/en.ts`; its machine is `src/terminal/machine.ts`.",
      "- A third-party `./gui-experimental` bundle; the `./gui/*` export is `null`.",
      '- Upstream keeper, not in this repository: "keeps rows fixed" in `e2e/regression/timeline.spec.ts`.',
    ])
    expect(text).toContain("0 problems")
    expect(code).toBe(0)
  })

  test("reports each way a citation can be stale", () => {
    const stale = [
      "- See `packages/ui/src/hooks/list-machine.ts`.",
      "- `bun run lint` enforces these rules.",
      "- Keep `src/schemes.ts` free of Electron.",
      "- `bun run build` here.",
    ]
    const messages = [
      "cites packages/ui/src/hooks/list-machine.ts: this repository has no packages/ directory",
      "cites `bun run lint`, which apps/gui-plugins/package.json does not define",
      "cites src/schemes.ts, which does not exist",
      "cites `bun run build`, which apps/gui-plugins/package.json does not define",
    ]
    const { code, text } = scan(stale)
    for (const message of messages) expect(text).toContain(message)
    expect(text).toContain(`${stale.length} problems`)
    expect(code).toBe(1)
  })
})
