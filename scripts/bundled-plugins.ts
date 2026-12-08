// harness 自带的服务端插件：启动时确保它们装在官方托管服务的全局插件目录里，并且和仓库里的源码一致。
//
// 「轨迹」页签要显示每次请求的头部（系统提示词、工具定义、请求选项），官方 OpenCode 不保存这些，
// 只能由一个跑在托管服务里的插件记。插件是 harness 的一部分：只要启动 harness，它就在，
// 对所有项目的会话生效，不用哪个项目单独配置，也不用谁记得去同步。
//
// 服务端插件只能由托管服务从它的全局插件目录或项目配置加载，所以这里往全局目录放一份副本
// （做法见 docs/adr/0003-custom-plugins-under-plugins.md）。副本带一个记录源码指纹的文件，
// 源码没变就什么都不做；变了才重新拷贝并在副本里装依赖。装不上只告警，不挡界面启动。

import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join, relative, resolve } from "node:path"

/** 自带的服务端插件，对应 `plugins/<名字>/`。 */
export const BUNDLED_PLUGINS = ["session-tracker"] as const

const STAMP = ".source-hash"
/** 拷贝时不带的目录（和插件自己的 `scripts/sync-global.ts` 一致）。 */
const SKIPPED = new Set(["node_modules", "scripts"])

const root = resolve(import.meta.dir, "..")

/** 一份源码的指纹：目录里每个文件（不含跳过的目录）的相对路径和内容。 */
function sourceHash(directory: string): string {
  const hasher = new Bun.CryptoHasher("sha256")
  const walk = (current: string) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!SKIPPED.has(entry.name)) walk(join(current, entry.name))
        continue
      }
      if (!entry.isFile()) continue
      hasher.update(relative(directory, join(current, entry.name)).replaceAll("\\", "/"))
      hasher.update(readFileSync(join(current, entry.name)))
    }
  }
  walk(directory)
  return hasher.digest("hex")
}

/**
 * 确保每个自带的插件都装好并且是最新。返回每个插件的结果，方便启动脚本打印。
 * 任何一步失败都只记录，不抛出：界面不依赖它启动。
 */
export async function ensureBundledPlugins(): Promise<{ name: string; outcome: "current" | "installed" | "failed"; detail?: string }[]> {
  const plugins = join(homedir(), ".config", "opencode", "plugins")
  const results: { name: string; outcome: "current" | "installed" | "failed"; detail?: string }[] = []
  for (const name of BUNDLED_PLUGINS) {
    const source = resolve(root, "plugins", name)
    const target = join(plugins, name)
    try {
      const hash = sourceHash(source)
      if (existsSync(join(target, "index.ts")) && existsSync(join(target, STAMP)) && readFileSync(join(target, STAMP), "utf8").trim() === hash) {
        results.push({ name, outcome: "current" })
        continue
      }
      const sync = Bun.spawn(["bun", "run", "scripts/sync-global.ts"], { cwd: source, stdout: "pipe", stderr: "pipe" })
      // 先开始读输出再等退出：子进程写满管道又没人读时会卡住。
      const output = new Response(sync.stdout).text()
      const errors = new Response(sync.stderr).text()
      const status = await sync.exited
      if (status !== 0) {
        const detail = ((await output) + (await errors)).trim()
        results.push({ name, outcome: "failed", detail: detail.slice(-400) })
        continue
      }
      writeFileSync(join(target, STAMP), `${hash}\n`)
      results.push({ name, outcome: "installed" })
    } catch (error) {
      results.push({ name, outcome: "failed", detail: error instanceof Error ? error.message : String(error) })
    }
  }
  return results
}

/** 启动脚本用：打印结果。装不上的时候说清楚后果（轨迹页没有请求圆点），别让人猜。 */
export async function ensureBundledPluginsOrExplain(): Promise<void> {
  for (const result of await ensureBundledPlugins()) {
    if (result.outcome === "current") continue
    if (result.outcome === "installed") console.log(`已装上自带的服务端插件 ${result.name}（全局插件目录，对所有项目的会话生效）。`)
    else console.warn(`自带的服务端插件 ${result.name} 没装上：${result.detail ?? "未知原因"}。轨迹页签照常可用，但没有请求圆点和请求头部；下次启动会再试。`)
  }
}
