import { createSignal, onCleanup } from "solid-js"
import { createKeyed, type MountedSession } from "@opencode/plugin/gui"
import { isTrackerMissing, tracker } from "./tracker"
import {
  createRecordsState,
  transitionRecords,
  type RecordsEffect,
  type RecordsEvent,
  type RecordsState,
} from "./machine"

/**
 * 读自定义插件 `session-tracker` 记下的请求记录。换了会话、或同一个会话来了新消息，就重读一次；
 * 每次读取有自己的序号，迟到的旧结果会被状态机丢掉。记录只是表的补充，读失败不抛给界面。
 */
export function syncRecords(session: () => MountedSession, lastMessage: () => string | undefined) {
  const [state, setState] = createSignal<RecordsState>(createRecordsState())
  const controllers = new Map<number, AbortController>()

  const dispatch = (event: RecordsEvent) => {
    const next = transitionRecords(state(), event)
    setState(next.state)
    next.effects.forEach((effect) => void Promise.try(() => run(effect)).catch(console.error))
  }

  const run = async (effect: RecordsEffect) => {
    const controller = new AbortController()
    controllers.set(effect.attempt, controller)
    const settle = (event: RecordsEvent) => {
      controllers.delete(effect.attempt)
      if (!controller.signal.aborted) dispatch(event)
    }
    try {
      const records = await tracker(session()).records(controller.signal)
      settle({ type: "load.succeeded", attempt: effect.attempt, sessionID: effect.sessionID, records })
    } catch (error) {
      settle({ type: "load.failed", attempt: effect.attempt, sessionID: effect.sessionID, missing: isTrackerMissing(error) })
    }
  }

  createKeyed(
    () => ({ sessionID: session().id, last: lastMessage() }),
    (target) => dispatch({ type: "target.changed", sessionID: target.sessionID }),
    { equals: (a, b) => a.sessionID === b.sessionID && a.last === b.last },
  )
  onCleanup(() => {
    for (const controller of controllers.values()) controller.abort()
    controllers.clear()
    dispatch({ type: "disposed" })
  })

  return { state }
}
