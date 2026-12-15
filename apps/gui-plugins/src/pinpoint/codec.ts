// 官方 session.form 载荷与本插件评审数据之间的收窄：界面不假设服务端或别处写入的形状永远正确。
export const PINPOINT_KIND = "pinpoint"
export const PINPOINT_VERSION = 1
export const FEEDBACK_FIELD = "feedback"

export type PinpointUnannotated = "undecided" | "agreed"

export interface PinpointPoint {
  readonly id: string
  readonly title?: string
  readonly content: string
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

export interface PinpointSelectionAnnotation {
  readonly id: string
  readonly quote: string
  readonly comment: string
}

export interface PinpointDraftLike {
  readonly overall: string
  readonly points: Readonly<Record<string, string>>
  readonly selections?: Readonly<Record<string, readonly PinpointSelectionAnnotation[]>>
  readonly unannotated: PinpointUnannotated
}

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
    points.push(title ? { id, title, content } : { id, content })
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

/** 至少有一条批注的要点数量；进度条与“未批注要点”语义按要点算。 */
export function annotatedPointCount(review: PinpointReview, draft: PinpointDraftLike): number {
  let count = 0
  for (const point of review.points) {
    if (pointCommentCount(draft, point.id) > 0) count++
  }
  return count
}

/** 尚未批注的要点数量。 */
export function unannotatedCount(review: PinpointReview, draft: PinpointDraftLike): number {
  return review.points.length - annotatedPointCount(review, draft)
}

export function draftIsEmpty(review: PinpointReview, draft: PinpointDraftLike): boolean {
  return annotationCount(review, draft) === 0 && !draft.overall.trim()
}

/** 构造 session.form.reply 的 answer：feedback 字段是 JSON 字符串。 */
export function buildFeedbackAnswer(
  review: PinpointReview,
  draft: PinpointDraftLike,
): { readonly [FEEDBACK_FIELD]: string } {
  const annotations = review.points.flatMap((point) => {
    const entries: Array<{ pointId: string; comment: string; quote?: string }> = []
    for (const item of selectionsOf(draft, point.id)) {
      const comment = item.comment.trim()
      if (!comment) continue
      const quote = item.quote.trim()
      entries.push(quote ? { pointId: point.id, comment, quote } : { pointId: point.id, comment })
    }
    const general = (draft.points[point.id] ?? "").trim()
    if (general) entries.push({ pointId: point.id, comment: general })
    return entries
  })
  const overall = draft.overall.trim()
  const payload = {
    version: PINPOINT_VERSION,
    annotations,
    ...(overall ? { overall } : {}),
    unannotated: draft.unannotated === "agreed" ? "agreed" : "undecided",
  }
  return { [FEEDBACK_FIELD]: JSON.stringify(payload) }
}
