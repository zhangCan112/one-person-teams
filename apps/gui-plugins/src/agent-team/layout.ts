import type { PeerEdge, TopologyEdge, TopologyGraph, TopologyNode } from "./topology"

export type LayoutOptions = {
  /**
   * When set, the execution layer shows only this main agent's subagents. Every main agent remains in the
   * collaboration layer, and column widths stay stable because they are reserved from the full graph.
   */
  readonly focusMainID?: string | null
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

export type PositionedPeerEdge = {
  readonly edge: PeerEdge
  readonly path: string
  readonly labelX: number
  readonly labelY: number
  readonly targetX: number
  readonly targetY: number
  readonly bidirectional: boolean
}

export type LayoutBand = {
  readonly kind: "collaboration" | "execution"
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  /** Left edge of the band's caption, aligned with the first column so the hierarchy spine stays clear of it. */
  readonly labelX: number
}

export type TopologyLayout = {
  readonly width: number
  readonly height: number
  readonly nodes: readonly PositionedNode[]
  readonly nodeById: ReadonlyMap<string, PositionedNode>
  readonly edges: readonly PositionedEdge[]
  readonly peerEdges: readonly PositionedPeerEdge[]
  readonly bands: readonly LayoutBand[]
}

export const NODE_WIDTH = 292
export const NODE_HEIGHT = 164

const STAGE_PAD = 32
/** Wide enough for the hierarchy spine and its centered edge badges inside the band. */
const COLUMN_LEFT_PAD = 80
const COLUMN_RIGHT_PAD = 24
const COLUMN_GAP = 128
const SUB_INDENT = 20
const SUB_ROW_GAP = 28
const BAND_GAP = 16
const MAIN_TOP_BASE = 56
const PEER_LANE_START = 42
const PEER_LANE_GAP = 26
const SUB_START_OFFSET = 56
const BAND_BOTTOM_PAD = 20
const HIERARCHY_SPINE_OFFSET = 12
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

function emptyLayout(): TopologyLayout {
  return {
    width: 0,
    height: 0,
    nodes: [],
    nodeById: new Map(),
    edges: [],
    peerEdges: [],
    bands: [],
  }
}

/**
 * Compute the B+ two-storey layout:
 * - Collaboration layer (top): every main agent card in a horizontal row, with peer spawn/message edges.
 * - Execution layer (bottom): one column per main agent; descendants stack by BFS order with depth indentation
 *   and route through a per-column left spine.
 * With `focusMainID`, only that main agent's descendants are placed in the execution layer; main cards stay put.
 */
export function layoutTopology(graph: TopologyGraph, options?: LayoutOptions): TopologyLayout {
  const mainNodes: TopologyNode[] = []
  for (const id of graph.mainIDs) {
    const node = graph.nodes.get(id)
    if (node?.isMain) mainNodes.push(node)
  }
  if (mainNodes.length === 0) return emptyLayout()

  const mainIDs = mainNodes.map((node) => node.id)
  const columnIndex = new Map<string, number>()
  mainIDs.forEach((id, index) => columnIndex.set(id, index))

  const descendantsByMain = new Map<string, TopologyNode[]>()
  for (const id of mainIDs) descendantsByMain.set(id, [])
  for (const id of graph.orderedNodeIDs) {
    const node = graph.nodes.get(id)
    if (!node || node.isMain) continue
    const list = descendantsByMain.get(node.mainID)
    if (list) list.push(node)
  }

  // Column widths are reserved from the full graph so focus pruning never moves a main card horizontally.
  const columnX: number[] = []
  const columnWidths: number[] = []
  let cursorX = STAGE_PAD + COLUMN_LEFT_PAD
  for (const main of mainNodes) {
    columnX.push(cursorX)
    let maxDepth = 0
    for (const descendant of descendantsByMain.get(main.id) ?? []) {
      if (descendant.depth > maxDepth) maxDepth = descendant.depth
    }
    const width = NODE_WIDTH + maxDepth * SUB_INDENT
    columnWidths.push(width)
    cursorX += width + COLUMN_GAP
  }
  const lastColumnRight = columnX[columnWidths.length - 1]! + columnWidths[columnWidths.length - 1]!
  const bandX = STAGE_PAD
  const bandWidth = lastColumnRight + COLUMN_RIGHT_PAD - bandX

  const focusID =
    options?.focusMainID && columnIndex.has(options.focusMainID) ? options.focusMainID : undefined
  const visibleDescendants = (mainID: string): TopologyNode[] =>
    focusID && mainID !== focusID ? [] : (descendantsByMain.get(mainID) ?? [])

  // Route non-adjacent peer relations through horizontal lanes above the main cards.
  const laneByEdgeID = new Map<string, number>()
  let laneCount = 0
  for (const edge of graph.peers) {
    const fromIndex = columnIndex.get(edge.fromID) ?? columnIndex.get(edge.aID)
    const toIndex = columnIndex.get(edge.toID) ?? columnIndex.get(edge.bID)
    const aIndex = columnIndex.get(edge.aID)
    const bIndex = columnIndex.get(edge.bID)
    const span =
      aIndex !== undefined && bIndex !== undefined
        ? Math.abs(aIndex - bIndex)
        : fromIndex !== undefined && toIndex !== undefined
          ? Math.abs(fromIndex - toIndex)
          : 0
    if (span > 1) {
      laneByEdgeID.set(edge.id, laneCount)
      laneCount += 1
    }
  }

  const collaborationBandY = STAGE_PAD
  const mainY = collaborationBandY + MAIN_TOP_BASE + laneCount * PEER_LANE_GAP
  const collaborationBandHeight = mainY + NODE_HEIGHT + BAND_BOTTOM_PAD - collaborationBandY
  const collaborationBottom = collaborationBandY + collaborationBandHeight

  const placed: PositionedNode[] = []
  const nodeById = new Map<string, PositionedNode>()
  const place = (node: TopologyNode, x: number, y: number) => {
    const item: PositionedNode = { node, x, y, width: NODE_WIDTH, height: NODE_HEIGHT }
    placed.push(item)
    nodeById.set(node.id, item)
  }

  mainNodes.forEach((main, index) => place(main, columnX[index]!, mainY))

  const hasVisibleDescendants = mainNodes.some((main) => visibleDescendants(main.id).length > 0)
  const executionBandY = collaborationBottom + BAND_GAP
  const subStartY = executionBandY + SUB_START_OFFSET
  if (hasVisibleDescendants) {
    mainNodes.forEach((main, index) => {
      const descendants = visibleDescendants(main.id)
      descendants.forEach((descendant, row) => {
        place(
          descendant,
          columnX[index]! + descendant.depth * SUB_INDENT,
          subStartY + row * (NODE_HEIGHT + SUB_ROW_GAP),
        )
      })
    })
  }

  const bandLabelX = bandX + COLUMN_LEFT_PAD
  const bands: LayoutBand[] = [
    {
      kind: "collaboration",
      x: bandX,
      y: collaborationBandY,
      width: bandWidth,
      height: collaborationBandHeight,
      labelX: bandLabelX,
    },
  ]
  let maxBottom = collaborationBottom
  for (const item of placed) {
    const bottom = item.y + item.height
    if (bottom > maxBottom) maxBottom = bottom
  }
  let stageHeight: number
  if (hasVisibleDescendants) {
    const executionHeight = maxBottom + BAND_BOTTOM_PAD - executionBandY
    bands.push({
      kind: "execution",
      x: bandX,
      y: executionBandY,
      width: bandWidth,
      height: executionHeight,
      labelX: bandLabelX,
    })
    stageHeight = executionBandY + executionHeight + STAGE_PAD
  } else {
    stageHeight = maxBottom + STAGE_PAD
  }

  const edges: PositionedEdge[] = []
  for (const edge of graph.edges) {
    const from = nodeById.get(edge.parentID)
    const to = nodeById.get(edge.childID)
    if (!from || !to) continue
    const column = columnIndex.get(to.node.mainID)
    if (column === undefined) continue
    const spineX = columnX[column]! - HIERARCHY_SPINE_OFFSET
    const parentCenterY = from.y + from.height / 2
    const childCenterY = to.y + to.height / 2
    const path = orthogonalPath([
      { x: from.x, y: parentCenterY },
      { x: spineX, y: parentCenterY },
      { x: spineX, y: childCenterY },
      { x: to.x, y: childCenterY },
    ])
    edges.push({
      edge,
      path,
      labelX: spineX,
      labelY: to.y - 14,
      targetX: to.x,
      targetY: childCenterY,
    })
  }

  const peerEdges: PositionedPeerEdge[] = []
  for (const edge of graph.peers) {
    const aIndex = columnIndex.get(edge.aID)
    const bIndex = columnIndex.get(edge.bID)
    if (aIndex === undefined || bIndex === undefined) continue
    const fromCard = nodeById.get(edge.fromID)
    const toCard = nodeById.get(edge.toID)
    if (!fromCard || !toCard) continue
    const leftIndex = Math.min(aIndex, bIndex)
    const rightIndex = Math.max(aIndex, bIndex)
    const leftCard = nodeById.get(mainIDs[leftIndex]!)
    const rightCard = nodeById.get(mainIDs[rightIndex]!)
    if (!leftCard || !rightCard) continue

    if (rightIndex - leftIndex === 1) {
      const y =
        edge.kind === "spawn"
          ? leftCard.y + leftCard.height * 0.36
          : leftCard.y + leftCard.height * 0.68
      const leftEdgeX = leftCard.x + leftCard.width
      const rightEdgeX = rightCard.x
      let startX = leftEdgeX
      let endX = rightEdgeX
      if (!edge.bidirectional && edge.fromID === mainIDs[rightIndex]) {
        startX = rightEdgeX
        endX = leftEdgeX
      }
      const path = orthogonalPath([
        { x: startX, y },
        { x: endX, y },
      ])
      peerEdges.push({
        edge,
        path,
        labelX: (leftEdgeX + rightEdgeX) / 2,
        labelY: y,
        targetX: endX,
        targetY: y,
        bidirectional: edge.bidirectional,
      })
      continue
    }

    const lane = laneByEdgeID.get(edge.id) ?? 0
    const laneY = collaborationBandY + PEER_LANE_START + lane * PEER_LANE_GAP
    const fromX = fromCard.x + fromCard.width / 2
    const fromY = fromCard.y
    const toX = toCard.x + toCard.width / 2
    const toY = toCard.y
    const path = orthogonalPath([
      { x: fromX, y: fromY },
      { x: fromX, y: laneY },
      { x: toX, y: laneY },
      { x: toX, y: toY },
    ])
    peerEdges.push({
      edge,
      path,
      labelX: (fromX + toX) / 2,
      labelY: laneY,
      targetX: toX,
      targetY: toY,
      bidirectional: edge.bidirectional,
    })
  }

  return {
    width: bandX + bandWidth + STAGE_PAD,
    height: stageHeight,
    nodes: placed,
    nodeById,
    edges,
    peerEdges,
    bands,
  }
}
