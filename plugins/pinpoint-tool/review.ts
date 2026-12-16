// pinpoint 工具的纯逻辑：输入校验与要点编号、批注结果的解析与给模型的摘要。不碰 SDK，便于测试。
//
// 一次调用是一份不可变评审快照：模型给标题、可选摘要和若干要点，用户在界面上逐点批注后提交。
// 快照在评审期间不变，所以反馈直接用要点 id 对应，不需要原 pinpoint 的 master 标记、重锚或孤儿守卫。

import { mermaidBlocks } from "./mermaid"

export const PINPOINT_KIND = "pinpoint"
export const PINPOINT_VERSION = 1
export const FEEDBACK_FIELD = "feedback"

export const MAX_TITLE = 200
export const MAX_SUMMARY = 1_000
export const MAX_POINTS = 50
export const MAX_POINT_ID = 64
export const MAX_POINT_TITLE = 200
export const MAX_POINT_CONTENT = 20_000
export const MAX_TOTAL_CONTENT = 100_000
export const MAX_COMMENT = 8_000
export const MAX_OVERALL = 8_000
export const MAX_QUOTE = 1_000
export const MAX_ANNOTATIONS = 100
export const MAX_OPTIONS = 20
export const MAX_OPTION_ID = 64
export const MAX_OPTION_LABEL = 200
export const MAX_OPTION_DESCRIPTION = 1_000
export const MAX_CHOICE_CUSTOM = 2_000
export const MAX_DIAGRAM_ELEMENT_ID = 200
export const MAX_DIAGRAM_LABEL = 500
export const MAX_DIAGRAM_KIND = 64

export const PINPOINT_DESCRIPTION =
  "Ask the user to review a plan, proposal, or long text point by point in the Pinpoint panel, and wait for their annotations, answers, and explicit agreements. " +
  "Use it when the user should review or approve structured material before you continue (such as a handoff plan, a staged-goal plan, or a design draft), or when you need one or more structured questions answered. " +
  "Split the material into self-contained points; each point is either a text review item or a choice question. " +
  "Text points have an explicit Agree action that confirms the point as written, separate from annotations (a point may be both agreed and annotated). " +
  "A choice question sets `choices` with one or more options; single-select is the default and `multiple: true` makes it multi-select. " +
  "You may mark recommended options with `recommended: true`; omit recommendations when you have none. " +
  "The user can always type a custom answer, so do not add an 'Other' option yourself, and do not fake choices with Markdown checkboxes or lists. " +
  "Point content is Markdown and may include fenced ```mermaid blocks for diagrams (such as flowcharts and sequence diagrams); supply only the Mermaid source, with no raw HTML/CSS or Mermaid color/style overrides, because the panel automatically themes diagrams for light and dark and lets the user toggle source, maximize, and zoom them. " +
  "The user can annotate a specific diagram element or Mermaid source line; such an annotation reports the element and its source line, so update that line in the Mermaid source. " +
  "The review also has one overall note field. The call blocks until the user submits, cancels, or stops the call. " +
  "When it returns annotations, answers, and agreed points, revise the work accordingly; if the revision needs another review, call pinpoint again with the updated points."

/** Code Mode 目录里常驻的短描述：用 Use when 句式给出触发条件，完整规则与 schema 按需 search。 */
export const PINPOINT_SHORT_DESCRIPTION =
  "Use when you want the user to answer questions or review a plan, proposal, or any long text point by point."

