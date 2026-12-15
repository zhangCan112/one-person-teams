import type {
  PinpointChoiceDraft,
  PinpointDiagramAnnotation,
  PinpointDraftLike,
  PinpointReview,
  PinpointUnannotated,
} from "./codec"

const EMPTY: PinpointDraftLike = Object.freeze({
  overall: "",
  points: Object.freeze({}),
  selections: Object.freeze({}),
  answers: Object.freeze({}),
  unannotated: "undecided",
})

export interface DraftStoreValue {
  readonly reviews: Readonly<Record<string, PinpointDraftLike | undefined>>
}

/** 读某次评审的草稿；没有时给一个空草稿，调用方不用到处判空。 */
export function draftOf(value: DraftStoreValue | undefined, formID: string): PinpointDraftLike {
  return value?.reviews[formID] ?? EMPTY
}

export function emptyDraft(): {
  overall: string
  points: Record<string, string>
  selections: Record<
    string,
    Array<{ id: string; quote: string; comment: string; diagram?: PinpointDiagramAnnotation }>
  >
  answers: Record<string, PinpointChoiceDraft>
  unannotated: PinpointUnannotated
} {
  return { overall: "", points: {}, selections: {}, answers: {}, unannotated: "undecided" }
}

export { EMPTY as EMPTY_DRAFT }

/** 评审已结束（提交、取消或在别处解决）后删掉它的草稿；仍待处理的评审不动。 */
export function pruneDrafts(value: DraftStoreValue, keep: ReadonlySet<string>): void {
  for (const id of Object.keys(value.reviews)) {
    if (!keep.has(id)) delete (value.reviews as Record<string, unknown>)[id]
  }
}

/** 取某次评审的待处理表单标题，供通知或兜底文案使用。 */
export function reviewTitle(review: PinpointReview | undefined, fallback: string): string {
  return review?.title.trim() || fallback
}
