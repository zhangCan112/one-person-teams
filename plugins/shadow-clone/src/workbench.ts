// Shadow clone workbench projections: explicit shadow clone members (lead, fork clones, fresh subagents) and a recent
// activity feed built from persisted shadow clone facts. Membership and kind are never inferred from tool calls or
// peer heuristics: forks come from the explicit shadow clone member records and keep `kind: "fork"` even when they are
// now official child sessions with `parentID`; other subagents follow the official `parentID` chain back to the root
// or a shadow clone fork and stay `kind: "subagent"`.

import type { SessionInfoLike } from "./members"
import {
  type ForkMemberRecord,
  type InboxMessage,
  type InboxRecord,
  type ShadowCloneActivityItem,
  type ShadowCloneMemberKind,
  type ShadowCloneMemberModel,
  type ShadowCloneMemberOutcome,
  type ShadowCloneMemberStatus,
  type ShadowCloneMemberView,
} from "./types"

export type WorkbenchInbox = {
  readonly targetSessionID: string
  readonly inbox: InboxRecord
}

const DEFAULT_ACTIVITY_LIMIT = 60
const MAX_CONTENT_PREVIEW = 240
const MAX_PARENT_HOPS = 64

function finiteNonNegative(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined
}

function nonEmpty(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined
}

function sumSessionTokens(tokens: SessionInfoLike["tokens"]): number | undefined {
  if (!tokens) return undefined
  const values = [
    finiteNonNegative(tokens.input) ?? 0,
    finiteNonNegative(tokens.output) ?? 0,
    finiteNonNegative(tokens.reasoning) ?? 0,
    finiteNonNegative(tokens.cache?.read) ?? 0,
    finiteNonNegative(tokens.cache?.write) ?? 0,
  ]
  const total = values.reduce((sum, value) => sum + value, 0)
  return total > 0 ? total : undefined
}

function normalizeOutcome(value: unknown): ShadowCloneMemberOutcome | undefined {
  return value === "succeeded" || value === "failed" || value === "interrupted" ? value : undefined
}

function normalizeModel(model: SessionInfoLike["model"]): ShadowCloneMemberModel | undefined {
  if (!model) return undefined
  const providerID = nonEmpty(model.providerID)
  const id = nonEmpty(model.id)
  if (!providerID || !id) return undefined
  const variant = nonEmpty(model.variant)
  return { providerID, id, ...(variant ? { variant } : {}) }
}

function statusOf(info: SessionInfoLike | undefined): {
  readonly status: ShadowCloneMemberStatus
  readonly outcome?: ShadowCloneMemberOutcome
} {
  if (!info) return { status: "inactive" }
  const outcome = normalizeOutcome(info.outcome)
  const busy = finiteNonNegative(info.time?.busy)
  const idle = finiteNonNegative(info.time?.idle)
  if (!outcome && busy !== undefined && (idle === undefined || busy > idle)) return { status: "running" }
  return { status: "idle", ...(outcome ? { outcome } : {}) }
}

function baseMember(
  sessionID: string,
  name: string,
  kind: ShadowCloneMemberKind,
  info: SessionInfoLike | undefined,
): ShadowCloneMemberView {
  const status = statusOf(info)
  const model = normalizeModel(info?.model)
  const title = nonEmpty(info?.title)
  const agent = nonEmpty(info?.agent)
  const tokens = sumSessionTokens(info?.tokens)
  const cost = finiteNonNegative(info?.cost)
  const directory = nonEmpty(info?.location?.directory)
  const created = finiteNonNegative(info?.time?.created)
  const updated = finiteNonNegative(info?.time?.updated)
  return {
    sessionID,
    name,
    kind,
    status: status.status,
    ...(status.outcome ? { outcome: status.outcome } : {}),
    ...(title ? { title } : {}),
    ...(agent ? { agent } : {}),
    ...(model ? { model } : {}),
    ...(tokens !== undefined ? { tokens } : {}),
    ...(cost !== undefined ? { cost } : {}),
    ...(directory ? { directory } : {}),
    ...(created !== undefined ? { createdAt: created } : {}),
    ...(updated !== undefined ? { updatedAt: updated } : {}),
  }
}

function reachesShadowCloneRoot(
  sessionID: string,
  sessions: ReadonlyMap<string, SessionInfoLike>,
  teams: ReadonlySet<string>,
): boolean {
  let current = sessionID
  const seen = new Set<string>()
  for (let hop = 0; hop < MAX_PARENT_HOPS; hop++) {
    if (teams.has(current)) return true
    if (seen.has(current)) return false
    seen.add(current)
    const parent = sessions.get(current)?.parentID
    if (typeof parent !== "string" || !parent || parent === current) return false
    current = parent
  }
  return false
}

