// `bun run release`：只用于打包发布形态，不影响开发命令（bun dev / bun start / bun run host 保持原样）。
//
// 输出 release/one-person-teams/：
//   server.mjs        Node 可运行的单文件服务（依赖已内联）
//   web/              Vite 构建的静态页面（去掉 source map）
//   plugins/          预构建的自带服务端插件（依赖已内联，不需要 bun install）
//   start.cmd         Windows 双击启动
//   start.command     macOS 双击启动
//
// 用户机器只需要 Node 和官方 OpenCode（opencode 命令在 PATH 中）；官方托管服务没在运行时会由启动器自动启动。
import { chmodSync, existsSync, readFileSync } from "node:fs"
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { join, relative, resolve } from "node:path"
import { BUNDLED_PLUGINS, type BundledPlugin } from "./bundled-plugins"
import { t } from "./cli-i18n"

const root = resolve(import.meta.dir, "..")
const outRoot = resolve(root, "release")
const outDir = resolve(outRoot, "one-person-teams")

const PLUGIN_ASSETS: Record<BundledPlugin, readonly string[]> = {
  "harness-modes": ["references", "templates"],
  "staged-goals": ["dist"],
  "skill-trail": [],
  "token-meter": [],
  "goal-tool": [],
  "proactive-compaction": [],
  "pinpoint-tool": [],
  "shadow-clone": [],
  "decision-review": [],
}

async function run(cmd: string[], cwd: string, label: string, env: NodeJS.ProcessEnv = process.env) {
  const child = Bun.spawn(cmd, { cwd, env, stdin: "inherit", stdout: "inherit", stderr: "inherit" })
  const code = await child.exited
  if (code !== 0) throw new Error(t(`${label} 失败（退出码 ${code}）`, `${label} failed (exit code ${code})`))
}

async function hashDirectory(directory: string): Promise<string> {
  const files = (await Array.fromAsync(new Bun.Glob("**/*").scan({ cwd: directory, onlyFiles: true }))).map((entry) =>
    entry.replaceAll("\\", "/"),
  )
  files.sort()
  const hasher = new Bun.CryptoHasher("sha256")
  for (const file of files) {
    hasher.update(file)
    hasher.update(new Uint8Array(await readFile(join(directory, file))))
  }
  return hasher.digest("hex")
}

async function buildWeb() {
  console.log(t("构建 Web UI...", "Building the Web UI..."))
  const result = Bun.spawn(["bun", "node_modules/vite/bin/vite.js", "build"], {
    cwd: resolve(root, "apps/app"),
    env: { ...process.env, OPENCODE_SERVER_URL: process.env.OPENCODE_SERVER_URL ?? "http://127.0.0.1:28766" },
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
  })
  if ((await result.exited) !== 0) throw new Error(t("Web UI 构建失败", "Web UI build failed"))
  const source = resolve(root, "apps/app/dist")
  await cp(source, join(outDir, "web"), {
    recursive: true,
    filter: (path) => !path.endsWith(".map"),
  })
}

async function buildServer() {
  console.log(t("打包 Node 服务...", "Bundling the Node server..."))
  const result = await Bun.build({
    entrypoints: [resolve(root, "scripts/release/server.ts")],
    outdir: outDir,
    target: "node",
    format: "esm",
    naming: "server.mjs",
    sourcemap: "none",
  })
  if (!result.success) {
    for (const message of result.logs) console.error(message)
    throw new Error(t("Node 服务打包失败", "Node server bundle failed"))
  }
}

type PluginPackage = {
  name?: string
  version?: string
  description?: string
  license?: string
  private?: boolean
  scripts?: Record<string, string>
  exports?: Record<string, unknown> | string
}