export const PINPOINT_INPUT = {
  type: "object",
  properties: {
    title: {
      type: "string",
      description: "Short title of the review, shown in the panel and the session tab.",
    },
    summary: {
      type: "string",
      description: "Optional one-line context shown under the title. Not a review item.",
    },
    points: {
      type: "array",
      minItems: 1,
      maxItems: MAX_POINTS,
      description:
        "The review items, in reading order. Each item is shown as a numbered section with its own annotation field; items with `choices` show selectable options.",
      items: {
        type: "object",
        properties: {
          id: {
            type: "string",
            description:
              "Optional stable identifier for this point (letters, digits, dot, dash, underscore; at most 64 characters). Unique within the call. Generated as p1, p2, ... when omitted.",
          },
          title: {
            type: "string",
            description: "Optional short heading for this point.",
          },
          content: {
            type: "string",
            description:
              "The point's content in Markdown. For a choice point this is the question or prompt shown above the options. Use fenced ```mermaid blocks for diagrams (Mermaid source only; no raw HTML/CSS or color/style overrides). Keep it self-contained and focused on one reviewable idea.",
          },
          choices: {
            type: "object",
            description:
              "Turn this point into a selectable question. Single-select is the default; set `multiple: true` for multi-select. The user can always type a custom answer, so do not add an 'Other' option yourself.",
            properties: {
              multiple: {
                type: "boolean",
                description: "Allow selecting more than one option. Defaults to false (single-select).",
              },
              options: {
                type: "array",
                minItems: 1,
                maxItems: MAX_OPTIONS,
                description: "The offered options, in reading order.",
                items: {
                  type: "object",
                  properties: {
                    id: {
                      type: "string",
                      description:
                        "Optional stable identifier for this option (letters, digits, dot, dash, underscore; at most 64 characters). Unique within the point. Generated as o1, o2, ... when omitted.",
                    },
                    label: {
                      type: "string",
                      description: "Short option text shown next to the radio button or checkbox.",
                    },
                    description: {
                      type: "string",
                      description: "Optional supporting detail shown under the option label.",
                    },
                    recommended: {
                      type: "boolean",
                      description:
                        "Mark this option as your recommended answer (at most one option for single-select; any number for multi-select).",
                    },
                  },
                  required: ["label"],
                  additionalProperties: false,
                },
              },
            },
            required: ["options"],
            additionalProperties: false,
          },
        },
        required: ["content"],
        additionalProperties: false,
      },
    },
  },
  required: ["title", "points"],
  additionalProperties: false,
} as const

export interface PinpointChoiceOption {
  readonly id: string
  readonly label: string
  readonly description?: string
  readonly recommended?: boolean
}

export interface PinpointChoices {
  readonly multiple: boolean
  readonly options: readonly PinpointChoiceOption[]
}

export interface PinpointPoint {
  readonly id: string
  readonly title?: string
  readonly content: string
  readonly choices?: PinpointChoices
}

export interface PinpointReview {
  readonly title: string
  readonly summary?: string
  readonly points: readonly PinpointPoint[]
}

export type ReviewParseResult = { readonly ok: true; readonly review: PinpointReview } | { readonly ok: false; readonly error: string }

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function text(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined
}

type ChoiceParseResult =
  | { readonly ok: true; readonly choices?: PinpointChoices }
  | { readonly ok: false; readonly error: string }

