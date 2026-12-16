// 官方 session.form 载荷与本插件评审数据之间的收窄：界面不假设服务端或别处写入的形状永远正确。
export const PINPOINT_KIND = "pinpoint"
export const PINPOINT_VERSION = 1
export const FEEDBACK_FIELD = "feedback"

export type PinpointUnannotated = "undecided" | "agreed"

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
  readonly formID: string
  readonly sessionID: string
  readonly title: string
  readonly summary?: string
  readonly points: readonly PinpointPoint[]
}

export interface PinpointFormLike {
  readonly id: string
  readonly sessionID: string
  readonly title?: unknown
  readonly metadata?: unknown
}

export interface PinpointDiagramAnnotation {
  /** 1-based Mermaid block index inside the point's Markdown content. */
  readonly block: number
  /** 1-based line inside the Mermaid block; omitted for whole-diagram annotations. */
  readonly line?: number
  /** Rendered element id when the annotation targets a diagram element. */
  readonly id?: string
  /** Element or source text summary shown on the annotation card. */
  readonly label?: string
  /** Element kind such as node, edge, participant, message, note, or group. */
  readonly kind?: string
}

export interface PinpointSelectionAnnotation {
  readonly id: string
  readonly quote: string
  readonly comment: string
  readonly diagram?: PinpointDiagramAnnotation
}

/** Two diagram annotations share a draft when they point at the same block and line, or at the same whole diagram. */
export function diagramTargetKey(target: PinpointDiagramAnnotation): string {
  if (target.line !== undefined) return `line:${target.line}`
  if (target.kind || target.id || target.label) return `element:${target.kind ?? ""}:${target.id ?? ""}:${target.label ?? ""}`
  return "whole"
}

export function sameDiagramTarget(a: PinpointDiagramAnnotation, b: PinpointDiagramAnnotation): boolean {
  return a.block === b.block && diagramTargetKey(a) === diagramTargetKey(b)
}

export interface PinpointChoiceDraft {
  readonly selected: readonly string[]
  readonly custom: string
  readonly customSelected: boolean
}

export interface PinpointDraftLike {
  readonly overall: string
  readonly points: Readonly<Record<string, string>>
  readonly selections?: Readonly<Record<string, readonly PinpointSelectionAnnotation[]>>
  readonly answers?: Readonly<Record<string, PinpointChoiceDraft | undefined>>
  readonly agreed?: Readonly<Record<string, boolean | undefined>>
  readonly unannotated: PinpointUnannotated
}

const EMPTY_ANSWER: PinpointChoiceDraft = Object.freeze({
  selected: Object.freeze([]),
  custom: "",
  customSelected: false,
})

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/** 一张待处理的表单能否作为 Pinpoint 评审显示；形状不对或不是本能力的一律忽略。 */
export function decodeReview(form: PinpointFormLike): PinpointReview | undefined {
  if (!isRecord(form.metadata)) return undefined
  const metadata = form.metadata
  if (metadata.kind !== PINPOINT_KIND || metadata.version !== PINPOINT_VERSION) return undefined
  if (!Array.isArray(metadata.points) || metadata.points.length === 0) return undefined

  const seen = new Set<string>()
  const points: PinpointPoint[] = []
  for (const item of metadata.points) {
    if (!isRecord(item)) return undefined
    const id = typeof item.id === "string" ? item.id.trim() : ""
    const content = typeof item.content === "string" ? item.content : ""
    if (!id || seen.has(id) || !content.trim()) return undefined
    if (item.title !== undefined && typeof item.title !== "string") return undefined
    seen.add(id)
    const title = typeof item.title === "string" && item.title.trim() ? item.title.trim() : undefined
    let choices: PinpointChoices | undefined
    if (item.choices !== undefined) {
      if (!isRecord(item.choices)) return undefined
      const rawMultiple = item.choices.multiple
      if (rawMultiple !== undefined && typeof rawMultiple !== "boolean") return undefined
      const rawOptions = item.choices.options
      if (!Array.isArray(rawOptions) || rawOptions.length === 0) return undefined
      const optionIDs = new Set<string>()
      const options: PinpointChoiceOption[] = []
      let recommendedCount = 0
      for (const rawOption of rawOptions) {
        if (!isRecord(rawOption)) return undefined
        const optionID = typeof rawOption.id === "string" ? rawOption.id.trim() : ""
        const label = typeof rawOption.label === "string" ? rawOption.label.trim() : ""
        if (!optionID || optionIDs.has(optionID) || !label) return undefined
        if (rawOption.description !== undefined && typeof rawOption.description !== "string") return undefined
        if (rawOption.recommended !== undefined && typeof rawOption.recommended !== "boolean") return undefined
        optionIDs.add(optionID)
        const description =
          typeof rawOption.description === "string" && rawOption.description.trim()
            ? rawOption.description.trim()
            : undefined
        const recommended = rawOption.recommended === true
        if (recommended) recommendedCount++
        options.push({
          id: optionID,
          label,
          ...(description ? { description } : {}),
          ...(recommended ? { recommended: true } : {}),
        })
      }
      if (rawMultiple !== true && recommendedCount > 1) return undefined
      choices = { multiple: rawMultiple === true, options }
    }
    points.push({
      id,
      ...(title ? { title } : {}),
      content,
      ...(choices ? { choices } : {}),
    })
  }

  if (metadata.summary !== undefined && typeof metadata.summary !== "string") return undefined
  const summary = typeof metadata.summary === "string" && metadata.summary.trim() ? metadata.summary.trim() : undefined
  const title = typeof form.title === "string" ? form.title : ""

  return {
    formID: form.id,
    sessionID: form.sessionID,
    title,
    ...(summary ? { summary } : {}),
    points,
  }
}

