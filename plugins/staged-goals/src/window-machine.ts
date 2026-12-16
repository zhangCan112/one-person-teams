// 窗口侧纯状态机：管理每个会话的阶段队列快照、RPC 订阅、重连退避和动作互斥。
// 参照内置 goal 插件的 machine.ts 写法：纯函数 transitionStages(state, event) -> { state, effects }，
// 不做 I/O、不设定时器、不碰 Solid 信号，所有副作用都在 gui.tsx 的薄驱动器里执行。
import type { ActionErrorCode, Queue } from "./stages"
import type { ModelRef, Snapshot, TransferDraft } from "./transfer"

/** `get` 快照超过这么久没回就当失败。 */
export const SNAPSHOT_TIMEOUT_MS = 15_000

/** 写动作（plan / update / skip / stop / resume / retry / discard）的超时上限。 */
export const ACTION_TIMEOUT_MS = 20_000

// 快照拉取失败后的退避间隔；三次都失败后进入 `failed`（订阅仍保留，有事件推来立刻恢复 `live`）。
const RETRY_DELAYS = [1_000, 2_000, 4_000]

export type PendingDraft = { readonly id?: string; readonly objective: string }

export type StagesAction =
  | { readonly type: "plan"; readonly objective: string }
  | { readonly type: "update"; readonly pending: readonly PendingDraft[] }
  | { readonly type: "skip" }
  | { readonly type: "stop" }
  | { readonly type: "resume" }
  | { readonly type: "confirm" }
  | { readonly type: "retry" }
  | { readonly type: "discard" }
  | { readonly type: "requestDraft" }
  | { readonly type: "dispatch"; readonly agent: string; readonly model: ModelRef }

export type ActionFailure = {
  readonly code: ActionErrorCode | "timeout" | "transport"
  readonly detail?: string
}

/** 窗口里记下的单个会话队列与草稿状态，按 `session.key` 索引。 */
export type QueueEntry =
  /** 正在拉取快照；`cached` 是切走前看到的快照（含 queue/draft 为 null），重拉期间继续展示避免闪烁。 */
  | {
      readonly status: "loading"
      readonly attempt: number
      readonly retries: number
      readonly cached: Snapshot | undefined
    }
  /** 上一次拉取失败，等定时器到期重试。 */
  | { readonly status: "retrying"; readonly attempt: number; readonly retries: number }
  /** 已拿到快照或更新事件，订阅中以此为准。 */
  | { readonly status: "live"; readonly queue: Queue | null; readonly draft: TransferDraft | null }
  /** 不在当前路由，或服务暂时断开：保留上次展示的快照，切回时作为 `cached` 重验。 */
  | { readonly status: "stale"; readonly queue: Queue | null; readonly draft: TransferDraft | null }
  /** 多次拉取都失败（例如服务端插件未加载）。订阅仍在，收到 `changed` 依然会变 `live`。 */
  | { readonly status: "failed" }

/** 当前路由且已连接的会话。 */
export type StagesTarget = {
  readonly subscription: number
  readonly key: string
  readonly serverID: string
  readonly sessionID: string
  readonly directory: string
}

export type InflightAction = {
  readonly attempt: number
  readonly action: StagesAction
}

export type StagesState =
  | {
      readonly status: "active"
      readonly issued: number
      readonly target: StagesTarget | undefined
      readonly sessions: ReadonlyMap<string, QueueEntry>
      /** 每个会话至多一个在途动作，防止连点重复提交。 */
      readonly actions: ReadonlyMap<string, InflightAction>
    }
  | { readonly status: "disposed" }

export type StagesEvent =
  | {
      readonly type: "target.attached"
      readonly key: string
      readonly serverID: string
      readonly sessionID: string
      readonly directory: string
    }
  | { readonly type: "target.detached" }
  | {
      readonly type: "changed"
      readonly subscription: number
      readonly key: string
      readonly queue: Queue | null
      readonly draft?: TransferDraft | null
    }
  | { readonly type: "snapshot.loaded"; readonly attempt: number; readonly queue: Queue | null; readonly draft?: TransferDraft | null }
  | { readonly type: "snapshot.failed"; readonly attempt: number }
  | { readonly type: "retry.due"; readonly attempt: number }
  | { readonly type: "refresh.requested"; readonly key: string }
  | {
      readonly type: "action.requested"
      readonly key: string
      readonly serverID: string
      readonly sessionID: string
      readonly directory: string
      readonly action: StagesAction
    }
  | {
      readonly type: "action.succeeded"
      readonly key: string
      readonly attempt: number
      readonly queue?: Queue | null
      readonly draft?: TransferDraft | null
      readonly targetSessionID?: string
    }
  | { readonly type: "action.failed"; readonly key: string; readonly attempt: number; readonly failure: ActionFailure }
  | { readonly type: "sessions.pruned"; readonly keep: ReadonlySet<string> }
  | { readonly type: "disposed" }