function parseChoices(raw: unknown, index: number): ChoiceParseResult {
  if (raw === undefined) return { ok: true }
  if (!isRecord(raw)) return { ok: false, error: `points[${index}].choices must be an object when provided` }

  const rawMultiple = raw.multiple
  if (rawMultiple !== undefined && typeof rawMultiple !== "boolean")
    return { ok: false, error: `points[${index}].choices.multiple must be a boolean when provided` }

  const rawOptions = raw.options
  if (!Array.isArray(rawOptions) || rawOptions.length === 0)
    return { ok: false, error: `points[${index}].choices.options must be a non-empty array` }
  if (rawOptions.length > MAX_OPTIONS)
    return { ok: false, error: `points[${index}].choices.options is limited to ${MAX_OPTIONS} items` }

  const explicit: (string | undefined)[] = []
  const used = new Set<string>()
  for (let optionIndex = 0; optionIndex < rawOptions.length; optionIndex++) {
    const item = rawOptions[optionIndex]
    if (!isRecord(item))
      return { ok: false, error: `points[${index}].choices.options[${optionIndex}] must be an object` }
    const id = item.id
    if (id === undefined || id === null) {
      explicit.push(undefined)
      continue
    }
    if (typeof id !== "string")
      return { ok: false, error: `points[${index}].choices.options[${optionIndex}].id must be a string when provided` }
    const trimmed = id.trim()
    if (!trimmed)
      return { ok: false, error: `points[${index}].choices.options[${optionIndex}].id must not be empty` }
    if (trimmed.length > MAX_OPTION_ID)
      return {
        ok: false,
        error: `points[${index}].choices.options[${optionIndex}].id is limited to ${MAX_OPTION_ID} characters`,
      }
    if (!ID_PATTERN.test(trimmed))
      return {
        ok: false,
        error: `points[${index}].choices.options[${optionIndex}].id may only use letters, digits, dots, dashes and underscores, and must start with a letter or digit`,
      }
    if (used.has(trimmed))
      return { ok: false, error: `points[${index}].choices.options[${optionIndex}].id "${trimmed}" is used more than once` }
    used.add(trimmed)
    explicit.push(trimmed)
  }

  const options: PinpointChoiceOption[] = []
  let recommendedCount = 0
  for (let optionIndex = 0; optionIndex < rawOptions.length; optionIndex++) {
    const item = rawOptions[optionIndex] as Record<string, unknown>
    const rawLabel = text(item.label)
    const label = rawLabel?.trim() ?? ""
    if (!label)
      return {
        ok: false,
        error: `points[${index}].choices.options[${optionIndex}].label must be a non-empty string`,
      }
    if (label.length > MAX_OPTION_LABEL)
      return {
        ok: false,
        error: `points[${index}].choices.options[${optionIndex}].label is limited to ${MAX_OPTION_LABEL} characters (got ${label.length})`,
      }

    const rawDescription = item.description
    if (rawDescription !== undefined && typeof rawDescription !== "string")
      return {
        ok: false,
        error: `points[${index}].choices.options[${optionIndex}].description must be a string when provided`,
      }
    const description = typeof rawDescription === "string" ? rawDescription.trim() : ""
    if (description.length > MAX_OPTION_DESCRIPTION)
      return {
        ok: false,
        error: `points[${index}].choices.options[${optionIndex}].description is limited to ${MAX_OPTION_DESCRIPTION} characters (got ${description.length})`,
      }

    const rawRecommended = item.recommended
    if (rawRecommended !== undefined && typeof rawRecommended !== "boolean")
      return {
        ok: false,
        error: `points[${index}].choices.options[${optionIndex}].recommended must be a boolean when provided`,
      }
    const recommended = rawRecommended === true
    if (recommended) recommendedCount++

    let id = explicit[optionIndex]
    if (id === undefined) {
      const base = `o${optionIndex + 1}`
      id = base
      let suffix = 2
      while (used.has(id)) id = `${base}-${suffix++}`
      used.add(id)
    }

    options.push({
      id,
      label,
      ...(description ? { description } : {}),
      ...(recommended ? { recommended: true } : {}),
    })
  }

  if (rawMultiple !== true && recommendedCount > 1)
    return {
      ok: false,
      error: `points[${index}].choices.recommended allows at most one option for single-select`,
    }

  return { ok: true, choices: { multiple: rawMultiple === true, options } }
}

/** 模型给的参数 → 规范化评审快照，或者给模型看的错误原因。 */
export function parseReviewInput(input: unknown): ReviewParseResult {
  if (!isRecord(input)) return { ok: false, error: "pass an object with title and points" }

  const rawTitle = text(input.title)
  const title = rawTitle?.trim() ?? ""
  if (!title) return { ok: false, error: "title must be a non-empty string" }
  if (title.length > MAX_TITLE) return { ok: false, error: `title is limited to ${MAX_TITLE} characters (got ${title.length})` }

  const rawSummary = input.summary
  if (rawSummary !== undefined && typeof rawSummary !== "string")
    return { ok: false, error: "summary must be a string when provided" }
  const summary = typeof rawSummary === "string" ? rawSummary.trim() : ""
  if (summary.length > MAX_SUMMARY)
    return { ok: false, error: `summary is limited to ${MAX_SUMMARY} characters (got ${summary.length})` }

  if (!Array.isArray(input.points)) return { ok: false, error: "points must be a non-empty array" }
  if (input.points.length === 0) return { ok: false, error: "points must contain at least one point" }
  if (input.points.length > MAX_POINTS)
    return { ok: false, error: `points is limited to ${MAX_POINTS} items (got ${input.points.length})` }

  const explicit: (string | undefined)[] = []
  const used = new Set<string>()
  for (let index = 0; index < input.points.length; index++) {
    const item = input.points[index]
    if (!isRecord(item)) return { ok: false, error: `points[${index}] must be an object` }
    const id = item.id
    if (id === undefined || id === null) {
      explicit.push(undefined)
      continue
    }
    if (typeof id !== "string") return { ok: false, error: `points[${index}].id must be a string when provided` }
    const trimmed = id.trim()
    if (!trimmed) return { ok: false, error: `points[${index}].id must not be empty` }
    if (trimmed.length > MAX_POINT_ID)
      return { ok: false, error: `points[${index}].id is limited to ${MAX_POINT_ID} characters` }
    if (!ID_PATTERN.test(trimmed))
      return {
        ok: false,
        error: `points[${index}].id may only use letters, digits, dots, dashes and underscores, and must start with a letter or digit`,
      }
    if (used.has(trimmed)) return { ok: false, error: `points[${index}].id "${trimmed}" is used more than once` }
    used.add(trimmed)
    explicit.push(trimmed)
  }

  const points: PinpointPoint[] = []
  let total = 0
  for (let index = 0; index < input.points.length; index++) {
    const item = input.points[index] as Record<string, unknown>
    const rawContent = text(item.content)
    const content = rawContent?.trim() ?? ""
    if (!content) return { ok: false, error: `points[${index}].content must be a non-empty string` }
    if (content.length > MAX_POINT_CONTENT)
      return {
        ok: false,
        error: `points[${index}].content is limited to ${MAX_POINT_CONTENT} characters (got ${content.length})`,
      }
    total += content.length
    if (total > MAX_TOTAL_CONTENT)
      return { ok: false, error: `the total content of all points is limited to ${MAX_TOTAL_CONTENT} characters` }

    const rawPointTitle = item.title
    if (rawPointTitle !== undefined && typeof rawPointTitle !== "string")
      return { ok: false, error: `points[${index}].title must be a string when provided` }
    const pointTitle = typeof rawPointTitle === "string" ? rawPointTitle.trim() : ""
    if (pointTitle.length > MAX_POINT_TITLE)
      return {
        ok: false,
        error: `points[${index}].title is limited to ${MAX_POINT_TITLE} characters (got ${pointTitle.length})`,
      }

    const parsedChoices = parseChoices(item.choices, index)
    if (!parsedChoices.ok) return { ok: false, error: parsedChoices.error }

    let id = explicit[index]
    if (id === undefined) {
      const base = `p${index + 1}`
      id = base
      let suffix = 2
      while (used.has(id)) id = `${base}-${suffix++}`
      used.add(id)
    }

    points.push({
      id,
      ...(pointTitle ? { title: pointTitle } : {}),
      content,
      ...(parsedChoices.choices ? { choices: parsedChoices.choices } : {}),
    })
  }

  return {
    ok: true,
    review: summary ? { title, summary, points } : { title, points },
  }
}

