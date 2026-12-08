import type { SessionMessageAssistant, SessionMessageInfo } from "@opencode/client/promise"

/**
 * 一步的用量，全部从这条助手消息上算：
 * - 首 token 延迟：`firstToken - created`，发出请求到第一个字出来；
 * - 生成耗时：`streamed - firstToken`，模型往外吐字的时间；
 * - 吞吐量：生成的词元（输出加思考）除以生成耗时，每秒几个；
 * - 缓存命中率：提示词元里从缓存读来的占比，`cache.read / (input + cache.read + cache.write)`。
 * 出错或中断的消息没有 `firstToken`、`streamed`，这四个数就没有。
 */
export type StepUsage = {
  readonly id: string
  readonly created: number
  readonly firstToken: number | undefined
  readonly generation: number | undefined
  /** 每秒生成的词元数。 */
  readonly throughput: number | undefined
  /** 0 到 1 之间。 */
  readonly cacheHit: number | undefined
  /** 这次请求的提示词元：输入加缓存读写。 */
  readonly prompt: number
  /** 生成的词元：输出加思考。 */
  readonly output: number
  readonly cost: number | undefined
}

/**
 * 生成耗时不到这个数就不算吞吐量：有的回复一次就把全部内容吐完（比如只带工具调用的那几步），
 * 流结束和首 token 只差几毫秒，除出来是每秒上万个词元，没有意义。
 */
export const MIN_GENERATION_MS = 50

export function stepUsage(message: SessionMessageAssistant): StepUsage {
  const time = message.time
  const firstToken = time.firstToken !== undefined ? time.firstToken - time.created : undefined
  const generation = time.firstToken !== undefined && time.streamed !== undefined ? time.streamed - time.firstToken : undefined
  const tokens = message.tokens
  const prompt = tokens ? tokens.input + tokens.cache.read + tokens.cache.write : 0
  const output = tokens ? tokens.output + tokens.reasoning : 0
  return {
    id: message.id,
    created: time.created,
    firstToken,
    generation,
    throughput: generation !== undefined && generation >= MIN_GENERATION_MS ? output / (generation / 1000) : undefined,
    cacheHit: tokens && prompt > 0 ? tokens.cache.read / prompt : undefined,
    prompt,
    output,
    cost: message.cost,
  }
}

/** 每步用量表要列的步骤：带词元的助手消息，按时间先后。 */
export function usageRows(messages: readonly SessionMessageInfo[]): StepUsage[] {
  const rows: StepUsage[] = []
  for (const message of messages) {
    if (message.type === "assistant" && message.tokens) rows.push(stepUsage(message))
  }
  return rows.sort((a, b) => a.created - b.created)
}

/** 全部步骤的合计：吞吐量和命中率按总量相除，不取各步的平均；延迟和耗时取平均。没有数据的数不出现。 */
export function summarizeUsage(rows: readonly StepUsage[]) {
  let firstToken = 0
  let firstTokens = 0
  let generation = 0
  let generations = 0
  let output = 0
  let read = 0
  let prompt = 0
  let cost = 0
  let costs = 0
  for (const row of rows) {
    if (row.firstToken !== undefined) {
      firstToken += row.firstToken
      firstTokens++
    }
    if (row.generation !== undefined) {
      generation += row.generation
      generations++
    }
    if (row.cost !== undefined) {
      cost += row.cost
      costs++
    }
    output += row.output
    read += row.cacheHit !== undefined ? row.cacheHit * row.prompt : 0
    prompt += row.cacheHit !== undefined ? row.prompt : 0
  }
  return {
    steps: rows.length,
    firstToken: firstTokens > 0 ? firstToken / firstTokens : undefined,
    generation: generations > 0 ? generation / generations : undefined,
    throughput: generation > 0 ? output / (generation / 1000) : undefined,
    cacheHit: prompt > 0 ? read / prompt : undefined,
    output,
    cost: costs > 0 ? cost : undefined,
  }
}
