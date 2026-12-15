/** 两个模式的定义。纯数据，不碰插件 SDK，方便单独测试。 */

/** 一条权限规则。后匹配的规则覆盖先匹配的，所以顺序有意义。 */
export type Rule = { action: string; resource: string; effect: "allow" | "deny" | "ask" }

export type Mode = {
  /** id 也是 Agent 的名字（`agent.name` 等于 id），界面选择时发出这个名字；自有 Web UI 只把显示的标签本地化。 */
  readonly id: string
  readonly description: string
  readonly permissions: readonly Rule[]
  /** 整个替换默认的系统提示词。 */
  readonly system?: string
  /** 在默认系统提示词之后追加，只在选中这个模式时生效。 */
  readonly instructions?: string
}

/**
 * 极简模式：对照测试的基线。只有终端和读文件（读文件同时覆盖读图），其余工具全部拒绝；
 * 固定的系统提示词，不带官方默认提示词里的工作方式说明。
 */
export const minimal: Mode = {
  id: "minimal",
  description:
    "Only shell and read tools with a fixed system prompt. For benchmarking base model behavior, not daily work.",
  permissions: [
    { action: "*", resource: "*", effect: "deny" },
    { action: "shell", resource: "*", effect: "allow" },
    { action: "read", resource: "*", effect: "allow" },
  ],
  system: [
    "You are a helpful software engineer assistant.",
    "",
    "You have exactly two tools:",
    "- `shell` runs one command and returns its output. Every call starts a fresh shell in the project directory: variables, functions and directory changes do not carry over between calls. Use the `workdir` parameter instead of changing directories in the command.",
    "- `read` shows a file or an image.",
    "Do everything else, including searching and editing files, with shell commands. Avoid commands that produce very large output, and run long-lived commands in the background.",
    "Find out the environment with shell commands when a task depends on it.",
  ].join("\n"),
}

/**
 * 极简模式扩展配置使用的固定提示词：不枚举额外工具，工具定义由官方 OpenCode 按权限提供。
 * 追加了工具或技能时替换 minimal.system，避免固定提示词还声称只有两个工具。
 */
export const minimalExtendedSystem = [
  "You are a helpful software engineer assistant.",
  "",
  "Use the tools available to you to complete the task.",
  "- `shell` runs one command and returns its output. Every call starts a fresh shell in the project directory: variables, functions and directory changes do not carry over between calls. Use the `workdir` parameter instead of changing directories in the command.",
  "- `read` shows a file or an image.",
  "Avoid commands that produce very large output, and run long-lived commands in the background.",
  "Find out the environment with shell commands when a task depends on it.",
].join("\n")

type SystemTextPart = { type?: string; text?: string }

/** 把极简模式的固定提示词换成扩展版；返回是否找到并替换。 */
export function switchMinimalSystemPrompt(system: readonly SystemTextPart[]): boolean {
  const base = minimal.system

  if (!base) return false
  let changed = false

  for (const part of system) {
    if (part.type !== "text" || typeof part.text !== "string" || !part.text.includes(base)) continue
    part.text = part.text.replaceAll(base, minimalExtendedSystem)
    changed = true
  }

  return changed
}

/** 参考文件里目录占位符的名字；渲染时换成插件在磁盘上的目录。 */
export const DIRECTORY = "{{dir}}"

/** 渲染创造模式的说明：把目录占位符换成实际路径。模板里有别的占位符时抛错，不让半成品进提示词。 */
export function render(template: string, directory: string): string {
  const rendered = template.replaceAll(DIRECTORY, directory)
  const unknown = /\{\{[^}]*\}\}/.exec(rendered)
  if (unknown) throw new Error(`Unknown placeholder in instructions template: ${unknown[0]}`)
  return rendered
}

/** 模板里每个 `{{dir}}/…` 引用的相对路径，用来检查说明里点名的文件确实随插件一起发出去。
 *  路径通常写在反引号里，反引号就是边界；没写反引号、被中英文标点粘住时，去掉尾部粘上的标点。
 *  句点不能进边界字符集——`means.md` 这类文件名里本来就有句点。 */
export function referencedFiles(template: string): string[] {
  return [...template.matchAll(/\{\{dir\}\}(\/[^\s`),;:!?"'）），。；：、！？]+)/g)].map((match) =>
    (match[1] ?? "").replace(/[).,;:!?]+$/, ""),
  )
}

/** 创造模式：工具和权限与默认的 build 相同，只追加一份说明。 */
export function creator(instructions: string): Mode {
  return {
    id: "creator",
    description:
      "Helps you extend One Person Teams: write plugins with pages, add tools and commands, or compose new modes or skills.",
    permissions: [],
    instructions,
  }
}
