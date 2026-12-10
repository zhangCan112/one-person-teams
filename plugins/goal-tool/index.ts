import { Plugin } from "@opencode/plugin"
import { readGoal, CREATE_DESCRIPTION, CREATE_INPUT, setGoal } from "./goal"
import { OfficialGoal } from "./rpc"

/**
 * goal-tool：让模型自己给会话设目标，不用用户去敲 `/goal`。
 *
 * 只注册一个工具 `create_goal`。模型调用时，本插件读官方 goal 插件登记的当前目标（`opencode.goal` 的 RPC，
 * 进程内直调），确认这是顶层会话、且没有未完的目标，再把目标交给官方的 `/goal <objective>` 命令。之后的
 * 每轮续行、评审、50 轮上限、停滞检测，以及输入框上方的目标胶囊，都是官方 goal 插件和内置界面插件的事。
 *
 * 本插件不存任何状态：目标在官方 goal 插件的存储里，每次调用都现读。托管服务给每个位置各加载一份本插件，
 * 工具在会话所属的那一份里执行，所以不涉及实例之间的协调。
 */
export default Plugin.define({
  id: "goal-tool",
  async setup(ctx) {
    const registration = await ctx.tool.transform((tools) => {
      tools.add({
        name: "create_goal",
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

    return () => void registration.dispose()
  },
})