export interface PinpointDiagramAnnotation {
  /** 1-based Mermaid block index within the point's Markdown content. */
  readonly block: number
  /** 1-based line inside that Mermaid block; omitted for a whole-diagram annotation or an unmapped element. */
  readonly line?: number
  /** Rendered element id when the annotation came from a diagram element. */
  readonly id?: string
  /** Rendered element label or source text summary for the user and model. */
  readonly label?: string
  /** Element kind such as node, edge, participant, message, note, or group. */
  readonly kind?: string
}

export interface PinpointAnnotation {
  readonly pointId: string
  readonly comment: string
  readonly quote?: string
  readonly diagram?: PinpointDiagramAnnotation
}

export interface PinpointChoiceAnswer {
  readonly pointId: string
  readonly selected: readonly string[]
  readonly custom?: string
}

export interface PinpointFeedback {
  readonly version: 1
  readonly annotations: readonly PinpointAnnotation[]
  readonly answers: readonly PinpointChoiceAnswer[]
  readonly agreed?: readonly string[]
  readonly overall?: string
  readonly unannotated: "undecided" | "agreed"
}

export type FeedbackParseResult =
  | { readonly ok: true; readonly feedback: PinpointFeedback }
  | { readonly ok: false; readonly error: string }

type DiagramParseResult = { readonly ok: true; readonly diagram?: PinpointDiagramAnnotation } | { readonly ok: false; readonly error: string }

function parseDiagram(raw: unknown, index: number): DiagramParseResult {
  if (raw === undefined) return { ok: true }
  const path = `feedback.annotations[${index}].diagram`
  if (!isRecord(raw)) return { ok: false, error: `${path} must be an object when provided` }

  const rawBlock = raw.block
  if (typeof rawBlock !== "number" || !Number.isInteger(rawBlock) || rawBlock < 1)
    return { ok: false, error: `${path}.block must be a positive integer` }
  const block = rawBlock

  const rawLine = raw.line
  if (rawLine !== undefined && (typeof rawLine !== "number" || !Number.isInteger(rawLine) || rawLine < 1))
    return { ok: false, error: `${path}.line must be a positive integer when provided` }
  const line = rawLine as number | undefined

  const optional = (key: "id" | "label" | "kind", max: number): { readonly ok: true; readonly value?: string } | { readonly ok: false; readonly error: string } => {
    const value = raw[key]
    if (value === undefined) return { ok: true }
    if (typeof value !== "string") return { ok: false, error: `${path}.${key} must be a string when provided` }
    const trimmed = value.trim()
    if (!trimmed) return { ok: true }
    if (trimmed.length > max)
      return { ok: false, error: `${path}.${key} is limited to ${max} characters (got ${trimmed.length})` }
    return { ok: true, value: trimmed }
  }

  const id = optional("id", MAX_DIAGRAM_ELEMENT_ID)
  if (!id.ok) return id
  const label = optional("label", MAX_DIAGRAM_LABEL)
  if (!label.ok) return label
  const kind = optional("kind", MAX_DIAGRAM_KIND)
  if (!kind.ok) return kind

  return {
    ok: true,
    diagram: {
      block,
      ...(line !== undefined ? { line } : {}),
      ...(id.value ? { id: id.value } : {}),
      ...(label.value ? { label: label.value } : {}),
      ...(kind.value ? { kind: kind.value } : {}),
    },
  }
}

