// ShadowCloneWorktree：预留的 worktree 分配接口与持久化字段。v1 默认关闭，shadow-clone:policy 不承诺分配 worktree。

import type { ShadowCloneStore } from "./store"
import { ShadowCloneError, type WorktreeAssignment, type ShadowCloneWorktreeRecord } from "./types"

export type WorktreeAllocator = {
  create(
    input: {
      readonly sourceDirectory: string
      readonly directory: string
      readonly branch?: string
    },
    options: { readonly signal: AbortSignal },
  ): Promise<{ readonly directory: string; readonly branch?: string; readonly baseCommit?: string }>
}

export type ShadowCloneWorktreeOptions = {
  readonly enabled?: boolean
  readonly allocator?: WorktreeAllocator
}

export class ShadowCloneWorktree {
  private readonly enabled: boolean
  private readonly allocator: WorktreeAllocator | undefined

  constructor(
    private readonly store: ShadowCloneStore,
    options: ShadowCloneWorktreeOptions = {},
  ) {
    this.enabled = options.enabled === true
    this.allocator = options.allocator
  }

  get available(): boolean {
    return this.enabled && this.allocator !== undefined
  }

  async list(rootSessionID: string): Promise<readonly WorktreeAssignment[]> {
    const record = await this.store.getWorktrees(rootSessionID)
    return Object.values(record.assignments)
  }

  async assign(input: {
    readonly rootSessionID: string
    readonly memberSessionID: string
    readonly sourceDirectory: string
    readonly baseRef?: string
    readonly signal?: AbortSignal
  }): Promise<WorktreeAssignment> {
    if (!this.available || !this.allocator) {
      throw new ShadowCloneError(
        "SHADOW_CLONE_WORKTREE_DISABLED",
        "worktree allocation is reserved as an interface and disabled by default in v1",
      )
    }
    if (input.signal?.aborted) throw new ShadowCloneError("SHADOW_CLONE_ABORTED", "operation was cancelled")
    const existing = await this.store.getWorktrees(input.rootSessionID)
    if (existing.assignments[input.memberSessionID]) {
      throw new ShadowCloneError("SHADOW_CLONE_WORKTREE_EXISTS", `member ${input.memberSessionID} already has a worktree assignment`)
    }
    const branch = `shadow-clone/${input.memberSessionID}`
    const directory = `${input.sourceDirectory.replace(/[\\/]+$/, "")}-${input.memberSessionID}`
    const created = await this.allocator.create(
      {
        sourceDirectory: input.sourceDirectory,
        directory,
        ...(input.baseRef ? { branch: input.baseRef } : {}),
      },
      { signal: input.signal ?? new AbortController().signal },
    )
    const assignment: WorktreeAssignment = {
      memberSessionID: input.memberSessionID,
      path: created.directory,
      branch: created.branch ?? branch,
      ...(created.baseCommit ? { baseCommit: created.baseCommit } : {}),
      repositoryRoot: input.sourceDirectory,
      assignedAt: Date.now(),
    }
    const now = Date.now()
    await this.store.serial(input.rootSessionID, async () => {
      const current = await this.store.getWorktrees(input.rootSessionID)
      const next: ShadowCloneWorktreeRecord = {
        revision: current.revision + 1,
        assignments: { ...current.assignments, [input.memberSessionID]: assignment },
        updatedAt: now,
      }
      await this.store.saveWorktrees(input.rootSessionID, next)
    })
    return assignment
  }
}
