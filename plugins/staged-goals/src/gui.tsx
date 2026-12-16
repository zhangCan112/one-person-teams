// staged-goals 插件 · 界面代码包入口。
// 注册输入框上方的「阶段目标」胶囊（与官方目标胶囊并排）、侧栏「设置阶段目标」页签、命令面板入口和样式。
import { createSignal, onCleanup, Show, untrack } from "solid-js"
import {
  Command,
  ComposerPill,
  createKeyed,
  Panel,
  Plugin,
  Style,
  type MountedSession,
  type PanelTab,
} from "@opencode/plugin/gui"
import { Stages } from "./rpc"
import { progress } from "./stages"
import {
  decodeActionResult,
  decodeDraft,
  decodeDraftActionResult,
  decodeDraftOptions,
  decodeQueue,
  decodeSnapshot,
} from "./codec"
import en from "./i18n/en"
import zh from "./i18n/zh"
import arrowDown from "./icons/arrow-down.svg?raw"
import done from "./icons/done.svg?raw"
import failed from "./icons/failed.svg?raw"
import planning from "./icons/planning.svg?raw"
import running from "./icons/running.svg?raw"
import stopped from "./icons/stopped.svg?raw"
import {
  ACTION_TIMEOUT_MS,
  createStagesState,
  selectAction,
  selectBusy,
  selectDraft,
  selectQueue,
  selectView,
  SNAPSHOT_TIMEOUT_MS,
  transitionStages,
  type StagesAction,
  type StagesEffect,
  type StagesEvent,
} from "./window-machine"
import { StagesPanel } from "./panel"
import { StagesPopover } from "./pill"
import styles from "./styles.css?inline"
import type { StagesController } from "./types"
import { actionFailureText, pillView } from "./view"

const TAB_ID = "stages"

