/**
 * 把这个插件拷贝到全局插件目录，供官方 OpenCode 自动发现：`bun scripts/sync-global.ts`
 *（harness 启动时 `scripts/bundled-plugins.ts` 会自动跑，源码没变就跳过）。
 *
 * 目标目录里原有的多余文件会被删掉（node_modules 除外）。
 * 拷过去时把 `catalog:` 和 `workspace:` 版本换成固定版本，因为全局目录不在本仓库的工作区里；
 * 然后在那里装依赖。
 */
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join, resolve } from "node:path"

const NAME = "session-tracker"
const source = resolve(import.meta.dir, "..")
const target = join(homedir(), ".config", "opencode", "plugins", NAME)

/** 仓库根 `package.json` 的 `catalog` 里的版本，拷贝时按它固定下来。 */
const catalog: Record<string, string> = await (async () => {
  const root = JSON.parse(await readFile(resolve(source, "../../package.json"), "utf8")) as {
    workspaces: { catalog: Record<string, string> }
  }
  return root.workspaces.catalog
})()

function pin(deps: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(deps).map(([name, spec]) => {
      // `catalog:` 和 `workspace:*` 都只有在仓库的工作区里才解析得了，出了仓库就换成 catalog 里的固定版本。
      if (spec !== "catalog:" && !spec.startsWith("workspace:")) return [name, spec]
      const version = catalog[name]
      if (version === undefined) throw new Error(`仓库根 package.json 的 catalog 里没有 ${name}`)
      return [name, version]
    }),
  )
}

async function copy(): Promise<void> {
  const pkg = JSON.parse(await readFile(join(source, "package.json"), "utf8")) as {
    dependencies: Record<string, string>
    devDependencies: Record<string, string>
  }
  pkg.dependencies = pin(pkg.dependencies)
  pkg.devDependencies = pin(pkg.devDependencies)

  await mkdir(target, { recursive: true })
  for (const entry of await Array.fromAsync(new Bun.Glob("*").scan({ cwd: target, onlyFiles: false }))) {
    if (entry === "node_modules") continue
    await rm(join(target, entry), { recursive: true, force: true })
  }
  await cp(source, target, {
    recursive: true,
    filter: (path) => path !== join(source, "node_modules") && path !== join(source, "scripts"),
  })
  await writeFile(join(target, "package.json"), `${JSON.stringify(pkg, null, 2)}\n`)
}

await copy()
const install = Bun.spawn(["bun", "install"], { cwd: target, stdout: "inherit", stderr: "inherit" })
if ((await install.exited) !== 0) throw new Error("在全局插件目录里安装依赖失败")
console.info(`已拷贝到 ${target}`)
