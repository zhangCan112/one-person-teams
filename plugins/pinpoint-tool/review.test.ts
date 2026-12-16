import { describe, expect, test } from "bun:test"
import {
  FEEDBACK_FIELD,
  formatCancelled,
  formatInvalid,
  formatInvalidFeedback,
  formatSubmitted,
  formatUnavailable,
  MAX_CHOICE_CUSTOM,
  MAX_COMMENT,
  MAX_OPTION_DESCRIPTION,
  MAX_OPTION_LABEL,
  MAX_OPTIONS,
  MAX_POINT_CONTENT,
  MAX_POINTS,
  parseFeedback,
  parseReviewInput,
  PINPOINT_DESCRIPTION,
  PINPOINT_INPUT,
  validateFeedbackTargets,
  type PinpointFeedback,
  type PinpointReview,
} from "./review"

const review: PinpointReview = {
  title: "Handoff plan",
  summary: "Review before we continue",
  points: [
    { id: "brief", title: "Brief", content: "Background **context**." },
    { id: "stage-1", title: "Stage 1", content: "- Scope\n- Acceptance" },
  ],
}

const choiceReview: PinpointReview = {
  title: "Architecture choices",
  points: [
    {
      id: "db",
      title: "Database",
      content: "Which database?",
      choices: {
        multiple: false,
        options: [
          { id: "pg", label: "Postgres", description: "Managed and mature" },
          { id: "sqlite", label: "SQLite" },
        ],
      },
    },
    {
      id: "features",
      title: "Features",
      content: "Pick features",
      choices: {
        multiple: true,
        options: [
          { id: "auth", label: "Auth" },
          { id: "search", label: "Search" },
        ],
      },
    },
    { id: "notes", title: "Notes", content: "Anything else?" },
  ],
}