/** 表单回答里 feedback 字段的 JSON → 结构化反馈。界面构造的载荷也再检查一遍，形状不对就说清楚。 */
export function parseFeedback(answer: unknown): FeedbackParseResult {
  if (!isRecord(answer)) return { ok: false, error: "form answer is missing" }
  const raw = answer[FEEDBACK_FIELD]
  if (typeof raw !== "string" || !raw.trim()) return { ok: false, error: "form answer has no feedback payload" }

  let decoded: unknown
  try {
    decoded = JSON.parse(raw)
  } catch (error) {
    return {
      ok: false,
      error: `feedback is not valid JSON (${error instanceof Error ? error.message : String(error)})`,
    }
  }
  if (!isRecord(decoded)) return { ok: false, error: "feedback must be a JSON object" }
  if (decoded.version !== PINPOINT_VERSION) return { ok: false, error: "feedback has an unsupported version" }

  const rawAnnotations = decoded.annotations
  if (rawAnnotations !== undefined && !Array.isArray(rawAnnotations))
    return { ok: false, error: "feedback.annotations must be an array" }
  if ((rawAnnotations?.length ?? 0) > MAX_ANNOTATIONS)
    return { ok: false, error: `feedback.annotations is limited to ${MAX_ANNOTATIONS} entries` }
  const annotations: PinpointAnnotation[] = []
  for (let index = 0; index < (rawAnnotations?.length ?? 0); index++) {
    const item = (rawAnnotations as unknown[])[index]
    if (!isRecord(item)) return { ok: false, error: `feedback.annotations[${index}] must be an object` }
    const pointId = text(item.pointId)?.trim() ?? ""
    if (!pointId) return { ok: false, error: `feedback.annotations[${index}].pointId must be a non-empty string` }
    const comment = text(item.comment)?.trim() ?? ""
    if (!comment) return { ok: false, error: `feedback.annotations[${index}].comment must be a non-empty string` }
    if (comment.length > MAX_COMMENT)
      return {
        ok: false,
        error: `feedback.annotations[${index}].comment is limited to ${MAX_COMMENT} characters (got ${comment.length})`,
      }
    const rawQuote = item.quote
    if (rawQuote !== undefined && typeof rawQuote !== "string")
      return { ok: false, error: `feedback.annotations[${index}].quote must be a string when provided` }
    const quote = typeof rawQuote === "string" ? rawQuote.trim() : ""
    if (quote.length > MAX_QUOTE)
      return {
        ok: false,
        error: `feedback.annotations[${index}].quote is limited to ${MAX_QUOTE} characters (got ${quote.length})`,
      }
    const parsedDiagram = parseDiagram(item.diagram, index)
    if (!parsedDiagram.ok) return parsedDiagram
    const diagram = parsedDiagram.diagram
    annotations.push({
      pointId,
      comment,
      ...(quote ? { quote } : {}),
      ...(diagram ? { diagram } : {}),
    })
  }

  const rawAnswers = decoded.answers
  if (rawAnswers !== undefined && !Array.isArray(rawAnswers))
    return { ok: false, error: "feedback.answers must be an array" }
  if ((rawAnswers?.length ?? 0) > MAX_POINTS)
    return { ok: false, error: `feedback.answers is limited to ${MAX_POINTS} entries` }
  const answers: PinpointChoiceAnswer[] = []
  const answeredPoints = new Set<string>()
  for (let index = 0; index < (rawAnswers?.length ?? 0); index++) {
    const item = (rawAnswers as unknown[])[index]
    if (!isRecord(item)) return { ok: false, error: `feedback.answers[${index}] must be an object` }
    const pointId = text(item.pointId)?.trim() ?? ""
    if (!pointId) return { ok: false, error: `feedback.answers[${index}].pointId must be a non-empty string` }
    if (answeredPoints.has(pointId))
      return { ok: false, error: `feedback.answers has more than one entry for point "${pointId}"` }

    const rawSelected = item.selected
    if (rawSelected !== undefined && !Array.isArray(rawSelected))
      return { ok: false, error: `feedback.answers[${index}].selected must be an array when provided` }
    if ((rawSelected?.length ?? 0) > MAX_OPTIONS)
      return { ok: false, error: `feedback.answers[${index}].selected is limited to ${MAX_OPTIONS} entries` }
    const selected: string[] = []
    const seenSelected = new Set<string>()
    for (let selectedIndex = 0; selectedIndex < (rawSelected?.length ?? 0); selectedIndex++) {
      const value = (rawSelected as unknown[])[selectedIndex]
      if (typeof value !== "string")
        return { ok: false, error: `feedback.answers[${index}].selected[${selectedIndex}] must be a string` }
      const id = value.trim()
      if (!id) return { ok: false, error: `feedback.answers[${index}].selected[${selectedIndex}] must not be empty` }
      if (id.length > MAX_OPTION_ID || !ID_PATTERN.test(id))
        return {
          ok: false,
          error: `feedback.answers[${index}].selected[${selectedIndex}] is not a valid option id`,
        }
      if (seenSelected.has(id))
        return { ok: false, error: `feedback.answers[${index}].selected repeats option "${id}"` }
      seenSelected.add(id)
      selected.push(id)
    }

    const rawCustom = item.custom
    if (rawCustom !== undefined && typeof rawCustom !== "string")
      return { ok: false, error: `feedback.answers[${index}].custom must be a string when provided` }
    const custom = typeof rawCustom === "string" ? rawCustom.trim() : ""
    if (custom.length > MAX_CHOICE_CUSTOM)
      return {
        ok: false,
        error: `feedback.answers[${index}].custom is limited to ${MAX_CHOICE_CUSTOM} characters (got ${custom.length})`,
      }
    if (selected.length === 0 && !custom)
      return { ok: false, error: `feedback.answers[${index}] must select an option or provide custom text` }

    answeredPoints.add(pointId)
    answers.push(custom ? { pointId, selected, custom } : { pointId, selected })
  }

  const rawAgreed = decoded.agreed
  if (rawAgreed !== undefined && !Array.isArray(rawAgreed))
    return { ok: false, error: "feedback.agreed must be an array" }
  if ((rawAgreed?.length ?? 0) > MAX_POINTS)
    return { ok: false, error: `feedback.agreed is limited to ${MAX_POINTS} entries` }
  const agreed: string[] = []
  const agreedPoints = new Set<string>()
  for (let index = 0; index < (rawAgreed?.length ?? 0); index++) {
    const value = (rawAgreed as unknown[])[index]
    if (typeof value !== "string")
      return { ok: false, error: `feedback.agreed[${index}] must be a string` }
    const pointId = value.trim()
    if (!pointId) return { ok: false, error: `feedback.agreed[${index}] must not be empty` }
    if (pointId.length > MAX_POINT_ID || !ID_PATTERN.test(pointId))
      return { ok: false, error: `feedback.agreed[${index}] is not a valid point id` }
    if (agreedPoints.has(pointId))
      return { ok: false, error: `feedback.agreed repeats point "${pointId}"` }
    agreedPoints.add(pointId)
    agreed.push(pointId)
  }

  const rawOverall = decoded.overall
  if (rawOverall !== undefined && typeof rawOverall !== "string")
    return { ok: false, error: "feedback.overall must be a string when provided" }
  const overall = typeof rawOverall === "string" ? rawOverall.trim() : ""
  if (overall.length > MAX_OVERALL)
    return { ok: false, error: `feedback.overall is limited to ${MAX_OVERALL} characters (got ${overall.length})` }

  const rawUnannotated = decoded.unannotated
  if (rawUnannotated !== undefined && rawUnannotated !== "undecided" && rawUnannotated !== "agreed")
    return { ok: false, error: "feedback.unannotated must be undecided or agreed" }
  const unannotated = rawUnannotated === "agreed" ? "agreed" : "undecided"

  return {
    ok: true,
    feedback: {
      version: PINPOINT_VERSION,
      annotations,
      answers,
      ...(agreed.length > 0 ? { agreed } : {}),
      ...(overall ? { overall } : {}),
      unannotated,
    },
  }
}

