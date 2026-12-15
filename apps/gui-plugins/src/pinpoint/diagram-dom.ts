// 把 Pele 渲染出的 SVG 变成可点击批注的图表：标记可交互元素、映射源码行、分配自动配色。
// 只改 DOM 上的 data-pp-* 属性，不改 SVG 内容，也不改原始 Mermaid 源码。

import {
  mapDiagramElements,
  normalizeLabel,
  type DiagramElementSpec,
  type DiagramRole,
  type DiagramSourceTarget,
  type MermaidBlock,
} from "./mermaid-source"

export interface PreparedDiagram {
  readonly diagramType: string
  readonly elements: WeakMap<Element, DiagramSourceTarget>
  /** Canonical target for a clicked source line when all elements on that line agree, otherwise undefined. */
  readonly lineTargets: ReadonlyMap<number, DiagramSourceTarget | undefined>
  readonly naturalWidth: number
  readonly naturalHeight: number
}

const DIAGRAM_TYPES = [
  "flowchart",
  "sequence",
  "state",
  "class",
  "er",
  "pie",
  "gantt",
  "journey",
  "timeline",
  "mindmap",
  "gitgraph",
  "requirement",
  "sankey",
  "packet",
  "radar",
  "treemap",
  "info",
  "c4",
  "block",
  "railroad",
  "agentflow",
  "treeview",
  "cynefin",
  "wardley",
  "eventmodeling",
  "usecase",
  "venn",
  "ishikawa",
  "swimlane",
  "architecture",
]

const PARTICIPANT_TONES = ["blue", "violet", "teal", "amber", "rose"] as const

function diagramTypeOf(svg: SVGSVGElement): string {
  const classes = new Set(svg.classList)
  for (const type of DIAGRAM_TYPES) if (classes.has(`pele-${type}`)) return type
  return "generic"
}

function labelOf(element: Element): string {
  const label = element.querySelector("text.pele-label") ?? element.querySelector("text")
  return normalizeLabel(label?.textContent ?? element.textContent ?? "")
}

function shapeTone(classes: readonly string[]): string {
  const shape = classes.find((name) => name.startsWith("pele-shape-"))
  const name = shape?.slice("pele-shape-".length)
  if (name === "diam" || name === "diamond") return "amber"
  if (name === "cyl" || name === "cyl2" || name === "queue" || name === "datastore" || name === "lin-cyl") return "teal"
  if (name === "stadium" || name === "circle" || name === "dbl-circ" || name === "lin-stadium" || name === "lin-circle")
    return "green"
  if (name === "fr-rect" || name === "hex") return "violet"
  return "blue"
}

function toneForElement(
  role: DiagramRole,
  classes: readonly string[],
  diagramType: string,
  id: string,
  participantTones: Map<string, string>,
): string | undefined {
  if (role === "group") return "slate"
  if (role === "note") return "note"
  if (role === "lifeline" || role === "activation") return participantTones.get(id) ?? "blue"
  if (role !== "node") return undefined
  if (classes.includes("pele-actor") || diagramType === "sequence") {
    let tone = participantTones.get(id)
    if (!tone) {
      tone = PARTICIPANT_TONES[participantTones.size % PARTICIPANT_TONES.length]!
      participantTones.set(id, tone)
    }
    return tone
  }
  if (classes.includes("pele-state-start") || classes.includes("pele-state-end")) return "green"
  if (classes.includes("pele-class") || diagramType === "class") return "violet"
  if (classes.includes("pele-entity") || diagramType === "er") return "teal"
  if (diagramType === "state" || classes.includes("pele-state")) return "blue"
  if (classes.some((name) => name.startsWith("pele-shape-"))) return shapeTone(classes)
  return "blue"
}

interface PendingSpec {
  readonly spec: DiagramElementSpec
  readonly element: Element
}

function classListOf(element: Element): readonly string[] {
  return Array.from(element.classList)
}