describe("parseReviewInput", () => {
  test("normalizes title, summary, and generated point ids", () => {
    const result = parseReviewInput({
      title: "  Plan  ",
      summary: "  Context  ",
      points: [{ content: " First " }, { id: "custom", title: "  Title ", content: "Second" }],
    })

    expect(result).toEqual({
      ok: true,
      review: {
        title: "Plan",
        summary: "Context",
        points: [
          { id: "p1", content: "First" },
          { id: "custom", title: "Title", content: "Second" },
        ],
      },
    })
  })

  test("generated ids never collide with explicit ids", () => {
    const result = parseReviewInput({
      title: "Plan",
      points: [{ id: "p1", content: "First" }, { content: "Second" }, { content: "Third" }],
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.review.points.map((point) => point.id)).toEqual(["p1", "p2", "p3"])
  })

  test("keeps an explicit id out of the way of generated ids", () => {
    const result = parseReviewInput({
      title: "Plan",
      points: [{ content: "First" }, { id: "p1", content: "Second" }],
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.review.points.map((point) => point.id)).toEqual(["p1-2", "p1"])
  })

  test("rejects malformed input with model-readable reasons", () => {
    const invalid: unknown[] = [
      null,
      { title: "", points: [{ content: "x" }] },
      { title: "x".repeat(201), points: [{ content: "x" }] },
      { title: "Plan", summary: 42, points: [{ content: "x" }] },
      { title: "Plan", summary: "x".repeat(1001), points: [{ content: "x" }] },
      { title: "Plan", points: [] },
      { title: "Plan", points: Array.from({ length: MAX_POINTS + 1 }, () => ({ content: "x" })) },
      { title: "Plan", points: [null] },
      { title: "Plan", points: [{ content: "  " }] },
      { title: "Plan", points: [{ content: "x".repeat(MAX_POINT_CONTENT + 1) }] },
      { title: "Plan", points: [{ id: "-bad", content: "x" }] },
      { title: "Plan", points: [{ id: "dup", content: "x" }, { id: "dup", content: "y" }] },
      { title: "Plan", points: [{ title: 5, content: "x" }] },
    ]

    for (const input of invalid) {
      const result = parseReviewInput(input)
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.error.length).toBeGreaterThan(0)
    }
  })

  test("limits the total content across all points", () => {
    const result = parseReviewInput({
      title: "Plan",
      points: Array.from({ length: 6 }, () => ({ content: "x".repeat(MAX_POINT_CONTENT) })),
    })

    expect(result).toEqual({
      ok: false,
      error: "the total content of all points is limited to 100000 characters",
    })
  })

  test("normalizes single and multiple choice points with generated option ids", () => {
    const result = parseReviewInput({
      title: "Pick a path",
      points: [
        {
          content: "Which database?",
          choices: {
            options: [
              { label: "Postgres", recommended: true },
              { id: "o1", label: "SQLite", description: "  " },
            ],
          },
        },
        {
          id: "features",
          content: "Which features?",
          choices: {
            multiple: true,
            options: [
              { label: "  Auth  ", description: "  Sign in  ", recommended: true },
              { id: "search", label: "Search", recommended: true },
              { label: "Billing" },
            ],
          },
        },
      ],
    })

    expect(result).toEqual({
      ok: true,
      review: {
        title: "Pick a path",
        points: [
          {
            id: "p1",
            content: "Which database?",
            choices: {
              multiple: false,
              options: [{ id: "o1-2", label: "Postgres", recommended: true }, { id: "o1", label: "SQLite" }],
            },
          },
          {
            id: "features",
            content: "Which features?",
            choices: {
              multiple: true,
              options: [
                { id: "o1", label: "Auth", description: "Sign in", recommended: true },
                { id: "search", label: "Search", recommended: true },
                { id: "o3", label: "Billing" },
              ],
            },
          },
        ],
      },
    })
  })

  test("rejects malformed choice points with model-readable reasons", () => {
    const invalidChoices: unknown[] = [
      null,
      "yes",
      {},
      { options: [] },
      { options: [{ label: "" }] },
      { options: [{ label: "x".repeat(MAX_OPTION_LABEL + 1) }] },
      { options: [{ label: "a", description: 5 }] },
      { options: [{ label: "a", description: "x".repeat(MAX_OPTION_DESCRIPTION + 1) }] },
      { options: [{ label: "a", id: "-bad" }] },
      { options: [{ label: "a", id: "dup" }, { label: "b", id: "dup" }] },
      { options: Array.from({ length: MAX_OPTIONS + 1 }, (_, index) => ({ label: `Option ${index}` })) },
      { options: [{ label: "a" }], multiple: "yes" },
      { options: [{ label: "a", recommended: "yes" }] },
      {
        options: [
          { label: "a", recommended: true },
          { label: "b", recommended: true },
        ],
      },
    ]

    for (const choices of invalidChoices) {
      const result = parseReviewInput({ title: "Plan", points: [{ content: "Question", choices }] })
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.error.length).toBeGreaterThan(0)
    }
  })

  test("declares recommended options in the model-visible choice schema", () => {
    const option = PINPOINT_INPUT.properties.points.items.properties.choices.properties.options.items
    expect(option.properties.recommended.type).toBe("boolean")
    expect(PINPOINT_DESCRIPTION).toContain("recommended")
    expect(PINPOINT_DESCRIPTION).toContain("Agree")
  })

  test("guides diagrams as declarative Mermaid Markdown and preserves fenced source", () => {
    const content = "Flow:\n\n```mermaid\nflowchart LR\n  A[Plan] --> B[Review]\n```"
    const contentDescription = PINPOINT_INPUT.properties.points.items.properties.content.description

    expect(PINPOINT_DESCRIPTION).toContain("```mermaid")
    expect(PINPOINT_DESCRIPTION).toContain("HTML/CSS")
    expect(contentDescription).toContain("```mermaid")
    expect(contentDescription).toContain("HTML/CSS")

    const result = parseReviewInput({ title: "Diagram", points: [{ content }] })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.review.points[0]?.content).toBe(content)
  })
})

