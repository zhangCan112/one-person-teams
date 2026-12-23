// 评审表单的创建与等待。走官方公开的 session.form API（和 Question 工具同一个请求通道）：
// 界面用 session.form.list 发现待评审表单、用 reply/cancel 提交或取消，这里等待事件并在失败时轮询兜底。
import {
  FEEDBACK_FIELD,
  PINPOINT_KIND,
  PINPOINT_VERSION,
  type PinpointReview,
} from "./review"

export const FORM_CANCEL_MESSAGE = "Pinpoint review cancelled by tool interruption"

type PinpointFormChoiceOption = {
  readonly id: string
  readonly label: string
  readonly description?: string
  readonly recommended?: boolean
}

type PinpointFormPoint = {
  readonly id: string
  readonly title?: string
  readonly content: string
  readonly choices?: {
    readonly multiple: boolean
    readonly options: PinpointFormChoiceOption[]
  }
}

export interface PinpointFormCreateInput {
  readonly sessionID: string
  readonly title: string
  readonly metadata: {
    readonly kind: typeof PINPOINT_KIND
    readonly version: typeof PINPOINT_VERSION
    readonly summary?: string
    readonly points: PinpointFormPoint[]
  }
  readonly fields: readonly [
    {
      readonly key: typeof FEEDBACK_FIELD
      readonly type: "string"
      readonly title: string
      readonly description: string
      readonly hidden: true
    },
  ]
}

export function createPinpointFormInput(sessionID: string, review: PinpointReview): PinpointFormCreateInput {
  return {
    sessionID,
    title: review.title,
    metadata: {
      kind: PINPOINT_KIND,
      version: PINPOINT_VERSION,
      ...(review.summary ? { summary: review.summary } : {}),
      points: review.points.map((point): PinpointFormPoint => ({
        id: point.id,
        ...(point.title ? { title: point.title } : {}),
        content: point.content,
        ...(point.choices
          ? {
              choices: {
                multiple: point.choices.multiple,
                options: point.choices.options.map((option) => ({
                  id: option.id,
                  label: option.label,
                  ...(option.description ? { description: option.description } : {}),
                  ...(option.recommended ? { recommended: true } : {}),
                })),
              },
            }
          : {}),
      })),
    },
    fields: [
      {
        key: FEEDBACK_FIELD,
        type: "string",
        title: "Pinpoint feedback",
        description: "Structured review feedback submitted from the Pinpoint panel.",
        hidden: true,
      },
    ],
  }
}

export interface FormStateLike {
  readonly status: "pending" | "answered" | "cancelled"
  readonly answer?: unknown
  readonly message?: string
}

export interface FormDetailLike {
  readonly state: FormStateLike
}

export interface FormEventLike {
  readonly type: string
  readonly data: {
    readonly id?: unknown
    readonly sessionID?: unknown
    readonly answer?: unknown
  }
}

export interface FormIO {
  readonly get: (signal?: AbortSignal) => Promise<FormDetailLike>
  readonly cancel: (message: string) => Promise<void>
  readonly events: (signal: AbortSignal) => AsyncIterable<FormEventLike>
}

export type WaitOutcome =
  | { readonly type: "answered"; readonly answer: unknown }
  | { readonly type: "cancelled"; readonly message?: string }
  | { readonly type: "aborted" }

/** 判断表单详情是否已经有结果；pending 或形状不明时返回 undefined。 */
export function settledOutcome(state: unknown): WaitOutcome | undefined {
  if (typeof state !== "object" || state === null) return undefined
  const record = state as Record<string, unknown>
  if (record.status === "answered") return { type: "answered", answer: record.answer }
  if (record.status === "cancelled")
    return { type: "cancelled", ...(typeof record.message === "string" ? { message: record.message } : {}) }
  return undefined
}

const POLL_INTERVAL_MS = 2_000

/**
 * 等待一次评审的结果：先听 form.replied / form.cancelled，同时立即查一次详情，
 * 之后每 2 秒轮询兜底。事件订阅和轮询都不等待任何一次详情读取，所以一次卡住的
 * 读取既不会错过回复事件，也不会让轮询链停止。
 * 调用被停止时取消表单，并按取消返回，不把中断当作同意。
 */
export async function waitForForm(input: {
  readonly sessionID: string
  readonly formID: string
  readonly signal: AbortSignal
  readonly io: FormIO
}): Promise<WaitOutcome> {
  const { sessionID, formID, signal, io } = input
  const cancelQuietly = () => io.cancel(FORM_CANCEL_MESSAGE).catch(() => undefined)

  if (signal.aborted) {
    await cancelQuietly()
    return { type: "aborted" }
  }

  return new Promise<WaitOutcome>((resolve) => {
    let done = false
    const local = new AbortController()
    let pollTimer: ReturnType<typeof setTimeout> | undefined

    const finish = (outcome: WaitOutcome) => {
      if (done) return
      done = true
      if (pollTimer !== undefined) clearTimeout(pollTimer)
      signal.removeEventListener("abort", onAbort)
      local.abort()
      resolve(outcome)
    }

    const onAbort = () => {
      void cancelQuietly()
      finish({ type: "aborted" })
    }

    signal.addEventListener("abort", onAbort, { once: true })

    const check = () => {
      if (done) return
      void Promise.resolve()
        .then(() => io.get(local.signal))
        .then(
          (detail) => {
            if (done) return
            const outcome = settledOutcome(detail.state)
            if (outcome) finish(outcome)
          },
          () => undefined,
        )
    }

    const poll = () => {
      if (done) return
      pollTimer = setTimeout(() => {
        if (done) return
        check()
        poll()
      }, POLL_INTERVAL_MS)
    }

    void (async () => {
      try {
        for await (const event of io.events(local.signal)) {
          if (done) break
          const data = event.data
          if (typeof data !== "object" || data === null) continue
          if (data.id !== formID || data.sessionID !== sessionID) continue
          if (event.type === "form.replied") finish({ type: "answered", answer: data.answer })
          else if (event.type === "form.cancelled") finish({ type: "cancelled" })
        }
      } catch {
        // 事件流断了或订阅失败时，轮询会继续查详情，不在这里报错。
      }
    })()

    check()
    poll()
  })
}
