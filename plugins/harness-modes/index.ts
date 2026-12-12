import { Agent, Plugin } from "@opencode/plugin"
import { readFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { creator, minimal, render, type Mode, type Rule } from "./modes"

/**
 * harness-modes：One Person Teams 自带的两个模式，在 Agent 选择器里和官方的 build、plan 并列。
 *
 * - 极简模式：对照测试的基线，只有终端和读文件，配固定的系统提示词。
 * - 创造模式：帮用户扩展 One Person Teams，说明和参考文件在 `references/`，起点模板在 `templates/`。
 *
 * 托管服务给每个位置各加载一份本插件，每份给自己位置上的会话注册这两个模式。
 * 官方核心里 build、explore 这些内置 Agent 也是这样注册的：对还不存在的 id 调 `update` 就是新建。
 */
export default Plugin.define({
  id: "harness-modes",
  async setup(ctx) {
    // 先把说明文件读出来再注册：编辑器是同步的，注册时不能等文件
    const directory = dirname(fileURLToPath(import.meta.url))
    const template = await readFile(join(directory, "references", "instructions.md"), "utf8")
    const modes: Mode[] = [minimal, creator(render(template, directory.replaceAll("\\", "/")))]

    await ctx.agent.transform((editor) => {
      for (const mode of modes) {
        editor.update(mode.id, (agent) => {
          agent.name = Agent.Name.make(mode.id)
          agent.description = mode.description
          agent.mode = "primary"
          agent.hidden = false
          // 只有限制权限的模式才改权限；创造模式沿用官方给新 Agent 的默认权限
          if (mode.permissions.length > 0) agent.permissions = mode.permissions.map((rule: Rule) => ({ ...rule }))
          if (mode.system !== undefined) agent.system = mode.system
          if (mode.instructions !== undefined) agent.instructions = mode.instructions
        })
      }
    })
  },
})
