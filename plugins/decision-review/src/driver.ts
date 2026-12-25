// decision-review 服务端驱动：每一步都按会话串行、读快照、落盘并通知界面。
//
// 一次分析在旁路分支会话里跑两步：先写决策记录，再在同一条分支里把记录复盘成改进报告。
// 驱动本身不依赖插件 SDK，只通过 session / fork / storage 端口工作；网络 fork 适配器与 SDK 在 index.ts 接入。
import { parseDecisionRecord, parseReport } from "./parse"
import { discussionPrompt, reflectPrompt, showMeYourWorkPrompt } from "./prompts"
import * as store from "./store"
import type {
  ActiveRun,
  DiscussAnswer,
  Failure,
  FailureCode,
  ForkAdapter,
  ForkResult,
  ReviewAnswer,
  ReviewSessionPort,
  Snapshot,
  StoredReview,
} from "./types"

const POLL_INTERVAL_MS = 500
const TURN_TIMEOUT_MS = 30 * 60_000

export type ReviewDriverPorts = {
  /** 这个插件实例所属的工作目录；讨论会话创建在这里，启动与 get 的过期回收也只处理这个目录。 */
  readonly directory: string
  readonly io: store.ReviewIO
  readonly session: ReviewSessionPort
  readonly fork: ForkAdapter
  /** 快照落盘或变化后通知界面；失败只记录，不影响状态推进。 */
  readonly notify?: (snapshot: Snapshot) => Promise<void> | void
  readonly log?: (where: string, detail: string) => void
}

export interface ReviewDriver {
  get(input: unknown): Promise<ReviewAnswer>
  start(input: unknown): Promise<ReviewAnswer>
  cancel(input: unknown): Promise<ReviewAnswer>
  discuss(input: unknown): Promise<DiscussAnswer>
  readResult(sessionID: string): Promise<StoredReview | undefined>
  /** 启动清理：把本目录下已落盘但本实例没有活动驱动的 running 快照记为失败，其它目录不动。 */
  reconcileStale(): Promise<void>
  /** 源会话被删除：中止并清理本实例的活动运行，删掉本目录的存储快照；其它目录或空 id 不动。 */
  forgetSession(sessionID: string): Promise<void>
  /** 插件卸载或热重载：中止本实例所有活动运行并中断它们的分支会话，已落盘的 running 交给下次启动回收。 */
  dispose(): void
}

type LiveRun = {
  readonly attempt: number
  readonly controller: AbortController
  readonly branchSessionID: string
}

type TurnOutcome = "succeeded" | "failed" | "interrupted"

class ReviewFailure extends Error {
  constructor(
    readonly code: Exclude<FailureCode, "fork" | "stale" | "unknown">,
    message: string,
    readonly detail?: string,
  ) {
    super(message)
    this.name = "ReviewFailure"
  }
}

class AbortedRun extends Error {}

const INVALID: ReviewAnswer = { ok: false, code: "invalid", detail: "sessionID is required" }

const INVALID_DISCUSS: DiscussAnswer = { ok: false, code: "invalid", detail: "sessionID is required" }

const forkFailure = (detail: string | undefined): Failure => ({
  code: "fork",
  message: "could not create a branch session for the decision review",
  ...(detail ? { detail } : {}),
})