export type StagesEffect =
  | { readonly type: "subscribe"; readonly subscription: number; readonly serverID: string }
  | { readonly type: "unsubscribe"; readonly subscription: number }
  | {
      readonly type: "fetch"
      readonly attempt: number
      readonly serverID: string
      readonly sessionID: string
      readonly directory: string
    }
  | { readonly type: "schedule-retry"; readonly attempt: number; readonly delay: number }
  | {
      readonly type: "action"
      readonly attempt: number
      readonly key: string
      readonly serverID: string
      readonly sessionID: string
      readonly directory: string
      readonly action: StagesAction
    }
  | { readonly type: "cancel"; readonly attempt: number }
  | { readonly type: "toast-error"; readonly failure: ActionFailure }
  | { readonly type: "open-session"; readonly serverID: string; readonly sessionID: string }

export type StagesTransition = { readonly state: StagesState; readonly effects: readonly StagesEffect[] }

/** 侧栏页签读取的视图状态：明确区分首次加载、已就绪（含无队列 null）、连接失败。 */
export type SessionView =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly queue: Queue | null; readonly revalidating: boolean }
  | { readonly status: "failed" }

type Active = Extract<StagesState, { status: "active" }>

type ActiveTransition = { readonly state: Active; readonly effects: readonly StagesEffect[] }

export function createStagesState(): StagesState {
  return { status: "active", issued: 0, target: undefined, sessions: new Map(), actions: new Map() }
}

export function transitionStages(state: StagesState, event: StagesEvent): StagesTransition {
  if (state.status === "disposed") return { state, effects: [] }

  if (event.type === "disposed") {
    return {
      state: { status: "disposed" },
      effects: [
        ...leave(state).effects,
        ...[...state.actions.values()].map((item): StagesEffect => ({ type: "cancel", attempt: item.attempt })),
      ],
    }
  }

  if (event.type === "target.attached") return attach(state, event)

  if (event.type === "target.detached") {
    if (!state.target) return { state, effects: [] }

    return leave(state)
  }

  if (event.type === "changed") return changed(state, event.subscription, event.key, event.queue, event.draft ?? null)

  if (event.type === "snapshot.loaded") {
    const entry = loading(state, event.attempt)

    if (!entry) return { state, effects: [] }

    return {
      state: put(state, entry.key, { status: "live", queue: event.queue, draft: event.draft ?? null }),
      effects: [],
    }
  }

  if (event.type === "snapshot.failed") return snapshotFailed(state, event.attempt)

  if (event.type === "retry.due") {
    const target = state.target
    const entry = target ? state.sessions.get(target.key) : undefined

    if (!target || entry?.status !== "retrying" || entry.attempt !== event.attempt) return { state, effects: [] }

    return {
      state: put(state, target.key, {
        status: "loading",
        attempt: entry.attempt,
        retries: entry.retries,
        cached: undefined,
      }),
      effects: [fetchEffect(entry.attempt, target)],
    }
  }

  if (event.type === "refresh.requested") return refresh(state, event.key)

  if (event.type === "action.requested") {
    if (state.actions.has(event.key)) return { state, effects: [] }

    const attempt = state.issued + 1

    return {
      state: {
        ...state,
        issued: attempt,
        actions: new Map(state.actions).set(event.key, { attempt, action: event.action }),
      },
      effects: [
        {
          type: "action",
          attempt,
          key: event.key,
          serverID: event.serverID,
          sessionID: event.sessionID,
          directory: event.directory,
          action: event.action,
        },
      ],
    }
  }

  if (event.type === "action.succeeded") return actionSucceeded(state, event)

  if (event.type === "action.failed") {
    if (state.actions.get(event.key)?.attempt !== event.attempt) return { state, effects: [] }

    const actions = new Map(state.actions)
    actions.delete(event.key)

    return {
      state: { ...state, actions },
      effects: [{ type: "toast-error", failure: event.failure }],
    }
  }

  return prune(state, event.keep)
}

