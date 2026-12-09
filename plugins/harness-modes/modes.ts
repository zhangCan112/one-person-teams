/** 两个模式的定义。纯数据，不碰插件 SDK，方便单独测试。 */

/** 一条权限规则。后匹配的规则覆盖先匹配的，所以顺序有意义。 */
export type Rule = { action: string; resource: string; effect: "allow" | "deny" | "ask" }

export type Mode = {
  /** 既是 id，也是界面里显示和选择用的名字：两者相同，按哪一个查找都能命中。 */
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
  id: "极简模式",
  description: "只有终端和读文件两种工具，配固定的系统提示词。用来测试和对比模型的基础表现，不适合日常任务。",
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

/** 参考文件里目录占位符的名字；渲染时换成插件在磁盘上的目录。 */
export const DIRECTORY = "{{dir}}"

/** 渲染创造模式的说明：把目录占位符换成实际路径。模板里有别的占位符时抛错，不让半成品进提示词。 */
export function render(template: string, directory: string): string {
  const rendered = template.replaceAll(DIRECTORY, directory)
  const unknown = /\{\{[^}]*\}\}/.exec(rendered)
  if (unknown) throw new Error(`说明模板里有不认识的占位符：${unknown[0]}`)
  return rendered
}

/** 模板里每个 `{{dir}}/…` 引用的相对路径，用来检查说明里点名的文件确实随插件一起发出去。 */
export function referencedFiles(template: string): string[] {
  return [...template.matchAll(/\{\{dir\}\}(\/[^\s`）)，。；;]+)/g)].map((match) => match[1] ?? "")
}

/** 创造模式：工具和权限与默认的 build 相同，只追加一份说明。 */
export function creator(instructions: string): Mode {
  return {
    id: "创造模式",
    description: "帮用户扩展 OPT Harness：写带页面的插件、加工具和命令、组合新的模式或技能。",
    permissions: [],
    instructions,
  }
}
