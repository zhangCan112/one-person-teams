import type { TopologyEdge, TopologyGraph, TopologyNode } from "./topology"
import { FIT_PAD } from "./viewport"

export type LayoutDirection = "lr" | "tb"

export type LayoutOptions = {
  /** Available viewport width in CSS pixels; used by TB layout to wrap flat two-level children at 100% zoom. */
  readonly viewportWidth?: number
}

export type PositionedNode = {
  readonly node: TopologyNode
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export type PositionedEdge = {
  readonly edge: TopologyEdge
  readonly path: string
  readonly labelX: number
  readonly labelY: number
  readonly targetX: number
  readonly targetY: number
}

export type TopologyLayout = {
  readonly direction: LayoutDirection
  readonly width: number
  readonly height: number
  readonly nodes: readonly PositionedNode[]
  readonly nodeById: ReadonlyMap<string, PositionedNode>
  readonly edges: readonly PositionedEdge[]
}

export const NODE_WIDTH = 292
export const NODE_HEIGHT = 164

const CANVAS_PAD = 48
const LR_GAP_X = 88
const LR_GAP_Y = 22
const TB_GAP_X = 28
const TB_GAP_Y = 82
const TB_WRAP_ROW_GAP = 72
const TB_SPINE_GUTTER = 20
const ORTHO_CORNER_RADIUS = 8

function orthogonalPath(points: readonly { readonly x: number; readonly y: number }[], radius = ORTHO_CORNER_RADIUS): string {
  // Remove consecutive duplicate points and collinear midpoints.
  const pts: { readonly x: number; readonly y: number }[] = []
  for (const p of points) {
    const prev = pts.at(-1)
    if (prev && prev.x === p.x && prev.y === p.y) continue
    const prev2 = pts.length >= 2 ? pts[pts.length - 2] : undefined
    if (prev && prev2 && ((prev2.x === prev.x && prev.x === p.x) || (prev2.y === prev.y && prev.y === p.y))) {
      pts[pts.length - 1] = p
      continue
    }
    pts.push(p)
  }
  if (pts.length === 0) return ""
  if (pts.length === 1) return `M ${pts[0]!.x} ${pts[0]!.y}`

  let d = `M ${pts[0]!.x} ${pts[0]!.y}`
  for (let i = 1; i < pts.length - 1; i++) {
    const prev = pts[i - 1]!
    const curr = pts[i]!
    const next = pts[i + 1]!
    const dx1 = curr.x - prev.x
    const dy1 = curr.y - prev.y
    const dx2 = next.x - curr.x
    const dy2 = next.y - curr.y
    const len1 = Math.hypot(dx1, dy1)
    const len2 = Math.hypot(dx2, dy2)
    const r = Math.min(radius, len1 / 2, len2 / 2)
    if (r <= 0) {
      d += ` L ${curr.x} ${curr.y}`
      continue
    }
    const inX = curr.x - (dx1 / len1) * r
    const inY = curr.y - (dy1 / len1) * r
    const outX = curr.x + (dx2 / len2) * r
    const outY = curr.y + (dy2 / len2) * r
    d += ` L ${inX} ${inY} Q ${curr.x} ${curr.y}, ${outX} ${outY}`
  }
  const last = pts[pts.length - 1]!
  d += ` L ${last.x} ${last.y}`
  return d
}

function tbColumnsForViewport(viewportWidth: number): number {
  const available = viewportWidth - 2 * FIT_PAD - TB_SPINE_GUTTER
  return Math.max(1, Math.floor((available + TB_GAP_X) / (NODE_WIDTH + TB_GAP_X)))
}

function isFlatTwoLevel(graph: TopologyGraph, root: TopologyNode): boolean {
  if (root.children.length === 0) return false
  for (const childID of root.children) {
    const child = graph.nodes.get(childID)
    if (!child || child.children.length > 0) return false
  }
  return true
}

function layoutFlatTwoLevelTB(graph: TopologyGraph, root: TopologyNode, cols: number): TopologyLayout {
  const children = root.children
  const gridLeft = CANVAS_PAD + TB_SPINE_GUTTER
  const gridWidth = cols * NODE_WIDTH + (cols - 1) * TB_GAP_X
  const rootX = gridLeft + (gridWidth - NODE_WIDTH) / 2
  const rootY = CANVAS_PAD

  const placed: PositionedNode[] = []
  const nodeById = new Map<string, PositionedNode>()

  const rootItem: PositionedNode = {
    node: root,
    x: rootX,
    y: rootY,
    width: NODE_WIDTH,
    height: NODE_HEIGHT,
  }
  placed.push(rootItem)
  nodeById.set(root.id, rootItem)

  const row0Y = rootY + NODE_HEIGHT + TB_GAP_Y
  const childRowById = new Map<string, number>()

  for (let i = 0; i < children.length; i++) {
    const childID = children[i]!
    const child = graph.nodes.get(childID)
    if (!child) continue
    const row = Math.floor(i / cols)
    const col = i % cols
    const x = gridLeft + col * (NODE_WIDTH + TB_GAP_X)
    const y = row0Y + row * (NODE_HEIGHT + TB_WRAP_ROW_GAP)
    const item: PositionedNode = { node: child, x, y, width: NODE_WIDTH, height: NODE_HEIGHT }
    placed.push(item)
    nodeById.set(childID, item)
    childRowById.set(childID, row)
  }

  let maxX = 0
  let maxY = 0
  for (const item of placed) {
    if (item.x + item.width > maxX) maxX = item.x + item.width
    if (item.y + item.height > maxY) maxY = item.y + item.height
  }

  // Non-overlapping orthogonal bus routing:
  // - Row 0 branches horizontally from the root trunk in the root-to-row0 gap.
  // - Row r >= 1 travels down a dedicated left spine outside all cards, then enters each row's gap.
  const rootCenterX = rootItem.x + rootItem.width / 2
  const rootBottomY = rootItem.y + rootItem.height
  const busY0 = rootBottomY + 24
  const spineX = gridLeft - TB_SPINE_GUTTER

  const edges: PositionedEdge[] = []
  for (const edge of graph.edges) {
    const from = nodeById.get(edge.parentID)
    const to = nodeById.get(edge.childID)
    if (!from || !to) continue

    const targetX = to.x + to.width / 2
    const targetY = to.y
    const row = childRowById.get(edge.childID) ?? 0

    if (row === 0) {
      const path = orthogonalPath([
        { x: rootCenterX, y: rootBottomY },
        { x: rootCenterX, y: busY0 },
        { x: targetX, y: busY0 },
        { x: targetX, y: targetY },
      ])
      edges.push({
        edge,
        path,
        labelX: targetX,
        labelY: targetY - 26,
        targetX,
        targetY,
      })
    } else {
      const busYr = targetY - 48
      const path = orthogonalPath([
        { x: rootCenterX, y: rootBottomY },
        { x: rootCenterX, y: busY0 },
        { x: spineX, y: busY0 },
        { x: spineX, y: busYr },
        { x: targetX, y: busYr },
        { x: targetX, y: targetY },
      ])
      edges.push({
        edge,
        path,
        labelX: targetX,
        labelY: targetY - 22,
        targetX,
        targetY,
      })
    }
  }

  return {
    direction: "tb",
    width: maxX + CANVAS_PAD,
    height: maxY + CANVAS_PAD,
    nodes: placed,
    nodeById,
    edges,
  }
}

/**
 * Compute clean hierarchical tree coordinates for either LR (left-to-right) or TB (top-to-bottom).
 */
export function layoutTopology(
  graph: TopologyGraph,
  direction: LayoutDirection,
  options?: LayoutOptions,
): TopologyLayout {
  const root = graph.nodes.get(graph.rootID)
  if (!root) {
    return { direction, width: 0, height: 0, nodes: [], nodeById: new Map(), edges: [] }
  }

  if (direction === "tb" && options?.viewportWidth && options.viewportWidth > 0 && isFlatTwoLevel(graph, root)) {
    const cols = tbColumnsForViewport(options.viewportWidth)
    if (root.children.length > cols) {
      return layoutFlatTwoLevelTB(graph, root, cols)
    }
  }

  const primarySpan = direction === "lr" ? NODE_WIDTH : NODE_HEIGHT
  const primaryGap = direction === "lr" ? LR_GAP_X : TB_GAP_Y
  const secondarySpan = direction === "lr" ? NODE_HEIGHT : NODE_WIDTH
  const secondaryGap = direction === "lr" ? LR_GAP_Y : TB_GAP_X

  // Measure the secondary-axis extent of each subtree.
  const subtreeExtent = new Map<string, number>()
  const measure = (id: string): number => {
    const node = graph.nodes.get(id)
    if (!node || node.children.length === 0) {
      subtreeExtent.set(id, secondarySpan)
      return secondarySpan
    }
    let total = 0
    for (let i = 0; i < node.children.length; i++) {
      if (i > 0) total += secondaryGap
      total += measure(node.children[i]!)
    }
    const extent = Math.max(secondarySpan, total)
    subtreeExtent.set(id, extent)
    return extent
  }
  measure(graph.rootID)

  // Assign coordinates top-down, centering each parent against its children's span.
  const placed: PositionedNode[] = []
  const nodeById = new Map<string, PositionedNode>()

  const place = (id: string, depth: number, secondaryStart: number) => {
    const node = graph.nodes.get(id)
    if (!node) return
    const extent = subtreeExtent.get(id) ?? secondarySpan
    const primaryPos = CANVAS_PAD + depth * (primarySpan + primaryGap)
    const secondaryCenter = secondaryStart + extent / 2
    const secondaryPos = secondaryCenter - secondarySpan / 2

    const item: PositionedNode =
      direction === "lr"
        ? { node, x: primaryPos, y: secondaryPos, width: NODE_WIDTH, height: NODE_HEIGHT }
        : { node, x: secondaryPos, y: primaryPos, width: NODE_WIDTH, height: NODE_HEIGHT }

    placed.push(item)
    nodeById.set(id, item)

    if (node.children.length === 0) return

    let childrenTotal = 0
    for (let i = 0; i < node.children.length; i++) {
      if (i > 0) childrenTotal += secondaryGap
      childrenTotal += subtreeExtent.get(node.children[i]!) ?? secondarySpan
    }
    let cursor = secondaryCenter - childrenTotal / 2
    for (const childID of node.children) {
      const childExtent = subtreeExtent.get(childID) ?? secondarySpan
      place(childID, depth + 1, cursor)
      cursor += childExtent + secondaryGap
    }
  }

  place(graph.rootID, 0, CANVAS_PAD)

  let maxX = 0
  let maxY = 0
  for (const item of placed) {
    if (item.x + item.width > maxX) maxX = item.x + item.width
    if (item.y + item.height > maxY) maxY = item.y + item.height
  }

  // Build smooth cubic Bezier curves between parent and child anchors.
  const edges: PositionedEdge[] = []
  for (const edge of graph.edges) {
    const from = nodeById.get(edge.parentID)
    const to = nodeById.get(edge.childID)
    if (!from || !to) continue

    if (direction === "lr") {
      const x1 = from.x + from.width
      const y1 = from.y + from.height / 2
      const x2 = to.x
      const y2 = to.y + to.height / 2
      const bend = Math.max(32, (x2 - x1) * 0.48)
      const path = `M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`
      edges.push({
        edge,
        path,
        labelX: (x1 + x2) / 2,
        labelY: (y1 + y2) / 2,
        targetX: x2,
        targetY: y2,
      })
    } else {
      const x1 = from.x + from.width / 2
      const y1 = from.y + from.height
      const x2 = to.x + to.width / 2
      const y2 = to.y
      const bend = Math.max(28, (y2 - y1) * 0.48)
      const path = `M ${x1} ${y1} C ${x1} ${y1 + bend}, ${x2} ${y2 - bend}, ${x2} ${y2}`
      edges.push({
        edge,
        path,
        labelX: (x1 + x2) / 2,
        labelY: (y1 + y2) / 2,
        targetX: x2,
        targetY: y2,
      })
    }
  }

  return {
    direction,
    width: maxX + CANVAS_PAD,
    height: maxY + CANVAS_PAD,
    nodes: placed,
    nodeById,
    edges,
  }
}