export function createReviewDriver(ports: ReviewDriverPorts): ReviewDriver {
  const { io, directory, session, fork } = ports
  const log = ports.log ?? (() => {})

  /** 每个会话一条链：读-改-写、启动、取消与流水线提交依次进行，迟到结果不会插在中间。 */
  const chains = new Map<string, Promise<void>>()
  const serial = <T>(sessionID: string, work: () => Promise<T>): Promise<T> => {
    const run = (chains.get(sessionID) ?? Promise.resolve()).then(work, work)
    const settled = run.then(
      () => undefined,
      () => undefined,
    )
    chains.set(sessionID, settled)
    void settled.then(() => {
      if (chains.get(sessionID) === settled) chains.delete(sessionID)
    })
    return run
  }

  const live = new Map<string, LiveRun>()
  const forgotten = new Set<string>()
  let attemptSeed = 0

  const rememberForgotten = (sessionID: string) => {
    forgotten.delete(sessionID)
    forgotten.add(sessionID)
    if (forgotten.size <= 512) return
    const oldest = forgotten.values().next().value
    if (oldest !== undefined) forgotten.delete(oldest)
  }

  const publish = async (snapshot: Snapshot) => {
    try {
      await ports.notify?.(snapshot)
    } catch (error) {
      log("could not notify the window", describe(error))
    }
  }

  const ownedByThisDirectory = (snapshot: Snapshot): boolean => {
    if (snapshot.directory === undefined) return true
    return sameDirectory(snapshot.directory, directory)
  }

  const freshSnapshot = (sessionID: string, now: number): Snapshot => ({
    sessionID,
    directory,
    updatedAt: now,
  })

  const isCurrent = (sessionID: string, attempt: number, signal: AbortSignal): boolean => {
    if (signal.aborted) return false
    const active = live.get(sessionID)
    return active !== undefined && active.attempt === attempt && !active.controller.signal.aborted
  }

  const commitFailure = (sessionID: string, attempt: number, signal: AbortSignal, failure: Failure) =>
    serial(sessionID, async () => {
      if (!isCurrent(sessionID, attempt, signal)) return
      const current = await store.load(io, sessionID)
      if (!current?.run || current.run.attempt !== attempt) return

      const run = current.run
      const next: Snapshot = {
        sessionID,
        ...(current.directory !== undefined ? { directory: current.directory } : {}),
        updatedAt: Date.now(),
        ...(current.result ? { result: current.result } : {}),
        error: {
          code: failure.code,
          step: run.step,
          branchSessionID: run.branchSessionID,
          message: failure.message,
          ...(failure.detail ? { detail: failure.detail } : {}),
        },
      }
      await store.save(io, next)
      const active = live.get(sessionID)
      if (active && active.attempt === attempt) live.delete(sessionID)
      await publish(next)
    })

  const promptStep = async (
    branchSessionID: string,
    text: string,
    step: "decisions" | "reflect",
    signal: AbortSignal,
  ) => {
    if (signal.aborted) throw new AbortedRun()
    await session.prompt(
      {
        sessionID: branchSessionID,
        text,
        delivery: "steer",
        resume: true,
        metadata: { source: "decision-review", step },
      },
      { signal },
    )
  }

  const baselineIdle = async (sessionID: string, signal: AbortSignal): Promise<number> => {
    const info = await session.get({ sessionID }, { signal })
    return idleOf(info) ?? 0
  }

  const waitForTurn = async (
    branchSessionID: string,
    baseline: number,
    label: string,
    deadline: number,
    signal: AbortSignal,
  ): Promise<TurnOutcome> => {
    for (;;) {
      if (signal.aborted) throw new AbortedRun()
      if (Date.now() >= deadline) {
        throw new ReviewFailure("timeout", `the ${label} timed out after ${TURN_TIMEOUT_MS}ms`)
      }
      const info = await session.get({ sessionID: branchSessionID }, { signal })
      if (signal.aborted) throw new AbortedRun()
      const idle = idleOf(info)
      const busy = busyOf(info)
      const outcome = outcomeOf(info)
      if (idle !== undefined && idle > baseline && (busy === undefined || idle >= busy) && outcome !== undefined) {
        return outcome
      }
      const remaining = deadline - Date.now()
      await sleep(Math.min(POLL_INTERVAL_MS, Math.max(1, remaining)), signal)
    }
  }

  const runStep = async (
    branchSessionID: string,
    text: string,
    step: "decisions" | "reflect",
    label: string,
    signal: AbortSignal,
  ): Promise<string> => {
    const deadline = Date.now() + TURN_TIMEOUT_MS
    const baseline = await baselineIdle(branchSessionID, signal)
    await promptStep(branchSessionID, text, step, signal)
    const outcome = await waitForTurn(branchSessionID, baseline, label, deadline, signal)
    if (outcome === "failed") {
      throw new ReviewFailure("step-failed", `the ${label} failed`, "the model turn ended with outcome failed")
    }
    if (outcome === "interrupted") {
      throw new ReviewFailure(
        "step-failed",
        `the ${label} was interrupted`,
        "the model turn ended with outcome interrupted",
      )
    }
    if (signal.aborted) throw new AbortedRun()
    const messages = await session.context({ sessionID: branchSessionID }, { signal })
    if (signal.aborted) throw new AbortedRun()
    const textReply = lastAssistantText(messages)
    if (textReply === undefined) {
      throw new ReviewFailure("no-text", `the ${label} returned no assistant text`)
    }
    return textReply
  }

  const runPipeline = async (
    sessionID: string,
    attempt: number,
    branchSessionID: string,
    signal: AbortSignal,
    startedAt: number,
    locale: string | undefined,
  ): Promise<void> => {
    try {
      const decisionText = await runStep(
        branchSessionID,
        showMeYourWorkPrompt(locale),
        "decisions",
        "decision record step",
        signal,
      )
      const decision = parseDecisionRecord(decisionText)
      if (!decision.ok) {
        throw new ReviewFailure("parse", "could not read the decision record", decision.error)
      }

      const advanced = await serial(sessionID, async () => {
        if (!isCurrent(sessionID, attempt, signal)) return false
        const current = await store.load(io, sessionID)
        if (!current?.run || current.run.attempt !== attempt) return false
        const next: Snapshot = {
          sessionID,
          ...(current.directory !== undefined ? { directory: current.directory } : {}),
          updatedAt: Date.now(),
          ...(current.result ? { result: current.result } : {}),
          run: { ...current.run, step: 1 },
        }
        await store.save(io, next)
        await publish(next)
        return true
      })
      if (!advanced) return

      const reportText = await runStep(branchSessionID, reflectPrompt(locale), "reflect", "reflect step", signal)
      const report = parseReport(reportText)
      if (!report.ok) {
        throw new ReviewFailure("parse", "could not read the review report", report.error)
      }

      await serial(sessionID, async () => {
        if (!isCurrent(sessionID, attempt, signal)) return
        const current = await store.load(io, sessionID)
        if (!current?.run || current.run.attempt !== attempt) return

        const now = Date.now()
        const result: StoredReview = {
          sessionID,
          analyzedAt: now,
          durationSeconds: Math.max(0, Math.round((now - startedAt) / 100) / 10),
          branchSessionID,
          reviewedBy: decision.value.reviewedBy,
          audit: decision.value.audit,
          attention: decision.value.attention,
          rows: decision.value.rows,
          report: report.value,
        }
        const next: Snapshot = {
          sessionID,
          ...(current.directory !== undefined ? { directory: current.directory } : {}),
          updatedAt: now,
          result,
        }
        await store.save(io, next)
        const active = live.get(sessionID)
        if (active && active.attempt === attempt) live.delete(sessionID)
        await publish(next)
      })
    } catch (error) {
      if (signal.aborted || error instanceof AbortedRun) return
      const failure = failureOf(error)
      try {
        await commitFailure(sessionID, attempt, signal, failure)
      } catch (commitError) {
        log("saving pipeline failure", describe(commitError))
      }
    } finally {
      const active = live.get(sessionID)
      if (active && active.attempt === attempt) live.delete(sessionID)
    }
  }

  const startFailure = async (
    sessionID: string,
    existing: Snapshot | undefined,
    failure: Failure,
  ): Promise<ReviewAnswer> => {
    const next: Snapshot = {
      sessionID,
      directory,
      updatedAt: Date.now(),
      ...(existing?.result ? { result: existing.result } : {}),
      error: failure,
    }
    try {
      await store.save(io, next)
      await publish(next)
      return { ok: false, code: "start-failed", detail: detailOf(failure), snapshot: next }
    } catch (error) {
      return { ok: false, code: "start-failed", detail: `${detailOf(failure)}; ${describe(error)}` }
    }
  }

  const get = async (input: unknown): Promise<ReviewAnswer> => {
    const sessionID = sessionOf(input)
    if (!sessionID) return INVALID
    try {
      return await serial(sessionID, async () => {
        const snapshot = await store.load(io, sessionID)
        if (!snapshot) return { ok: true, snapshot: freshSnapshot(sessionID, Date.now()) }
        if (snapshot.run && ownedByThisDirectory(snapshot)) {
          const active = live.get(sessionID)
          const alive =
            active !== undefined && active.attempt === snapshot.run.attempt && !active.controller.signal.aborted
          if (!alive) {
            const next = store.markStale(snapshot, Date.now())
            await store.save(io, next)
            await publish(next)
            return { ok: true, snapshot: next }
          }
        }
        return { ok: true, snapshot }
      })
    } catch (error) {
      return { ok: false, code: "internal", detail: describe(error) }
    }
  }

  const start = async (input: unknown): Promise<ReviewAnswer> => {
    const sessionID = sessionOf(input)
    if (!sessionID) return INVALID
    const locale = localeOf(input)
    try {
      return await serial(sessionID, async (): Promise<ReviewAnswer> => {
        if (forgotten.has(sessionID)) {
          return { ok: false, code: "start-failed", detail: "the session was deleted" }
        }
        const existing = await store.load(io, sessionID)
        if (live.has(sessionID) || existing?.run) {
          return {
            ok: false,
            code: "already-running",
            detail: "a decision review is already running for this session",
          }
        }

        const controller = new AbortController()
        let forked: ForkResult
        try {
          forked = await fork.fork({ sessionID }, { signal: controller.signal })
        } catch (error) {
          return startFailure(sessionID, existing, forkFailure(describe(error)))
        }

        const problem = forkProblem(forked, sessionID)
        if (problem) {
          if (typeof forked?.sessionID === "string" && forked.sessionID !== "" && forked.sessionID !== sessionID) {
            await Promise.resolve(session.remove({ sessionID: forked.sessionID })).catch((error) =>
              log("cleaning up invalid fork session", describe(error)),
            )
          }
          return startFailure(sessionID, existing, forkFailure(problem))
        }

        const branchSessionID = forked.sessionID
        // fork 校验通过后立刻归档新分支，避免它出现在用户的会话列表；归档失败只记录，不阻断分析。
        try {
          await session.archive({ sessionID: branchSessionID }, { signal: controller.signal })
        } catch (error) {
          log("archiving branch session", describe(error))
        }
        const now = Date.now()
        const attempt = ++attemptSeed
        const run: ActiveRun = { attempt, step: 0, startedAt: now, branchSessionID }
        const snapshot: Snapshot = {
          sessionID,
          directory,
          updatedAt: now,
          ...(existing?.result ? { result: existing.result } : {}),
          run,
        }
        try {
          await store.save(io, snapshot)
        } catch (error) {
          await Promise.resolve(session.remove({ sessionID: branchSessionID })).catch(() => undefined)
          return { ok: false, code: "internal", detail: `could not save the decision review state: ${describe(error)}` }
        }
        live.set(sessionID, { attempt, controller, branchSessionID })
        await publish(snapshot)
        void runPipeline(sessionID, attempt, branchSessionID, controller.signal, now, locale)
        return { ok: true, snapshot }
      })
    } catch (error) {
      return { ok: false, code: "internal", detail: describe(error) }
    }
  }

  const cancel = async (input: unknown): Promise<ReviewAnswer> => {
    const sessionID = sessionOf(input)
    if (!sessionID) return INVALID
    try {
      return await serial(sessionID, async (): Promise<ReviewAnswer> => {
        const active = live.get(sessionID)
        if (active) {
          live.delete(sessionID)
          active.controller.abort()
        }
        const persisted = await store.load(io, sessionID)
        const branchSessionID = active?.branchSessionID ?? persisted?.run?.branchSessionID
        if (branchSessionID) {
          await Promise.resolve(session.interrupt({ sessionID: branchSessionID })).catch((error) =>
            log("interrupting branch session", describe(error)),
          )
        }

        if (!active && !persisted?.run) {
          return { ok: true, snapshot: persisted ?? freshSnapshot(sessionID, Date.now()) }
        }

        const next: Snapshot = {
          sessionID,
          directory: persisted?.directory ?? directory,
          updatedAt: Date.now(),
          ...(persisted?.result ? { result: persisted.result } : {}),
        }
        await store.save(io, next)
        await publish(next)
        return { ok: true, snapshot: next }
      })
    } catch (error) {
      return { ok: false, code: "internal", detail: describe(error) }
    }
  }

  const discuss = async (input: unknown): Promise<DiscussAnswer> => {
    const sessionID = sessionOf(input)
    if (!sessionID) return INVALID_DISCUSS
    const locale = localeOf(input)
    try {
      const snapshot = await serial(sessionID, () => store.load(io, sessionID))
      if (!snapshot?.result) {
        return {
          ok: false,
          code: "no-result",
          detail: "no decision review result is saved for this session",
        }
      }

      let created: { readonly id: string }
      try {
        created = await session.create({
          title: discussionTitle(sessionID, locale),
          location: { directory },
          metadata: { source: "decision-review", kind: "discuss", sourceSessionID: sessionID },
        })
      } catch (error) {
        return {
          ok: false,
          code: "discuss-failed",
          detail: `could not create the discussion session: ${describe(error)}`,
        }
      }
      const newSessionID = typeof created?.id === "string" ? created.id.trim() : ""
      if (!newSessionID) {
        return { ok: false, code: "discuss-failed", detail: "the new discussion session has no id" }
      }

      try {
        await session.prompt({
          sessionID: newSessionID,
          text: discussionPrompt(sessionID, locale),
          delivery: "steer",
          resume: true,
          metadata: { source: "decision-review", kind: "discuss", sourceSessionID: sessionID },
        })
      } catch (error) {
        const cleanupError = await Promise.resolve(session.remove({ sessionID: newSessionID })).then(
          () => undefined,
          (removeError) => describe(removeError),
        )
        return {
          ok: false,
          code: "discuss-failed",
          detail: `could not start the discussion session: ${describe(error)}${cleanupError ? `; cleanup failed: ${cleanupError}` : ""}`,
        }
      }
      return { ok: true, sessionID: newSessionID }
    } catch (error) {
      return { ok: false, code: "internal", detail: describe(error) }
    }
  }

  const readResult = async (sessionID: string): Promise<StoredReview | undefined> => {
    if (!sessionID.trim()) return undefined
    const snapshot = await store.load(io, sessionID)
    return snapshot?.result
  }

  const dispose = () => {
    const activeRuns = [...live.values()]
    live.clear()
    for (const active of activeRuns) {
      active.controller.abort()
      void Promise.resolve(session.interrupt({ sessionID: active.branchSessionID })).catch((error) =>
        log("interrupting branch session on dispose", describe(error)),
      )
    }
  }

  const reconcileStale = async (): Promise<void> => {
    let snapshots: Snapshot[]
    try {
      snapshots = await store.list(io)
    } catch (error) {
      log("reading stored decision reviews", describe(error))
      return
    }
    for (const snapshot of snapshots) {
      if (!snapshot.run) continue
      if (!ownedByThisDirectory(snapshot)) continue
      await serial(snapshot.sessionID, async () => {
        if (live.has(snapshot.sessionID)) return
        const current = await store.load(io, snapshot.sessionID)
        if (!current?.run || !ownedByThisDirectory(current)) return
        const next = store.markStale(current, Date.now())
        await store.save(io, next)
        await publish(next)
      }).catch((error) => log("reconciling stale decision review", describe(error)))
    }
  }

  const forgetSession = (sessionID: string): Promise<void> => {
    const id = sessionID.trim()
    if (!id) return Promise.resolve()
    return serial(id, async () => {
      rememberForgotten(id)
      const snapshot = await store.load(io, id)
      if (snapshot && !ownedByThisDirectory(snapshot)) return

      const active = live.get(id)
      if (active) {
        live.delete(id)
        active.controller.abort()
        void Promise.resolve(session.interrupt({ sessionID: active.branchSessionID })).catch((error) =>
          log("interrupting branch session on forget", describe(error)),
        )
      }

      const branches = new Set<string>()
      if (active?.branchSessionID) branches.add(active.branchSessionID)
      if (snapshot?.result?.branchSessionID) branches.add(snapshot.result.branchSessionID)
      if (snapshot?.run?.branchSessionID) branches.add(snapshot.run.branchSessionID)
      if (snapshot?.error?.branchSessionID) branches.add(snapshot.error.branchSessionID)

      await store.remove(io, id)

      for (const branch of branches) {
        if (!branch || branch === id) continue
        await Promise.resolve(session.remove({ sessionID: branch })).catch((error) =>
          log("removing branch session on forget", describe(error)),
        )
      }
    })
  }

  return { get, start, cancel, discuss, readResult, reconcileStale, forgetSession, dispose }
}

