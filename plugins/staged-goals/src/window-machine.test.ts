import { describe, expect, test } from "bun:test"
import { decodeActionResult, decodeDraftActionResult, decodeDraftOptions, decodeQueue, decodeSnapshot } from "./codec"
import {
  createStagesState,
  selectAction,
  selectBusy,
  selectDraft,
  selectQueue,
  selectView,
  transitionStages,
  type StagesEffect,
  type StagesEvent,
  type StagesState,
} from "./window-machine"
import type { Queue } from "./stages"
import type { TransferDraft } from "./transfer"

const SAMPLE: Queue = {
  sessionID: "ses-1",
  directory: "/repo",
  objective: "完成整套改造",
  status: "running",
  planID: "p-1",
  createdAt: 100,
  updatedAt: 200,
  stages: [
    { id: "s1", objective: "先打基础", status: "active", live: { status: "active", rounds: 1, maxRounds: 50 } },
    { id: "s2", objective: "再补测试", status: "pending" },
  ],
}

const DRAFT: TransferDraft = {
  sessionID: "ses-1",
  directory: "/repo",
  objective: "完成整套改造",
  brief: "## 背景\n已有结论",
  stages: [
    { id: "s1", objective: "理解上下文并核对事实" },
    { id: "s2", objective: "实现改动并验证" },
  ],
  confirmAfterOpening: true,
  createdAt: 100,
  updatedAt: 200,
}

const KEY_A = "sidecar\nses-1"
const KEY_B = "sidecar\nses-2"

function step(state: StagesState, event: StagesEvent) {
  return transitionStages(state, event)
}

function findEffect<T extends StagesEffect["type"]>(
  effects: readonly StagesEffect[],
  type: T,
): Extract<StagesEffect, { type: T }> {
  const found = effects.find((item): item is Extract<StagesEffect, { type: T }> => item.type === type)

  if (!found) throw new Error(`expected effect ${type}`)

  return found
}

