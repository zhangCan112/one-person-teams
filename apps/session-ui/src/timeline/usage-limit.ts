import type { SessionMessageAssistant } from "@opencode/client/promise"
import { Effect, Option, Schema } from "effect"

/** The Claude Code subscription window a quota refusal can name. */
export type QuotaWindow = "five_hour" | "seven_day" | "seven_day_opus" | "seven_day_sonnet" | "overage"

export type UsageLimitKind = "free-limit" | "go-limit" | "quota" | "budget-limit" | "model-budget-limit"

export type UsageLimitInfo = {
  readonly kind?: UsageLimitKind
  readonly resetAt?: number
  readonly quotaWindow?: QuotaWindow
}

const MAX_RETRY_AFTER_MS = 45 * 86_400_000

const quotaWindows: ReadonlySet<string> = new Set<QuotaWindow>([
  "five_hour",
  "seven_day",
  "seven_day_opus",
  "seven_day_sonnet",
  "overage",
])

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown))

// A field of the wrong type decodes as absent, so one bad field does not discard its neighbours.
function lenient<S extends Schema.Top>(schema: S) {
  return Schema.optionalKey(schema.pipe(Schema.catchDecoding(() => Effect.succeedNone)))
}

const decodeQuotaBody = Schema.decodeUnknownOption(
  Schema.Struct({
    rateLimitType: lenient(Schema.String),
    resetsAt: lenient(Schema.Number),
  }),
)

type QuotaLimit = {
  readonly window?: QuotaWindow
  readonly resetsAt?: number
}

/**
 * Reads the refused usage window Claude Code puts in a `provider.quota` refusal's response body as JSON. A missing,
 * malformed or out-of-type field reads as absent, so a bad body falls back to the existing generic notice.
 */
function quotaLimit(body: string | undefined): QuotaLimit {
  if (!body) return {}

  const json = Option.getOrUndefined(decodeJson(body))

  if (typeof json !== "object" || json === null || Array.isArray(json)) return {}

  const decoded = Option.getOrUndefined(decodeQuotaBody(json))

  if (!decoded) return {}

  const window =
    decoded.rateLimitType !== undefined && quotaWindows.has(decoded.rateLimitType)
      ? (decoded.rateLimitType as QuotaWindow)
      : undefined
  const seconds = decoded.resetsAt
  const at = seconds !== undefined && Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : undefined
  const resetsAt = at !== undefined && Number.isFinite(at) && !Number.isNaN(new Date(at).getTime()) ? at : undefined

  return {
    ...(window === undefined ? {} : { window }),
    ...(resetsAt === undefined ? {} : { resetsAt }),
  }
}

export function usageLimit(
  message: Pick<SessionMessageAssistant, "error"> & { time: { created: number; completed?: number } },
): UsageLimitInfo {
  const type = message.error?.type

  if (type !== "provider.free-limit" && type !== "provider.go-limit" && type !== "provider.quota") return {}

  const kind: UsageLimitKind =
    type === "provider.go-limit" ? "go-limit" : type === "provider.quota" ? "quota" : "free-limit"
  const quota = kind === "quota" ? quotaLimit(message.error?.response?.body) : {}
  const delay = message.error?.retryAfterMs
  const base = message.time.completed ?? message.time.created
  const resetAt =
    delay !== undefined &&
    Number.isFinite(delay) &&
    delay >= 0 &&
    delay <= MAX_RETRY_AFTER_MS &&
    Number.isFinite(base) &&
    !Number.isNaN(new Date(base + delay).getTime())
      ? base + delay
      : quota.resetsAt

  return {
    kind,
    ...(resetAt === undefined ? {} : { resetAt }),
    ...(quota.window === undefined ? {} : { quotaWindow: quota.window }),
  }
}

// OpenCode Console says when the budget resets in its refusal's metadata, which every protocol's envelope names `resetsAt`.
export function budgetLimit(message: Pick<SessionMessageAssistant, "error">): UsageLimitInfo {
  const type = message.error?.type

  if (type !== "provider.budget-limit" && type !== "provider.model-budget-limit") return {}
  const kind: UsageLimitKind = type === "provider.budget-limit" ? "budget-limit" : "model-budget-limit"
  const at = Date.parse(/"resetsAt"\s*:\s*"([^"]+)"/.exec(message.error?.response?.body ?? "")?.[1] ?? "")

  if (Number.isNaN(at)) return { kind }

  return { kind, resetAt: at }
}

/** The copy for a plan usage limit notice, naming the refused subscription window when one is known. */
export function quotaWindowKeys(window: QuotaWindow | undefined) {
  switch (window) {
    case "five_hour":
      return {
        title: "ui.sessionTurn.quota.fiveHour.title",
        lineReset: "ui.sessionTurn.quota.fiveHour.lineReset",
      } as const
    case "seven_day":
      return {
        title: "ui.sessionTurn.quota.sevenDay.title",
        lineReset: "ui.sessionTurn.quota.sevenDay.lineReset",
      } as const
    case "seven_day_opus":
      return {
        title: "ui.sessionTurn.quota.sevenDayOpus.title",
        lineReset: "ui.sessionTurn.quota.sevenDayOpus.lineReset",
      } as const
    case "seven_day_sonnet":
      return {
        title: "ui.sessionTurn.quota.sevenDaySonnet.title",
        lineReset: "ui.sessionTurn.quota.sevenDaySonnet.lineReset",
      } as const
    case "overage":
      return {
        title: "ui.sessionTurn.quota.overage.title",
        lineReset: "ui.sessionTurn.quota.overage.lineReset",
      } as const
    default:
      return {
        title: "ui.sessionTurn.quota.title",
        lineReset: "ui.sessionTurn.quota.lineReset",
      } as const
  }
}
