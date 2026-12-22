// shadow-clone 插件入口：把官方公开插件 SDK 接到 ShadowCloneStore / ShadowClonePrompt /
// ShadowCloneDelegation / ShadowCloneControl / ShadowCloneRpc 上。所有键都在 shadow-clone/<rootSessionID>/... 下。
// 不修改官方 OpenCode；fork 通过公开 HTTP API 桥接；subagent_fork 阻塞到 fork 完成；worktree 默认关闭。

import { Plugin } from "@opencode/plugin"
import { ShadowCloneCleanup } from "./src/cleanup"
import type { Coord } from "./src/coord"
import { coord } from "./src/coord"
import {
  ShadowCloneControl,
  type ShadowCloneControlSessionPort,
} from "./src/control"
import {
  createHttpForkAdapter,
  createForkToolDefinition,
  ShadowCloneDelegation,
  type DelegationSessionPort,
} from "./src/delegation"
import { ShadowCloneMailbox, type SessionEventLike } from "./src/mailbox"
import { ShadowCloneMembers, type SessionInfoLike, type SessionPort } from "./src/members"
import { ShadowCloneModeGate, type SessionActivityPort } from "./src/mode"
import { SHADOW_CLONE_POLICY_REVISION } from "./src/policy"
import { ShadowClonePrompt, type PromptEventLike } from "./src/prompt"
import { SHADOW_CLONE_POLICY_DELTA_PAYLOAD, ShadowCloneRpc } from "./src/rpc"
import { readInbox, rootPrefix, ShadowCloneStore, type StoragePort } from "./src/store"
import { describeError, shadowCloneErrorCode, ShadowCloneError, type ShadowCloneSnapshot } from "./src/types"
import { ShadowCloneForkWaiters } from "./src/waiters"
import { projectShadowCloneActivity, projectShadowCloneMembers, type WorkbenchInbox } from "./src/workbench"
import { ShadowCloneWorktree } from "./src/worktree"

type Json = Parameters<Plugin.Context["storage"]["set"]>[1]

const EVENT_TYPES = [
  "session.deleted",
  "session.execution.started",
  "session.execution.succeeded",
  "session.execution.failed",
  "session.execution.interrupted",
] as const

const HOUSEKEEPING_INTERVAL_MS = 30 * 60_000