/** 胶囊和页签标题读的当前队列；无队列或未就绪时返回 undefined。 */
export function selectQueue(state: StagesState, key: string): Queue | undefined {
  if (state.status !== "active") return undefined

  const entry = state.sessions.get(key)
  const value = entry ? shownSnapshot(entry)?.queue : undefined

  return value ?? undefined
}

/** 侧栏读的跨会话交接计划草稿；没有草稿或未就绪时返回 undefined。 */
export function selectDraft(state: StagesState, key: string): TransferDraft | undefined {
  if (state.status !== "active") return undefined

  const entry = state.sessions.get(key)

  return entry ? (shownSnapshot(entry)?.draft ?? undefined) : undefined
}

/** 侧栏页签读的完整视图状态。 */
export function selectView(state: StagesState, key: string): SessionView {
  if (state.status !== "active") return { status: "failed" }

  const entry = state.sessions.get(key)

  if (!entry) return { status: "loading" }
  if (entry.status === "live") return { status: "ready", queue: entry.queue, revalidating: false }
  if (entry.status === "stale") return { status: "ready", queue: entry.queue, revalidating: true }
  if (entry.status === "loading") {
    return entry.cached !== undefined
      ? { status: "ready", queue: entry.cached.queue, revalidating: true }
      : { status: "loading" }
  }
  if (entry.status === "retrying") return { status: "loading" }

  return { status: "failed" }
}

/** 该会话是否有正在执行的动作。 */
export function selectBusy(state: StagesState, key: string): boolean {
  return state.status === "active" && state.actions.has(key)
}

/** 该会话当前正在执行的动作种类。 */
export function selectAction(state: StagesState, key: string): StagesAction["type"] | undefined {
  return state.status === "active" ? state.actions.get(key)?.action.type : undefined
}

function attach(state: Active, event: Extract<StagesEvent, { type: "target.attached" }>): StagesTransition {
  if (state.target?.key === event.key && state.target.directory === event.directory) return { state, effects: [] }

  const left = leave(state)
  const previous = left.state.sessions.get(event.key)
  const subscription = left.state.issued + 1
  const attempt = subscription + 1

  const target: StagesTarget = {
    subscription,
    key: event.key,
    serverID: event.serverID,
    sessionID: event.sessionID,
    directory: event.directory,
  }

  const entry: QueueEntry = {
    status: "loading",
    attempt,
    retries: 0,
    cached: previous?.status === "stale" ? { queue: previous.queue, draft: previous.draft } : undefined,
  }

  return {
    state: { ...put(left.state, event.key, entry), issued: attempt, target },
    effects: [...left.effects, { type: "subscribe", subscription, serverID: event.serverID }, fetchEffect(attempt, target)],
  }
}

function leave(state: Active): ActiveTransition {
  const target = state.target

  if (!target) return { state, effects: [] }

  const entry = state.sessions.get(target.key)
  const sessions = new Map(state.sessions)
  const value = entry ? shownSnapshot(entry) : undefined

  if (value !== undefined) sessions.set(target.key, { status: "stale", queue: value.queue, draft: value.draft })
  else sessions.delete(target.key)

  return {
    state: { ...state, target: undefined, sessions },
    effects: [
      { type: "unsubscribe", subscription: target.subscription },
      ...(entry?.status === "loading" || entry?.status === "retrying"
        ? [{ type: "cancel" as const, attempt: entry.attempt }]
        : []),
    ],
  }
}

function changed(
  state: Active,
  subscription: number,
  key: string,
  queue: Queue | null,
  draft: TransferDraft | null,
): StagesTransition {
  if (state.target?.subscription !== subscription) return { state, effects: [] }

  const entry = state.sessions.get(key)

  if (key === state.target.key) {
    return {
      state: put(state, key, { status: "live", queue, draft }),
      effects:
        entry?.status === "loading" || entry?.status === "retrying" ? [{ type: "cancel", attempt: entry.attempt }] : [],
    }
  }

  if (!entry) return { state, effects: [] }

  return { state: put(state, key, { status: "stale", queue, draft }), effects: [] }
}

