// staged-goals 插件 · server 部件 —— 只把官方插件 SDK 接到队列驱动上：注册 `/stages` 命令、订阅官方目标的变化、
// 注册给界面的 RPC，并在启动时跑一次清理。队列怎么走全在 src/driver.ts 与 src/machine.ts。
//
// 一个会话至多一个队列（`queue/<会话 id>`）。每个阶段都是一条独立的官方目标：独立的评审、独立的 50 轮上限；
// 续行、停滞检测、暂停/继续/清除都是官方 goal 插件的事，本插件只在目标变化时决定队列怎么走。
//
// 隔离：规划走 `session.generate`（瞬时请求，不写回会话记录），阶段清单只存在这里；主会话每次只拿到当前
// 那一个阶段的目标（`/goal <目标>` 在会话记录里是一条消息），看不到后面的阶段。`/stages` 命令自己的文字也
// 不进会话记录（实测，见 docs/staged-goals.md）。
//
// 实例：托管服务按工作目录（location）各建一套实例，共用 storage。实测（2026-12-14，官方 2.5.1）：官方目标的
// `changed` 事件经 RPC 只送到会话所属目录的那一个实例，公开事件流才送给全部实例。所以这里用 RPC 订阅；
// 界面调 RPC 时带上会话的目录，落在同一个实例上。
import { Plugin } from "@opencode/plugin"
import { createQueueDriver, type Changed } from "./src/driver"
import { readGoal } from "./src/official"
import { OfficialGoal, Stages } from "./src/rpc"

type Json = Parameters<Plugin.Context["storage"]["set"]>[1]

export default Plugin.define({
  id: "staged-goals",
  async setup(ctx) {
    const directory = ctx.location.directory

    /** 队列落盘后通知界面。登记 RPC 之后才有了发送的入口。 */
    let notify: (event: Changed) => void = () => {}

    const driver = createQueueDriver({
      directory,
      io: {
        get: (key) => ctx.storage.get(key),
        set: (key, value) => ctx.storage.set(key, value as Json),
        remove: (key) => ctx.storage.remove(key),
        scan: (query) => ctx.storage.scan(query),
      },
      session: {
        get: (sessionID) => ctx.session.get({ sessionID }),
        generate: async (sessionID, prompt) => String((await ctx.session.generate({ sessionID, prompt })).text),
        command: (sessionID, text) => ctx.session.command({ sessionID, name: "goal", text }),
      },
      goal: async (sessionID) => readGoal(await ctx.rpc(OfficialGoal).get({ sessionID })),
      notify: (event) => notify(event),
      log: (where, detail) => console.error(`[staged-goals] ${where}: ${detail}`),
    })

    const registration = await ctx.rpc.register(Stages, {
      get: (input) => driver.get(input),
      plan: (input) => driver.plan(input),
      update: (input) => driver.update(input),
      skip: (input) => driver.skip(input),
      stop: (input) => driver.stop(input),
      resume: (input) => driver.resume(input),
      retry: (input) => driver.retry(input),
      discard: (input) => driver.discard(input),
    })

    notify = (event) => registration.events.emit("changed", event)

    // 官方目标一变就跟着走。事件里带着目标本身，不用再读一次。
    const unfollow = ctx.rpc(OfficialGoal).events.on("changed", (event) => {
      const sessionID = event.data.sessionID
      const goal = readGoal(event.data.goal)

      if (typeof sessionID !== "string" || goal === "unknown") return
      void driver.follow(sessionID, goal)
    })

    const commands = await ctx.command.transform((editor) => {
      editor.add({
        name: "stages",
        description: "Plan a staged goal: split the overall objective into stages the session takes one at a time",
        execute: async (input) => {
          await driver.plan({ sessionID: input.sessionID, directory, objective: input.prompt.text })
        },
      })
    })

    void driver.housekeep()

    return () => {
      unfollow()
      void commands.dispose()
      void registration.dispose()
    }
  },
})
