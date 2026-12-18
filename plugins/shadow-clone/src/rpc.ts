// ShadowCloneRpc：写给 Web UI 的 RPC 契约（纯 JSON Schema，两端共用）。
// snapshot / setStartMode（仅开始前可写）/ getPolicyDelta / assignWorktree（v1 默认关闭）与 changed 事件。

import { Rpc } from "@opencode/plugin/rpc"
import { SHADOW_CLONE_POLICY_DELTA, SHADOW_CLONE_POLICY, SHADOW_CLONE_POLICY_REVISION } from "./policy"

const text = { type: "string" } as const

const sessionInput = {
  type: "object",
  properties: { sessionID: text },
  required: ["sessionID"],
  additionalProperties: false,
} as const

const modeView = {
  type: "object",
  properties: {
    enabled: { type: "boolean" },
    locked: { type: "boolean" },
    chosenAt: { type: "number" },
    lockedAt: { type: "number" },
  },
  required: ["enabled", "locked"],
} as const

const worktreeAssignment = {
  type: "object",
  properties: {
    memberSessionID: text,
    path: text,
    branch: text,
    baseCommit: text,
    repositoryRoot: text,
    assignedAt: { type: "number" },
  },
  required: ["memberSessionID", "path", "branch", "repositoryRoot", "assignedAt"],
} as const

const memberModel = {
  type: "object",
  properties: {
    providerID: text,
    id: text,
    variant: text,
  },
  required: ["providerID", "id"],
} as const

const memberView = {
  type: "object",
  properties: {
    sessionID: text,
    name: text,
    kind: { type: "string", enum: ["lead", "fork", "subagent"] },
    parentSessionID: text,
    forkOfSessionID: text,
    boundaryMessageID: text,
    executionGeneration: { type: "integer" },
    role: text,
    status: { type: "string", enum: ["running", "idle", "inactive"] },
    outcome: { type: "string", enum: ["succeeded", "failed", "interrupted"] },
    title: text,
    agent: text,
    model: memberModel,
    tokens: { type: "number" },
    cost: { type: "number" },
    directory: text,
    createdAt: { type: "number" },
    updatedAt: { type: "number" },
  },
  required: ["sessionID", "name", "kind", "status"],
} as const

const activityItem = {
  type: "object",
  properties: {
    id: text,
    at: { type: "number" },
    kind: { type: "string", enum: ["message", "completion", "fork"] },
    actorSessionID: text,
    actorName: text,
    targetSessionID: text,
    targetName: text,
    content: text,
    deliveredAt: { type: "number" },
  },
  required: ["id", "at", "kind"],
} as const

const snapshot = {
  type: "object",
  properties: {
    sessionID: text,
    rootSessionID: text,
    mode: modeView,
    worktrees: { type: "array", items: worktreeAssignment },
    members: { type: "array", items: memberView },
    activity: { type: "array", items: activityItem },
    policyRevision: { type: "number" },
    changedAt: { type: "number" },
  },
  required: [
    "sessionID",
    "rootSessionID",
    "mode",
    "worktrees",
    "members",
    "activity",
    "policyRevision",
    "changedAt",
  ],
} as const

const modeAnswer = {
  type: "object",
  properties: {
    ok: { type: "boolean" },
    code: text,
    detail: text,
    snapshot,
  },
  required: ["ok"],
} as const

const worktreeAnswer = {
  type: "object",
  properties: {
    ok: { type: "boolean" },
    code: text,
    detail: text,
    assignment: worktreeAssignment,
  },
  required: ["ok"],
} as const

const policyDelta = {
  type: "object",
  properties: {
    policy: text,
    policyRevision: { type: "number" },
    tools: {
      type: "array",
      items: {
        type: "object",
        properties: { name: text, description: text },
        required: ["name", "description"],
      },
    },
    controlTools: { type: "array", items: text },
    subagent: text,
    cache: text,
    worktree: text,
  },
  required: ["policy", "policyRevision", "tools", "controlTools", "subagent", "cache", "worktree"],
} as const

export const ShadowCloneRpc = Rpc.define({
  id: "shadow-clone",
  methods: {
    /** 读取当前会话所属根 Shadow clone 的模式、成员与 worktree 快照。 */
    snapshot: { input: sessionInput, output: modeAnswer },
    /** 会话开始前选择影分身模式；开始后一律拒绝 SHADOW_CLONE_MODE_LOCKED。 */
    setStartMode: {
      input: {
        type: "object",
        properties: { sessionID: text, enabled: { type: "boolean" } },
        required: ["sessionID", "enabled"],
        additionalProperties: false,
      },
      output: modeAnswer,
    },
    /** 提示词变更弹层：开启影分身模式会新增的 policy/缓存说明（静态文本）。 */
    getPolicyDelta: {
      input: { type: "object", properties: {}, additionalProperties: false },
      output: policyDelta,
    },
    /** 预留的 worktree 分配入口；v1 默认关闭。 */
    assignWorktree: {
      input: {
        type: "object",
        properties: { sessionID: text, memberSessionID: text, baseRef: text },
        required: ["sessionID", "memberSessionID"],
        additionalProperties: false,
      },
      output: worktreeAnswer,
    },
  },
  events: {
    changed: {
      schema: {
        type: "object",
        properties: {
          sessionID: text,
          snapshot: { anyOf: [snapshot, { type: "null" }] },
        },
        required: ["sessionID", "snapshot"],
      },
    },
  },
})

export const SHADOW_CLONE_POLICY_DELTA_PAYLOAD = {
  policy: SHADOW_CLONE_POLICY,
  policyRevision: SHADOW_CLONE_POLICY_REVISION,
  tools: SHADOW_CLONE_POLICY_DELTA.tools.map((tool) => ({ name: tool.name, description: tool.description })),
  controlTools: [...SHADOW_CLONE_POLICY_DELTA.controlTools],
  subagent: SHADOW_CLONE_POLICY_DELTA.subagent,
  cache: SHADOW_CLONE_POLICY_DELTA.cache,
  worktree: SHADOW_CLONE_POLICY_DELTA.worktree,
}
