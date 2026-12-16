import { describe, expect, test } from "bun:test"
import {
  addressedPointCount,
  agreedPointCount,
  annotationCount,
  answeredChoiceCount,
  buildFeedbackAnswer,
  choiceAnswered,
  choiceAnswerOf,
  choiceMatchesRecommendation,
  decodePendingReviews,
  decodeReview,
  diagramTargetKey,
  draftIsEmpty,
  FEEDBACK_FIELD,
  pointAgreed,
  pointCommentCount,
  recommendedOptionIDs,
  sameDiagramTarget,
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
    expect(bad([{ id: "a", content: "x", choices: "yes" }])).toBeUndefined()
    expect(bad([{ id: "a", content: "x", choices: { options: [] } }])).toBeUndefined()
    expect(bad([{ id: "a", content: "x", choices: { multiple: "yes", options: [{ id: "o", label: "O" }] } }])).toBeUndefined()
    expect(bad([{ id: "a", content: "x", choices: { options: [{ id: "o", label: " " }] } }])).toBeUndefined()
    expect(bad([{ id: "a", content: "x", choices: { options: [{ id: "o", label: "A" }, { id: "o", label: "B" }] } }])).toBeUndefined()
    expect(bad([{ id: "a", content: "x", choices: { options: [{ id: "o", label: "A", description: 5 }] } }])).toBeUndefined()
    expect(bad([{ id: "a", content: "x", choices: { options: [{ id: "o", label: "A", recommended: "yes" }] } }])).toBeUndefined()
    expect(
      bad([
        {
          id: "a",
          content: "x",
          choices: {
            options: [
              { id: "o1", label: "A", recommended: true },
              { id: "o2", label: "B", recommended: true },
            ],
          },
        },
      ]),
    ).toBeUndefined()
  })

  test("decodes choice points with multiple defaulting to false", () => {
    const decoded = decodeReview(
      form({
        metadata: {
          kind: "pinpoint",
          version: 1,
          points: [
            {
              id: "q",
              content: "Which database?",
              choices: {
                options: [
                  { id: "pg", label: "Postgres", description: "  Managed  " },
                  { id: "sqlite", label: "SQLite" },
                ],
              },
            },
            {
              id: "features",
              content: "Pick features",
              choices: { multiple: true, options: [{ id: "auth", label: "Auth" }] },
            },
          ],
        },
      }),
    )

    expect(decoded?.points).toEqual([
      {
        id: "q",
        content: "Which database?",
        choices: {
          multiple: false,
          options: [
            { id: "pg", label: "Postgres", description: "Managed" },
            { id: "sqlite", label: "SQLite" },
          ],
        },
      },
      {
        id: "features",
        content: "Pick features",
        choices: { multiple: true, options: [{ id: "auth", label: "Auth" }] },
      },
    ])
  })

  test("decodes recommended options for single and multiple choice points", () => {
    const decoded = decodeReview(
      form({
        metadata: {
          kind: "pinpoint",
          version: 1,
          points: [
            {
              id: "single",
              content: "Pick one",
              choices: {
                options: [
                  { id: "a", label: "A", recommended: true },
                  { id: "b", label: "B", recommended: false },
                ],
              },
            },
            {
              id: "multi",
              content: "Pick many",
              choices: {
                multiple: true,
                options: [
                  { id: "x", label: "X", recommended: true },
                  { id: "y", label: "Y", recommended: true },
                  { id: "z", label: "Z" },
                ],
              },
            },
          ],
        },
      }),
    )

    expect(decoded?.points).toEqual([
      {
        id: "single",
        content: "Pick one",
        choices: {
          multiple: false,
          options: [
            { id: "a", label: "A", recommended: true },
            { id: "b", label: "B" },
          ],
        },
      },
      {
        id: "multi",
        content: "Pick many",
        choices: {
          multiple: true,
          options: [
            { id: "x", label: "X", recommended: true },
            { id: "y", label: "Y", recommended: true },
            { id: "z", label: "Z" },
          ],
        },
      },
    ])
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
    expect(addressedPointCount(review, draft)).toBe(2)
    expect(unannotatedCount(review, draft)).toBe(1)
    expect(draftIsEmpty(review, draft)).toBe(false)
  })

  test("counts choice answers as addressed points and respects custom selection state", () => {
    const choiceReview: PinpointReview = {
      formID: "frm_1",
      sessionID: "ses_1",
      title: "Choices",
      points: [
        {
          id: "single",
          content: "One",
          choices: { multiple: false, options: [{ id: "a", label: "A" }, { id: "b", label: "B" }] },
        },
        {
          id: "multi",
          content: "Many",
          choices: { multiple: true, options: [{ id: "x", label: "X" }, { id: "y", label: "Y" }] },
        },
        { id: "text", content: "Text" },
      ],
    }
    const draft: PinpointDraftLike = {
      overall: "",
      points: {},
      answers: {
        single: { selected: ["a"], custom: "ignored while not selected", customSelected: false },
        multi: { selected: ["x", "missing"], custom: "  extra  ", customSelected: true },
      },
      unannotated: "undecided",
    }

    expect(choiceAnswerOf(draft, "single")).toEqual({
      selected: ["a"],
      custom: "ignored while not selected",
      customSelected: false,
    })
    expect(choiceAnswerOf(draft, "text")).toEqual({ selected: [], custom: "", customSelected: false })
    expect(choiceAnswered(draft, "single")).toBe(true)
    expect(choiceAnswered(draft, "text")).toBe(false)
    expect(answeredChoiceCount(choiceReview, draft)).toBe(2)
    expect(addressedPointCount(choiceReview, draft)).toBe(2)
    expect(unannotatedCount(choiceReview, draft)).toBe(1)
    expect(draftIsEmpty(choiceReview, draft)).toBe(false)
    expect(draftIsEmpty(choiceReview, { overall: "", points: {}, unannotated: "undecided" })).toBe(true)
    expect(
      choiceAnswered(
        { overall: "", points: {}, answers: { single: { selected: [], custom: "x", customSelected: false } }, unannotated: "undecided" },
        "single",
      ),
    ).toBe(false)
  })

  test("builds choice answers in review option order and omits empty or stale choices", () => {
    const choiceReview: PinpointReview = {
      formID: "frm_1",
      sessionID: "ses_1",
      title: "Choices",
      points: [
        {
          id: "single",
          content: "One",
          choices: { multiple: false, options: [{ id: "a", label: "A" }, { id: "b", label: "B" }] },
        },
        {
          id: "multi",
          content: "Many",
          choices: { multiple: true, options: [{ id: "x", label: "X" }, { id: "y", label: "Y" }] },
        },
        { id: "text", content: "Text" },
      ],
    }

    const answer = buildFeedbackAnswer(choiceReview, {
      overall: "",
      points: { text: "Keep it" },
      answers: {
        single: { selected: ["b", "a"], custom: "", customSelected: false },
        multi: { selected: ["y", "x", "missing"], custom: "  also this  ", customSelected: true },
      },
      unannotated: "undecided",
    })

    expect(JSON.parse(answer[FEEDBACK_FIELD]!)).toEqual({
      version: 1,
      annotations: [{ pointId: "text", comment: "Keep it" }],
      answers: [
        { pointId: "single", selected: ["a"] },
        { pointId: "multi", selected: ["x", "y"], custom: "also this" },
      ],
      unannotated: "undecided",
    })

    const singleCustom = buildFeedbackAnswer(choiceReview, {
      overall: "",
      points: {},
      answers: {
        single: { selected: ["a"], custom: "  DuckDB  ", customSelected: true },
        multi: { selected: [], custom: "   ", customSelected: true },
      },
      unannotated: "undecided",
    })
    expect(JSON.parse(singleCustom[FEEDBACK_FIELD]!)).toEqual({
      version: 1,
      annotations: [],
      answers: [{ pointId: "single", selected: [], custom: "DuckDB" }],
      unannotated: "undecided",
    })
  })

  test("counts explicit point agreements as addressed and keeps them separate from annotations", () => {
    const mixedReview: PinpointReview = {
      formID: "frm_1",
      sessionID: "ses_1",
      title: "Agreements",
      points: [
        { id: "a", content: "A" },
        { id: "b", content: "B" },
        { id: "choice", content: "Pick", choices: { multiple: false, options: [{ id: "x", label: "X" }] } },
      ],
    }
    const draft: PinpointDraftLike = {
      overall: "",
      points: { a: "Still add a note" },
      agreed: { a: true, b: true, choice: true, missing: true },
      unannotated: "undecided",
    }

    expect(pointAgreed(draft, "a")).toBe(true)
    expect(pointAgreed(draft, "missing")).toBe(true)
    expect(pointAgreed(draft, "none")).toBe(false)
    expect(agreedPointCount(mixedReview, draft)).toBe(2)
    expect(annotationCount(mixedReview, draft)).toBe(1)
    expect(addressedPointCount(mixedReview, draft)).toBe(2)
    expect(unannotatedCount(mixedReview, draft)).toBe(1)
    expect(draftIsEmpty(mixedReview, draft)).toBe(false)
    expect(draftIsEmpty(mixedReview, { overall: "", points: {}, agreed: { a: true }, unannotated: "undecided" })).toBe(
      false,
    )
    expect(JSON.parse(buildFeedbackAnswer(mixedReview, draft)[FEEDBACK_FIELD]!)).toEqual({
      version: 1,
      annotations: [{ pointId: "a", comment: "Still add a note" }],
      agreed: ["a", "b"],
      unannotated: "undecided",
    })
  })

  test("matches choice answers against recommended options", () => {
    const single = {
      multiple: false,
      options: [
        { id: "a", label: "A", recommended: true },
        { id: "b", label: "B" },
      ],
    }
    const multi = {
      multiple: true,
      options: [
        { id: "x", label: "X", recommended: true },
        { id: "y", label: "Y", recommended: true },
        { id: "z", label: "Z" },
      ],
    }
    const none = { multiple: false, options: [{ id: "a", label: "A" }] }

    expect(recommendedOptionIDs(single)).toEqual(["a"])
    expect(recommendedOptionIDs(multi)).toEqual(["x", "y"])
    expect(recommendedOptionIDs(none)).toEqual([])
    expect(choiceMatchesRecommendation(single, { selected: ["a"], custom: "", customSelected: false })).toBe(true)
    expect(choiceMatchesRecommendation(single, { selected: ["b"], custom: "", customSelected: false })).toBe(false)
    expect(choiceMatchesRecommendation(single, { selected: ["a"], custom: "other", customSelected: true })).toBe(false)
    expect(choiceMatchesRecommendation(multi, { selected: ["y", "x"], custom: "", customSelected: false })).toBe(true)
    expect(choiceMatchesRecommendation(multi, { selected: ["x"], custom: "", customSelected: false })).toBe(false)
    expect(choiceMatchesRecommendation(none, { selected: ["a"], custom: "", customSelected: false })).toBe(false)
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

  test("builds diagram annotations with stable targets and keeps source quote out of them", () => {
    const answer = buildFeedbackAnswer(review, {
      overall: "",
      points: {},
      selections: {
        p1: [
          {
            id: "d1",
            quote: "B --> C{评审}",
            comment: "  缓存响应  ",
            diagram: { block: 1, line: 3, id: " B ", label: " 接口 ", kind: " node " },
          },
          { id: "d2", quote: "flowchart LR", comment: "整体简化", diagram: { block: 1 } },
          { id: "d3", quote: "line", comment: "  ", diagram: { block: 1, line: 2 } },
        ],
        p2: [
          { id: "s1", quote: "  raw text  ", comment: "quote note" },
          { id: "d4", quote: "x", comment: "no valid block", diagram: { block: 0, line: 1 } },
        ],
      },
      unannotated: "undecided",
    })

    expect(JSON.parse(answer[FEEDBACK_FIELD]!)).toEqual({
      version: 1,
      annotations: [
        {
          pointId: "p1",
          comment: "缓存响应",
          diagram: { block: 1, line: 3, id: "B", label: "接口", kind: "node" },
        },
        { pointId: "p1", comment: "整体简化", diagram: { block: 1 } },
        { pointId: "p2", comment: "quote note", quote: "raw text" },
        { pointId: "p2", comment: "no valid block", quote: "x" },
      ],
      unannotated: "undecided",
    })
  })

  test("compares diagram targets by block and line or whole-diagram identity", () => {
    const line = { block: 1, line: 3, id: "B", label: "接口", kind: "node" }
    expect(diagramTargetKey({ block: 1 })).toBe("whole")
    expect(diagramTargetKey({ block: 1, line: 3 })).toBe("line:3")
    expect(sameDiagramTarget({ block: 1, line: 3 }, line)).toBe(true)
    expect(sameDiagramTarget({ block: 2, line: 3 }, line)).toBe(false)
    expect(sameDiagramTarget({ block: 1 }, { block: 1 })).toBe(true)
    expect(sameDiagramTarget({ block: 1 }, line)).toBe(false)
    expect(sameDiagramTarget({ block: 1, id: "x", kind: "node" }, { block: 1, id: "x", kind: "node" })).toBe(true)
    expect(sameDiagramTarget({ block: 1, id: "x", kind: "node" }, { block: 1, id: "y", kind: "node" })).toBe(false)
  })

  test("reads empty drafts and prunes resolved reviews", () => {
    expect(draftOf(undefined, "frm_1")).toEqual({
      overall: "",
      points: {},
      selections: {},
      answers: {},
      unannotated: "undecided",
    })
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