export default Plugin.define({
  id: "shadow-clone",
  async setup(ctx) {
    const directory = ctx.location.directory
    const coordinator: Coord = coord("shadow-clone")
    const log = (where: string, detail: string) => console.error(`[shadow-clone] ${where}: ${detail}`)

    const io: StoragePort = {
      get: (key) => ctx.storage.get(key),
      set: async (key, value) => {
        await ctx.storage.set(key, value as Json)
      },
      remove: (key) => ctx.storage.remove(key),
      scan: (options) => ctx.storage.scan(options),
    }
    const store = new ShadowCloneStore(io, coordinator)
    const sessionPort: SessionPort = {
      get: (input, options) =>
        ctx.session.get(input, options) as Promise<SessionInfoLike>,
    }
    const activityPort: SessionActivityPort = {
      get: (input, options) =>
        ctx.session.get(input, options) as Promise<SessionInfoLike>,
      context: async (input, options) => {
        const messages = await ctx.session.context(input, options)
        return Array.isArray(messages) ? messages : []
      },
    }
    const sessionContext = async (
      input: { readonly sessionID: string },
      options?: { readonly signal?: AbortSignal },
    ): Promise<readonly unknown[]> => {
      const messages = await ctx.session.context(input as never, options)
      return Array.isArray(messages) ? messages : []
    }
    const controlSession: ShadowCloneControlSessionPort = {
      context: sessionContext,
      get: (input, options) => ctx.session.get(input, options),
    }
    const delegationSession: DelegationSessionPort = {
      prompt: (input, options) => ctx.session.prompt(input as never, options),
      synthetic: (input, options) => ctx.session.synthetic(input as never, options),
      get: (input, options) => ctx.session.get(input, options),
      context: sessionContext,
      remove: (input) => ctx.session.remove(input),
      update: (input) => ctx.session.update(input as never),
    }

    const members = new ShadowCloneMembers(store, sessionPort)
    const gate = new ShadowCloneModeGate(store, coordinator)
    const mailbox = new ShadowCloneMailbox(store, members, coordinator)
    const waiters = new ShadowCloneForkWaiters()
    const control = new ShadowCloneControl(members, mailbox, controlSession, waiters, (root) => emitChanged(root))
    let emitChanged: (rootSessionID: string) => Promise<void> = async () => {}
    // 把影分身模式镜像到官方会话 metadata，供其它服务端插件（如主动压缩）只读判断；
    // 只写根会话，fork 成员继承同一份 metadata 但 sessionID 与 rootSessionID 不同，不会收到再次 fork 的提醒。
    const publishedModes = new Map<string, boolean>()
    const publishModeMetadata = async (sessionID: string, enabled: boolean): Promise<void> => {
      if (publishedModes.get(sessionID) === enabled) return
      try {
        const info = (await sessionPort.get({ sessionID })) as { metadata?: unknown } | undefined
        const current =
          typeof info?.metadata === "object" && info.metadata !== null && !Array.isArray(info.metadata)
            ? ({ ...(info.metadata as Record<string, unknown>) } as Record<string, unknown>)
            : {}
        const existing = current.shadowClone
        if (
          typeof existing === "object" &&
          existing !== null &&
          !Array.isArray(existing) &&
          (existing as Record<string, unknown>).enabled === enabled &&
          (existing as Record<string, unknown>).rootSessionID === sessionID
        ) {
          publishedModes.set(sessionID, enabled)
          return
        }
        await ctx.session.update({
          sessionID,
          metadata: { ...current, shadowClone: { enabled, rootSessionID: sessionID } },
        } as never)
        publishedModes.set(sessionID, enabled)
      } catch (error) {
        log("publish session metadata", describeError(error))
      }
    }
    const prompt = new ShadowClonePrompt(
      members,
      gate,
      (rootSessionID) => {
        void emitChanged(rootSessionID).catch(() => undefined)
      },
      (rootSessionID, enabled) => {
        void publishModeMetadata(rootSessionID, enabled)
      },
    )
    const cleanup = new ShadowCloneCleanup(store, members, waiters, log)

    const options = (ctx.options ?? {}) as Record<string, unknown>
    const adapter = createHttpForkAdapter({
      ...(typeof options.serverUrl === "string" ? { baseUrl: options.serverUrl } : {}),
      ...(typeof options.authorization === "string" ? { authorization: options.authorization } : {}),
    })
    const delegation = new ShadowCloneDelegation({
      members,
      session: delegationSession,
      adapter,
      waiters,
      onChanged: (root) => emitChanged(root),
    })
    const worktree = new ShadowCloneWorktree(store)

    const listSessions = async (directoryValue: string): Promise<readonly SessionInfoLike[]> => {
      const api = ctx.session as unknown as {
        readonly list?: (input?: Record<string, unknown>) => Promise<unknown>
      }
      if (typeof api.list !== "function") return []
      try {
        const raw = await api.list({ directory: directoryValue, limit: 500 })
        if (Array.isArray(raw)) return raw as SessionInfoLike[]
        if (raw && typeof raw === "object" && Array.isArray((raw as { data?: unknown }).data)) {
          return (raw as { data: SessionInfoLike[] }).data
        }
      } catch {
        // Session listing is best-effort: explicit forks still render without discovered subagents.
      }
      return []
    }

    const snapshotFor = async (sessionID: string, signal?: AbortSignal): Promise<ShadowCloneSnapshot> => {
      const resolved = await members.resolve(sessionID, signal)
      const root = resolved.rootSessionID
      const mode = await gate.getMode(root)
      const started = await gate.detectStarted(root, activityPort, signal)
      const modeView = gate.modeView(mode, started)
      const worktrees = await worktree.list(root)
      if (!modeView.enabled) {
        return {
          sessionID,
          rootSessionID: root,
          mode: modeView,
          worktrees,
          members: [],
          activity: [],
          policyRevision: SHADOW_CLONE_POLICY_REVISION,
          changedAt: Date.now(),
        } satisfies ShadowCloneSnapshot
      }
      const membersRecord = await store.getMembers(root)
      const forks = Object.values(membersRecord.members)
      const rootInfo =
        resolved.sessionID === root
          ? resolved.session
          : await sessionPort.get({ sessionID: root }, signal ? { signal } : undefined).catch(() => undefined)
      const listed = await listSessions(rootInfo?.location?.directory ?? directory)
      const sessionMap = new Map<string, SessionInfoLike>()
      for (const item of listed) {
        if (typeof item.id === "string" && item.id) sessionMap.set(item.id, item)
      }
      const needed = new Set([root, ...forks.map((fork) => fork.childSessionID)])
      await Promise.all(
        [...needed].map(async (id) => {
          if (sessionMap.has(id)) return
          const info = await sessionPort
            .get({ sessionID: id }, signal ? { signal } : undefined)
            .catch(() => undefined)
          if (info) sessionMap.set(id, info)
        }),
      )
      const projectedMembers = projectShadowCloneMembers({
        rootSessionID: root,
        forks,
        sessions: [...sessionMap.values()],
      })
      const inboxes: WorkbenchInbox[] = []
      try {
        const prefix = `${rootPrefix(root)}inbox/`
        for (const entry of await store.scanAll(prefix)) {
          if (!entry.key.startsWith(prefix)) continue
          const target = entry.key.slice(prefix.length)
          if (!target || target.includes("/")) continue
          inboxes.push({ targetSessionID: target, inbox: readInbox(entry.value) })
        }
      } catch {
        // Activity is best-effort; the member tree still loads from member records.
      }
      const activity = projectShadowCloneActivity({ forks, inboxes, members: projectedMembers })
      return {
        sessionID,
        rootSessionID: root,
        mode: modeView,
        worktrees,
        members: projectedMembers,
        activity,
        policyRevision: SHADOW_CLONE_POLICY_REVISION,
        changedAt: Date.now(),
      } satisfies ShadowCloneSnapshot
    }

    const cleanups: Array<() => Promise<void> | void> = []

    const toolRegistration = await ctx.tool.transform((tools) => {
      const forkTool = createForkToolDefinition({
        members,
        delegation,
        isEnabled: (rootSessionID) => gate.isEnabled(rootSessionID),
      })
      tools.add(forkTool as never)
    })
    cleanups.push(() => toolRegistration.dispose())

    const contextHook = await ctx.session.hook("context", async (event) => {
      await prompt.apply(event as unknown as PromptEventLike)
    })
    cleanups.push(() => contextHook.dispose())
    const compactionHook = await ctx.session.hook("compaction", async (event) => {
      await prompt.apply(event as unknown as PromptEventLike)
    })
    cleanups.push(() => compactionHook.dispose())
    const generateHook = await ctx.session.hook("generate", async (event) => {
      await prompt.apply(event as unknown as PromptEventLike)
    })
    cleanups.push(() => generateHook.dispose())

    // prompt 钩子在用户输入被接纳时触发，比首个模型请求更早；在这里锁定开始状态，关闭首条消息与 RPC 的竞争窗口。
    const promptAdmissionHook = await ctx.session.hook("prompt", async (event) => {
      const sessionID = typeof event.sessionID === "string" ? event.sessionID : ""
      if (!sessionID) return
      // 先同步标记当前会话；root 解析 await 期间 RPC setStartMode 也会看见 started。
      const sessionWasStarted = gate.startedInProcess(sessionID)
      gate.markStarted(sessionID)
      try {
        const root = await members.rootOf(sessionID)
        const rootWasStarted = root === sessionID ? sessionWasStarted : gate.startedInProcess(root)
        gate.markStarted(root)
        await gate.lockIfNeeded(root)
        if (!rootWasStarted) void emitChanged(root).catch(() => undefined)
      } catch (error) {
        log("prompt hook", describeError(error))
      }
    })
    cleanups.push(() => promptAdmissionHook.dispose())

    const rpcRegistration = await ctx.rpc.register(ShadowCloneRpc, {
      snapshot: async (input, call) => {
        const sessionID = readSessionID(input)
        if ("code" in sessionID) return sessionID
        try {
          return { ok: true, snapshot: await snapshotFor(sessionID.sessionID, call.signal) }
        } catch (error) {
          return { ok: false, code: shadowCloneErrorCode(error), detail: describeError(error) }
        }
      },
      setStartMode: async (input, call) => {
        const parsed = readSetStartMode(input)
        if ("code" in parsed) return parsed
        try {
          const resolved = await members.resolve(parsed.sessionID, call.signal)
          if (resolved.sessionID !== resolved.rootSessionID) {
            throw new ShadowCloneError("SHADOW_CLONE_LEAD_REQUIRED", "Shadow clone mode can only be set from the root session")
          }
          const mode = await gate.setStartMode({
            rootSessionID: parsed.sessionID,
            enabled: parsed.enabled,
            session: activityPort,
            signal: call.signal,
          })
          await publishModeMetadata(parsed.sessionID, mode.enabled)
          const snapshot = await snapshotFor(parsed.sessionID, call.signal)
          await emitChanged(parsed.sessionID).catch(() => undefined)
          return { ok: true, snapshot }
        } catch (error) {
          return { ok: false, code: shadowCloneErrorCode(error), detail: describeError(error) }
        }
      },
      getPolicyDelta: async () => SHADOW_CLONE_POLICY_DELTA_PAYLOAD,
      assignWorktree: async (input, call) => {
        const parsed = readAssignWorktree(input)
        if ("code" in parsed) return parsed
        try {
          const resolved = await members.resolve(parsed.sessionID, call.signal)
          if (resolved.sessionID !== resolved.rootSessionID) {
            throw new ShadowCloneError("SHADOW_CLONE_LEAD_REQUIRED", "only the root session can assign a member worktree")
          }
          if (!(await members.isMember(resolved.rootSessionID, parsed.memberSessionID, call.signal))) {
            throw new ShadowCloneError(
              "SHADOW_CLONE_MEMBER_NOT_FOUND",
              `"${parsed.memberSessionID}" is not a member of the shadow clone rooted at ${resolved.rootSessionID}`,
            )
          }
          const assignment = await worktree.assign({
            rootSessionID: resolved.rootSessionID,
            memberSessionID: parsed.memberSessionID,
            sourceDirectory: resolved.session.location?.directory ?? directory,
            ...(parsed.baseRef ? { baseRef: parsed.baseRef } : {}),
            signal: call.signal,
          })
          await emitChanged(resolved.rootSessionID).catch(() => undefined)
          return { ok: true, assignment }
        } catch (error) {
          return { ok: false, code: shadowCloneErrorCode(error), detail: describeError(error) }
        }
      },
    })
    cleanups.push(() => rpcRegistration.dispose())
    emitChanged = async (rootSessionID) => {
      let snapshot: ShadowCloneSnapshot | null = null
      try {
        snapshot = await snapshotFor(rootSessionID)
      } catch {
        snapshot = null
      }
      await rpcRegistration.events.emit("changed", { sessionID: rootSessionID, snapshot })
    }

    const controller = new AbortController()
    cleanups.push(() => controller.abort())
    cleanups.push(() => waiters.cancelAll("SHADOW_CLONE_ABORTED", "shadow clone plugin was unloaded"))
    void (async () => {
      try {
        for await (const raw of ctx.event.subscribe({ types: [...EVENT_TYPES], signal: controller.signal })) {
          const event = raw as unknown as SessionEventLike
          try {
            if (!(await mailbox.claimEvent(directory, event))) continue
            if (event.type === "session.deleted") {
              const sessionID = typeof event.data?.sessionID === "string" ? event.data.sessionID : ""
              if (sessionID) {
                publishedModes.delete(sessionID)
                await cleanup.handleDeleted(sessionID)
              }
              continue
            }
            if (event.type === "session.execution.started") {
              const sessionID = typeof event.data?.sessionID === "string" ? event.data.sessionID : ""
              if (!sessionID) continue
              const sessionWasStarted = gate.startedInProcess(sessionID)
              gate.markStarted(sessionID)
              try {
                const root = await members.rootOf(sessionID)
                const rootWasStarted = root === sessionID ? sessionWasStarted : gate.startedInProcess(root)
                gate.markStarted(root)
                await gate.lockIfNeeded(root)
                if (!rootWasStarted) void emitChanged(root).catch(() => undefined)
              } catch {
                // 会话可能已被删除
              }
              continue
            }
            await control.handleClaimedEvent(event)
          } catch (error) {
            log(`event ${event.type ?? "unknown"}`, describeError(error))
          }
        }
      } catch (error) {
        if (!controller.signal.aborted) log("event stream", describeError(error))
      }
    })()

    void cleanup.housekeep().catch((error) => log("housekeeping", describeError(error)))
    const housekeepingTimer = setInterval(() => {
      void cleanup.housekeep().catch((error) => log("housekeeping", describeError(error)))
    }, HOUSEKEEPING_INTERVAL_MS)
    ;(housekeepingTimer as { unref?: () => void }).unref?.()
    cleanups.push(() => clearInterval(housekeepingTimer))

    return async () => {
      for (const dispose of cleanups.reverse()) {
        try {
          await dispose()
        } catch {
          // 卸载清理失败不抛出
        }
      }
    }
  },
})

