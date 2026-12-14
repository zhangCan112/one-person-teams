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
export const BUNDLED_PLUGINS = ["harness-modes", "skill-trail", "token-meter", "goal-tool", "proactive-compaction"] as const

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
    zh: "模型不能自己给会话设目标（/goal 命令不受影响）",
    en: "The model cannot set a goal for the session itself (the /goal command still works)",
  },
  "proactive-compaction": {
    zh: "设置页的「主动压缩」无法读写配置或注入提醒",
    en: "Proactive compaction settings cannot sync or inject reminders",
  },
}

const root = resolve(import.meta.dir, "..")

const skipped = (path: string) => path.split(sep).includes("node_modules")

/** 一个目录里每个文件的相对路径和内容：按路径排序，内容不含跳过的目录。 */
async function sources(directory: string): Promise<[string, Uint8Array][]> {
  const files: [string, Uint8Array][] = []
  const walk = async (current: string) => {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const path = join(current, entry.name)
      if (skipped(path)) continue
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

async function install(name: string, target: string, files: [string, Uint8Array][], hash: string) {
  await mkdir(target, { recursive: true })
  // 只动自己管的文件：删掉源码里已经没有的，再整体覆盖。副本里装的依赖留着。
  for (const entry of await readdir(target)) {
    if (entry !== "node_modules") await rm(join(target, entry), { recursive: true, force: true })
  }
  await cp(resolve(root, "plugins", name), target, { recursive: true, filter: (path) => !skipped(path) })
  const manifest = files.find(([path]) => path === "package.json")
  if (manifest)
    await writeFile(
      join(target, "package.json"),
      `${JSON.stringify(await pinned(name, new TextDecoder().decode(manifest[1])), null, 2)}\n`,
    )
  await writeFile(join(target, STAMP), `${hash}\n`)

  const child = Bun.spawn(["bun", "install"], { cwd: target, stdout: "pipe", stderr: "pipe" })
  // 先开始读输出再等退出：子进程写满管道又没人读时会卡住
  const output = new Response(child.stdout).text()
  const errors = new Response(child.stderr).text()
  const status = await child.exited
  if (status !== 0)
    throw new Error(
      ((await output) + (await errors)).trim().slice(-600) || t(`bun install 退出码 ${status}`, `bun install exited with ${status}`),
    )
}

export type Outcome = { name: string; outcome: "current" | "installed" | "failed"; detail?: string }

/**
 * 确保每个自带的插件都装好并且是最新，返回每个插件的结果。任何一步失败都只记录，不抛出：界面不依赖它启动。
 *
 * @param force - 为 true 时不管指纹，一律重新同步。
 */
export async function ensureBundledPlugins(force = false): Promise<Outcome[]> {
  const directory = join(homedir(), ".config", "opencode", "plugins")
  const results: Outcome[] = []
  for (const name of BUNDLED_PLUGINS) {
    const target = join(directory, name)
    try {
      const files = await sources(resolve(root, "plugins", name))
      const hash = await sourceHash(files)
      const installed =
        Bun.file(join(target, STAMP)).size > 0 && (await readFile(join(target, STAMP), "utf8")).trim() === hash
      if (installed && !force) {
        results.push({ name, outcome: "current" })
        continue
      }
      await install(name, target, files, hash)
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

// `bun run plugins:sync`：手动重新同步
if (import.meta.main) {
  for (const result of await ensureBundledPlugins(true)) {
    if (result.outcome === "failed") {
      console.error(t(`${result.name} 没装上：${result.detail}`, `${result.name} did not install: ${result.detail}`))
      process.exitCode = 1
    } else console.log(t(`${result.name} 已同步到全局插件目录。`, `${result.name} synced to the global plugin directory.`))
  }
}
