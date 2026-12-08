import type {
  SessionContextUsageBucket,
  SessionContextUsageBucketID,
  SessionContextUsageCache,
  SessionContextUsageInfo,
  SessionContextUsageItemRef,
  SessionContextUsageRawPart,
  SessionContextUsageStep,
} from "@opencode/client/promise"

/**
 * 上下文占用的桶，按这个顺序画堆叠条：先是系统侧（基线提示词、指令、技能、工具清单），再是对话和工具产物，
 * 最后是压缩和压缩留下的通知。颜色按 `id` 取，顺序变了颜色不跟着变。
 */
export const BUCKET_IDS = [
  "baseline",
  "agents_global",
  "agents_local",
  "skills",
  "mcp",
  "cm_catalog",
  "notices",
  "chat",
  "files",
  "codemode",
  "agents",
  "shell",
  "media",
  "reasoning",
  "compaction",
] as const satisfies readonly SessionContextUsageBucketID[]

/** 每种桶的文案键；英文、简体、繁体三份词典都要有。 */
export function bucketLabelKey(id: SessionContextUsageBucketID): `context.bucket.${SessionContextUsageBucketID}` {
  return `context.bucket.${id}`
}

/** 一个桶在界面上的样子：占比的分母是全部桶之和（估不出来时退到服务端的估算总量）。 */
export type BucketRow = {
  readonly id: SessionContextUsageBucketID
  readonly tokens: number
  /** 这个桶里有多少项（工具、消息、指令文件等）。 */
  readonly count: number
  readonly items: SessionContextUsageBucket["items"]
  /** 0 到 1 之间；总量为 0 时没有。 */
  readonly share: number | undefined
}

export type Composition = {
  /** 各桶加起来的总词元。 */
  readonly measured: number
  /** 画堆叠条用的分母：`estimatedTotal` 比桶之和还大时用它，多出来的部分算未归类。 */
  readonly total: number
  /** 服务端给的估算总量与桶之和的差；没有就是 0。 */
  readonly unmeasured: number
  /** 按词元从大到小；词元为 0 的桶不列。 */
  readonly rows: readonly BucketRow[]
}

/**
 * 桶的归一化：丢掉零词元的桶，按词元从大到小排，算出占比。服务端已经排好序也不依赖它的顺序，
 * 各项统计还是同一套结果。
 */
export function composition(info: SessionContextUsageInfo): Composition {
  const buckets = info.buckets.flatMap((bucket) =>
    bucket.tokens > 0
      ? [
          {
            id: bucket.id,
            tokens: bucket.tokens,
            count: bucket.count,
            items: bucket.items,
          } satisfies Omit<BucketRow, "share">,
        ]
      : [],
  )
  const measured = buckets.reduce((sum, bucket) => sum + bucket.tokens, 0)
  const total = Math.max(measured, info.estimatedTotal)
  const order = new Map(BUCKET_IDS.map((id, index) => [id, index]))
  const rows = buckets
    .toSorted((a, b) => b.tokens - a.tokens || (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0))
    .map((bucket) => ({ ...bucket, share: total > 0 ? bucket.tokens / total : undefined }))
  return { measured, total, unmeasured: total - measured, rows }
}

export type WindowView = {
  readonly measured: number
  readonly limit: number
  /** `measured / limit`，不夹到 1：超出窗口时应当看得出来。窗口未知时没有。 */
  readonly ratio: number | undefined
  /** 四舍五入的百分数，给界面直接显示。 */
  readonly percent: number | undefined
  /** 压缩阈值（词元）和它占窗口的比例。 */
  readonly trigger: number | undefined
  readonly triggerRatio: number | undefined
  /** 给回复预留的空间。 */
  readonly reserve: number | undefined
  readonly estimatedTotal: number
  readonly lastOutput: number
  readonly lastReasoning: number
  readonly compacted: boolean
  readonly compactionCount: number
  readonly model: WindowModel | undefined
}

type WindowModel = { readonly id: string; readonly providerID: string; readonly variant?: string }

