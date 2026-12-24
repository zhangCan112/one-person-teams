// staged-goals 插件 · server 部件 —— 只把官方插件 SDK 接到队列驱动上：注册 `/stages` 命令、订阅官方目标的变化、
// 注册给界面的 RPC，并在启动时跑一次清理。队列怎么走全在 src/driver.ts 与 src/machine.ts。
//
// 一个会话至多一个队列（`queue/<会话 id>`）。每个阶段都是一条独立的官方目标：独立的评审、独立的 50 轮上限；
// 续行、停滞检测、暂停/继续/清除都是官方 goal 插件的事，本插件只在目标变化时决定队列怎么走。
//
// 隔离：规划走 `session.generate`（瞬时请求，不写回会话记录），阶段清单只存在这里；主会话每次只拿到当前
// 那一个阶段的目标（`/goal <目标>` 在会话记录里是一条消息），看不到后面的阶段。`/stages` 命令自己的文字也
// 不进会话记录（实测）。
//
// 实例：托管服务按工作目录（location）各建一套实例，共用 storage。实测（2026-12-14，官方 2.5.1）：官方目标的
// `changed` 事件经 RPC 只送到会话所属目录的那一个实例，公开事件流才送给全部实例。所以这里用 RPC 订阅；
// 界面调 RPC 时带上会话的目录，落在同一个实例上。
import { Plugin } from "@opencode/plugin"
import { createQueueDriver, type Changed } from "./src/driver"
import { readGoal } from "./src/official"
import { OfficialGoal, Stages } from "./src/rpc"
import {
  DRAFT_TOOL_DESCRIPTION,
  DRAFT_TOOL_INPUT,
  DRAFT_TOOL_NAME,
  DRAFT_TOOL_NAMESPACE,
  DRAFT_TOOL_SHORT_DESCRIPTION,
  readDraftInput,
  type DraftOptions,
  type ModelRef,
  type TransferDraft,
} from "./src/transfer"

type Json = Parameters<Plugin.Context["storage"]["set"]>[1]

const listOf = (value: unknown): readonly unknown[] => {
  if (Array.isArray(value)) return value
  if (typeof value === "object" && value !== null) {
    const data = (value as { data?: unknown }).data
    if (Array.isArray(data)) return data
  }
  return []
}

const itemOf = (value: unknown): Record<string, unknown> | undefined => {
  if (typeof value !== "object" || value === null) return undefined
  const data = (value as { data?: unknown }).data
  if (typeof data === "object" && data !== null) return data as Record<string, unknown>
  return value as Record<string, unknown>
}

const modelRef = (value: unknown): ModelRef | undefined => {
  if (typeof value !== "object" || value === null) return undefined
  const record = value as Record<string, unknown>
  if (typeof record.id !== "string" || typeof record.providerID !== "string") return undefined
  return typeof record.variant === "string" && record.variant !== ""
    ? { id: record.id, providerID: record.providerID, variant: record.variant }
    : { id: record.id, providerID: record.providerID }
}

const draftSavedReply = (draft: TransferDraft): string =>
  [
    `Saved a cross-session staged-goals draft for this session (${draft.stages.length} stages).`,
    'The user chooses the target mode and model and runs it from the "Set staged goals" sidebar tab with "Run in new session". No new session, goal, or execution was started.',
  ].join("\n")

const draftFailureReply = (code: string, detail?: string): string => {
  const reasons: Record<string, string> = {
    subagent: "a subagent session cannot save a cross-session staged-goals draft",
    "goal-active": "this session already has an unfinished goal; finish or clear it first",
    "queue-active": "this session already has a staged-goal queue; clear it before saving a cross-session draft",
  }
  const reason = reasons[code] ?? detail ?? "the request was refused"
  return `No cross-session staged-goals draft was saved: ${reason}${detail && reasons[code] ? ` (${detail})` : ""}.`
}

