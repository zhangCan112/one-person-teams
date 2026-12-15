import { describe, expect, test } from "bun:test"
import {
  annotatedPointCount,
  annotationCount,
  buildFeedbackAnswer,
  decodePendingReviews,
  decodeReview,
  draftIsEmpty,
  FEEDBACK_FIELD,
  pointCommentCount,
  unannotatedCount,
  type PinpointDraftLike,
  type PinpointReview,
} from "./codec"
import { draftOf, pruneDrafts } from "./drafts"

const form = (overrides: Record<string, unknown> = {}) => ({
  id: "frm_1",
  sessionID: "ses_1",
  title: "Handoff plan",
  metadata: {
    kind: "pinpoint",
    version: 1,
    summary: "Review before we continue",
    points: [
      { id: "brief", title: "Brief", content: "Background **context**." },
      { id: "stage-1", title: "Stage 1", content: "- Scope" },
    ],
  },
  ...overrides,
})

describe("decodeReview", () => {
  test("decodes a valid review and ignores unrelated forms", () => {
    expect(decodeReview(form())).toEqual({
      formID: "frm_1",
      sessionID: "ses_1",
      title: "Handoff plan",
      summary: "Review before we continue",
      points: [
        { id: "brief", title: "Brief", content: "Background **context**." },
        { id: "stage-1", title: "Stage 1", content: "- Scope" },
      ],
    })
    expect(decodeReview(form({ metadata: { kind: "question", version: 1, points: [] } }))).toBeUndefined()
    expect(decodeReview(form({ metadata: { kind: "pinpoint", version: 2, points: [] } }))).toBeUndefined()
    expect(decodeReview(form({ metadata: null }))).toBeUndefined()
  })

  test("rejects malformed points rather than rendering a broken review", () => {
    const bad = (points: unknown) =>
      decodeReview(form({ metadata: { kind: "pinpoint", version: 1, points } }))

    expect(bad([])).toBeUndefined()
    expect(bad([null])).toBeUndefined()
    expect(bad([{ id: "a", content: " " }])).toBeUndefined()
    expect(bad([{ id: "", content: "x" }])).toBeUndefined()
    expect(bad([{ id: "a", content: "x" }, { id: "a", content: "y" }])).toBeUndefined()
    expect(bad([{ id: "a", title: 3, content: "x" }])).toBeUndefined()
  })

  test("optional fields are omitted when blank", () => {
    const decoded = decodeReview(
      form({
        title: "",
        metadata: {
          kind: "pinpoint",
          version: 1,
          summary: "  ",
          points: [{ id: "p1", title: " ", content: "Body" }],
        },
      }),
    )

    expect(decoded).toEqual({
      formID: "frm_1",
      sessionID: "ses_1",
      title: "",
      points: [{ id: "p1", content: "Body" }],
    })
  })

  test("decodePendingReviews filters by session and preserves order", () => {
    const reviews = decodePendingReviews(
      [form({ id: "a" }), form({ id: "b", sessionID: "other" }), form({ id: "c" })],
      "ses_1",
    )

    expect(reviews.map((review) => review.formID)).toEqual(["a", "c"])
    expect(decodePendingReviews(undefined, "ses_1")).toEqual([])
  })
})

describe("draft helpers and feedback payload", () => {
  const review: PinpointReview = {
    formID: "frm_1",
    sessionID: "ses_1",
    title: "Plan",
    points: [
      { id: "p1", content: "One" },
      { id: "p2", content: "Two" },
      { id: "p3", content: "Three" },
    ],
  }

  test("counts only non-empty point notes", () => {
    const draft = { overall: "  ", points: { p1: " Fix this ", p2: "   " }, unannotated: "undecided" as const }
    expect(annotationCount(review, draft)).toBe(1)
    expect(unannotatedCount(review, draft)).toBe(2)
    expect(draftIsEmpty(review, draft)).toBe(false)
    expect(draftIsEmpty(review, { overall: "   ", points: {}, unannotated: "undecided" })).toBe(true)
  })

  test("builds the JSON feedback payload in review order and drops empty notes", () => {
    const answer = buildFeedbackAnswer(review, {
      overall: "  Overall thought  ",
      points: { p1: "  ", p2: "  Narrow scope  ", p3: "Keep dates", extra: "ignored" },
      unannotated: "agreed",
    })
    const payload = JSON.parse(answer[FEEDBACK_FIELD]!)

    expect(payload).toEqual({
      version: 1,
      annotations: [
        { pointId: "p2", comment: "Narrow scope" },
        { pointId: "p3", comment: "Keep dates" },
      ],
      overall: "Overall thought",
      unannotated: "agreed",
    })

    const empty = JSON.parse(buildFeedbackAnswer(review, { overall: " ", points: {}, unannotated: "undecided" })[FEEDBACK_FIELD]!)
    expect(empty).toEqual({ version: 1, annotations: [], unannotated: "undecided" })
  })

  test("counts selected-passage annotations separately from point notes", () => {
    const draft: PinpointDraftLike = {
      overall: "",
      points: { p1: "Whole point note" },
      selections: {
        p1: [
          { id: "s1", quote: "First sentence", comment: "Tighten this" },
          { id: "s2", quote: "Second sentence", comment: "  " },
        ],
        p2: [{ id: "s3", quote: "A line", comment: "Expand this" }],
        p3: [{ id: "s4", quote: "Another line", comment: "   " }],
      },
      unannotated: "undecided",
    }

    expect(pointCommentCount(draft, "p1")).toBe(2)
    expect(pointCommentCount(draft, "p2")).toBe(1)
    expect(pointCommentCount(draft, "p3")).toBe(0)
    expect(annotationCount(review, draft)).toBe(3)
    expect(annotatedPointCount(review, draft)).toBe(2)
    expect(unannotatedCount(review, draft)).toBe(1)
    expect(draftIsEmpty(review, draft)).toBe(false)
  })

  test("builds quoted selection annotations in order and allows several per point", () => {
    const answer = buildFeedbackAnswer(review, {
      overall: "Overall",
      points: { p1: "Whole point note" },
      selections: {
        p1: [
          { id: "s1", quote: "  First sentence  ", comment: " Tighten  " },
          { id: "s2", quote: "Ignored", comment: "  " },
        ],
        p3: [{ id: "s3", quote: "A line", comment: "Expand" }],
      },
      unannotated: "undecided",
    })

    expect(JSON.parse(answer[FEEDBACK_FIELD]!) ).toEqual({
      version: 1,
      annotations: [
        { pointId: "p1", quote: "First sentence", comment: "Tighten" },
        { pointId: "p1", comment: "Whole point note" },
        { pointId: "p3", quote: "A line", comment: "Expand" },
      ],
      overall: "Overall",
      unannotated: "undecided",
    })
  })

  test("reads empty drafts and prunes resolved reviews", () => {
    expect(draftOf(undefined, "frm_1")).toEqual({ overall: "", points: {}, selections: {}, unannotated: "undecided" })
    const value = {
      reviews: {
        a: { overall: "", points: {}, unannotated: "undecided" as const },
        b: { overall: "x", points: {}, unannotated: "agreed" as const },
      },
    }
    pruneDrafts(value, new Set(["b"]))
    expect(Object.keys(value.reviews)).toEqual(["b"])
  })
})