/** 窗口的关键数：用量、上限、压缩阈值和模型。全部从服务端给的一项里取，不在这里重新估算。 */
export function windowView(info: SessionContextUsageInfo): WindowView {
  const { measured, limit, compactionTrigger, reserve, lastOutput, lastReasoning, model } = info.window
  const ratio = limit > 0 ? measured / limit : undefined
  return {
    measured,
    limit,
    ratio,
    percent: ratio === undefined ? undefined : Math.round(ratio * 100),
    trigger: compactionTrigger,
    triggerRatio: compactionTrigger !== undefined && limit > 0 ? compactionTrigger / limit : undefined,
    reserve,
    estimatedTotal: info.estimatedTotal,
    lastOutput,
    lastReasoning,
    compacted: info.compacted,
    compactionCount: info.compactionCount,
    model,
  }
}

export type CacheView = {
  /** 这一会话所有提示词的缓存合计。 */
  readonly input: number
  readonly read: number
  readonly write: number
  readonly total: number
  /** 0 到 1 之间：读缓存占全部提示词元的比例。 */
  readonly hit: number | undefined
  readonly misses: number
  /** 最近一步的缓存读写。 */
  readonly last: { readonly input: number; readonly read: number; readonly write: number }
}

/** 缓存命中率按会话合计算，不取每步的平均；和轨迹检查器里的算法一致。 */
export function cacheView(cache: SessionContextUsageCache): CacheView {
  const { input, cacheRead, cacheWrite } = cache.session
  const total = input + cacheRead + cacheWrite
  return {
    input,
    read: cacheRead,
    write: cacheWrite,
    total,
    hit: total > 0 ? cacheRead / total : undefined,
    misses: cache.misses,
    last: { input: cache.last.input, read: cache.last.cacheRead, write: cache.last.cacheWrite },
  }
}

export type StepRow = SessionContextUsageStep

/** 步骤表要列的步骤：服务端给的顺序按序号排好，序号相同时保持原顺序。 */
export function stepRows(steps: readonly SessionContextUsageStep[]): readonly StepRow[] {
  return steps.toSorted((a, b) => a.seq - b.seq)
}

export type StepTotals = {
  readonly count: number
  readonly prompt: number
  readonly input: number
  readonly output: number
  readonly reasoning: number
  readonly cacheRead: number
  readonly cacheWrite: number
  /** 每步相对上一步的增量之和。压缩会让它变负，照原样累加。 */
  readonly delta: number
}

/** 步骤表的合计行。 */
export function stepTotals(steps: readonly SessionContextUsageStep[]): StepTotals {
  let prompt = 0
  let input = 0
  let output = 0
  let reasoning = 0
  let cacheRead = 0
  let cacheWrite = 0
  let delta = 0
  for (const step of steps) {
    prompt += step.prompt
    input += step.input
    output += step.output
    reasoning += step.reasoning
    cacheRead += step.cacheRead
    cacheWrite += step.cacheWrite
    delta += step.delta
  }
  return { count: steps.length, prompt, input, output, reasoning, cacheRead, cacheWrite, delta }
}

/** 原始顺序里各段的定位方式：某一项展开原文时，用它的 `ref` 在 `raw.parts` 里找。 */
function refMatches(part: SessionContextUsageRawPart, ref: SessionContextUsageItemRef): boolean {
  const value = part.ref
  if (!value) return false
  if (value.kind !== ref.kind) return false
  if (ref.source !== undefined && value.source !== ref.source) return false
  if (ref.messageID !== undefined && value.messageID !== ref.messageID) return false
  if (ref.partID !== undefined && value.partID !== ref.partID) return false
  if (ref.index !== undefined && value.index !== ref.index) return false
  if (ref.name !== undefined && value.name !== ref.name) return false
  if (ref.toolName !== undefined && value.toolName !== ref.toolName) return false
  return true
}

/**
 * 某一项在原始顺序里对应的段。`ref` 为空时退回到同类桶、同标题的段，至少还能看到原文；
 * 原文默认不带 `text`，要服务端带回来才有。
 */
export function rawPartsFor(
  parts: readonly SessionContextUsageRawPart[],
  ref: SessionContextUsageItemRef | undefined,
  title: string,
) {
  if (!ref) return parts.filter((part) => part.title === title)
  const matched = parts.filter((part) => refMatches(part, ref))
  if (matched.length > 0) return matched
  return parts.filter((part) => part.title === title)
}
