// harness 自带的服务端插件：启动时确保它们装在官方托管服务的全局插件目录里，并且和仓库里的源码一致。
//
// 模式是 Agent，Agent 只能由托管服务从它的全局插件目录或项目配置加载。模式是 harness 的一部分：只要启动 harness，
// 它就在，对所有项目的会话生效，不用哪个项目单独配置，也不用谁记得去同步（见 docs/adr/0004-bundled-modes.md）。
//
// 这里往全局目录放一份副本。副本带一个记录源码指纹的文件，源码没变就什么都不做；变了才重新拷贝并在副本里
// 装依赖。装不上只告警，不挡界面启动，下次启动再试。

import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join, relative, resolve, sep } from "node:path"
import { t } from "./cli-i18n"

/** harness 自带的服务端插件，对应 `plugins/<名字>/`。 */
export const BUNDLED_PLUGINS = [
  "harness-modes",
  "skill-trail",
  "token-meter",
  "goal-tool",
  "proactive-compaction",
  "staged-goals",
  "pinpoint-tool",
  "shadow-clone",
  "decision-review",
] as const

const STAMP = ".source-hash"
/** 每个插件没装上时，用户会少什么。 */
const CONSEQUENCE: Record<(typeof BUNDLED_PLUGINS)[number], { zh: string; en: string }> = {
  "harness-modes": {
    zh: "Agent 选择器里不会有「极简模式」和「创造模式」",
    en: "Minimal and Creator modes will be missing from the Agent selector",
  },
  "skill-trail": {
    zh: "洞察页的技能排行拿不到数据",
    en: "The skill ranking on the Context insights page will have no data",
  },
  "token-meter": {
    zh: "洞察页的「词元去向」卡没有数据",
    en: `The "Where tokens go" card on the Context insights page will have no data`,
  },
  "goal-tool": {
    zh: "模型不能自己给会话设目标，目标因会话失败等意外暂停后也不会自动恢复（/goal 命令不受影响）",
    en: "The model cannot set a goal for the session itself, and goals paused by a session failure or another unexpected interruption will not resume by themselves (the /goal command still works)",
  },
  "proactive-compaction": {
    zh: "设置页的「主动压缩」无法读写配置或注入提醒",
    en: "Proactive compaction settings cannot sync or inject reminders",
  },
  "staged-goals": {
    zh: "阶段目标用不了：/stages 命令、输入框上方的阶段胶囊和侧栏的「设置阶段目标」页签都不会出现",
    en: "Staged goals are unavailable: no /stages command, stage pill above the composer or Set staged goals side tab",
  },
  "pinpoint-tool": {
    zh: "模型用不了 Pinpoint 评审工具，Agent 不能把方案交给用户逐点批注",
    en: "The model cannot call the Pinpoint review tool, so agents cannot hand plans to the user for point-by-point review",
  },
  "shadow-clone": {
    zh: "影分身模式与 fork 委派不可用",
    en: "Shadow clone mode and fork delegation are unavailable",
  },
  "decision-review": {
    zh: "轨迹页的「决策复盘」用不了：不能生成决策记录和复盘报告，也不能打开新会话讨论改进",
    en: "Decision review in Trajectory is unavailable: no decision record or review report, and no session to discuss improvements",
  },
}

const root = resolve(import.meta.dir, "..")

const skippedCopy = (path: string) => path.split(sep).includes("node_modules")

/** 只对源码算指纹：跳过任何深度的 `node_modules` 以及插件顶层的构建目录 `dist/`。 */
const skippedHash = (directory: string, path: string) => {
  if (skippedCopy(path)) return true
  const rel = relative(directory, path).replaceAll("\\", "/")
  return rel === "dist" || rel.startsWith("dist/")
}

/** 一个目录里每个源码文件的相对路径和内容：按路径排序，内容不含跳过的目录。 */
async function sources(directory: string): Promise<[string, Uint8Array][]> {
  const files: [string, Uint8Array][] = []
  const walk = async (current: string) => {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const path = join(current, entry.name)
      if (skippedHash(directory, path)) continue
      if (entry.isDirectory()) await walk(path)
      else if (entry.isFile())
        files.push([relative(directory, path).replaceAll("\\", "/"), new Uint8Array(await readFile(path))])
    }
  }
  await walk(directory)
  return files.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
}