describe("窗口状态机", () => {
  test("挂载会话后订阅并拉取快照，加载完成即进入 ready", () => {
    const attached = step(createStagesState(), {
      type: "target.attached",
      key: KEY_A,
      serverID: "sidecar",
      sessionID: "ses-1",
      directory: "/repo",
    })

    expect(selectView(attached.state, KEY_A)).toEqual({ status: "loading" })
    expect(selectQueue(attached.state, KEY_A)).toBeUndefined()

    const sub = findEffect(attached.effects, "subscribe")
    const fetch = findEffect(attached.effects, "fetch")

    expect(sub.serverID).toBe("sidecar")
    expect(fetch).toMatchObject({ sessionID: "ses-1", directory: "/repo" })

    const loaded = step(attached.state, { type: "snapshot.loaded", attempt: fetch.attempt, queue: SAMPLE })

    expect(selectView(loaded.state, KEY_A)).toEqual({ status: "ready", queue: SAMPLE, revalidating: false })
    expect(selectQueue(loaded.state, KEY_A)).toEqual(SAMPLE)
  })

  test("快照未返回前收到 changed 事件：立即生效并取消在途快照，迟到快照不回滚", () => {
    const attached = step(createStagesState(), {
      type: "target.attached",
      key: KEY_A,
      serverID: "sidecar",
      sessionID: "ses-1",
      directory: "/repo",
    })
    const sub = findEffect(attached.effects, "subscribe")
    const fetch = findEffect(attached.effects, "fetch")

    const pushed = step(attached.state, {
      type: "changed",
      subscription: sub.subscription,
      key: KEY_A,
      queue: SAMPLE,
    })

    expect(pushed.effects).toEqual([{ type: "cancel", attempt: fetch.attempt }])
    expect(selectQueue(pushed.state, KEY_A)).toEqual(SAMPLE)

    // 迟到的旧快照被忽略
    const stale = step(pushed.state, { type: "snapshot.loaded", attempt: fetch.attempt, queue: null })

    expect(stale.state).toBe(pushed.state)
    expect(selectQueue(stale.state, KEY_A)).toEqual(SAMPLE)
  })

  test("快照连续失败 4 次进入 failed，但收到 changed 或手动 refresh 能恢复", () => {
    let cur = step(createStagesState(), {
      type: "target.attached",
      key: KEY_A,
      serverID: "sidecar",
      sessionID: "ses-1",
      directory: "/repo",
    })
    let attempt = findEffect(cur.effects, "fetch").attempt

    // 3 次重试安排
    for (const expectedDelay of [1_000, 2_000, 4_000]) {
      cur = step(cur.state, { type: "snapshot.failed", attempt })
      const retry = findEffect(cur.effects, "schedule-retry")

      expect(retry.delay).toBe(expectedDelay)
      expect(selectView(cur.state, KEY_A)).toEqual({ status: "loading" })

      cur = step(cur.state, { type: "retry.due", attempt: retry.attempt })
      attempt = findEffect(cur.effects, "fetch").attempt
    }

    // 第 4 次失败耗尽重试，进入 failed
    cur = step(cur.state, { type: "snapshot.failed", attempt })
    expect(selectView(cur.state, KEY_A)).toEqual({ status: "failed" })

    // 手动刷新重新发起 fetch
    const refreshed = step(cur.state, { type: "refresh.requested", key: KEY_A })
    const refetch = findEffect(refreshed.effects, "fetch")

    expect(selectView(refreshed.state, KEY_A)).toEqual({ status: "loading" })

    const ok = step(refreshed.state, { type: "snapshot.loaded", attempt: refetch.attempt, queue: null })

    expect(selectView(ok.state, KEY_A)).toEqual({ status: "ready", queue: null, revalidating: false })
  })

  test("切走会话再切回时保留上次状态为 cached，重验期间不闪烁；关闭标签后清理", () => {
    const a1 = step(createStagesState(), {
      type: "target.attached",
      key: KEY_A,
      serverID: "sidecar",
      sessionID: "ses-1",
      directory: "/repo",
    })
    const aLoaded = step(a1.state, {
      type: "snapshot.loaded",
      attempt: findEffect(a1.effects, "fetch").attempt,
      queue: SAMPLE,
    })

    // 切到 B：A 变成 stale，且取消 A 的订阅
    const b1 = step(aLoaded.state, {
      type: "target.attached",
      key: KEY_B,
      serverID: "sidecar",
      sessionID: "ses-2",
      directory: "/repo",
    })

    expect(findEffect(b1.effects, "unsubscribe").subscription).toBe(findEffect(a1.effects, "subscribe").subscription)

    // 切回 A：loading 期间仍保留 SAMPLE，不闪空
    const a2 = step(b1.state, {
      type: "target.attached",
      key: KEY_A,
      serverID: "sidecar",
      sessionID: "ses-1",
      directory: "/repo",
    })

    expect(selectView(a2.state, KEY_A)).toEqual({ status: "ready", queue: SAMPLE, revalidating: true })
    expect(selectQueue(a2.state, KEY_A)).toEqual(SAMPLE)

    // prune 只保留 A，B 被清理
    const pruned = step(a2.state, { type: "sessions.pruned", keep: new Set([KEY_A]) })

    expect(selectView(pruned.state, KEY_B)).toEqual({ status: "loading" })
    expect(selectQueue(pruned.state, KEY_A)).toEqual(SAMPLE)
  })

  test("同一会话动作互斥；成功直接更新队列并取消在途旧快照，失败弹出 toast", () => {
    const attached = step(createStagesState(), {
      type: "target.attached",
      key: KEY_A,
      serverID: "sidecar",
      sessionID: "ses-1",
      directory: "/repo",
    })
    const fetchAttempt = findEffect(attached.effects, "fetch").attempt

    const req1 = step(attached.state, {
      type: "action.requested",
      key: KEY_A,
      serverID: "sidecar",
      sessionID: "ses-1",
      directory: "/repo",
      action: { type: "plan", objective: "做两步" },
    })

    expect(selectBusy(req1.state, KEY_A)).toBe(true)
    expect(selectAction(req1.state, KEY_A)).toBe("plan")

    const act1 = findEffect(req1.effects, "action")

    // 同会话重复提交被忽略
    const dup = step(req1.state, {
      type: "action.requested",
      key: KEY_A,
      serverID: "sidecar",
      sessionID: "ses-1",
      directory: "/repo",
      action: { type: "skip" },
    })

    expect(dup.state).toBe(req1.state)
    expect(dup.effects).toEqual([])

    // 动作成功：直写最新队列，同时取消之前在途的 snapshot fetch
    const done = step(req1.state, {
      type: "action.succeeded",
      key: KEY_A,
      attempt: act1.attempt,
      queue: SAMPLE,
    })

    expect(selectBusy(done.state, KEY_A)).toBe(false)
    expect(selectQueue(done.state, KEY_A)).toEqual(SAMPLE)
    expect(done.effects).toEqual([{ type: "cancel", attempt: fetchAttempt }])

    // 再发一个动作并失败：解除 busy 且触发 toast-error
    const req2 = step(done.state, {
      type: "action.requested",
      key: KEY_A,
      serverID: "sidecar",
      sessionID: "ses-1",
      directory: "/repo",
      action: { type: "resume" },
    })
    const act2 = findEffect(req2.effects, "action")

    const fail = step(req2.state, {
      type: "action.failed",
      key: KEY_A,
      attempt: act2.attempt,
      failure: { code: "goal-active", detail: "旧目标" },
    })

    expect(selectBusy(fail.state, KEY_A)).toBe(false)
    expect(fail.effects).toEqual([{ type: "toast-error", failure: { code: "goal-active", detail: "旧目标" } }])
  })

  test("快照与 changed 同时承载队列和草稿；派发成功产生打开新会话的效果", () => {
    const attached = step(createStagesState(), {
      type: "target.attached",
      key: KEY_A,
      serverID: "sidecar",
      sessionID: "ses-1",
      directory: "/repo",
    })
    const fetch = findEffect(attached.effects, "fetch")
    const loaded = step(attached.state, {
      type: "snapshot.loaded",
      attempt: fetch.attempt,
      queue: null,
      draft: DRAFT,
    })

    expect(selectQueue(loaded.state, KEY_A)).toBeUndefined()
    expect(selectDraft(loaded.state, KEY_A)).toEqual(DRAFT)

    const pushed = step(loaded.state, {
      type: "changed",
      subscription: findEffect(attached.effects, "subscribe").subscription,
      key: KEY_A,
      queue: null,
      draft: { ...DRAFT, dispatched: { sessionID: "ses-new", at: 300 } },
    })

    expect(selectDraft(pushed.state, KEY_A)?.dispatched?.sessionID).toBe("ses-new")

    const requested = step(loaded.state, {
      type: "action.requested",
      key: KEY_A,
      serverID: "sidecar",
      sessionID: "ses-1",
      directory: "/repo",
      action: { type: "dispatch", agent: "build", model: { id: "m1", providerID: "p1" } },
    })
    const action = findEffect(requested.effects, "action")
    const dispatched = step(requested.state, {
      type: "action.succeeded",
      key: KEY_A,
      attempt: action.attempt,
      draft: { ...DRAFT, dispatched: { sessionID: "ses-new", at: 300 } },
      targetSessionID: "ses-new",
    })

    expect(selectBusy(dispatched.state, KEY_A)).toBe(false)
    expect(dispatched.effects).toEqual([{ type: "open-session", serverID: "sidecar", sessionID: "ses-new" }])
  })

  test("disposed 时取消订阅、在途快照和全部动作，后续事件一律忽略", () => {
    const attached = step(createStagesState(), {
      type: "target.attached",
      key: KEY_A,
      serverID: "sidecar",
      sessionID: "ses-1",
      directory: "/repo",
    })
    const req = step(attached.state, {
      type: "action.requested",
      key: KEY_A,
      serverID: "sidecar",
      sessionID: "ses-1",
      directory: "/repo",
      action: { type: "stop" },
    })

    const disposed = step(req.state, { type: "disposed" })

    expect(disposed.state).toEqual({ status: "disposed" })
    expect(disposed.effects.map((item) => item.type).sort()).toEqual(["cancel", "cancel", "unsubscribe"])

    const after = step(disposed.state, { type: "refresh.requested", key: KEY_A })

    expect(after.state).toBe(disposed.state)
    expect(after.effects).toEqual([])
  })
})