describe("parseFeedback", () => {
  const encode = (payload: unknown) => ({ [FEEDBACK_FIELD]: JSON.stringify(payload) })

  test("reads annotations, quoted selections, overall note, and unannotated semantics", () => {
    const result = parseFeedback(
      encode({
        version: 1,
        annotations: [
          { pointId: "stage-1", comment: "  Narrow the scope.  " },
          { pointId: "stage-1", quote: "  Keep the acceptance criteria.  ", comment: "Make it measurable." },
          { pointId: "brief", quote: "   ", comment: "No quote stored." },
        ],
        overall: "  Looks close.  ",
        unannotated: "agreed",
      }),
    )

    expect(result).toEqual({
      ok: true,
      feedback: {
        version: 1,
        annotations: [
          { pointId: "stage-1", comment: "Narrow the scope." },
          { pointId: "stage-1", quote: "Keep the acceptance criteria.", comment: "Make it measurable." },
          { pointId: "brief", comment: "No quote stored." },
        ],
        answers: [],
        overall: "Looks close.",
        unannotated: "agreed",
      },
    })
  })

  test("reads explicitly agreed text points and rejects malformed agreed lists", () => {
    const result = parseFeedback(
      encode({
        version: 1,
        annotations: [],
        agreed: [" brief ", "stage-1"],
        unannotated: "agreed",
      }),
    )

    expect(result).toEqual({
      ok: true,
      feedback: {
        version: 1,
        annotations: [],
        answers: [],
        agreed: ["brief", "stage-1"],
        unannotated: "agreed",
      },
    })

    const invalid: unknown[] = [
      encode({ version: 1, annotations: [], agreed: "brief" }),
      encode({ version: 1, annotations: [], agreed: [5] }),
      encode({ version: 1, annotations: [], agreed: [" "] }),
      encode({ version: 1, annotations: [], agreed: ["bad id"] }),
      encode({ version: 1, annotations: [], agreed: ["brief", "brief"] }),
      encode({ version: 1, annotations: [], agreed: Array.from({ length: MAX_POINTS + 1 }, () => "brief") }),
    ]
    for (const input of invalid) expect(parseFeedback(input).ok).toBe(false)
  })

  test("reads single, multiple, and custom choice answers", () => {
    const result = parseFeedback(
      encode({
        version: 1,
        annotations: [],
        answers: [
          { pointId: "db", selected: ["  pg  "] },
          { pointId: "features", selected: ["auth", "search"], custom: "  dark mode  " },
          { pointId: "notes", custom: "  keep it short  " },
        ],
      }),
    )

    expect(result).toEqual({
      ok: true,
      feedback: {
        version: 1,
        annotations: [],
        answers: [
          { pointId: "db", selected: ["pg"] },
          { pointId: "features", selected: ["auth", "search"], custom: "dark mode" },
          { pointId: "notes", selected: [], custom: "keep it short" },
        ],
        unannotated: "undecided",
      },
    })
  })

  test("defaults missing fields and trims empty text", () => {
    const result = parseFeedback(encode({ version: 1, annotations: [], overall: "   " }))

    expect(result).toEqual({
      ok: true,
      feedback: { version: 1, annotations: [], answers: [], unannotated: "undecided" },
    })
  })

  test("reads diagram element and whole-diagram annotations without touching source text", () => {
    const result = parseFeedback(
      encode({
        version: 1,
        annotations: [
          { pointId: "flow", comment: " Add retries. ", diagram: { block: 1, line: 3, id: " L_B_C_0 ", label: " 接口 ", kind: " edge " } },
          { pointId: "flow", comment: "  Simplify the whole figure. ", diagram: { block: 1 } },
          { pointId: "flow", comment: " Line only. ", diagram: { block: 2, line: 1, label: "接口", id: "", kind: "" } },
        ],
      }),
    )

    expect(result).toEqual({
      ok: true,
      feedback: {
        version: 1,
        annotations: [
          {
            pointId: "flow",
            comment: "Add retries.",
            diagram: { block: 1, line: 3, id: "L_B_C_0", label: "接口", kind: "edge" },
          },
          {
            pointId: "flow",
            comment: "Simplify the whole figure.",
            diagram: { block: 1 },
          },
          {
            pointId: "flow",
            comment: "Line only.",
            diagram: { block: 2, line: 1, label: "接口" },
          },
        ],
        answers: [],
        unannotated: "undecided",
      },
    })
  })

  test("rejects malformed diagram annotation targets", () => {
    const diagramCases: unknown[] = [
      null,
      "node",
      {},
      { block: 0 },
      { block: 1.5 },
      { block: "1" },
      { block: 1, line: 0 },
      { block: 1, line: 1.2 },
      { block: 1, line: "2" },
      { block: 1, line: 2, id: 5 },
      { block: 1, line: 2, id: "x".repeat(201) },
      { block: 1, line: 2, label: "x".repeat(501) },
      { block: 1, line: 2, kind: "x".repeat(65) },
    ]

    for (const diagram of diagramCases) {
      const result = parseFeedback(encode({ version: 1, annotations: [{ pointId: "p1", comment: "x", diagram }] }))
      expect(result.ok).toBe(false)
    }
  })

  test("rejects malformed payloads", () => {
    const inputs: unknown[] = [
      undefined,
      {},
      { [FEEDBACK_FIELD]: "" },
      { [FEEDBACK_FIELD]: "not json" },
      encode([]),
      encode({ version: 2 }),
      encode({ version: 1, annotations: "x" }),
      encode({ version: 1, annotations: [null] }),
      encode({ version: 1, annotations: [{ pointId: "", comment: "x" }] }),
      encode({ version: 1, annotations: [{ pointId: "a", comment: " " }] }),
      encode({ version: 1, annotations: [{ pointId: "a", comment: "x".repeat(MAX_COMMENT + 1) }] }),
      encode({ version: 1, annotations: [{ pointId: "a", quote: 5, comment: "x" }] }),
      encode({ version: 1, annotations: [{ pointId: "a", quote: "x".repeat(1001), comment: "x" }] }),
      encode({ version: 1, annotations: [], overall: 5 }),
      encode({ version: 1, annotations: [], unannotated: "yes" }),
      encode({ version: 1, annotations: [], answers: "x" }),
      encode({ version: 1, annotations: [], answers: [null] }),
      encode({ version: 1, annotations: [], answers: [{ pointId: "", selected: ["a"] }] }),
      encode({ version: 1, annotations: [], answers: [{ pointId: "a", selected: "x" }] }),
      encode({ version: 1, annotations: [], answers: [{ pointId: "a", selected: [5] }] }),
      encode({ version: 1, annotations: [], answers: [{ pointId: "a", selected: [""] }] }),
      encode({ version: 1, annotations: [], answers: [{ pointId: "a", selected: ["bad id"] }] }),
      encode({ version: 1, annotations: [], answers: [{ pointId: "a", selected: ["x", "x"] }] }),
      encode({ version: 1, annotations: [], answers: [{ pointId: "a", selected: [] }] }),
      encode({ version: 1, annotations: [], answers: [{ pointId: "a", selected: ["x"], custom: 5 }] }),
      encode({
        version: 1,
        annotations: [],
        answers: [{ pointId: "a", selected: ["x"], custom: "x".repeat(MAX_CHOICE_CUSTOM + 1) }],
      }),
      encode({
        version: 1,
        annotations: [],
        answers: [
          { pointId: "a", selected: ["x"] },
          { pointId: "a", selected: ["y"] },
        ],
      }),
    ]

    for (const input of inputs) {
      const result = parseFeedback(input)
      expect(result.ok).toBe(false)
    }
  })
})