async function buildPlugin(name: BundledPlugin, pluginsOut: string) {
  const sourceDir = resolve(root, "plugins", name)
  const manifest = JSON.parse(readFileSync(join(sourceDir, "package.json"), "utf8")) as PluginPackage
  const exportsField = typeof manifest.exports === "object" && manifest.exports !== null ? manifest.exports : {}
  const guiExport = exportsField["./gui-experimental"]
  const hasGui = typeof guiExport === "string"
  if (hasGui && typeof manifest.scripts?.build === "string") {
    await run(["bun", "run", "build"], sourceDir, `plugin ${name} build`)
  }

  const target = join(pluginsOut, name)
  await mkdir(target, { recursive: true })
  const external = ["@opencode/plugin", "@opencode/plugin/rpc", "effect"]
  const entrypoints = [join(sourceDir, "index.ts")]
  const hasRpc = existsSync(join(sourceDir, "rpc.ts"))
  if (hasRpc) entrypoints.push(join(sourceDir, "rpc.ts"))
  const result = await Bun.build({
    entrypoints,
    outdir: target,
    target: "bun",
    format: "esm",
    naming: "[name].js",
    sourcemap: "none",
    external,
  })
  if (!result.success) {
    for (const message of result.logs) console.error(message)
    throw new Error(t(`插件 ${name} 打包失败`, `Bundling plugin ${name} failed`))
  }

  for (const asset of PLUGIN_ASSETS[name]) {
    const source = join(sourceDir, asset)
    if (!existsSync(source)) continue
    await cp(source, join(target, asset), { recursive: true })
  }

  const exportsOut: Record<string, string> = { ".": "./index.js" }
  if (hasRpc) exportsOut["./rpc"] = "./rpc.js"
  if (hasGui) exportsOut["./gui-experimental"] = guiExport
  const manifestOut = {
    name: manifest.name,
    version: manifest.version,
    ...(manifest.description ? { description: manifest.description } : {}),
    ...(manifest.private ? { private: true } : {}),
    type: "module",
    license: manifest.license ?? "MIT",
    exports: exportsOut,
  }
  await writeFile(join(target, "package.json"), `${JSON.stringify(manifestOut, null, 2)}\n`)
}

async function buildPlugins() {
  console.log(t("预构建自带的服务端插件...", "Prebuilding bundled server plugins..."))
  const pluginsOut = join(outDir, "plugins")
  await mkdir(pluginsOut, { recursive: true })
  const plugins: Record<string, string> = {}
  for (const name of BUNDLED_PLUGINS) {
    await buildPlugin(name, pluginsOut)
    plugins[name] = await hashDirectory(join(pluginsOut, name))
    console.log(t(`  ${name}`, `  ${name}`))
  }
  await writeFile(join(pluginsOut, "manifest.json"), `${JSON.stringify({ plugins }, null, 2)}\n`)
}

async function writeLaunchers() {
  const cmd = [
    "@echo off",
    "setlocal",
    'cd /d "%~dp0"',
    "where node >nul 2>nul",
    "if errorlevel 1 (",
    "  echo Node.js 20 or newer is required. Install Node.js and double-click start.cmd again.",
    "  pause",
    "  exit /b 1",
    ")",
    "node server.mjs %*",
    "if errorlevel 1 pause",
    "",
  ].join("\r\n")
  await writeFile(join(outDir, "start.cmd"), cmd)

  const command = [
    "#!/bin/sh",
    'cd "$(dirname "$0")" || exit 1',
    "if ! command -v node >/dev/null 2>&1; then",
    '  echo "Node.js 20 or newer is required. Install Node.js and double-click start.command again."',
    "  read -r _",
    "  exit 1",
    "fi",
    'exec node server.mjs "$@"',
    "",
  ].join("\n")
  await writeFile(join(outDir, "start.command"), command)
  try {
    chmodSync(join(outDir, "start.command"), 0o755)
  } catch {
    // Windows 上设置不了可执行位；在 macOS 上解压后如不能双击，执行一次 chmod +x start.command
  }

  const readme = [
    "One Person ShadowClones (web release)",
    "",
    "Requirements:",
    "- Node.js 20 or newer",
    "- Official OpenCode installed, with the `opencode` command on PATH",
    "",
    "Windows: double-click start.cmd",
    "macOS: double-click start.command (if Finder cannot run it, run: chmod +x start.command once)",
    "",
    "On start, the launcher starts the official OpenCode managed service if it is not running,",
    "starts this Web service, and opens http://127.0.0.1:5173 in the browser.",
    "Environment variables: OPENCODE_SERVER_URL, UI_PORT, UI_HOST, UI_OPEN=0.",
    "",
  ].join("\n")
  await writeFile(join(outDir, "README.txt"), readme)
}

async function main() {
  await rm(outDir, { recursive: true, force: true })
  await mkdir(outDir, { recursive: true })
  // Build plugins first: the Web UI bundles our plugins' legacy GUI code at build time.
  await buildPlugins()
  await buildWeb()
  await buildServer()
  await writeLaunchers()
  const files = Array.fromAsync(new Bun.Glob("**/*").scan({ cwd: outDir, onlyFiles: true }))
  const all = await files
  console.log(
    t(
      `发布包已生成：${relative(root, outDir)}（${all.length} 个文件）`,
      `Release output: ${relative(root, outDir)} (${all.length} files)`,
    ),
  )
}

await main()
