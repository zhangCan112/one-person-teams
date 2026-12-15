// 评审面板的提交/取消生命周期：单一状态联合、纯转移、带 attempt 防止迟到结果覆盖新状态。
export type ReviewAction = "submit" | "cancel"

export type ReviewState =
  | { readonly status: "editing"; readonly attempt: number; readonly error?: string }
  | { readonly status: "sending"; readonly attempt: number; readonly action: ReviewAction }
  | { readonly status: "resolved"; readonly outcome: "submitted" | "cancelled" | "closed" }
  | { readonly status: "disposed" }

export type ReviewEvent =
  | { readonly type: "submit" }
  | { readonly type: "cancel" }
  | { readonly type: "succeeded"; readonly attempt: number; readonly action: ReviewAction }
  | { readonly type: "failed"; readonly attempt: number; readonly action: ReviewAction; readonly error: string }
  | { readonly type: "closed" }
  | { readonly type: "disposed" }

export type ReviewEffect = { readonly type: "send"; readonly attempt: number; readonly action: ReviewAction }

export type ReviewTransition = {
  readonly state: ReviewState
  readonly effects: readonly ReviewEffect[]
}

export const INITIAL_REVIEW_STATE: ReviewState = Object.freeze({ status: "editing", attempt: 0 })

const unchanged = (state: ReviewState): ReviewTransition => ({ state, effects: [] })

export function transitionReview(state: ReviewState, event: ReviewEvent): ReviewTransition {
  if (state.status === "disposed") return unchanged(state)

  if (event.type === "disposed") {
    if (state.status === "resolved") return unchanged(state)
    return { state: { status: "disposed" }, effects: [] }
  }

  if (event.type === "closed") {
    if (state.status === "resolved") return unchanged(state)
    return { state: { status: "resolved", outcome: "closed" }, effects: [] }
  }

  if (event.type === "submit" || event.type === "cancel") {
    if (state.status !== "editing") return unchanged(state)
    const attempt = state.attempt + 1
    const action: ReviewAction = event.type === "submit" ? "submit" : "cancel"
    return {
      state: { status: "sending", attempt, action },
      effects: [{ type: "send", attempt, action }],
    }
  }

  if (event.type === "succeeded") {
    if (state.status !== "sending" || state.attempt !== event.attempt || state.action !== event.action)
      return unchanged(state)
    return {
      state: { status: "resolved", outcome: event.action === "submit" ? "submitted" : "cancelled" },
      effects: [],
    }
  }

  if (state.status !== "sending" || state.attempt !== event.attempt || state.action !== event.action)
    return unchanged(state)

  return {
    state: { status: "editing", attempt: state.attempt, error: event.error },
    effects: [],
  }
}

export function reviewBusy(state: ReviewState): boolean {
  return state.status === "sending"
}

export function reviewError(state: ReviewState): string | undefined {
  return state.status === "editing" ? state.error : undefined
}

export function reviewSending(state: ReviewState): Extract<ReviewState, { status: "sending" }> | undefined {
  return state.status === "sending" ? state : undefined
}