function readSessionID(input: unknown): { readonly sessionID: string } | { readonly ok: false; readonly code: string; readonly detail: string } {
  const record = typeof input === "object" && input !== null ? (input as Record<string, unknown>) : undefined
  const sessionID = typeof record?.sessionID === "string" ? record.sessionID.trim() : ""
  if (!sessionID) return { ok: false, code: "SHADOW_CLONE_INVALID_ARGUMENT", detail: "sessionID is required" }
  return { sessionID }
}

function readSetStartMode(
  input: unknown,
): { readonly sessionID: string; readonly enabled: boolean } | { readonly ok: false; readonly code: string; readonly detail: string } {
  const record = typeof input === "object" && input !== null ? (input as Record<string, unknown>) : undefined
  const sessionID = typeof record?.sessionID === "string" ? record.sessionID.trim() : ""
  if (!sessionID) return { ok: false, code: "SHADOW_CLONE_INVALID_ARGUMENT", detail: "sessionID is required" }
  if (typeof record?.enabled !== "boolean") {
    return { ok: false, code: "SHADOW_CLONE_INVALID_ARGUMENT", detail: "enabled must be a boolean" }
  }
  return { sessionID, enabled: record.enabled }
}

function readAssignWorktree(
  input: unknown,
):
  | { readonly sessionID: string; readonly memberSessionID: string; readonly baseRef?: string }
  | { readonly ok: false; readonly code: string; readonly detail: string } {
  const record = typeof input === "object" && input !== null ? (input as Record<string, unknown>) : undefined
  const sessionID = typeof record?.sessionID === "string" ? record.sessionID.trim() : ""
  const memberSessionID = typeof record?.memberSessionID === "string" ? record.memberSessionID.trim() : ""
  if (!sessionID) return { ok: false, code: "SHADOW_CLONE_INVALID_ARGUMENT", detail: "sessionID is required" }
  if (!memberSessionID) return { ok: false, code: "SHADOW_CLONE_INVALID_ARGUMENT", detail: "memberSessionID is required" }
  const baseRef = typeof record?.baseRef === "string" && record.baseRef.trim() ? record.baseRef.trim() : undefined
  return { sessionID, memberSessionID, ...(baseRef ? { baseRef } : {}) }
}