describe("RPC 解码器", () => {
  test("decodeQueue 接受 null 和合法队列，拒绝残缺对象", () => {
    expect(decodeQueue(null)).toBeNull()
    expect(decodeQueue(SAMPLE)).toEqual(SAMPLE)
    expect(decodeQueue({ sessionID: "x" })).toBeUndefined()
    expect(decodeQueue("bad")).toBeUndefined()
  })

  test("decodeActionResult 收窄成功和失败应答", () => {
    expect(decodeActionResult({ ok: true, queue: null })).toEqual({ ok: true, queue: null })
    expect(decodeActionResult({ ok: true, queue: SAMPLE })).toEqual({ ok: true, queue: SAMPLE })
    expect(decodeActionResult({ ok: false, code: "goal-active", detail: "x" })).toEqual({
      ok: false,
      code: "goal-active",
      detail: "x",
    })
    expect(decodeActionResult({ ok: false, code: "weird" })).toEqual({ ok: false, code: "internal", detail: undefined })
    expect(decodeActionResult({ ok: true, queue: { bad: true } })).toEqual({ ok: false, code: "internal" })
  })

  test("decodeDraft / decodeSnapshot / decodeDraftActionResult / decodeDraftOptions 收窄交接计划数据", () => {
    expect(decodeSnapshot({ queue: null, draft: DRAFT })).toEqual({ queue: null, draft: DRAFT })
    expect(decodeSnapshot({ queue: SAMPLE, draft: null })).toEqual({ queue: SAMPLE, draft: null })
    expect(decodeSnapshot({ queue: null })).toBeUndefined()

    expect(decodeDraftActionResult({ ok: true, draft: DRAFT, targetSessionID: "ses-new" })).toEqual({
      ok: true,
      draft: DRAFT,
      targetSessionID: "ses-new",
    })
    expect(decodeDraftActionResult({ ok: true, draft: null })).toEqual({ ok: true, draft: null })
    expect(decodeDraftActionResult({ ok: true, draft: { bad: true } })).toEqual({ ok: false, code: "internal" })
    expect(decodeDraftActionResult({ ok: false, code: "already-dispatched", detail: "ses-new" })).toEqual({
      ok: false,
      code: "already-dispatched",
      detail: "ses-new",
    })

    expect(
      decodeDraftOptions({
        agents: [{ id: "build", name: "build" }, { id: "plan", name: "plan", model: { id: "m1", providerID: "p1" } }],
        models: [{ id: "m1", providerID: "p1", name: "Model 1", providerName: "Provider 1", variants: ["fast"] }],
        defaultModel: { id: "m1", providerID: "p1" },
      }),
    ).toEqual({
      agents: [{ id: "build", name: "build" }, { id: "plan", name: "plan", model: { id: "m1", providerID: "p1" } }],
      models: [{ id: "m1", providerID: "p1", name: "Model 1", providerName: "Provider 1", variants: ["fast"] }],
      defaultModel: { id: "m1", providerID: "p1" },
    })
    expect(decodeDraftOptions({ agents: "bad", models: [] })).toBeUndefined()
  })
})