/** 会话当前待评审的 Pinpoint 表单，按数据层给出的顺序。 */
export function decodePendingReviews(
  forms: readonly PinpointFormLike[] | undefined,
  sessionID: string,
): readonly PinpointReview[] {
  if (!forms) return []
  const reviews: PinpointReview[] = []
  for (const form of forms) {
    if (form.sessionID !== sessionID) continue
    const review = decodeReview(form)
    if (review) reviews.push(review)
  }
  return reviews
}

/** 某个要点下的所选文字批注，按用户添加顺序。 */
export function selectionsOf(draft: PinpointDraftLike, pointID: string): readonly PinpointSelectionAnnotation[] {
  return draft.selections?.[pointID] ?? []
}

/** 某个选择题要点的作答草稿；没有时给一个空答案。 */
export function choiceAnswerOf(draft: PinpointDraftLike, pointID: string): PinpointChoiceDraft {
  return draft.answers?.[pointID] ?? EMPTY_ANSWER
}

/** 某个纯文本要点是否被用户逐点明确同意。 */
export function pointAgreed(draft: PinpointDraftLike, pointID: string): boolean {
  return draft.agreed?.[pointID] === true
}

/** 选择题里被模型标记为推荐的选项 id，按选项顺序。 */
export function recommendedOptionIDs(choices: PinpointChoices): readonly string[] {
  return choices.options.filter((option) => option.recommended === true).map((option) => option.id)
}

/** 当前选择题答案是否恰好等于推荐答案（没有启用自定义答案且选中项完全一致）。 */
export function choiceMatchesRecommendation(choices: PinpointChoices, answer: PinpointChoiceDraft): boolean {
  const recommended = recommendedOptionIDs(choices)
  if (recommended.length === 0 || answer.customSelected) return false
  if (answer.selected.length !== recommended.length) return false
  return recommended.every((id) => answer.selected.includes(id))
}

/** 选择题答案是否有实际内容：选了选项，或启用了自定义答案且输入非空。 */
export function choiceAnswerPresent(answer: PinpointChoiceDraft): boolean {
  return answer.selected.length > 0 || (answer.customSelected && answer.custom.trim().length > 0)
}

/** 一个选择题要点是否已作答。 */
export function choiceAnswered(draft: PinpointDraftLike, pointID: string): boolean {
  return choiceAnswerPresent(choiceAnswerOf(draft, pointID))
}

/** 一个要点下有内容的批注条数：整点批注 + 各条所选文字批注（空输入不算）。 */
export function pointCommentCount(draft: PinpointDraftLike, pointID: string): number {
  const general = (draft.points[pointID] ?? "").trim() ? 1 : 0
  const selections = selectionsOf(draft, pointID).filter((item) => item.comment.trim().length > 0).length
  return general + selections
}

/** 草稿里真正有内容的批注总条数（不含总体意见）。 */
export function annotationCount(review: PinpointReview, draft: PinpointDraftLike): number {
  let count = 0
  for (const point of review.points) count += pointCommentCount(draft, point.id)
  return count
}