/** 一份源码的指纹。 */
async function sourceHash(files: [string, Uint8Array][]) {
  const hasher = new Bun.CryptoHasher("sha256")
  for (const [path, content] of files) hasher.update(path).update(content)
  return hasher.digest("hex")
}

type Manifest = {
  exports?: Record<string, unknown>
  scripts?: Record<string, unknown>
}

function guiBundleOf(manifest: string | undefined): { path?: string; build: boolean } {
  if (!manifest) return { build: false }
  const pkg = JSON.parse(manifest) as Manifest
  const entry = pkg.exports?.["./gui-experimental"]
  const path = typeof entry === "string" && entry !== "" ? entry : undefined
  return { path, build: Boolean(path && typeof pkg.scripts?.build === "string") }
}

async function runCommand(cmd: string[], cwd: string, label: string) {
  const child = Bun.spawn(cmd, { cwd, stdout: "pipe", stderr: "pipe" })
  // 先开始读输出再等退出：子进程写满管道又没人读时会卡住
  const output = new Response(child.stdout).text()
  const errors = new Response(child.stderr).text()
  const status = await child.exited
  if (status !== 0)
    throw new Error(
      ((await output) + (await errors)).trim().slice(-600) ||
        t(`${label} 退出码 ${status}`, `${label} exited with ${status}`),
    )
}

/** 仓库根 `package.json` 的 `catalog` 里的版本：副本不在工作区里，`catalog:` 和 `workspace:` 要换成固定版本。 */
async function pinned(source: string, manifest: string) {
  const catalog = (
    JSON.parse(await readFile(resolve(root, "package.json"), "utf8")) as {
      workspaces: { catalog: Record<string, string> }
    }
  ).workspaces.catalog
  const pkg = JSON.parse(manifest) as Record<string, unknown>
  for (const field of ["dependencies", "devDependencies", "peerDependencies"]) {
    const deps = pkg[field]
    if (!deps || typeof deps !== "object") continue
    pkg[field] = Object.fromEntries(
      Object.entries(deps as Record<string, string>).map(([name, spec]) => {
        if (spec !== "catalog:" && !spec.startsWith("workspace:")) return [name, spec]
        const version = catalog[name]
        if (version === undefined)
          throw new Error(t(`仓库的 catalog 里没有 ${name}`, `The repository's catalog has no version for ${name}`))
        return [name, version]
      }),
    )
  }
  return pkg
}

async function install(name: string, target: string, files: [string, Uint8Array][], hash: string, buildGui: boolean) {
  const sourceDir = resolve(root, "plugins", name)
  if (buildGui) await runCommand(["bun", "run", "build"], sourceDir, "bun run build")

  await mkdir(target, { recursive: true })
  // 只动自己管的文件：删掉源码里已经没有的，再整体覆盖。副本里装的依赖留着。
  for (const entry of await readdir(target)) {
    if (entry !== "node_modules") await rm(join(target, entry), { recursive: true, force: true })
  }
  await cp(sourceDir, target, { recursive: true, filter: (path) => !skippedCopy(path) })
  const manifest = files.find(([path]) => path === "package.json")
  if (manifest)
    await writeFile(
      join(target, "package.json"),
      `${JSON.stringify(await pinned(name, new TextDecoder().decode(manifest[1])), null, 2)}\n`,
    )
  await writeFile(join(target, STAMP), `${hash}\n`)

  await runCommand(["bun", "install"], target, "bun install")
}

export type BundledPlugin = (typeof BUNDLED_PLUGINS)[number]

/** 旧名字的全局插件目录：新插件装上后删除，避免官方服务同时加载两套插件。 */
const LEGACY_PLUGIN_DIRS: Partial<Record<BundledPlugin, readonly string[]>> = {
  "shadow-clone": ["team-mode"],
}

