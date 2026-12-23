import { describe, expect, test } from "bun:test"
import {
  createPinpointFormInput,
  FORM_CANCEL_MESSAGE,
  settledOutcome,
  waitForForm,
  type FormDetailLike,
  type FormEventLike,
  type FormIO,
} from "./forms"
import { FEEDBACK_FIELD, PINPOINT_KIND, PINPOINT_VERSION, type PinpointReview } from "./review"

const review: PinpointReview = {
  title: "Plan",
  summary: "Context",
  points: [{ id: "p1", title: "One", content: "Body" }],
}

const pending: FormDetailLike = { state: { status: "pending" } }

function scriptedEvents(events: readonly FormEventLike[], onEnd?: Promise<void>): FormIO["events"] {
  return async function* (signal) {
    for (const event of events) {
      if (signal.aborted) return
      yield event
    }
    if (onEnd) await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }))
  }
}

describe("createPinpointFormInput", () => {
  test("preserves choice options and recommended flags in form metadata", () => {
    const choiceReview: PinpointReview = {
      title: "Pick",
      points: [
        {
          id: "q",
          content: "Which?",
          choices: {
            multiple: false,
            options: [{ id: "a", label: "A", recommended: true }, { id: "b", label: "B" }],
          },
        },
      ],
    }
    const input = createPinpointFormInput("ses_1", choiceReview)
    expect(input.metadata.points).toEqual([
      {
        id: "q",
        content: "Which?",
        choices: {
          multiple: false,
          options: [
            { id: "a", label: "A", recommended: true },
            { id: "b", label: "B" },
          ],
        },
      },
    ])
  })

  test("uses the public form metadata contract and one hidden feedback field", () => {
    const input = createPinpointFormInput("ses_1", review)

    expect(input).toEqual({
      sessionID: "ses_1",
      title: "Plan",
      metadata: {
        kind: PINPOINT_KIND,
        version: PINPOINT_VERSION,
        summary: "Context",
        points: [{ id: "p1", title: "One", content: "Body" }],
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
    })
  })
})

describe("settledOutcome", () => {
  test("reads answered, cancelled, and pending states", () => {
    expect(settledOutcome({ status: "answered", answer: { feedback: "x" } })).toEqual({
      type: "answered",
      answer: { feedback: "x" },
    })
    expect(settledOutcome({ status: "cancelled", message: "no" })).toEqual({ type: "cancelled", message: "no" })
    expect(settledOutcome({ status: "cancelled" })).toEqual({ type: "cancelled" })
    expect(settledOutcome({ status: "pending" })).toBeUndefined()
    expect(settledOutcome(null)).toBeUndefined()
  })
})

describe("waitForForm", () => {
  const signal = () => new AbortController().signal

  test("returns an already answered or cancelled form from the first read", async () => {
    const cases: [unknown, string][] = [
      [{ state: { status: "answered", answer: { feedback: "ok" } } }, "answered"],
      [{ state: { status: "cancelled", message: "user" } }, "cancelled"],
    ]

    for (const [detail, type] of cases) {
      const io: FormIO = {
        get: async () => detail as FormDetailLike,
        cancel: async () => {},
        events: scriptedEvents([]),
      }
      const outcome = await waitForForm({ sessionID: "ses_1", formID: "frm_1", signal: signal(), io })
      expect(outcome.type).toBe(type as never)
    }
  })

  test("waits for form.replied for its own form and ignores other events", async () => {
    const answer = { feedback: "payload" }
    let cancelled = false
    const io: FormIO = {
      get: async () => pending,
      cancel: async () => {
        cancelled = true
      },
      events: scriptedEvents([
        { type: "form.replied", data: { id: "other", sessionID: "ses_1", answer: { feedback: "wrong" } } },
        { type: "form.replied", data: { id: "frm_1", sessionID: "other", answer: { feedback: "wrong" } } },
        { type: "form.replied", data: { id: "frm_1", sessionID: "ses_1", answer } },
      ]),
    }

    await expect(waitForForm({ sessionID: "ses_1", formID: "frm_1", signal: signal(), io })).resolves.toEqual({
      type: "answered",
      answer,
    })
    expect(cancelled).toBe(false)
  })

  test("returns cancelled on form.cancelled", async () => {
    const io: FormIO = {
      get: async () => pending,
      cancel: async () => {},
      events: scriptedEvents([{ type: "form.cancelled", data: { id: "frm_1", sessionID: "ses_1" } }]),
    }

    await expect(waitForForm({ sessionID: "ses_1", formID: "frm_1", signal: signal(), io })).resolves.toEqual({
      type: "cancelled",
    })
  })

  test("aborting cancels the pending form and resolves aborted", async () => {
    const controller = new AbortController()
    let message: string | undefined
    const io: FormIO = {
      get: async () => pending,
      cancel: async (text) => {
        message = text
      },
      events: scriptedEvents([], Promise.resolve()),
    }

    const waiting = waitForForm({ sessionID: "ses_1", formID: "frm_1", signal: controller.signal, io })
    await Promise.resolve()
    await Promise.resolve()
    controller.abort()

    await expect(waiting).resolves.toEqual({ type: "aborted" })
    expect(message).toBe(FORM_CANCEL_MESSAGE)
  })

  test("a pre-aborted signal still cancels the created form", async () => {
    const controller = new AbortController()
    controller.abort()
    let message: string | undefined
    const io: FormIO = {
      get: async () => pending,
      cancel: async (text) => {
        message = text
      },
      events: scriptedEvents([]),
    }

    await expect(
      waitForForm({ sessionID: "ses_1", formID: "frm_1", signal: controller.signal, io }),
    ).resolves.toEqual({ type: "aborted" })
    expect(message).toBe(FORM_CANCEL_MESSAGE)
  })

  test("an event still settles the form while the first detail read hangs", async () => {
    const answer = { feedback: "event-first" }
    const io: FormIO = {
      get: () => new Promise<FormDetailLike>(() => {}),
      cancel: async () => {},
      events: scriptedEvents([{ type: "form.replied", data: { id: "frm_1", sessionID: "ses_1", answer } }]),
    }

    const outcome = await settledWithin(waitForForm({ sessionID: "ses_1", formID: "frm_1", signal: signal(), io }))
    expect(outcome).toEqual({ type: "answered", answer })
  })

  test("aborting while the first detail read hangs cancels the form and resolves aborted", async () => {
    const controller = new AbortController()
    let message: string | undefined
    const io: FormIO = {
      get: () => new Promise<FormDetailLike>(() => {}),
      cancel: async (text) => {
        message = text
      },
      events: scriptedEvents([]),
    }

    const waiting = waitForForm({ sessionID: "ses_1", formID: "frm_1", signal: controller.signal, io })
    await Promise.resolve()
    controller.abort()

    await expect(settledWithin(waiting)).resolves.toEqual({ type: "aborted" })
    expect(message).toBe(FORM_CANCEL_MESSAGE)
  })

})

async function settledWithin<T>(promise: Promise<T>, ms = 100): Promise<T | "timeout"> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<"timeout">((resolve) => {
        timer = setTimeout(() => resolve("timeout"), ms)
      }),
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}