export default Plugin.define({
  icons: { planning, running, stopped, failed, done, arrowDown },
  i18n: { en, zh, "zh-CN": zh },
  setup(ctx) {
    const [state, setState] = createSignal(createStagesState())
    // 按编号回收订阅、快照请求、重试定时器和在途动作。
    const runningTasks = new Map<number, () => void>()
    // 动作发起方等待结果（true 成功 / false 失败或取消），用于编辑表单在保存成功后关闭编辑态。
    const waiters = new Map<number, (ok: boolean) => void>()

    const settleWaiter = (attempt: number, ok: boolean) => {
      const resolve = waiters.get(attempt)

      if (!resolve) return
      waiters.delete(attempt)
      resolve(ok)
    }

    const stopTask = (id: number) => {
      runningTasks.get(id)?.()
      runningTasks.delete(id)
      settleWaiter(id, false)
    }

    const dispatch = (event: StagesEvent): readonly StagesEffect[] => {
      const next = transitionStages(untrack(state), event)

      if (next.state !== untrack(state)) setState(next.state)
      if (event.type === "action.succeeded") settleWaiter(event.attempt, true)
      if (event.type === "action.failed") settleWaiter(event.attempt, false)
      next.effects.forEach((effect) => void Promise.try(() => execute(effect)).catch(console.error))
      return next.effects
    }

    const guard = <A,>(
      attempt: number,
      timeout: number,
      request: (signal: AbortSignal) => Promise<A>,
      done: (value: A) => StagesEvent,
      failed: (reason: "timeout" | "transport", message?: string) => StagesEvent,
    ) => {
      const controller = new AbortController()

      const timer = setTimeout(() => {
        controller.abort()
        runningTasks.delete(attempt)
        dispatch(failed("timeout"))
      }, timeout)

      runningTasks.set(attempt, () => {
        controller.abort()
        clearTimeout(timer)
      })

      const settle = (event: StagesEvent) => {
        if (controller.signal.aborted) return
        clearTimeout(timer)
        runningTasks.delete(attempt)
        dispatch(event)
      }

      void Promise.try(() => request(controller.signal)).then(
        (value) => settle(done(value)),
        (cause: unknown) => settle(failed("transport", cause instanceof Error ? cause.message : String(cause))),
      )
    }

    const invokeAction = (
      effect: Extract<StagesEffect, { type: "action" }>,
      signal: AbortSignal,
    ): Promise<unknown> => {
      const client = ctx.servers.get(effect.serverID)?.client

      if (!client) return Promise.reject(new Error("server unavailable"))

      const rpc = client.rpc(Stages)
      const options = { location: { directory: effect.directory }, signal }
      const action = effect.action

      switch (action.type) {
        case "plan":
          return rpc.plan({ sessionID: effect.sessionID, directory: effect.directory, objective: action.objective }, options)
        case "update":
          return rpc.update({ sessionID: effect.sessionID, pending: [...action.pending] }, options)
        case "skip":
          return rpc.skip({ sessionID: effect.sessionID }, options)
        case "stop":
          return rpc.stop({ sessionID: effect.sessionID }, options)
        case "resume":
          return rpc.resume({ sessionID: effect.sessionID }, options)
        case "confirm":
          return rpc.confirm({ sessionID: effect.sessionID }, options)
        case "retry":
          return rpc.retry({ sessionID: effect.sessionID }, options)
        case "discard":
          return rpc.discard({ sessionID: effect.sessionID }, options)
        case "requestDraft":
          return rpc.requestDraft({ sessionID: effect.sessionID }, options)
        case "dispatch":
          return rpc.dispatch(
            {
              sessionID: effect.sessionID,
              directory: effect.directory,
              agent: action.agent,
              model: {
                id: action.model.id,
                providerID: action.model.providerID,
                ...(action.model.variant ? { variant: action.model.variant } : {}),
              },
            },
            options,
          )
      }
    }

    const execute = (effect: StagesEffect) => {
      if (effect.type === "unsubscribe") return stopTask(effect.subscription)
      if (effect.type === "cancel") return stopTask(effect.attempt)

      if (effect.type === "toast-error") {
        ctx.toast.show({
          variant: "error",
          title: ctx.t("error.title"),
          description: actionFailureText(ctx, effect.failure),
        })
        return
      }

      if (effect.type === "open-session") {
        ctx.tabs.open({ server: effect.serverID, id: effect.sessionID }, { focus: true })
        return
      }

      if (effect.type === "schedule-retry") {
        const timer = setTimeout(() => {
          runningTasks.delete(effect.attempt)
          dispatch({ type: "retry.due", attempt: effect.attempt })
        }, effect.delay)

        runningTasks.set(effect.attempt, () => clearTimeout(timer))
        return
      }

      const client = ctx.servers.get(effect.serverID)?.client

      if (effect.type === "subscribe") {
        if (!client) return

        const subscription = effect.subscription
        const serverID = effect.serverID

        runningTasks.set(
          subscription,
          client.rpc(Stages).events.on("changed", (event) => {
            const sessionID = event.data.sessionID
            const queue = decodeQueue(event.data.queue)
            const draft = decodeDraft(event.data.draft)

            if (typeof sessionID !== "string" || queue === undefined || draft === undefined) return

            dispatch({ type: "changed", subscription, key: `${serverID}\n${sessionID}`, queue, draft })
          }),
        )
        return
      }

      if (effect.type === "fetch") {
        const attempt = effect.attempt

        guard(
          attempt,
          SNAPSHOT_TIMEOUT_MS,
          (signal) => {
            if (!client) return Promise.reject(new Error("server unavailable"))

            return client
              .rpc(Stages)
              .get({ sessionID: effect.sessionID }, { location: { directory: effect.directory }, signal })
          },
          (raw) => {
            const snapshot = decodeSnapshot(raw)

            return snapshot === undefined
              ? { type: "snapshot.failed", attempt }
              : { type: "snapshot.loaded", attempt, queue: snapshot.queue, draft: snapshot.draft }
          },
          () => ({ type: "snapshot.failed", attempt }),
        )
        return
      }

      const attempt = effect.attempt
      const key = effect.key
      const draftAction = effect.type === "action" && (effect.action.type === "requestDraft" || effect.action.type === "dispatch")

      guard(
        attempt,
        ACTION_TIMEOUT_MS,
        (signal) => invokeAction(effect, signal),
        (raw): StagesEvent => {
          if (draftAction) {
            const result = decodeDraftActionResult(raw)

            return result.ok
              ? {
                  type: "action.succeeded",
                  key,
                  attempt,
                  draft: result.draft,
                  ...(result.targetSessionID ? { targetSessionID: result.targetSessionID } : {}),
                }
              : { type: "action.failed", key, attempt, failure: { code: result.code, detail: result.detail } }
          }

          const result = decodeActionResult(raw)

          return result.ok
            ? { type: "action.succeeded", key, attempt, queue: result.queue }
            : { type: "action.failed", key, attempt, failure: { code: result.code, detail: result.detail } }
        },
        (reason, detail) => ({
          type: "action.failed",
          key,
          attempt,
          failure: { code: reason, detail },
        }),
      )
    }

    // 跟随当前路由且已连接的会话：订阅它的变化并拉取初始快照。
    createKeyed(
      () => {
        const session = ctx.sessions.current()

        if (!session?.id || !session.server.connected) return

        return { key: session.key, serverID: session.server.id, sessionID: session.id, directory: session.directory }
      },
      (target) => void dispatch({ type: "target.attached", ...target }),
      {
        otherwise: () => void dispatch({ type: "target.detached" }),
        equals: (a, b) => a.key === b.key && a.directory === b.directory,
      },
    )

    // 清理已经关闭页签的会话状态。
    createKeyed(
      () => [...ctx.sessions.list().map((session) => session.key), ctx.sessions.current()?.key].join("\u0000"),
      () =>
        void dispatch({
          type: "sessions.pruned",
          keep: new Set(
            [...ctx.sessions.list().map((session) => session.key), ctx.sessions.current()?.key].filter(
              (key): key is string => key !== undefined,
            ),
          ),
        }),
    )

    onCleanup(() => {
      dispatch({ type: "disposed" })
      for (const resolve of waiters.values()) resolve(false)
      waiters.clear()
    })

    const runAction = (session: MountedSession, action: StagesAction): Promise<boolean> => {
      const effects = dispatch({
        type: "action.requested",
        key: session.key,
        serverID: session.server.id,
        sessionID: session.id,
        directory: session.directory,
        action,
      })
      const started = effects.find((effect): effect is Extract<StagesEffect, { type: "action" }> => effect.type === "action")

      if (!started) return Promise.resolve(false)

      return new Promise<boolean>((resolve) => {
        waiters.set(started.attempt, resolve)
      })
    }

    const discard = async (session: MountedSession, confirmFirst: boolean): Promise<boolean> => {
      if (confirmFirst) {
        const confirmed = await ctx.dialogs.confirm({
          title: ctx.t("confirm.discard.title"),
          description: ctx.t("confirm.discard.description"),
          confirm: ctx.t("confirm.discard.confirm"),
          danger: true,
        })

        if (!confirmed || ctx.signal.aborted) return false
      }

      return runAction(session, { type: "discard" })
    }

    const controller: StagesController = {
      icons: ctx.icons,
      queue: (session) => selectQueue(state(), session.key),
      draft: (session) => selectDraft(state(), session.key),
      view: (session) => selectView(state(), session.key),
      busy: (session) => selectBusy(state(), session.key),
      activeAction: (session) => selectAction(state(), session.key),
      run: runAction,
      discard,
      options: async (session, signal) => {
        const client = ctx.servers.get(session.server.id)?.client

        if (!client) throw new Error("server unavailable")

        const raw = await client
          .rpc(Stages)
          .options({ sessionID: session.id }, { location: { directory: session.directory }, signal })
        const options = decodeDraftOptions(raw)

        if (!options) throw new Error("the options answer had an unexpected shape")
        return options
      },
      openSession: (session, sessionID) => ctx.tabs.open({ server: session.server.id, id: sessionID }, { focus: true }),
      refresh: (session) => void dispatch({ type: "refresh.requested", key: session.key }),
      openPanel: (session) => ctx.layout.open(`${ctx.id}:${TAB_ID}`, session),
    }

    ctx.add(Style, styles)

    ctx.add(ComposerPill, {
      id: "stages",
      // 排在官方目标胶囊（默认 0）旁边，两枚胶囊并存。
      order: 10,
      show: (input) => {
        const current = controller.queue(input.session)

        return current ? pillView(ctx, current, ctx.icons) : undefined
      },
      menu: (input) => <StagesPopover input={input} controller={controller} />,
    })

    // 侧栏页签对象全局稳定复用，切换会话或更新队列时不重建触发器。
    const tab: PanelTab = {
      id: TAB_ID,
      get title() {
        return ctx.t("tab.title")
      },
      label: (tabState) => {
        const badge = () => {
          const current = controller.queue(tabState.session)
          const step = current ? progress(current) : undefined

          return step ? `${step.current}/${step.total}` : undefined
        }

        return (
          <span data-component="staged-goals-tab-label">
            <span>{ctx.t("tab.title")}</span>
            <Show when={badge()}>
              {(text) => (
                <span dir="ltr" data-slot="badge">
                  {text()}
                </span>
              )}
            </Show>
          </span>
        )
      },
      pinned: true,
      // 没有其他可回退页签时默认选中它，避免打开侧栏后内容区空白、要先点一下页签才出现内容。
      fallback: true,
      closable: false,
    }

    ctx.add(Panel, {
      id: TAB_ID,
      region: "side",
      mobile: {
        get title() {
          return ctx.t("tab.title")
        },
        order: 55,
        kind: "menu",
        icon: ctx.icons.running,
      },
      list: () => [tab],
      render: (props) => <StagesPanel session={props.session} controller={controller} />,
    })

    ctx.add(
      Command,
      (): Command => ({
        id: "open",
        title: ctx.t("command.open"),
        description: ctx.t("command.description"),
        section: "session",
        enabled: !!ctx.sessions.current(),
        run: () => {
          const session = ctx.sessions.current()

          if (session) controller.openPanel(session)
        },
      }),
    )
  },
})