function snapshotFailed(state: Active, attempt: number): StagesTransition {
  const entry = loading(state, attempt)

  if (!entry) return { state, effects: [] }

  const delay = RETRY_DELAYS[entry.retries]

  if (delay === undefined) return { state: put(state, entry.key, { status: "failed" }), effects: [] }

  const next = state.issued + 1

  return {
    state: {
      ...put(state, entry.key, { status: "retrying", attempt: next, retries: entry.retries + 1 }),
      issued: next,
    },
    effects: [{ type: "schedule-retry", attempt: next, delay }],
  }
}

function refresh(state: Active, key: string): StagesTransition {
  const target = state.target

  if (!target || target.key !== key) return { state, effects: [] }

  const current = state.sessions.get(key)

  if (current?.status === "loading") return { state, effects: [] }

  const attempt = state.issued + 1
  const cancel: StagesEffect[] = current?.status === "retrying" ? [{ type: "cancel", attempt: current.attempt }] : []
  const cached = current ? shownSnapshot(current) : undefined

  return {
    state: {
      ...put(state, key, { status: "loading", attempt, retries: 0, cached }),
      issued: attempt,
    },
    effects: [...cancel, fetchEffect(attempt, target)],
  }
}

function actionSucceeded(
  state: Active,
  event: Extract<StagesEvent, { type: "action.succeeded" }>,
): StagesTransition {
  const { key, attempt } = event

  if (state.actions.get(key)?.attempt !== attempt) return { state, effects: [] }

  const actions = new Map(state.actions)
  actions.delete(key)

  const current = state.sessions.get(key)
  const cancel: StagesEffect[] =
    current?.status === "loading" || current?.status === "retrying" ? [{ type: "cancel", attempt: current.attempt }] : []
  const previous = current ? shownSnapshot(current) : undefined
  const snapshot: Snapshot = {
    queue: event.queue !== undefined ? event.queue : (previous?.queue ?? null),
    draft: event.draft !== undefined ? event.draft : (previous?.draft ?? null),
  }
  const nextEntry: QueueEntry =
    state.target?.key === key
      ? { status: "live", queue: snapshot.queue, draft: snapshot.draft }
      : { status: "stale", queue: snapshot.queue, draft: snapshot.draft }
  const open: StagesEffect[] =
    event.targetSessionID && state.target
      ? [{ type: "open-session", serverID: state.target.serverID, sessionID: event.targetSessionID }]
      : []

  return {
    state: { ...put(state, key, nextEntry), actions },
    effects: [...cancel, ...open],
  }
}

function prune(state: Active, keep: ReadonlySet<string>): StagesTransition {
  const kept = (key: string) => keep.has(key) || key === state.target?.key
  const dropped = [...state.actions].filter(([key]) => !kept(key))

  if (dropped.length === 0 && [...state.sessions.keys()].every(kept)) return { state, effects: [] }

  return {
    state: {
      ...state,
      sessions: new Map([...state.sessions].filter(([key]) => kept(key))),
      actions: new Map([...state.actions].filter(([key]) => kept(key))),
    },
    effects: dropped.map(([, item]) => ({ type: "cancel", attempt: item.attempt })),
  }
}

function loading(state: Active, attempt: number) {
  const key = state.target?.key
  const entry = key ? state.sessions.get(key) : undefined

  if (!key || entry?.status !== "loading" || entry.attempt !== attempt) return undefined

  return { key, retries: entry.retries }
}

function fetchEffect(attempt: number, target: StagesTarget): StagesEffect {
  return {
    type: "fetch",
    attempt,
    serverID: target.serverID,
    sessionID: target.sessionID,
    directory: target.directory,
  }
}

function shownSnapshot(entry: QueueEntry): Snapshot | undefined {
  if (entry.status === "live" || entry.status === "stale") return { queue: entry.queue, draft: entry.draft }
  if (entry.status === "loading") return entry.cached

  return undefined
}

function put(state: Active, key: string, entry: QueueEntry): Active {
  return { ...state, sessions: new Map(state.sessions).set(key, entry) }
}