describe("formatting tool results", () => {
  test("submitted feedback names annotated points, includes quoted selections, and records unannotated meaning", () => {
    const result = formatSubmitted(review, {
      version: 1,
      annotations: [
        { pointId: "stage-1", comment: "Keep the acceptance criteria.\nSplit stage 1." },
        { pointId: "stage-1", quote: "Split stage 1", comment: "Name the two slices." },
        { pointId: "missing", comment: "ignored" },
      ],
      answers: [],
      overall: "Tighten the brief.",
      unannotated: "undecided",
    })

    expect(result.content).toContain('Pinpoint review "Handoff plan" was submitted by the user.')
    expect(result.content).toContain("Overall note:\nTighten the brief.")
    expect(result.content).toContain("Annotations (2):")
    expect(result.content).toContain("1. [stage-1] Stage 1")
    expect(result.content).toContain("  Keep the acceptance criteria.\n  Split stage 1.")
    expect(result.content).toContain('2. [stage-1] Stage 1\n  Quote: "Split stage 1"\n  Name the two slices.')
    expect(result.content).toContain("Unannotated points (1): [brief] Brief")
    expect(result.content).toContain("Do not treat them as approved")
    expect(result.metadata).toEqual({
      outcome: "submitted",
      annotationCount: 2,
      answerCount: 0,
      agreedCount: 0,
      unannotated: "undecided",
    })
  })

  test("reports explicit point agreements separately from annotations and unannotated semantics", () => {
    const mixedReview: PinpointReview = {
      title: "Mixed review",
      points: [
        { id: "a", title: "A", content: "Text A" },
        { id: "b", title: "B", content: "Text B" },
        { id: "choice", title: "Choice", content: "Pick", choices: { multiple: false, options: [{ id: "x", label: "X" }] } },
      ],
    }
    const feedback: PinpointFeedback = {
      version: 1,
      annotations: [{ pointId: "a", comment: "Still clarify the date." }],
      answers: [],
      agreed: ["a", "b"],
      unannotated: "undecided",
    }

    expect(validateFeedbackTargets(mixedReview, feedback)).toEqual({ ok: true })
    const result = formatSubmitted(mixedReview, feedback)
    expect(result.content).toContain("Annotations (1):\n1. [a] A\n  Still clarify the date.")
    expect(result.content).toContain("Agreed (2):\n1. [a] A\n2. [b] B")
    expect(result.content).toContain("The user explicitly agreed with these points as written.")
    expect(result.content).toContain("Unannotated points (1): [choice] Choice")
    expect(result.content).toContain("Do not treat them as approved")
    expect(result.metadata).toEqual({
      outcome: "submitted",
      annotationCount: 1,
      answerCount: 0,
      agreedCount: 2,
      unannotated: "undecided",
    })

    const allAgreed = formatSubmitted(mixedReview, {
      version: 1,
      annotations: [],
      answers: [{ pointId: "choice", selected: ["x"] }],
      agreed: ["a", "b"],
      unannotated: "undecided",
    })
    expect(allAgreed.content).toContain("Every point received an annotation, answer, or explicit agreement.")
    expect(allAgreed.content).not.toContain("Unannotated points")

    const onlyAgreed = formatSubmitted(mixedReview, {
      version: 1,
      annotations: [],
      answers: [],
      agreed: ["a"],
      unannotated: "undecided",
    })
    expect(onlyAgreed.content).not.toContain("The user submitted no annotations, answers, or overall note.")
  })

  test("rejects agreed targets that are unknown or choice points", () => {
    const reviewWithChoice: PinpointReview = {
      title: "Targets",
      points: [
        { id: "text", content: "Text" },
        { id: "choice", content: "Pick", choices: { multiple: false, options: [{ id: "x", label: "X" }] } },
      ],
    }
    const feedback = (agreed: string[]): PinpointFeedback => ({
      version: 1,
      annotations: [],
      answers: [],
      agreed,
      unannotated: "undecided",
    })

    expect(validateFeedbackTargets(reviewWithChoice, feedback(["text"]))).toEqual({ ok: true })
    expect(validateFeedbackTargets(reviewWithChoice, feedback(["missing"]))).toMatchObject({ ok: false })
    expect(validateFeedbackTargets(reviewWithChoice, feedback(["choice"]))).toMatchObject({ ok: false })
  })

  test("formats choice answers with selected option labels, custom text, and ignored non-choice points", () => {
    const result = formatSubmitted(choiceReview, {
      version: 1,
      annotations: [{ pointId: "notes", comment: "Keep it short." }],
      answers: [
        { pointId: "db", selected: ["pg"] },
        { pointId: "features", selected: ["auth", "search"], custom: "Dark mode" },
        { pointId: "notes", selected: ["ignored"] },
        { pointId: "missing", selected: ["pg"] },
      ],
      unannotated: "undecided",
    })

    expect(result.content).toContain("Answers (2):")
    expect(result.content).toContain("1. [db] Database\n  Selected: Postgres [pg]")
    expect(result.content).toContain(
      "2. [features] Features\n  Selected: Auth [auth], Search [search]\n  Custom: Dark mode",
    )
    expect(result.content).toContain("Annotations (1):\n1. [notes] Notes\n  Keep it short.")
    expect(result.content).toContain("Every point received an annotation or answer.")
    expect(result.metadata).toEqual({
      outcome: "submitted",
      annotationCount: 1,
      answerCount: 2,
      agreedCount: 0,
      unannotated: "undecided",
    })
  })

  test("leaves unanswered choice points in the unannotated list", () => {
    const result = formatSubmitted(choiceReview, {
      version: 1,
      annotations: [],
      answers: [{ pointId: "db", selected: ["sqlite"] }],
      unannotated: "undecided",
    })

    expect(result.content).toContain("Unannotated points (2): [features] Features, [notes] Notes")
    expect(result.content).toContain("Do not treat them as approved")
  })

  test("agreed unannotated points and empty submissions are explicit", () => {
    const agreed = formatSubmitted(review, {
      version: 1,
      annotations: [{ pointId: "brief", comment: "Update dates." }],
      answers: [],
      unannotated: "agreed",
    })
    expect(agreed.content).toContain("agreed as-is")
    expect(agreed.metadata.annotationCount).toBe(1)

    const empty = formatSubmitted(review, { version: 1, annotations: [], answers: [], unannotated: "agreed" })
    expect(empty.content).toContain("no annotations, answers, or overall note")
    expect(empty.content).toContain("agreed as-is")

    const all = formatSubmitted(review, {
      version: 1,
      annotations: [
        { pointId: "brief", comment: "A" },
        { pointId: "stage-1", quote: "Scope", comment: "B" },
      ],
      answers: [],
      unannotated: "undecided",
    })
    expect(all.content).toContain("Every point received an annotation or answer.")
    expect(all.metadata.annotationCount).toBe(2)
  })

  test("formats diagram annotations with element labels, source lines, and whole-diagram scope", () => {
    const diagramReview: PinpointReview = {
      title: "Diagram plan",
      points: [
        {
          id: "flow",
          title: "Flow",
          content: "Intro\n\n```mermaid\nflowchart LR\n  A[需求] --> B[接口]\n  B --> C{评审}\n```\n\nOutro",
        },
      ],
    }
    const feedback: PinpointFeedback = {
      version: 1,
      annotations: [
        { pointId: "flow", comment: "缓存响应。", diagram: { block: 1, line: 3, id: "B", label: "接口", kind: "node" } },
        { pointId: "flow", comment: "拆成两步。", diagram: { block: 1, line: 2, id: "L_A_B_0", label: "需求 -> 接口", kind: "edge" } },
        { pointId: "flow", comment: "整体简化。", diagram: { block: 1 } },
        { pointId: "flow", comment: "保留原文。", quote: "Outro" },
      ],
      answers: [],
      unannotated: "undecided",
    }

    expect(validateFeedbackTargets(diagramReview, feedback)).toEqual({ ok: true })
    const result = formatSubmitted(diagramReview, feedback)
    expect(result.content).toContain('1. [flow] Flow\n  Diagram 1 · line 3 · node "接口" (id: B)\n  Source: B --> C{评审}\n  缓存响应。')
    expect(result.content).toContain(
      '2. [flow] Flow\n  Diagram 1 · line 2 · edge "需求 -> 接口" (id: L_A_B_0)\n  Source: A[需求] --> B[接口]\n  拆成两步。',
    )
    expect(result.content).toContain("3. [flow] Flow\n  Diagram 1 · whole diagram\n  整体简化。")
    expect(result.content).toContain('4. [flow] Flow\n  Quote: "Outro"\n  保留原文。')
    expect(result.metadata.annotationCount).toBe(4)
  })

  test("rejects diagram annotations whose block or line is not in the review snapshot", () => {
    const diagramReview: PinpointReview = {
      title: "Broken",
      points: [{ id: "flow", content: "```mermaid\nflowchart LR\n  A --> B\n```" }],
    }
    const feedback = (diagram: { block: number; line?: number }, pointId = "flow"): PinpointFeedback => ({
      version: 1,
      annotations: [{ pointId, comment: "note", diagram }],
      answers: [],
      unannotated: "undecided",
    })

    expect(validateFeedbackTargets(diagramReview, feedback({ block: 1, line: 2 }))).toEqual({ ok: true })
    expect(validateFeedbackTargets(diagramReview, feedback({ block: 1 }))).toEqual({ ok: true })
    expect(validateFeedbackTargets(diagramReview, feedback({ block: 2, line: 1 }))).toMatchObject({ ok: false })
    expect(validateFeedbackTargets(diagramReview, feedback({ block: 1, line: 4 }))).toMatchObject({ ok: false })
    expect(validateFeedbackTargets(diagramReview, feedback({ block: 1, line: 1 }, "missing"))).toMatchObject({ ok: false })
  })

  test("cancelled, invalid, unavailable, and unreadable feedback have distinct outcomes", () => {
    expect(formatCancelled(review).metadata.outcome).toBe("cancelled")
    expect(formatCancelled(review).content).toContain("Do not treat it as approval")
    expect(formatCancelled(review, "aborted").content).toContain("tool call was stopped")
    expect(formatInvalid("title must be a non-empty string").content).toContain("Pinpoint review was not opened")
    expect(formatUnavailable(review, "only top-level sessions").metadata.outcome).toBe("unavailable")
    expect(formatInvalidFeedback(review, "bad payload").content).toContain("could not be read (bad payload)")
  })
})