export function discussionTitle(sourceSessionID: string, locale?: string): string {
  const tag = (locale ?? "").trim().toLowerCase().replaceAll("_", "-")
  if (/^zh(?:$|-(?:cn|sg|hans)(?:-|$))/.test(tag)) return `决策复盘讨论 (${sourceSessionID})`
  if (/^zh(?:-|$)/.test(tag)) return `決策復盤討論 (${sourceSessionID})`
  return `Decision review discussion (${sourceSessionID})`
}

function sessionOf(input: unknown): string | undefined {
  if (typeof input !== "object" || input === null) return undefined
  const value = (input as { readonly sessionID?: unknown }).sessionID
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined
}

function localeOf(input: unknown): string | undefined {
  if (typeof input !== "object" || input === null) return undefined
  const value = (input as { readonly locale?: unknown }).locale
  return typeof value === "string" && value.trim() !== "" ? clip(value.trim(), 64) : undefined
}

function forkProblem(forked: ForkResult | undefined, sourceSessionID: string): string | undefined {
  if (!forked || typeof forked.sessionID !== "string" || forked.sessionID.trim() === "") {
    return "session.fork response is missing the new session id"
  }
  if (forked.sessionID === sourceSessionID) {
    return "session.fork returned the source session instead of a branch"
  }
  if (forked.parentID) {
    return "session.fork returned a session with parentID; a whole-session fork must be top-level"
  }
  if (!forked.fork || forked.fork.sessionID !== sourceSessionID) {
    return "session.fork did not return a fork of the expected source session"
  }
  return undefined
}

