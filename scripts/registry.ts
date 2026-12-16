// 配置 npm 与 Bun 共用的 registry 镜像源。
//
//   bun run registry <url>             写入当前用户的 ~/.npmrc（默认，全局生效）
//   bun run registry <url> --project   写入项目根目录的 .npmrc（已在 .gitignore 中忽略）
//   bun run registry show|remove [--project]
//
// 用户名和密码只在交互式终端中询问，不通过命令行参数传入。
import { chmodSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { createInterface } from "node:readline"
import { t } from "./cli-i18n"
import {
  describeRegistryConfig,
  normalizeRegistryUrl,
  removeRegistryConfig,
  setRegistryConfig,
  type RegistryAuth,
} from "./registry-config"

const root = resolve(import.meta.dir, "..")

type Scope = "project" | "global"

function configPath(scope: Scope) {
  return scope === "global" ? join(homedir(), ".npmrc") : join(root, ".npmrc")
}

function usage() {
  return [
    t("用法：bun run registry <地址> [--project]", "Usage: bun run registry <url> [--project]"),
    t("      bun run registry show|remove [--project]", "       bun run registry show|remove [--project]"),
    "",
    t(
      "默认写入当前用户的 ~/.npmrc（npm 与 Bun 都会读取，全局生效）；--project 写入项目根目录的 .npmrc。",
      "Writes the current user's ~/.npmrc by default (read by npm and Bun); --project writes the project's .npmrc.",
    ),
    t("认证信息以交互方式询问；不需要认证时用户名留空。", "Credentials are asked interactively; leave the username blank when no auth is needed."),
  ].join("\n")
}

function createPrompter() {
  const rl = createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: Boolean(process.stdin.isTTY),
    crlfDelay: Number.POSITIVE_INFINITY,
  })
  let hidden = false
  let closed = false
  const lines: string[] = []
  const waiters: Array<(line: string) => void> = []

  // 隐藏模式下不把输入的密码回显到终端；提示文字由下面直接写出。
  ;(rl as unknown as { _writeToOutput: (text: string) => void })._writeToOutput = (text: string) => {
    if (!hidden) process.stdout.write(text)
  }

  rl.on("line", (line) => {
    const waiter = waiters.shift()
    if (waiter) waiter(line)
    else lines.push(line)
  })
  rl.on("close", () => {
    closed = true
    while (waiters.length > 0) waiters.shift()!("")
  })

  return {
    async ask(label: string, secret = false) {
      process.stdout.write(label)
      hidden = secret

      try {
        if (lines.length > 0) return lines.shift()!
        if (closed) return ""

        return await new Promise<string>((resolve) => waiters.push(resolve))
      } finally {
        if (secret) process.stdout.write("\n")
        hidden = false
      }
    },
    close() {
      rl.close()
    },
  }
}

async function askAuth(): Promise<RegistryAuth | undefined> {
  const prompter = createPrompter()

  try {
    const username = (await prompter.ask(t("用户名（不需要认证时留空）：", "Username (leave blank for no auth): "))).trim()

    if (!username) return undefined

    const password = await prompter.ask(t("密码（输入不回显）：", "Password (hidden): "), true)
    if (!password) throw new Error(t("密码不能为空", "Password cannot be empty"))

    return { username, password }
  } finally {
    prompter.close()
  }
}

function writeConfig(scope: Scope, path: string, content: string) {
  const parent = dirname(path)
  if (!existsSync(parent)) mkdirSync(parent, { recursive: true })
  writeFileSync(path, content, { encoding: "utf8", mode: 0o600 })
  if (process.platform !== "win32") {
    try {
      chmodSync(path, 0o600)
    } catch {
      // 权限收紧失败不阻断配置写入
    }
  }

  const label = scope === "global" ? t("全局", "global") : t("项目级", "project")
  console.log(t(`已写入${label}配置：${path}`, `Wrote ${label} config: ${path}`))
}

async function main() {
  const args = process.argv.slice(2)
  let project = false
  let global = false
  let help = false
  const positional: string[] = []

  for (const arg of args) {
    if (arg === "--project") project = true
    else if (arg === "--global") global = true
    else if (arg === "--help" || arg === "-h") help = true
    else if (arg.startsWith("-")) throw new Error(t(`未知参数：${arg}`, `Unknown option: ${arg}`))
    else positional.push(arg)
  }

  if (project && global) throw new Error(t("--project 和 --global 不能同时使用", "--project and --global cannot be used together"))

  const scope: Scope = project ? "project" : "global"
  const path = configPath(scope)
  const command = positional[0]

  if (help) {
    console.log(usage())
    return
  }

  if (!command) throw new Error(usage())

  if (command === "show") {
    if (positional.length !== 1) throw new Error(t("show 不接受额外参数", "show takes no extra arguments"))
    const content = existsSync(path) ? readFileSync(path, "utf8") : ""
    const summary = describeRegistryConfig(content)
    const label = scope === "global" ? t("全局", "global") : t("项目级", "project")
    console.log(t(`${label}配置文件：${path}`, `${label} config file: ${path}`))
    console.log(summary.registry ? `registry=${summary.registry}` : t("registry：未配置", "registry: not configured"))
    console.log(summary.auth ? t("认证：已配置", "auth: configured") : t("认证：未配置", "auth: not configured"))
    return
  }

  if (command === "remove") {
    if (positional.length !== 1) throw new Error(t("remove 不接受额外参数", "remove takes no extra arguments"))
    if (!existsSync(path)) {
      console.log(t("没有找到配置文件，无需移除。", "No config file found; nothing to remove."))
      return
    }
    const current = readFileSync(path, "utf8")
    const next = removeRegistryConfig(current)
    if (next) writeConfig(scope, path, next)
    else unlinkSync(path)
    console.log(t("已移除 registry 配置。", "Removed the registry config."))
    return
  }

  if (positional.length !== 1) throw new Error(t("只需要提供一个 registry 地址", "Provide exactly one registry URL"))

  const url = normalizeRegistryUrl(command)
  const auth = await askAuth()
  const existing = existsSync(path) ? readFileSync(path, "utf8") : ""
  const next = setRegistryConfig(existing, { url: url.href, auth })
  writeConfig(scope, path, next)
  if (scope === "project") {
    console.log(t("`.npmrc` 已在 .gitignore 中忽略，不会提交到 Git。", "`.npmrc` is ignored by .gitignore and will not be committed to Git."))
  }
}

if (import.meta.main) {
  await main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  })
}
