/**
 * 从一次模型请求失败的文本里判断它是不是智谱 GLM Coding Plan 的额度耗尽，并取出重置时间。
 *
 * 不看 provider、不看 HTTP 状态：业务码和"限额将在 … 重置"的措辞是智谱独有的，文本本身就是判据。
 * 文本可能是 JSON 体、`[1308][…]` 拍平形式，或两者被中间层拼在一起，所以不从结构化字段取，一律用正则抠。
 */

/** 智谱文档里"用量上限"类的业务码；随后的 `next_flush_time` 即重置时间。 */
export const QUOTA_CODES = new Set(["1308", "1310", "1316", "1317", "1318", "1319"])
/** 其中属于每周 / 每月窗口的业务码。 */
export const WEEKLY_CODES = new Set(["1310", "1317", "1319"])
/** 同为 429 但不会随额度窗口恢复的业务码：并发限流、模型繁忙、套餐到期、欠费等。 */
export const NON_QUOTA_CODES = new Set([
  "1113",
  "1301",
  "1302",
  "1303",
  "1304",
  "1305",
  "1306",
  "1307",
  "1309",
  "1311",
  "1312",
  "1313",
  "1314",
  "1315",
])

/** 重置时间只接受 30 秒以后、8 天以内的值。 */
export const MIN_RESET_DELAY_MS = 30_000
export const MAX_RESET_WAIT_MS = 8 * 24 * 60 * 60_000

/** 智谱输出的重置时间不带时区时，按北京时间解释。 */
const RESET_ZONE_OFFSET_HOURS = 8

const QUOTED_CODE = /"code"\s*:\s*"?(\d{3,4})"?/g
const BRACKETED_CODE = /\[(\d{3,4})\]/g
const KEY_VALUE_CODE = /\bcode\s*[:=]\s*"?(\d{3,4})"?/gi

const RESET_TIME = /(\d{4})-(\d{1,2})-(\d{1,2})[T ](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?\s*(Z|[+-]\d{2}:?\d{2})?/g
const RESET_CONTEXT = /重置|reset/i
/** 只有这些措辞才算额度耗尽：泛泛的 "quota"、"usage limit" 不算，别的厂商也这么说。 */
const RESET_PHRASING = /限额将在|将于[^。.\n]{0,40}重置|will reset at|resets?\s+(?:at|in)\b/i
const WEEKLY_PHRASING = /每周|7 天|七天|周限额|weekly|7[\s-]?day/i
const EXCLUDED_PHRASING = /欠费|insufficient balance|套餐已到期|package has expired|速率限制|rate limit reached for requests|访问量过大|fair usage|已失效/i

/** 一次失败的原始描述。 */
export interface Failure {
  readonly message: string
  readonly status?: number
  /** 响应体原文，业务码常只出现在这里。 */
  readonly body?: string
}

/** 对一次失败的判断。 */
export interface Analysis {
  /** 是额度耗尽，等窗口重置即可恢复。 */
  readonly exhausted: boolean
  /** 是每周 / 每月额度；没解除前 5 小时窗口重置了也用不了。 */
  readonly weekly: boolean
  /** 错误文本里的重置时间（epoch 毫秒）；没写、已过或太远时为 undefined。 */
  readonly resetAt?: number
  /** 文本里出现的全部业务码。 */
  readonly codes: readonly string[]
}

/** 从文本（JSON 体、`[1308][…]`、`code: 1302` 等）里提取所有业务码，按出现顺序去重。 */
export function extractCodes(message: string): string[] {
  const codes: string[] = []
  for (const pattern of [QUOTED_CODE, BRACKETED_CODE, KEY_VALUE_CODE]) {
    for (const match of message.matchAll(pattern)) {
      if (match[1] !== undefined && !codes.includes(match[1])) codes.push(match[1])
    }
  }
  return codes
}

/**
 * 解析文本里的重置时间 `YYYY-MM-DD HH:mm:ss`。不带时区按北京时间（UTC+8），带 `Z` 或 `±hh:mm` 按显式时区；
 * 多个时间取挨着"重置 / reset"的那个。只接受 30 秒以后、8 天以内的值。
 */
export function parseResetTime(message: string, now: number = Date.now()): number | undefined {
  const candidates: Array<{ epoch: number; contextual: boolean }> = []
  for (const match of message.matchAll(RESET_TIME)) {
    const epoch = instantOf(match)
    if (epoch === undefined) continue
    const index = match.index ?? 0
    const context = message.slice(Math.max(0, index - 30), index + match[0].length + 30)
    candidates.push({ epoch, contextual: RESET_CONTEXT.test(context) })
  }
  const chosen = candidates.find((candidate) => candidate.contextual) ?? candidates[0]
  if (chosen === undefined) return undefined
  if (chosen.epoch <= now + MIN_RESET_DELAY_MS || chosen.epoch > now + MAX_RESET_WAIT_MS) return undefined
  return chosen.epoch
}

function instantOf(match: RegExpMatchArray): number | undefined {
  const [, year, month, day, hour, minute, second = "0", zone] = match
  const pad = (text: string) => text.padStart(2, "0")
  const local = `${year}-${pad(month!)}-${pad(day!)}T${pad(hour!)}:${minute}:${second}`
  let epoch: number
  if (zone !== undefined) {
    // `+0800` 和 `+08:00` 都写成 `+08:00`
    const digits = zone.toUpperCase() === "Z" ? "Z" : zone.replace(":", "")
    epoch = Date.parse(`${local}${digits.length === 5 ? `${digits.slice(0, 3)}:${digits.slice(3)}` : digits}`)
  } else {
    epoch = Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour) - RESET_ZONE_OFFSET_HOURS, Number(minute), Number(second))
  }
  return Number.isFinite(epoch) ? epoch : undefined
}

/** 判断一次失败是否为额度耗尽。`texts` 是失败的全部文本（错误消息、响应体）。 */
export function analyzeFailure(texts: ReadonlyArray<string | undefined>, now: number = Date.now()): Analysis {
  const message = texts.filter((text): text is string => typeof text === "string").join("\n")
  const codes = extractCodes(message)
  const quotaCode = codes.find((code) => QUOTA_CODES.has(code))
  const blockingCode = codes.find((code) => NON_QUOTA_CODES.has(code))
  let exhausted = quotaCode !== undefined
  if (!exhausted && blockingCode === undefined && !EXCLUDED_PHRASING.test(message)) {
    exhausted = RESET_PHRASING.test(message)
  }
  const weekly = exhausted && (codes.some((code) => WEEKLY_CODES.has(code)) || WEEKLY_PHRASING.test(message))
  return { exhausted, weekly, resetAt: exhausted ? parseResetTime(message, now) : undefined, codes }
}
