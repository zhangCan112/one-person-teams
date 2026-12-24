import { Effect, Option, Schema } from "effect"
import type { TurnErrorInfo } from "../timeline/turn-phase-machine"
import { budgetLimit, usageLimit } from "../timeline/usage-limit"

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown))

const decodeString = Schema.decodeUnknownOption(Schema.String)

// A field of the wrong type decodes as absent, so one bad field does not discard its neighbours.
function lenient<S extends Schema.Top>(schema: S) {
  return Schema.optionalKey(schema.pipe(Schema.catchDecoding(() => Effect.succeedNone)))
}

const decodeErrorEnvelope = Schema.decodeUnknownOption(
  Schema.Struct({ error: Schema.optionalKey(Schema.Unknown), message: lenient(Schema.String) }),
)

const decodeErrorDetails = Schema.decodeUnknownOption(
  Schema.Struct({ type: lenient(Schema.String), message: lenient(Schema.String), code: lenient(Schema.String) }),
)

/** What a failed step or turn shows: its message, and when a usage limit or budget comes back. */
export function errorInfo(message: Parameters<typeof usageLimit>[0]): TurnErrorInfo {
  return {
    text: unwrapErrorMessage(message.error?.message ?? ""),
    ...usageLimit(message),
    ...budgetLimit(message),
  }
}

export function unwrapErrorMessage(message: string) {
  const text = message.replace(/^Error:\s*/, "").trim()
  const parse = (value: string) => Option.getOrUndefined(decodeJson(value))

  // A JSON string that itself holds JSON is unwrapped once.
  const read = (value: string) => {
    const first = parse(value)

    return Option.match(decodeString(first), { onNone: () => first, onSome: (inner) => parse(inner.trim()) })
  }

  const whole = read(text)
  const start = text.indexOf("{")
  const end = text.lastIndexOf("}")
  const json = whole === undefined && start !== -1 && end > start ? read(text.slice(start, end + 1)) : whole
  const envelope = Option.getOrUndefined(decodeErrorEnvelope(json))

  if (!envelope) return message
  const error = Option.getOrUndefined(decodeErrorDetails(envelope.error))

  if (error?.type && error.message) return `${error.type}: ${error.message}`

  if (error?.message) return error.message

  if (error?.type) return error.type

  if (error?.code) return error.code

  if (envelope.message) return envelope.message

  return Option.getOrUndefined(decodeString(envelope.error)) || message
}
