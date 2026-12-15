import { Agent, Plugin } from "@opencode/plugin"
import { readFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { creator, minimal, render, switchMinimalSystemPrompt, type Mode, type Rule } from "./modes"
import {
  disallowedSkillResources,
  isMinimalConfigActive,
  readMinimalConfig,
  SKILL_PERMISSION_ACTION,
} from "./minimal-config"
import { HarnessModes } from "./rpc"
import { listMinimalTools } from "./tools"

/**
 * harness-modes：One Person Teams 自带的两个模式，在 Agent 选择器里和官方的 build、plan 并列。
 *
 * - 极简模式：对照测试的基线，只有终端和读文件，配固定的系统提示词。会话级扩展配置通过追加会话权限开放额外工具/技能，
 *   追加工具时由 context 钩子把固定提示词换成不枚举工具的扩展版；技能白名单由 permission 钩子收窄。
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

    const cleanups: Array<() => Promise<void> | void> = []

    const rpc = await ctx.rpc.register(HarnessModes, {
      listTools: async () => {
        const [tools, mcp] = await Promise.all([
          ctx.tool.list(),
          ctx.mcp
            .list({ location: { directory: ctx.location.directory } })
            .then((result) => result.data)
            .catch(() => []),
        ])

        return listMinimalTools(tools, mcp)
      },
    })
    cleanups.push(() => rpc.dispose())

    const context = await ctx.session.hook("context", async (event) => {
      if (event.agent !== minimal.id) return
      const session = await ctx.session.get({ sessionID: event.sessionID }).catch(() => undefined)
      const config = readMinimalConfig(session?.metadata)
      if (!config || !isMinimalConfigActive(config)) return
      switchMinimalSystemPrompt(event.system)
    })
    cleanups.push(() => context.dispose())

    const permission = await ctx.permission.hook("evaluate", async (event) => {
      if (event.action !== SKILL_PERMISSION_ACTION) return
      const session = await ctx.session.get({ sessionID: event.sessionID }).catch(() => undefined)
      const config = readMinimalConfig(session?.metadata)
      const denied = disallowedSkillResources(config, event.resources)
      if (denied.length === 0) return
      event.effect = "deny"
      event.message = `Skill is not enabled for this minimal session: ${denied.join(", ")}`
    })
    cleanups.push(() => permission.dispose())

    return async () => {
      for (const cleanup of cleanups.reverse()) {
        try {
          await cleanup()
        } catch {
          // 卸载清理失败不抛出
        }
      }
    }
  },
})