export type FeedbackTargetValidation = { readonly ok: true } | { readonly ok: false; readonly error: string }

/** Diagram annotations must point at a Mermaid block and line that exist in the immutable review snapshot. */
export function validateFeedbackTargets(review: PinpointReview, feedback: PinpointFeedback): FeedbackTargetValidation {
  const byID = new Map(review.points.map((point) => [point.id, point]))
  for (let index = 0; index < (feedback.agreed?.length ?? 0); index++) {
    const pointId = feedback.agreed![index]!
    const point = byID.get(pointId)
    if (!point) return { ok: false, error: `feedback.agreed[${index}] refers to unknown point "${pointId}"` }
    if (point.choices)
      return {
        ok: false,
        error: `feedback.agreed[${index}] refers to choice point "${pointId}"; only text points can be marked as agreed`,
      }
  }
  for (let index = 0; index < feedback.annotations.length; index++) {
    const annotation = feedback.annotations[index]!
    const diagram = annotation.diagram
    if (!diagram) continue
    const point = byID.get(annotation.pointId)
    if (!point) return { ok: false, error: `feedback.annotations[${index}] refers to unknown point "${annotation.pointId}"` }
    const blocks = mermaidBlocks(point.content)
    const block = blocks[diagram.block - 1]
    if (!block)
      return {
        ok: false,
        error: `feedback.annotations[${index}].diagram.block ${diagram.block} does not exist in point "${point.id}"`,
      }
    if (diagram.line !== undefined && diagram.line > block.lines.length)
      return {
        ok: false,
        error: `feedback.annotations[${index}].diagram.line ${diagram.line} is outside Mermaid diagram ${diagram.block} of point "${point.id}" (${block.lines.length} lines)`,
      }
  }
  return { ok: true }
}