async function removeLegacyPlugins(directory: string, name: BundledPlugin): Promise<void> {
  for (const legacy of LEGACY_PLUGIN_DIRS[name] ?? []) {
    await rm(join(directory, legacy), { recursive: true, force: true })
  }
}

export type Outcome = { name: BundledPlugin; outcome: "current" | "installed" | "failed"; detail?: string }

/**
 * 确保每个自带的插件都装好并且是最新，返回每个插件的结果。任何一步失败都只记录，不抛出：界面不依赖它启动。
 *
 * @param force - 为 true 时不管指纹，一律重新同步。
 * @param only - 只同步列表里的插件；省略时同步全部。
 */
export async function ensureBundledPlugins(force = false, only?: readonly BundledPlugin[]): Promise<Outcome[]> {
  const directory = join(homedir(), ".config", "opencode", "plugins")
  const results: Outcome[] = []
  const list = only && only.length > 0 ? only : BUNDLED_PLUGINS
  for (const name of list) {
    const target = join(directory, name)
    try {
      const files = await sources(resolve(root, "plugins", name))
      const hash = await sourceHash(files)
      const manifest = files.find(([path]) => path === "package.json")
      const gui = guiBundleOf(manifest ? new TextDecoder().decode(manifest[1]) : undefined)
      const hasGui = !gui.path || Bun.file(join(target, gui.path)).size > 0
      const installed =
        hasGui && Bun.file(join(target, STAMP)).size > 0 && (await readFile(join(target, STAMP), "utf8")).trim() === hash
      if (installed && !force) {
        await removeLegacyPlugins(directory, name)
        results.push({ name, outcome: "current" })
        continue
      }
      await install(name, target, files, hash, gui.build)
      await removeLegacyPlugins(directory, name)
      results.push({ name, outcome: "installed" })
    } catch (error) {
      results.push({ name, outcome: "failed", detail: error instanceof Error ? error.message : String(error) })
    }
  }
  return results
}

/** 启动脚本用：打印结果。装不上的时候说清楚后果，别让人猜。 */
export async function ensureBundledPluginsOrExplain(): Promise<void> {
  for (const result of await ensureBundledPlugins()) {
    if (result.outcome === "current") continue
    if (result.outcome === "installed") {
      console.log(
        t(
          `已装上自带的服务端插件 ${result.name}（全局插件目录，对所有项目的会话生效）。`,
          `Installed the bundled server plugin ${result.name} (in the global plugin directory; it applies to every project's sessions).`,
        ),
      )
    } else {
      const consequence = CONSEQUENCE[result.name]
      console.warn(
        t(
          `自带的服务端插件 ${result.name} 没装上：${result.detail ?? "未知原因"}。${consequence.zh}；下次启动会再试。`,
          `Bundled server plugin ${result.name} did not install: ${result.detail ?? "unknown reason"}. ${consequence.en}. It will try again next start.`,
        ),
      )
    }
  }
}

// `bun run plugins:sync [插件名...]`：手动重新同步（不带参数时同步全部）
if (import.meta.main) {
  const args = process.argv.slice(2)
  const unknown = args.filter((arg) => !(BUNDLED_PLUGINS as readonly string[]).includes(arg))
  if (unknown.length > 0) {
    console.error(
      t(
        `未知插件：${unknown.join(", ")}。可选：${BUNDLED_PLUGINS.join(", ")}`,
        `Unknown plugin(s): ${unknown.join(", ")}. Available: ${BUNDLED_PLUGINS.join(", ")}`,
      ),
    )
    process.exit(1)
  }
  const only = args.length > 0 ? (args as BundledPlugin[]) : undefined
  for (const result of await ensureBundledPlugins(true, only)) {
    if (result.outcome === "failed") {
      console.error(t(`${result.name} 没装上：${result.detail}`, `${result.name} did not install: ${result.detail}`))
      process.exitCode = 1
    } else console.log(t(`${result.name} 已同步到全局插件目录。`, `${result.name} synced to the global plugin directory.`))
  }
}
