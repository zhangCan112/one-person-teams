import { describe, expect, test } from "bun:test"
import {
  INITIAL_REVIEW_STATE,
  reviewBusy,
  reviewError,
  reviewSending,
  transitionReview,
  type ReviewEvent,
  type ReviewState,
} from "./review-machine"

const play = (events: readonly ReviewEvent[], start: ReviewState = INITIAL_REVIEW_STATE) => {
  let state = start
  const effects: unknown[] = []
  for (const event of events) {
    const next = transitionReview(state, event)
    state = next.state
    effects.push(...next.effects)
  }
  return { state, effects }
}

describe("transitionReview", () => {
  test("submitting claims the work with an attempt and a send effect", () => {
    const first = transitionReview(INITIAL_REVIEW_STATE, { type: "submit" })
    expect(first.state).toEqual({ status: "sending", attempt: 1, action: "submit" })
    expect(first.effects).toEqual([{ type: "send", attempt: 1, action: "submit" }])

    const success = transitionReview(first.state, { type: "succeeded", attempt: 1, action: "submit" })
    expect(success.state).toEqual({ status: "resolved", outcome: "submitted" })
    expect(success.effects).toEqual([])
  })

  test("cancelling resolves as cancelled", () => {
    const { state } = play([{ type: "cancel" }, { type: "succeeded", attempt: 1, action: "cancel" }])
    expect(state).toEqual({ status: "resolved", outcome: "cancelled" })
  })

  test("a second action while sending is ignored", () => {
    const sending = play([{ type: "submit" }]).state
    expect(transitionReview(sending, { type: "cancel" })).toEqual({ state: sending, effects: [] })
    expect(transitionReview(sending, { type: "submit" })).toEqual({ state: sending, effects: [] })
  })

  test("failures return to editing with the error and stale results are ignored", () => {
    const sending = play([{ type: "submit" }]).state
    expect(reviewBusy(sending)).toBe(true)
    expect(reviewSending(sending)?.action).toBe("submit")

    const stale = transitionReview(sending, { type: "failed", attempt: 99, action: "submit", error: "late" })
    expect(stale.state).toBe(sending)

    const failed = play([
      { type: "submit" },
      { type: "failed", attempt: 1, action: "submit", error: "network" },
    ])
    expect(failed.state).toEqual({ status: "editing", attempt: 1, error: "network" })
    expect(reviewError(failed.state)).toBe("network")
    expect(reviewBusy(failed.state)).toBe(false)

    const retry = transitionReview(failed.state, { type: "submit" })
    expect(retry.state).toEqual({ status: "sending", attempt: 2, action: "submit" })
    expect(retry.effects).toEqual([{ type: "send", attempt: 2, action: "submit" }])

    const late = transitionReview(retry.state, { type: "succeeded", attempt: 1, action: "submit" })
    expect(late.state).toBe(retry.state)
  })

  test("closed and disposed are terminal", () => {
    expect(play([{ type: "closed" }]).state).toEqual({ status: "resolved", outcome: "closed" })
    expect(play([{ type: "disposed" }]).state).toEqual({ status: "disposed" })
    const disposed = play([{ type: "disposed" }]).state
    expect(transitionReview(disposed, { type: "submit" })).toEqual({ state: disposed, effects: [] })
    const resolved = play([{ type: "submit" }, { type: "succeeded", attempt: 1, action: "submit" }]).state
    expect(transitionReview(resolved, { type: "disposed" })).toEqual({ state: resolved, effects: [] })
  })
})