export interface PinpointToolResult {
  readonly content: string
  readonly metadata: {
    readonly outcome: "submitted" | "cancelled" | "invalid" | "unavailable" | "invalid-feedback"
    readonly reviewID?: string
    readonly annotationCount?: number
    readonly answerCount?: number
    readonly agreedCount?: number
    readonly unannotated?: "undecided" | "agreed"
  }
}

function pointLabel(index: number, point: PinpointPoint): string {
  const title = point.title ? `${point.title}` : `Point ${index + 1}`
  return `[${point.id}] ${title}`
}

function diagramElementDescriptor(diagram: PinpointDiagramAnnotation): string | undefined {
  const label = diagram.label?.replace(/\s+/g, " ").trim()
  const kind = diagram.kind?.trim()
  const id = diagram.id?.trim()
  const name = [kind, label ? `"${label.replace(/"/g, "'")}"` : undefined].filter((part): part is string => !!part).join(" ")
  if (name && id) return `${name} (id: ${id})`
  if (name) return name
  if (id) return `id: ${id}`
  return undefined
}

function quoteComment(comment: string): string {
  return comment
    .split(/\r?\n/)
    .map((line) => (line ? `  ${line}` : ""))
    .join("\n")
}

/** 用户提交后的模型可见摘要：总体意见、逐条批注（引用原文要点）、选择题答案、逐点同意、未批注要点及用户选定的含义。 */
export function formatSubmitted(review: PinpointReview, feedback: PinpointFeedback): PinpointToolResult {
  const byID = new Map(review.points.map((point, index) => [point.id, { point, index }]))
  const annotations = feedback.annotations.flatMap((entry) => {
    const found = byID.get(entry.pointId)
    return found ? [{ ...entry, point: found.point, index: found.index }] : []
  })
  const answers = feedback.answers.flatMap((entry) => {
    const found = byID.get(entry.pointId)
    if (!found?.point.choices) return []
    const options = new Map(found.point.choices.options.map((option) => [option.id, option]))
    return [{ ...entry, point: found.point, index: found.index, options }]
  })
  const agreed = (feedback.agreed ?? []).flatMap((pointId) => {
    const found = byID.get(pointId)
    if (!found || found.point.choices) return []
    return [{ point: found.point, index: found.index }]
  })
  const addressed = new Set([
    ...annotations.map((entry) => entry.pointId),
    ...answers.map((entry) => entry.pointId),
    ...agreed.map((entry) => entry.point.id),
  ])
  const remaining = review.points.filter((point) => !addressed.has(point.id))

  const lines: string[] = [`Pinpoint review "${review.title}" was submitted by the user.`]
  if (annotations.length === 0 && answers.length === 0 && agreed.length === 0 && !feedback.overall) {
    lines.push("The user submitted no annotations, answers, or overall note.")
  }
  if (feedback.overall) {
    lines.push("", "Overall note:", feedback.overall)
  }
  if (annotations.length > 0) {
    lines.push("", `Annotations (${annotations.length}):`)
    annotations.forEach((entry, index) => {
      lines.push(`${index + 1}. ${pointLabel(entry.index, entry.point)}`)
      if (entry.quote) lines.push(`  Quote: "${entry.quote}"`)
      if (entry.diagram) {
        const block = mermaidBlocks(entry.point.content)[entry.diagram.block - 1]
        const descriptor = diagramElementDescriptor(entry.diagram)
        const placement =
          entry.diagram.line !== undefined
            ? `line ${entry.diagram.line}`
            : descriptor
              ? undefined
              : "whole diagram"
        const target = [placement, descriptor].filter((part): part is string => !!part)
        lines.push(`  Diagram ${entry.diagram.block}${target.length > 0 ? ` · ${target.join(" · ")}` : ""}`)
        if (entry.diagram.line !== undefined && block) {
          const sourceLine = block.lines[entry.diagram.line - 1]
          if (sourceLine !== undefined) lines.push(`  Source: ${sourceLine.trim() || "(blank line)"}`)
        }
      }
      lines.push(quoteComment(entry.comment))
    })
  }
  if (answers.length > 0) {
    lines.push("", `Answers (${answers.length}):`)
    answers.forEach((entry, index) => {
      lines.push(`${index + 1}. ${pointLabel(entry.index, entry.point)}`)
      if (entry.selected.length > 0) {
        const picked = entry.selected.map((id) => {
          const option = entry.options.get(id)
          return option ? `${option.label} [${id}]` : id
        })
        lines.push(`  Selected: ${picked.join(", ")}`)
      }
      if (entry.custom) lines.push(`  Custom: ${entry.custom}`)
    })
  }
  if (agreed.length > 0) {
    lines.push("", `Agreed (${agreed.length}):`)
    agreed.forEach((entry, index) => {
      lines.push(`${index + 1}. ${pointLabel(entry.index, entry.point)}`)
    })
    lines.push("The user explicitly agreed with these points as written.")
  }
  if (remaining.length > 0) {
    const labels = remaining.map((point) => `[${point.id}]${point.title ? ` ${point.title}` : ""}`).join(", ")
    lines.push("", `Unannotated points (${remaining.length}): ${labels}`)
    if (feedback.unannotated === "agreed") {
      lines.push("The user marked the unannotated points as agreed as-is.")
    } else {
      lines.push(
        "The user left the unannotated points undecided. Do not treat them as approved; ask the user or keep them in mind when revising.",
      )
    }
  } else {
    lines.push(
      "",
      agreed.length > 0
        ? "Every point received an annotation, answer, or explicit agreement."
        : "Every point received an annotation or answer.",
    )
  }

  return {
    content: lines.join("\n"),
    metadata: {
      outcome: "submitted",
      annotationCount: annotations.length,
      answerCount: answers.length,
      agreedCount: agreed.length,
      unannotated: feedback.unannotated,
    },
  }
}

export function formatCancelled(review: PinpointReview, reason: "user" | "aborted" = "user"): PinpointToolResult {
  return {
    content:
      reason === "aborted"
        ? `Pinpoint review "${review.title}" was cancelled because the tool call was stopped before the user submitted feedback.`
        : `Pinpoint review "${review.title}" was cancelled by the user without submitting feedback. Do not treat it as approval; ask the user how to proceed.`,
    metadata: { outcome: "cancelled" },
  }
}

export function formatInvalid(error: string): PinpointToolResult {
  return {
    content: `Pinpoint review was not opened: ${error}.`,
    metadata: { outcome: "invalid" },
  }
}

export function formatUnavailable(review: PinpointReview | undefined, error: string): PinpointToolResult {
  return {
    content: `Pinpoint review${review ? ` "${review.title}"` : ""} is unavailable: ${error}.`,
    metadata: { outcome: "unavailable" },
  }
}

export function formatInvalidFeedback(review: PinpointReview, error: string): PinpointToolResult {
  return {
    content: `The user submitted Pinpoint review "${review.title}", but its feedback could not be read (${error}). Ask the user to submit the review again.`,
    metadata: { outcome: "invalid-feedback" },
  }
}
