import { Plugin } from "@opencode/plugin"
import { CREATE_DESCRIPTION, CREATE_SHORT_DESCRIPTION, CREATE_INPUT, setGoal } from "./goal"
import { AutoResumer } from "./resume"
import { OfficialGoal } from "./rpc"
import { readGoal } from "./state"

/**
 * goal-tool：目标是同一项能力，这里有两条入口，都只通过官方 goal 插件公开的 RPC 和 `/goal` 命令，不存状态。
 *
 * 1. 模型入口：注册 `create_goal`。模型调用时读官方当前目标，确认是顶层会话且没有未完的目标，再交给官方
 *    `/goal <objective>`。续行、评审、轮数上限、停滞检测以及目标胶囊都是官方 goal 插件和内置界面插件的事。
 * 2. harness 保障（自动恢复）：目标因意外中断（额度耗尽、并发限流、API 报错、脚本把会话跑崩、服务重启……）
 *    被官方暂停后，会话重新跑起来时立刻替用户执行官方 `/goal resume`，不等这次执行成功收尾。用户主动暂停的
 *    不恢复；失败后紧跟的收尾宽限期见 resume.ts。会话进行中才被官方停下的不在同一轮结束后立刻恢复。
 *
 * 阶段目标的当前阶段就是一条官方目标，所以自动恢复不需要另做处理。
 *
 * 实例：托管服务按位置各加载一份插件。工具在会话所属的那一份里执行；自动恢复按事件位置过滤，只处理自己
 * 位置上的会话，避免多个实例对同一会话重复发 `/goal resume`。
 */
export default Plugin.define({
  id: "goal-tool",
  async setup(ctx) {
    const registration = await ctx.tool.transform((tools) => {
      tools.namespace({ name: "goal", description: CREATE_SHORT_DESCRIPTION })
      tools.add({
        name: "create_goal",
        // 默认 Code Mode：目录显示 goal 命名空间短描述，完整描述与 schema 按需 search。
        // permission 保留原来的动作名 create_goal，已有模式与会话权限规则不受命名空间影响。
        options: { namespace: "goal", permission: "create_goal" },
        description: CREATE_DESCRIPTION,
        input: CREATE_INPUT,
        execute: async (input, context) => {
          // 读了 signal：用户叫停这次调用时，在途的请求跟着取消。
          const options = { signal: context.signal }
          const sessionID = context.sessionID

          return setGoal(input, {
            session: () => ctx.session.get({ sessionID }, options),
            goal: async () => {
              const goal = readGoal(await ctx.rpc(OfficialGoal).get({ sessionID }, options))

              if (goal === "unknown") throw new Error("its answer had an unexpected shape")
              return goal
            },
            command: (objective) => ctx.session.command({ sessionID, name: "goal", text: objective }, options),
          })
        },
      })
    })

    const directory = ctx.location.directory
    const resumer = new AutoResumer({
      goal: async (sessionID) => readGoal(await ctx.rpc(OfficialGoal).get({ sessionID })),
      resume: (sessionID) => ctx.session.command({ sessionID, name: "goal", text: "resume" }),
      log: (where, detail) => console.error(`[goal-tool] ${where}: ${detail}`),
    })

    const owns = async (sessionID: string, eventDirectory: unknown): Promise<boolean> => {
      if (typeof eventDirectory === "string") return sameDirectory(eventDirectory, directory)
      const session = await ctx.session.get({ sessionID }).catch(() => undefined)
      return session !== undefined && sameDirectory(session.location.directory, directory)
    }

    const controller = new AbortController()
    void (async () => {
      try {
        for await (const event of ctx.event.subscribe({
          types: [
            "session.execution.started",
            "session.execution.succeeded",
            "session.execution.failed",
            "session.execution.interrupted",
            "session.deleted",
          ],
          signal: controller.signal,
        })) {
          const { sessionID } = event.data
          if (typeof sessionID !== "string" || sessionID === "") continue
          const eventDirectory = (event as { location?: { directory?: unknown } }).location?.directory
          if (!(await owns(sessionID, eventDirectory))) continue

          if (event.type === "session.execution.started") void resumer.started(sessionID)
          else if (event.type === "session.execution.succeeded") void resumer.succeeded(sessionID)
          else if (event.type === "session.deleted") void resumer.deleted(sessionID)
          else void resumer.ended(sessionID)
        }
      } catch (error) {
        if (!controller.signal.aborted) console.error(`[goal-tool] event stream: ${describe(error)}`)
      }
    })()

    return () => {
      controller.abort()
      void registration.dispose()
    }
  },
})

/** 两个目录是否是同一个位置。Windows 的盘符和目录名不区分大小写。 */
function sameDirectory(left: string, right: string): boolean {
  const a = left.replace(/[\\/]+$/, "")
  const b = right.replace(/[\\/]+$/, "")
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b
}

function describe(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 300) || "unknown error"
}
