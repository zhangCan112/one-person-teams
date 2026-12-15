import type { TopologyLayout } from "./layout"

export type ViewportAlign = "top-left" | "center"

/** The zoom a fit or a zoom step never goes below. */
export const MIN_ZOOM = 0.35
/** The zoom a zoom step never goes above; a fit never needs more than 1. */
export const MAX_ZOOM = 1.8
/** The CSS-pixel margin the tree keeps from the viewport edges when fitted. */
export const FIT_PAD = 28

export type ViewportTransform = {
  readonly x: number
  readonly y: number
  readonly zoom: number
}

/** The tree's content bounding box in layout coordinates, over every positioned node. */
function contentBounds(layout: TopologyLayout): {
  readonly minX: number
  readonly minY: number
  readonly maxX: number
  readonly maxY: number
} {
  let minX = Number.POSITIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY
  for (const item of layout.nodes) {
    if (item.x < minX) minX = item.x
    if (item.y < minY) minY = item.y
    if (item.x + item.width > maxX) maxX = item.x + item.width
    if (item.y + item.height > maxY) maxY = item.y + item.height
  }
  // The storey bands and their captions belong to the frame too, so a fit never clips them at the canvas edge.
  for (const band of layout.bands) {
    if (band.x < minX) minX = band.x
    if (band.y < minY) minY = band.y
    if (band.x + band.width > maxX) maxX = band.x + band.width
    if (band.y + band.height > maxY) maxY = band.y + band.height
  }
  return { minX, minY, maxX, maxY }
}

/**
 * Compute viewport pan & zoom to fit the laid-out tree inside `viewport`,
 * anchoring the tree's content bounding box either to the top-left margin or centered.
 */
export function computeFitTransform(
  layout: TopologyLayout,
  viewport: { readonly width: number; readonly height: number },
  align: ViewportAlign,
  options?: { readonly minZoom?: number; readonly maxZoom?: number; readonly pad?: number },
): ViewportTransform {
  const pad = options?.pad ?? FIT_PAD
  const minZoom = options?.minZoom ?? MIN_ZOOM
  const maxZoom = options?.maxZoom ?? 1

  if (layout.nodes.length === 0 || viewport.width <= 0 || viewport.height <= 0) {
    return { x: pad, y: pad, zoom: 1 }
  }

  const { minX, minY, maxX, maxY } = contentBounds(layout)
  const contentW = Math.max(1, maxX - minX)
  const contentH = Math.max(1, maxY - minY)
  const availW = Math.max(120, viewport.width - pad * 2)
  const availH = Math.max(120, viewport.height - pad * 2)
  const rawZoom = Math.min(availW / contentW, availH / contentH, maxZoom)
  const zoom = Math.min(maxZoom, Math.max(minZoom, rawZoom))

  if (align === "top-left") {
    return {
      x: pad - minX * zoom,
      y: pad - minY * zoom,
      zoom,
    }
  }

  return {
    x: (viewport.width - contentW * zoom) / 2 - minX * zoom,
    y: (viewport.height - contentH * zoom) / 2 - minY * zoom,
    zoom,
  }
}

/**
 * Compute the next viewport pan & zoom for a zoom step.
 * - With an explicit pointer `anchor` (wheel zoom), keeps that pointer point fixed on screen.
 * - Without an anchor (toolbar `+`/`-` buttons), anchors on the tree itself (its top-left corner while visible in
 *   `top-left` alignment, else the center of its visible portion) and keeps a fitting tree inside the viewport so
 *   repeated zoom-in clicks never slide the tree off-screen.
 */
export function computeZoomTransform(input: {
  readonly layout: TopologyLayout
  readonly viewport: { readonly width: number; readonly height: number }
  readonly current: ViewportTransform
  readonly align: ViewportAlign
  readonly factor: number
  readonly anchor?: { readonly x: number; readonly y: number }
  readonly minZoom?: number
  readonly maxZoom?: number
  readonly pad?: number
}): ViewportTransform {
  const minZoom = input.minZoom ?? MIN_ZOOM
  const maxZoom = input.maxZoom ?? MAX_ZOOM
  const pad = input.pad ?? FIT_PAD
  const prev = input.current.zoom
  const next = Math.min(maxZoom, Math.max(minZoom, prev * input.factor))
  if (next === prev) return input.current

  const ratio = next / prev
  if (input.anchor !== undefined) {
    return {
      x: input.anchor.x - (input.anchor.x - input.current.x) * ratio,
      y: input.anchor.y - (input.anchor.y - input.current.y) * ratio,
      zoom: next,
    }
  }

  const { layout, viewport, current, align } = input
  if (layout.nodes.length === 0 || viewport.width <= 0 || viewport.height <= 0) {
    const cx = viewport.width / 2
    const cy = viewport.height / 2
    return {
      x: cx - (cx - current.x) * ratio,
      y: cy - (cy - current.y) * ratio,
      zoom: next,
    }
  }

  const { minX, minY, maxX, maxY } = contentBounds(layout)

  const zoomAxis = (pan: number, min: number, max: number, vpSize: number): number => {
    const sStart = pan + min * prev
    const sEnd = pan + max * prev
    const overlaps = sEnd > 0 && sStart < vpSize
    let anchor = vpSize / 2
    if (align === "top-left" && sStart >= 0 && sStart < vpSize) {
      anchor = sStart
    } else if (overlaps) {
      anchor = (Math.max(0, sStart) + Math.min(vpSize, sEnd)) / 2
    }

    let nextPan = anchor - (anchor - pan) * ratio
    if (!overlaps) return nextPan

    const nStart = nextPan + min * next
    const nEnd = nextPan + max * next
    const nSpan = nEnd - nStart
    const margin = Math.min(pad, vpSize / 4)

    if (nSpan <= vpSize - margin * 2) {
      if (nStart < margin) nextPan += margin - nStart
      else if (nEnd > vpSize - margin) nextPan -= nEnd - (vpSize - margin)
    } else {
      if (nEnd < margin) nextPan += margin - nEnd
      else if (nStart > vpSize - margin) nextPan -= nStart - (vpSize - margin)
    }
    return nextPan
  }

  return {
    x: zoomAxis(current.x, minX, maxX, viewport.width),
    y: zoomAxis(current.y, minY, maxY, viewport.height),
    zoom: next,
  }
}

/**
 * Compute the viewport pan that centers one node at the viewport's middle, keeping `zoom` unchanged.
 * Returns undefined when the node is not in the layout or the viewport has no size yet, so the caller keeps
 * the current view.
 */
export function computeFocusTransform(
  layout: TopologyLayout,
  viewport: { readonly width: number; readonly height: number },
  nodeID: string,
  zoom: number,
): ViewportTransform | undefined {
  const target = layout.nodeById.get(nodeID)
  if (!target || viewport.width <= 0 || viewport.height <= 0) return undefined
  const centerX = target.x + target.width / 2
  const centerY = target.y + target.height / 2
  return {
    x: viewport.width / 2 - centerX * zoom,
    y: viewport.height / 2 - centerY * zoom,
    zoom,
  }
}