export default Plugin.define({
  id: "staged-goals",
  async setup(ctx) {
    const directory = ctx.location.directory

    /** 队列落盘后通知界面。登记 RPC 之后才有了发送的入口。 */
    let notify: (event: Changed) => void = () => {}

    const readOptions = async (): Promise<DraftOptions> => {
      const location = { location: { directory } }
      const [agents, models, providers, defaultModel] = await Promise.all([
        ctx.agent.list(location).catch(() => undefined),
        ctx.model.list(location).catch(() => undefined),
        ctx.provider.list(location).catch(() => undefined),
        ctx.model.default(location).catch(() => undefined),
      ])

      const providerNames = new Map<string, string>()

      for (const entry of listOf(providers)) {
        if (typeof entry !== "object" || entry === null) continue
        const provider = entry as { id?: unknown; name?: unknown }
        if (typeof provider.id === "string" && typeof provider.name === "string")
          providerNames.set(provider.id, provider.name)
      }

      const agentOptions = listOf(agents)
        .filter((entry): entry is Record<string, unknown> => typeof entry === "object" && entry !== null)
        .filter((entry) => entry.mode !== "subagent" && entry.hidden !== true)
        .flatMap((entry) => {
          if (typeof entry.id !== "string" || entry.id === "") return []
          const model = modelRef(entry.model)
          return [
            {
              id: entry.id,
              name: typeof entry.name === "string" && entry.name !== "" ? entry.name : entry.id,
              ...(typeof entry.description === "string" && entry.description !== "" ? { description: entry.description } : {}),
              ...(model ? { model } : {}),
            },
          ]
        })

      const modelOptions = listOf(models)
        .filter((entry): entry is Record<string, unknown> => typeof entry === "object" && entry !== null)
        .filter((entry) => entry.status !== "deprecated" && entry.enabled !== false)
        .flatMap((entry) => {
          if (typeof entry.id !== "string" || entry.id === "" || typeof entry.providerID !== "string") return []
          const variants = Array.isArray(entry.variants)
            ? entry.variants.flatMap((variant) => {
                const id = typeof variant === "string" ? variant : typeof variant === "object" && variant !== null ? (variant as { id?: unknown }).id : undefined
                return typeof id === "string" && id !== "" ? [id] : []
              })
            : []
          return [
            {
              id: entry.id,
              providerID: entry.providerID,
              name: typeof entry.name === "string" && entry.name !== "" ? entry.name : entry.id,
              providerName: providerNames.get(entry.providerID) ?? entry.providerID,
              variants,
            },
          ]
        })

      const fallback = modelRef(itemOf(defaultModel))

      return {
        agents: agentOptions,
        models: modelOptions,
        ...(fallback ? { defaultModel: fallback } : {}),
      }
    }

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
        synthetic: (input) =>
          ctx.session.synthetic({
            sessionID: input.sessionID,
            text: input.text,
            ...(input.metadata ? { metadata: input.metadata } : {}),
            ...(input.resume === undefined ? {} : { resume: input.resume }),
          }),
        create: async (input) => {
          const created = await ctx.session.create({
            title: input.title,
            agent: input.agent,
            model: input.model,
            location: { directory: input.directory },
          })
          return { id: String(created.id) }
        },
        remove: (sessionID) => ctx.session.remove({ sessionID }),
      },
      goal: async (sessionID) => readGoal(await ctx.rpc(OfficialGoal).get({ sessionID })),
      options: readOptions,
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
      confirm: (input) => driver.confirm(input),
      retry: (input) => driver.retry(input),
      discard: (input) => driver.discard(input),
      requestDraft: (input) => driver.requestDraft(input),
      dispatch: (input) => driver.dispatch(input),
      options: () => driver.draftOptions(),
    })

    notify = (event) => registration.events.emit("changed", event)

    const tools = await ctx.tool.transform((registry) => {
      registry.namespace({ name: DRAFT_TOOL_NAMESPACE, description: DRAFT_TOOL_SHORT_DESCRIPTION })
      registry.add({
        name: DRAFT_TOOL_NAME,
        options: { namespace: DRAFT_TOOL_NAMESPACE, permission: DRAFT_TOOL_NAME },
        description: DRAFT_TOOL_DESCRIPTION,
        input: DRAFT_TOOL_INPUT,
        execute: async (input, context) => {
          if (context.automation)
            return {
              content:
                "No cross-session staged-goals draft was saved: an automated call has no user to review and dispatch it.",
              metadata: { outcome: "unavailable" },
            }

          const parsed = readDraftInput(input)

          if ("problem" in parsed)
            return {
              content: `No cross-session staged-goals draft was saved: ${parsed.problem}.`,
              metadata: { outcome: "invalid" },
            }

          const result = await driver.saveDraft({ sessionID: context.sessionID, ...parsed })

          if (!result.ok)
            return {
              content: draftFailureReply(result.code, result.detail),
              metadata: { outcome: "refused", code: result.code },
            }

          const draft = result.draft

          if (!draft) return { content: "No cross-session staged-goals draft was saved.", metadata: { outcome: "refused" } }

          return {
            content: draftSavedReply(draft),
            metadata: { outcome: "saved", stageCount: draft.stages.length },
          }
        },
      })
    })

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

    const deleted = new AbortController()
    void (async () => {
      try {
        for await (const event of ctx.event.subscribe({
          types: ["session.deleted"],
          signal: deleted.signal,
        })) {
          const sessionID = (event as { data?: { sessionID?: unknown } }).data?.sessionID
          if (typeof sessionID !== "string" || sessionID === "") continue
          void driver.forgetSession(sessionID)
        }
      } catch {
        // 事件流不可用时只留下存储记录，不影响其它功能
      }
    })()

    void driver.housekeep()

    return () => {
      deleted.abort()
      unfollow()
      void commands.dispose()
      void tools.dispose()
      void registration.dispose()
    }
  },
})