/** Inspect a rendered SVG, map every annotatable element to its source line, and assign automatic tones. */
export function prepareDiagram(svg: SVGSVGElement, block: MermaidBlock): PreparedDiagram {
  const diagramType = diagramTypeOf(svg)
  const specItems: PendingSpec[] = []
  const roleCounts = new Map<DiagramRole, number>()
  const nodeLabels = new Map<string, string>()
  const edgeLabels = new Map<string, string>()

  for (const element of Array.from(svg.querySelectorAll("g.pele-edge-label"))) {
    const id = element.getAttribute("data-id") ?? ""
    const label = labelOf(element)
    if (id && label && !edgeLabels.has(id)) edgeLabels.set(id, label)
  }

  const push = (role: DiagramRole, element: Element, label?: string) => {
    const ordinal = roleCounts.get(role) ?? 0
    roleCounts.set(role, ordinal + 1)
    const id = element.getAttribute("data-id") ?? ""
    const classes = classListOf(element)
    const resolvedLabel = label ?? labelOf(element)
    const spec: DiagramElementSpec = { role, id, label: resolvedLabel, classes, ordinal }
    specItems.push({ spec, element })
    if (role === "node" && id && resolvedLabel && !nodeLabels.has(id)) nodeLabels.set(id, resolvedLabel)
  }

  for (const element of Array.from(svg.querySelectorAll("g.pele-node"))) push("node", element)
  for (const element of Array.from(svg.querySelectorAll("g.pele-cluster"))) push("group", element)
  for (const element of Array.from(svg.querySelectorAll("g.pele-edge"))) push("edge", element)
  for (const element of Array.from(svg.querySelectorAll("g.pele-edge-label"))) push("edge-label", element)
  for (const element of Array.from(svg.querySelectorAll("g.pele-note"))) push("note", element)
  for (const element of Array.from(svg.querySelectorAll("path.pele-lifeline"))) push("lifeline", element)
  for (const element of Array.from(svg.querySelectorAll("rect.pele-activation, path.pele-destroy"))) {
    push("activation", element)
  }
  for (const element of Array.from(svg.querySelectorAll("g.pele-legend-item, path.pele-slice"))) {
    push("legend", element)
  }

  const targets = mapDiagramElements(block, {
    diagramType,
    specs: specItems.map((item) => item.spec),
    nodeLabels,
    edgeLabels,
  })

  const elements = new WeakMap<Element, DiagramSourceTarget>()
  const byLine = new Map<number, { signature: string; target: DiagramSourceTarget } | null>()
  const participantTones = new Map<string, string>()

  specItems.forEach((item, index) => {
    const target = targets[index]!
    const element = item.element
    elements.set(element, target)
    element.setAttribute("data-pp-element", "")
    if (target.line !== undefined) element.setAttribute("data-pp-line", String(target.line))
    else element.removeAttribute("data-pp-line")

    const tone = toneForElement(item.spec.role, item.spec.classes, diagramType, item.spec.id, participantTones)
    if (tone) element.setAttribute("data-pp-tone", tone)

    if (target.line !== undefined) {
      const signature = JSON.stringify([target.kind ?? "", target.id ?? "", target.label ?? ""])
      const existing = byLine.get(target.line)
      if (existing === undefined) byLine.set(target.line, { signature, target })
      else if (existing === null) {
        // already conflicted
      } else if (existing.signature !== signature) {
        byLine.set(target.line, null)
      }
    }
  })

  const lineTargets = new Map<number, DiagramSourceTarget | undefined>()
  for (const [line, entry] of byLine) {
    lineTargets.set(line, entry ? { id: entry.target.id, label: entry.target.label, kind: entry.target.kind } : undefined)
  }

  // Thin edge strokes are hard to hit; add a transparent wider path inside each edge group so clicking near the line annotates it.
  const svgNamespace = "http://www.w3.org/2000/svg"
  for (const edge of Array.from(svg.querySelectorAll("g.pele-edge"))) {
    if (edge.querySelector(":scope > path.pp-diagram-hit")) continue
    const main = Array.from(edge.children).find(
      (child) =>
        child.tagName.toLowerCase() === "path" &&
        !child.classList.contains("pele-marker") &&
        !child.classList.contains("pp-diagram-hit"),
    )
    const d = main?.getAttribute("d")
    if (!d) continue
    const hit = document.createElementNS(svgNamespace, "path")
    hit.setAttribute("class", "pp-diagram-hit")
    hit.setAttribute("d", d)
    hit.setAttribute("fill", "none")
    hit.setAttribute("stroke", "transparent")
    hit.setAttribute("stroke-width", "14")
    hit.setAttribute("stroke-linecap", "round")
    hit.setAttribute("pointer-events", "stroke")
    edge.appendChild(hit)
  }

  const viewBox = svg.viewBox?.baseVal
  const naturalWidth =
    viewBox && viewBox.width > 0 ? viewBox.width : Number.parseFloat(svg.getAttribute("width") ?? "") || 0
  const naturalHeight =
    viewBox && viewBox.height > 0 ? viewBox.height : Number.parseFloat(svg.getAttribute("height") ?? "") || 0

  return { diagramType, elements, lineTargets, naturalWidth, naturalHeight }
}

/** Highlight every rendered element whose source line has a diagram annotation. */
export function markAnnotatedLines(svg: SVGSVGElement, lines: ReadonlySet<number>) {
  for (const element of Array.from(svg.querySelectorAll("[data-pp-element]"))) {
    const raw = element.getAttribute("data-pp-line")
    const annotated = raw !== null && lines.has(Number(raw))
    if (annotated) element.setAttribute("data-pp-annotated", "true")
    else element.removeAttribute("data-pp-annotated")
  }
}