/** 已作答的选择题要点数量。 */
export function answeredChoiceCount(review: PinpointReview, draft: PinpointDraftLike): number {
  let count = 0
  for (const point of review.points) {
    if (point.choices && choiceAnswered(draft, point.id)) count++
  }
  return count
}

/** 被用户逐点明确同意的纯文本要点数量。 */
export function agreedPointCount(review: PinpointReview, draft: PinpointDraftLike): number {
  let count = 0
  for (const point of review.points) {
    if (!point.choices && pointAgreed(draft, point.id)) count++
  }
  return count
}

/** 至少有一条批注、已作答或已被逐点同意的要点数量；进度条与“未批注要点”语义按要点算。 */
export function addressedPointCount(review: PinpointReview, draft: PinpointDraftLike): number {
  let count = 0
  for (const point of review.points) {
    if (
      pointCommentCount(draft, point.id) > 0 ||
      (point.choices && choiceAnswered(draft, point.id)) ||
      (!point.choices && pointAgreed(draft, point.id))
    )
      count++
  }
  return count
}

/** 尚未批注、未作答且未被逐点同意的要点数量。 */
export function unannotatedCount(review: PinpointReview, draft: PinpointDraftLike): number {
  return review.points.length - addressedPointCount(review, draft)
}

export function draftIsEmpty(review: PinpointReview, draft: PinpointDraftLike): boolean {
  return (
    annotationCount(review, draft) === 0 &&
    answeredChoiceCount(review, draft) === 0 &&
    agreedPointCount(review, draft) === 0 &&
    !draft.overall.trim()
  )
}

function feedbackDiagram(target: PinpointDiagramAnnotation): PinpointDiagramAnnotation | undefined {
  if (!Number.isInteger(target.block) || target.block < 1) return undefined
  const line = target.line !== undefined && Number.isInteger(target.line) && target.line >= 1 ? target.line : undefined
  const clean = (value: string | undefined) => {
    const trimmed = value?.trim()
    return trimmed ? trimmed : undefined
  }
  const id = clean(target.id)
  const label = clean(target.label)
  const kind = clean(target.kind)
  return {
    block: target.block,
    ...(line !== undefined ? { line } : {}),
    ...(id ? { id } : {}),
    ...(label ? { label } : {}),
    ...(kind ? { kind } : {}),
  }
}

/** 构造 session.form.reply 的 answer：feedback 字段是 JSON 字符串。 */
export function buildFeedbackAnswer(
  review: PinpointReview,
  draft: PinpointDraftLike,
): { readonly [FEEDBACK_FIELD]: string } {
  const annotations = review.points.flatMap((point) => {
    const entries: Array<{
      pointId: string
      comment: string
      quote?: string
      diagram?: PinpointDiagramAnnotation
    }> = []
    for (const item of selectionsOf(draft, point.id)) {
      const comment = item.comment.trim()
      if (!comment) continue
      const diagram = item.diagram ? feedbackDiagram(item.diagram) : undefined
      if (diagram) {
        entries.push({ pointId: point.id, comment, diagram })
        continue
      }
      const quote = item.quote.trim()
      entries.push(quote ? { pointId: point.id, comment, quote } : { pointId: point.id, comment })
    }
    const general = (draft.points[point.id] ?? "").trim()
    if (general) entries.push({ pointId: point.id, comment: general })
    return entries
  })
  const answers = review.points.flatMap((point) => {
    if (!point.choices) return []
    const raw = choiceAnswerOf(draft, point.id)
    let selected = point.choices.options
      .filter((option) => raw.selected.includes(option.id))
      .map((option) => option.id)
    if (!point.choices.multiple) selected = selected.slice(0, 1)
    const custom = raw.customSelected && raw.custom.trim() ? raw.custom.trim() : ""
    if (!point.choices.multiple && custom) selected = []
    if (selected.length === 0 && !custom) return []
    return [{ pointId: point.id, selected, ...(custom ? { custom } : {}) }]
  })
  const agreed = review.points
    .filter((point) => !point.choices && pointAgreed(draft, point.id))
    .map((point) => point.id)
  const overall = draft.overall.trim()
  const payload = {
    version: PINPOINT_VERSION,
    annotations,
    ...(answers.length > 0 ? { answers } : {}),
    ...(agreed.length > 0 ? { agreed } : {}),
    ...(overall ? { overall } : {}),
    unannotated: draft.unannotated === "agreed" ? "agreed" : "undecided",
  }
  return { [FEEDBACK_FIELD]: JSON.stringify(payload) }
}