export function projectShadowCloneMembers(input: {
  readonly rootSessionID: string
  readonly forks: readonly ForkMemberRecord[]
  readonly sessions: readonly SessionInfoLike[]
}): ShadowCloneMemberView[] {
  const { rootSessionID, forks, sessions } = input
  const sessionMap = new Map<string, SessionInfoLike>()
  for (const session of sessions) {
    const id = nonEmpty(session.id)
    if (id) sessionMap.set(id, session)
  }

  const result: ShadowCloneMemberView[] = []
  const seen = new Set<string>()
  const add = (member: ShadowCloneMemberView) => {
    if (!member.sessionID || seen.has(member.sessionID)) return
    seen.add(member.sessionID)
    result.push(member)
  }

  const leadInfo = sessionMap.get(rootSessionID)
  add({
    ...baseMember(rootSessionID, "lead", "lead", leadInfo),
    ...(leadInfo?.title ? { title: nonEmpty(leadInfo.title) } : {}),
  })

  const forkIDs = new Set<string>()
  const sortedForks = [...forks].sort((a, b) => a.createdAt - b.createdAt || a.name.localeCompare(b.name))
  for (const fork of sortedForks) {
    forkIDs.add(fork.childSessionID)
    const info = sessionMap.get(fork.childSessionID)
    const base = baseMember(fork.childSessionID, fork.name, "fork", info)
    add({
      ...base,
      parentSessionID: fork.forkOfSessionID,
      forkOfSessionID: fork.forkOfSessionID,
      boundaryMessageID: fork.boundaryMessageID,
      executionGeneration: fork.executionGeneration,
      ...(fork.role ? { role: fork.role } : {}),
      createdAt: base.createdAt ?? fork.createdAt,
      updatedAt: base.updatedAt ?? fork.createdAt,
    })
  }

  const teamNodes = new Set<string>([rootSessionID, ...forkIDs])
  const subagents: ShadowCloneMemberView[] = []
  for (const [id, info] of sessionMap) {
    if (teamNodes.has(id) || forkIDs.has(id)) continue
    if (!reachesShadowCloneRoot(id, sessionMap, teamNodes)) continue
    const parent = nonEmpty(info.parentID)
    const name = nonEmpty(info.title) ?? nonEmpty(info.agent) ?? id
    const base = baseMember(id, name, "subagent", info)
    subagents.push({
      ...base,
      ...(parent ? { parentSessionID: parent } : {}),
    })
  }
  subagents.sort(
    (a, b) =>
      (a.createdAt ?? Number.MAX_SAFE_INTEGER) - (b.createdAt ?? Number.MAX_SAFE_INTEGER) ||
      a.sessionID.localeCompare(b.sessionID),
  )
  for (const subagent of subagents) add(subagent)

  return result
}

function preview(content: string): string {
  const compact = content.replace(/\s+/g, " ").trim()
  return compact.length > MAX_CONTENT_PREVIEW ? `${compact.slice(0, MAX_CONTENT_PREVIEW - 1)}…` : compact
}

function activityFromMessage(
  message: InboxMessage,
  nameOf: (sessionID: string | undefined) => string | undefined,
): ShadowCloneActivityItem {
  const actorName = nonEmpty(message.senderName) ?? nameOf(message.senderSessionID)
  const targetName = nameOf(message.targetSessionID)
  const kind = message.kind === "completion" ? "completion" : "message"
  return {
    id: `message:${message.id}`,
    at: message.createdAt,
    kind,
    ...(message.senderSessionID ? { actorSessionID: message.senderSessionID } : {}),
    ...(actorName ? { actorName } : {}),
    targetSessionID: message.targetSessionID,
    ...(targetName ? { targetName } : {}),
    content: preview(message.content),
    ...(message.deliveredAt !== undefined ? { deliveredAt: message.deliveredAt } : {}),
  }
}

export function projectShadowCloneActivity(input: {
  readonly forks: readonly ForkMemberRecord[]
  readonly inboxes: readonly WorkbenchInbox[]
  readonly members: readonly ShadowCloneMemberView[]
  readonly limit?: number
}): ShadowCloneActivityItem[] {
  const { forks, inboxes, members } = input
  const names = new Map<string, string>()
  for (const member of members) names.set(member.sessionID, member.name)
  names.set("lead", "lead")
  const nameOf = (sessionID: string | undefined): string | undefined => {
    if (!sessionID) return undefined
    return names.get(sessionID) ?? sessionID
  }

  const items: ShadowCloneActivityItem[] = []
  for (const fork of forks) {
    items.push({
      id: `fork:${fork.childSessionID}`,
      at: fork.createdAt,
      kind: "fork",
      actorSessionID: fork.childSessionID,
      actorName: fork.name,
      targetSessionID: fork.forkOfSessionID,
      ...(nameOf(fork.forkOfSessionID) ? { targetName: nameOf(fork.forkOfSessionID) } : {}),
      ...(fork.role ? { content: fork.role } : {}),
    })
  }
  for (const entry of inboxes) {
    for (const message of entry.inbox.messages) {
      if (!message.targetSessionID || message.targetSessionID !== entry.targetSessionID) continue
      items.push(activityFromMessage(message, nameOf))
    }
  }
  const limit = input.limit ?? DEFAULT_ACTIVITY_LIMIT
  items.sort((a, b) => b.at - a.at || b.id.localeCompare(a.id))
  return items.slice(0, Math.max(0, limit))
}