function sameDirectory(left: string, right: string): boolean {
  const normalize = (value: string) => value.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase()
  return normalize(left) === normalize(right)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function field(value: unknown, name: string): unknown {
  return isRecord(value) ? value[name] : undefined
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}

function idleOf(info: unknown): number | undefined {
  return finiteNumber(field(field(info, "time"), "idle"))
}

function busyOf(info: unknown): number | undefined {
  return finiteNumber(field(field(info, "time"), "busy"))
}

function outcomeOf(info: unknown): TurnOutcome | undefined {
  const outcome = field(info, "outcome")
  return outcome === "succeeded" || outcome === "failed" || outcome === "interrupted" ? outcome : undefined
}

function lastAssistantText(messages: readonly unknown[]): string | undefined {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]
    if (!isRecord(message) || message.type !== "assistant" || !Array.isArray(message.content)) continue
    const texts = message.content.flatMap((part) => {
      if (!isRecord(part) || part.type !== "text" || typeof part.text !== "string" || part.text.length === 0) {
        return []
      }
      return [part.text]
    })
    const joined = texts.join("\n\n").trim()
    if (joined) return joined
  }
  return undefined
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new AbortedRun())
      return
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    const onAbort = () => {
      if (timer !== undefined) clearTimeout(timer)
      reject(new AbortedRun())
    }
    timer = setTimeout(
      () => {
        signal.removeEventListener("abort", onAbort)
        resolve()
      },
      Math.max(1, ms),
    )
    signal.addEventListener("abort", onAbort, { once: true })
  })
}

function failureOf(error: unknown): Failure {
  if (error instanceof ReviewFailure) {
    return {
      code: error.code,
      message: clip(error.message, 300),
      ...(error.detail ? { detail: clip(error.detail, 1_000) } : {}),
    }
  }
  const message = error instanceof Error ? error.message : String(error)
  return { code: "unknown", message: clip(message.trim() || "decision review failed", 300) }
}

function detailOf(failure: Failure): string {
  return failure.detail ? `${failure.message}: ${failure.detail}` : failure.message
}

function describe(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return clip(message.trim() || "unknown error", 300)
}

function clip(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`
}
