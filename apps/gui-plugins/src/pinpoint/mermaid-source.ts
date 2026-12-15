// Mermaid 源码解析与元素→源码行映射。纯函数，不读写 DOM；界面和浏览器测试共用同一套行号约定。
// 只读原始快照，不修改 Mermaid 源码：图表注释保存块序号 + 行号 + 元素信息，提交时由服务端按快照复核。

export interface MermaidBlock {
  /** 围栏内的源码，去掉末尾换行符。 */
  readonly source: string
  /** 按行拆分的源码，从 1 开始编号。 */
  readonly lines: readonly string[]
}

export interface DiagramSourceTarget {
  readonly line?: number
  readonly id?: string
  readonly label?: string
  readonly kind?: string
}

export type DiagramRole = "node" | "edge" | "edge-label" | "note" | "group" | "lifeline" | "activation" | "legend"

export interface DiagramElementSpec {
  readonly role: DiagramRole
  readonly id: string
  readonly label: string
  readonly classes: readonly string[]
  /** Order among the same role in DOM order (0-based). */
  readonly ordinal: number
}

export interface DiagramMappingInput {
  readonly diagramType: string
  readonly specs: readonly DiagramElementSpec[]
  readonly nodeLabels: ReadonlyMap<string, string>
  readonly edgeLabels: ReadonlyMap<string, string>
}

const OPEN_FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/
const CLOSE_FENCE = /^ {0,3}(`{3,}|~{3,})\s*$/

/** 找出 Markdown 里的所有 ```mermaid 围栏，按出现顺序编号（1 起）。与服务端 pinpoint-tool 的约定一致。 */
export function mermaidBlocks(content: string): MermaidBlock[] {
  const blocks: MermaidBlock[] = []
  let open: { readonly char: string; readonly length: number; readonly info: string; readonly body: string[] } | undefined

  for (const line of content.split(/\r?\n/)) {
    if (!open) {
      const match = OPEN_FENCE.exec(line)
      if (!match) continue
      const fence = match[1]!
      const rest = match[2] ?? ""
      if (fence[0] === "`" && rest.includes("`")) continue
      open = {
        char: fence[0]!,
        length: fence.length,
        info: (rest.trim().split(/\s+/)[0] ?? "").toLowerCase(),
        body: [],
      }
      continue
    }

    const close = CLOSE_FENCE.exec(line)
    if (close && close[1]![0] === open.char && close[1]!.length >= open.length) {
      if (open.info === "mermaid") {
        const source = open.body.join("\n")
        blocks.push({ source, lines: source.split("\n") })
      }
      open = undefined
      continue
    }

    open.body.push(line)
  }

  return blocks
}

export function normalizeLabel(text: string): string {
  return text
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/\s+/g, " ")
    .trim()
}

function clipLabel(text: string): string {
  const normalized = normalizeLabel(text)
  return normalized.length > 300 ? `${normalized.slice(0, 299)}…` : normalized
}

function stripComment(line: string): string {
  let quote = false
  for (let i = 0; i < line.length - 1; i++) {
    const ch = line[i]!
    if (ch === '"' && line[i - 1] !== "\\") quote = !quote
    if (!quote && ch === "%" && line[i + 1] === "%") return line.slice(0, i)
  }
  return line
}

function maskQuotes(line: string): string {
  let quote = false
  let out = ""
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!
    if (quote) {
      out += " "
      if (ch === '"' && line[i - 1] !== "\\") quote = false
      continue
    }
    if (ch === '"') {
      quote = true
      out += " "
      continue
    }
    out += ch
  }
  return out
}

function isWordChar(ch: string | undefined): boolean {
  return !!ch && /[\p{L}\p{N}_]/u.test(ch)
}

function tokenPositions(line: string, token: string): number[] {
  if (!token) return []
  const positions: number[] = []
  let from = 0
  while (from <= line.length - token.length) {
    const index = line.indexOf(token, from)
    if (index < 0) break
    const before = index > 0 ? line[index - 1] : undefined
    const after = index + token.length < line.length ? line[index + token.length] : undefined
    if (!isWordChar(before) && !isWordChar(after)) positions.push(index)
    from = index + token.length
  }
  return positions
}

function hasToken(line: string, token: string): boolean {
  return tokenPositions(line, token).length > 0
}

const FLOW_DIRECTIVE = /^(?:classDef|class|style|linkStyle|click|subgraph|end|direction|title|accTitle|accDescr|%%\{)/i

function maskFlowLabels(line: string): string {
  let depth = 0
  let quote = false
  let pipe = false
  let out = ""
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!
    if (quote) {
      out += " "
      if (ch === '"' && line[i - 1] !== "\\") quote = false
      continue
    }
    if (ch === '"') {
      quote = true
      out += " "
      continue
    }
    if (depth === 0 && ch === "|") {
      pipe = !pipe
      out += " "
      continue
    }
    if (pipe) {
      out += " "
      continue
    }
    if (depth > 0) {
      if (ch === "[" || ch === "(" || ch === "{") depth++
      else if (ch === "]" || ch === ")" || ch === "}") depth--
      out += " "
      continue
    }
    if (ch === "[" || ch === "(" || ch === "{") {
      depth = 1
      out += " "
      continue
    }
    out += ch
  }
  return out
}

function splitTopLevel(line: string, separator: string): string[] {
  const parts: string[] = []
  let start = 0
  let depth = 0
  let quote = false
  let pipe = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!
    if (quote) {
      if (ch === '"' && line[i - 1] !== "\\") quote = false
      continue
    }
    if (ch === '"') {
      quote = true
      continue
    }
    if (depth === 0 && ch === "|") {
      pipe = !pipe
      continue
    }
    if (pipe) continue
    if (ch === "[" || ch === "(" || ch === "{") depth++
    else if (ch === "]" || ch === ")" || ch === "}") depth = Math.max(0, depth - 1)
    else if (depth === 0 && ch === separator) {
      parts.push(line.slice(start, i))
      start = i + 1
    }
  }
  parts.push(line.slice(start))
  return parts
}

const COMPLETE_LINKS = [
  /[ \t]*[xo<]?--+[-xo>][ \t]*/y,
  /[ \t]*[xo<]?==+[=xo>][ \t]*/y,
  /[ \t]*[xo<]?-?\.+-[xo>]?[ \t]*/y,
  /[ \t]*~~~+[ \t]*/y,
]

const START_LINKS = [
  /[ \t]*[xo<]?--[ \t]*/y,
  /[ \t]*[xo<]?==[ \t]*/y,
  /[ \t]*[xo<]?-\.(\s*)/y,
]

function matchPattern(patterns: readonly RegExp[], line: string, index: number): { end: number } | undefined {
  for (const pattern of patterns) {
    pattern.lastIndex = index
    const match = pattern.exec(line)
    if (match && match[0].length > 0) return { end: index + match[0].length }
  }
  return undefined
}

function consumePipeLabel(line: string, from: number): number {
  let i = from
  while (i < line.length && (line[i] === " " || line[i] === "\t")) i++
  if (line[i] !== "|") return from
  i++
  let quote = false
  for (; i < line.length; i++) {
    const ch = line[i]!
    if (quote) {
      if (ch === '"' && line[i - 1] !== "\\") quote = false
      continue
    }
    if (ch === '"') {
      quote = true
      continue
    }
    if (ch === "|") return i + 1
  }
  return from
}

function findClosingLink(line: string, from: number): number | undefined {
  let quote = false
  for (let i = from; i < line.length; i++) {
    const ch = line[i]!
    if (quote) {
      if (ch === '"' && line[i - 1] !== "\\") quote = false
      continue
    }
    if (ch === '"') {
      quote = true
      continue
    }
    if (ch === "|") {
      const after = consumePipeLabel(line, i)
      if (after > i) {
        i = after - 1
        continue
      }
      continue
    }
    const complete = matchPattern(COMPLETE_LINKS, line, i)
    if (complete) return complete.end
  }
  return undefined
}

function tokenizeFlowStatement(line: string): { readonly segments: string[]; readonly links: number } {
  const segments: string[] = []
  let segmentStart = 0
  let links = 0
  let depth = 0
  let quote = false
  let i = 0

  while (i < line.length) {
    const ch = line[i]!
    if (quote) {
      if (ch === '"' && line[i - 1] !== "\\") quote = false
      i++
      continue
    }
    if (ch === '"') {
      quote = true
      i++
      continue
    }
    if (depth > 0) {
      if (ch === "[" || ch === "(" || ch === "{") depth++
      else if (ch === "]" || ch === ")" || ch === "}") depth--
      i++
      continue
    }
    if (ch === "[" || ch === "(" || ch === "{") {
      depth = 1
      i++
      continue
    }

    const complete = matchPattern(COMPLETE_LINKS, line, i)
    if (complete) {
      segments.push(line.slice(segmentStart, i))
      links++
      i = consumePipeLabel(line, complete.end)
      segmentStart = i
      continue
    }

    const start = matchPattern(START_LINKS, line, i)
    if (start) {
      const close = findClosingLink(line, start.end)
      const end = close !== undefined ? consumePipeLabel(line, close) : start.end
      segments.push(line.slice(segmentStart, i))
      links++
      i = end
      segmentStart = i
      continue
    }

    i++
  }

  segments.push(line.slice(segmentStart))
  return { segments, links }
}

const NODE_ID_AT_START = /^\s*([^\s[\](){}>&|:;"]+)/u

function nodeIdsInGroup(segment: string): string[] {
  const ids: string[] = []
  for (const part of splitTopLevel(segment, "&")) {
    const match = NODE_ID_AT_START.exec(part)
    if (match?.[1]) ids.push(match[1])
  }
  return ids
}

interface FlowEdge {
  readonly line: number
  readonly from?: string
  readonly to?: string
}

function parseFlowchartEdges(lines: readonly string[]): FlowEdge[] {
  const edges: FlowEdge[] = []
  for (let i = 0; i < lines.length; i++) {
    const line = stripComment(lines[i]!)
    if (!line.trim()) continue
    for (const statement of splitTopLevel(line, ";")) {
      const trimmed = statement.trim()
      if (!trimmed || FLOW_DIRECTIVE.test(trimmed)) continue
      const tokenized = tokenizeFlowStatement(statement)
      if (tokenized.links === 0) continue
      for (let link = 0; link < tokenized.links; link++) {
        const left = nodeIdsInGroup(tokenized.segments[link] ?? "")
        const right = nodeIdsInGroup(tokenized.segments[link + 1] ?? "")
        if (left.length === 0 || right.length === 0) continue
        for (const from of left) for (const to of right) edges.push({ line: i + 1, from, to })
      }
    }
  }
  return edges
}

function genericLine(block: MermaidBlock, id: string, label: string): number | undefined {
  const labelText = normalizeLabel(label)
  const maskedLines = block.lines.map((line) => maskQuotes(stripComment(line)))
  if (id) {
    for (let i = 0; i < maskedLines.length; i++) {
      if (hasToken(maskedLines[i]!, id)) return i + 1
    }
  }
  if (labelText) {
    for (let i = 0; i < block.lines.length; i++) {
      if (normalizeLabel(stripComment(block.lines[i]!)).includes(labelText)) return i + 1
    }
  }
  return undefined
}

function flowNodeLine(block: MermaidBlock, id: string): number | undefined {
  let fallback: number | undefined
  for (let i = 0; i < block.lines.length; i++) {
    const line = stripComment(block.lines[i]!)
    const trimmed = line.trim()
    if (!trimmed || FLOW_DIRECTIVE.test(trimmed)) continue
    const masked = maskFlowLabels(line)
    const positions = tokenPositions(masked, id)
    if (positions.length === 0) continue
    for (const position of positions) {
      let after = position + id.length
      while (line[after] === " " || line[after] === "\t") after++
      if ("[(>{@".includes(line[after] ?? "")) return i + 1
    }
    if (fallback === undefined) fallback = i + 1
  }
  return fallback
}

function flowGroupLine(block: MermaidBlock, id: string, label: string): number | undefined {
  const labelText = normalizeLabel(label)
  let fallback: number | undefined
  for (let i = 0; i < block.lines.length; i++) {
    const line = stripComment(block.lines[i]!)
    if (!/^\s*subgraph\b/i.test(line)) continue
    const masked = maskFlowLabels(line)
    if (id && hasToken(masked, id)) return i + 1
    if (labelText && normalizeLabel(line).includes(labelText)) return i + 1
    if (fallback === undefined) fallback = i + 1
  }
  return fallback
}

function hasArrowOutsideQuotes(line: string): boolean {
  return /--+>|==+>|-\.+->?|-->>?/.test(maskQuotes(line))
}

function parseSequence(lines: readonly string[]): {
  readonly participants: ReadonlyMap<string, number>
  readonly messages: readonly { readonly line: number; readonly label: string }[]
  readonly notes: readonly { readonly line: number; readonly label: string }[]
} {
  const participants = new Map<string, number>()
  const messages: { line: number; label: string }[] = []
  const notes: { line: number; label: string }[] = []
  const skip = /^(?:sequenceDiagram|autonumber|title|accTitle|accDescr|box|end|link|links|properties|details)\b/i

  for (let i = 0; i < lines.length; i++) {
    const line = stripComment(lines[i]!)
    const trimmed = line.trim()
    if (!trimmed) continue
    const declaration = /^(?:create\s+)?(?:participant|actor)\s+("?[^"\s]+"?)/.exec(trimmed)
    if (declaration?.[1]) {
      const id = declaration[1].replace(/^"|"$/g, "")
      if (!participants.has(id)) participants.set(id, i + 1)
      continue
    }
    if (/^Note\b/i.test(trimmed)) {
      const colon = trimmed.indexOf(":")
      notes.push({ line: i + 1, label: normalizeLabel(colon >= 0 ? trimmed.slice(colon + 1) : "") })
      continue
    }
    if (skip.test(trimmed)) continue
    if (/^(?:loop|rect|opt|alt|else|par|and|critical|break|option|end)\b/i.test(trimmed)) continue
    if (/^(?:activate|deactivate)\b/i.test(trimmed)) continue
    const colon = trimmed.indexOf(":")
    const head = colon >= 0 ? trimmed.slice(0, colon) : trimmed
    if (!/(?:<<)?--?(?:>>|>|x|\))/.test(head)) continue
    messages.push({ line: i + 1, label: normalizeLabel(colon >= 0 ? trimmed.slice(colon + 1) : "") })
  }

  return { participants, messages, notes }
}

function alignSequence(
  specs: readonly { readonly specIndex: number; readonly label: string }[],
  lines: readonly { readonly line: number; readonly label: string }[],
): Map<number, number> {
  const result = new Map<number, number>()
  let cursor = 0
  for (const item of specs) {
    const wanted = normalizeLabel(item.label)
    let found = -1
    if (wanted) {
      for (let i = cursor; i < lines.length; i++) {
        if (lines[i]!.label === wanted) {
          found = i
          break
        }
      }
    }
    if (found >= 0) {
      result.set(item.specIndex, lines[found]!.line)
      cursor = found + 1
      continue
    }
    const fallback = lines[cursor]
    if (fallback) {
      result.set(item.specIndex, fallback.line)
      cursor++
    }
  }
  return result
}

function transitionLines(lines: readonly string[]): number[] {
  const result: number[] = []
  for (let i = 0; i < lines.length; i++) {
    const line = stripComment(lines[i]!)
    const trimmed = line.trim()
    if (!trimmed || /^(?:stateDiagram|direction|classDef|class|style|%%\{)/i.test(trimmed)) continue
    if (hasArrowOutsideQuotes(line)) result.push(i + 1)
  }
  return result
}

function stateCompositeRange(lines: readonly string[], id: string): { readonly start: number; readonly end: number } | undefined {
  let start = -1
  for (let i = 0; i < lines.length; i++) {
    const trimmed = stripComment(lines[i]!).trim()
    if (!/^state\b/i.test(trimmed) || !trimmed.includes("{")) continue
    const masked = maskQuotes(trimmed)
    if (hasToken(masked, id)) {
      start = i
      break
    }
  }
  if (start < 0) return undefined
  let depth = 0
  for (let i = start; i < lines.length; i++) {
    const masked = maskQuotes(stripComment(lines[i]!))
    for (const ch of masked) {
      if (ch === "{") depth++
      else if (ch === "}") depth--
    }
    if (i > start && depth <= 0) return { start: start + 1, end: i - 1 }
  }
  return { start: start + 1, end: lines.length - 1 }
}

function stateMarkerLine(block: MermaidBlock, id: string): number | undefined {
  const isStart = id.endsWith("_start")
  const isEnd = id.endsWith("_end")
  if (!isStart && !isEnd) return undefined
  const owner = id.slice(0, isStart ? -"_start".length : -"_end".length)
  const range = owner && owner !== "root" ? stateCompositeRange(block.lines, owner) : undefined
  const pattern = isStart ? /\[\*\]\s*-->/ : /-->\s*\[\*\]/
  const from = range?.start ?? 0
  const to = range?.end ?? block.lines.length - 1
  for (let i = from; i <= to; i++) {
    if (pattern.test(maskQuotes(stripComment(block.lines[i]!)))) return i + 1
  }
  for (let i = 0; i < block.lines.length; i++) {
    if (pattern.test(maskQuotes(stripComment(block.lines[i]!)))) return i + 1
  }
  return undefined
}

function stateNodeLine(block: MermaidBlock, id: string): number | undefined {
  let fallback: number | undefined
  for (let i = 0; i < block.lines.length; i++) {
    const line = stripComment(block.lines[i]!)
    const trimmed = line.trim()
    if (!trimmed) continue
    const masked = maskQuotes(line)
    if (!hasToken(masked, id)) continue
    if (/^\s*state\b/i.test(trimmed)) return i + 1
    const description = new RegExp(`^\\s*${escapeRegExp(id)}\\s*:`).exec(masked)
    if (description) return i + 1
    if (fallback === undefined) fallback = i + 1
  }
  return fallback
}

interface RelationLine {
  readonly line: number
  readonly from: string
  readonly to: string
}

function parseRelationLines(lines: readonly string[], knownIds: readonly string[]): RelationLine[] {
  const sortedIds = [...knownIds].filter(Boolean).sort((a, b) => b.length - a.length)
  const result: RelationLine[] = []
  let depth = 0

  for (let i = 0; i < lines.length; i++) {
    const line = stripComment(lines[i]!)
    const trimmed = line.trim()
    if (!trimmed) continue
    const masked = maskQuotes(line)

    if (depth > 0) {
      for (const ch of masked) {
        if (ch === "{") depth++
        else if (ch === "}") depth = Math.max(0, depth - 1)
      }
      continue
    }

    // Class/entity member blocks open with a line ending in "{" (unlike ER cardinality like `o{`).
    if (trimmed.endsWith("{")) {
      depth = Math.max(0, (masked.split("{").length - 1) - (masked.split("}").length - 1))
      continue
    }

    const colon = masked.indexOf(":")
    const relationPart = colon >= 0 ? masked.slice(0, colon) : masked
    if (!/[.\-|<>]/.test(relationPart)) continue

    const found: { readonly pos: number; readonly id: string }[] = []
    for (const id of sortedIds) {
      for (const pos of tokenPositions(relationPart, id)) found.push({ pos, id })
    }
    found.sort((a, b) => a.pos - b.pos || b.id.length - a.id.length)
    const first = found[0]
    if (!first) continue
    const second = found.find((entry) => entry.pos >= first.pos + first.id.length || entry.pos !== first.pos)
    const secondDistinct = found.find((entry) => entry.pos !== first.pos)
    const target = second ?? secondDistinct
    if (!target) continue
    result.push({ line: i + 1, from: first.id, to: target.id })
  }
  return result
}

function classNodeLine(block: MermaidBlock, id: string): number | undefined {
  let fallback: number | undefined
  for (let i = 0; i < block.lines.length; i++) {
    const line = stripComment(block.lines[i]!)
    const trimmed = line.trim()
    if (!trimmed) continue
    const masked = maskQuotes(line)
    if (!hasToken(masked, id)) continue
    if (/^\s*class\b/i.test(trimmed)) return i + 1
    if (fallback === undefined) fallback = i + 1
  }
  return fallback
}

function entityNodeLine(block: MermaidBlock, id: string): number | undefined {
  let fallback: number | undefined
  for (let i = 0; i < block.lines.length; i++) {
    const line = stripComment(block.lines[i]!)
    const trimmed = line.trim()
    if (!trimmed) continue
    const masked = maskQuotes(line)
    if (!hasToken(masked, id)) continue
    if (new RegExp(`^${escapeRegExp(id)}\\s*\\{`, "i").test(trimmed)) return i + 1
    if (fallback === undefined) fallback = i + 1
  }
  return fallback
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

function decodeFlowEdgeId(id: string, knownIds: readonly string[]): { from: string; to: string; suffix: number } | undefined {
  const match = /^L_(.+)_(\d+)$/.exec(id)
  if (!match?.[1]) return undefined
  const middle = match[1]
  const suffix = Number(match[2])
  const known = new Set(knownIds)
  for (let cut = middle.length - 1; cut > 0; cut--) {
    if (middle[cut] !== "_") continue
    const from = middle.slice(0, cut)
    const to = middle.slice(cut + 1)
    if (known.has(from) && known.has(to)) return { from, to, suffix }
  }
  return undefined
}

function decodeJoinedId(id: string, prefix: string, knownIds: readonly string[]): { from: string; to: string; suffix: number } | undefined {
  if (!id.startsWith(prefix)) return undefined
  const match = /^(.*)_(\d+)$/.exec(id.slice(prefix.length))
  if (!match?.[1]) return undefined
  const middle = match[1]
  const suffix = Number(match[2])
  const known = new Set(knownIds)
  for (let cut = middle.length - 1; cut > 0; cut--) {
    if (middle[cut] !== "_") continue
    const from = middle.slice(0, cut)
    const to = middle.slice(cut + 1)
    if (known.has(from) && known.has(to)) return { from, to, suffix }
  }
  return undefined
}

function decodeEntityEdgeId(id: string, entities: readonly string[]): { from: string; to: string; suffix: number } | undefined {
  const suffixMatch = /_(\d+)$/.exec(id)
  if (!suffixMatch) return undefined
  const suffix = Number(suffixMatch[1])
  const found: { pos: number; id: string }[] = []
  for (const entity of entities) {
    const pos = id.indexOf(`entity-${entity}-`)
    if (pos >= 0) found.push({ pos, id: entity })
  }
  found.sort((a, b) => a.pos - b.pos)
  if (found.length < 2) return undefined
  return { from: found[0]!.id, to: found[1]!.id, suffix }
}

function pairKey(from: string, to: string): string {
  return `${from}\u0000${to}`
}

function edgeKind(spec: DiagramElementSpec, diagramType: string): string {
  const classes = spec.classes
  if (diagramType === "sequence" || classes.includes("pele-message")) return "message"
  if (diagramType === "state" || classes.includes("pele-transition")) return "transition"
  if (diagramType === "class" || classes.includes("pele-relation")) return "relation"
  if (diagramType === "er") return "relationship"
  return "edge"
}

function nodeKind(spec: DiagramElementSpec, diagramType: string): string {
  const classes = spec.classes
  if (classes.includes("pele-actor")) return classes.includes("pele-actor-actor") ? "actor" : "participant"
  if (classes.includes("pele-state-start") || classes.includes("pele-state-end")) return "state marker"
  if (classes.includes("pele-class") || diagramType === "class") return "class"
  if (classes.includes("pele-entity") || diagramType === "er") return "entity"
  if (diagramType === "state" || classes.includes("pele-state")) return "state"
  return "node"
}

function edgeIdEndpoints(
  id: string,
  diagramType: string,
  knownIds: readonly string[],
): { from: string; to: string; suffix: number } | undefined {
  if (diagramType === "flowchart" || diagramType === "graph") return decodeFlowEdgeId(id, knownIds)
  if (diagramType === "class") return decodeJoinedId(id, "id_", knownIds)
  if (diagramType === "er") return decodeEntityEdgeId(id, knownIds)
  return undefined
}

/** Map each rendered element spec to its Mermaid source line and model-facing descriptor. */
export function mapDiagramElements(
  block: MermaidBlock,
  input: DiagramMappingInput,
): DiagramSourceTarget[] {
  const { diagramType, specs, nodeLabels, edgeLabels } = input
  const targets: (DiagramSourceTarget | undefined)[] = new Array(specs.length)
  const nodeSpecs = specs.map((spec, index) => ({ spec, index })).filter((entry) => entry.spec.role === "node")
  const groupSpecs = specs.map((spec, index) => ({ spec, index })).filter((entry) => entry.spec.role === "group")
  const edgeSpecs = specs.map((spec, index) => ({ spec, index })).filter((entry) => entry.spec.role === "edge")
  const noteSpecs = specs.map((spec, index) => ({ spec, index })).filter((entry) => entry.spec.role === "note")
  const knownNodeIds = [...new Set([...nodeSpecs, ...groupSpecs].map((entry) => entry.spec.id).filter(Boolean))]
  const edgeTargetsById = new Map<string, DiagramSourceTarget>()

  const makeTarget = (spec: DiagramElementSpec, kind: string, line: number | undefined, labelFallback?: string): DiagramSourceTarget => {
    const label = clipLabel(spec.label || labelFallback || (line !== undefined ? block.lines[line - 1]?.trim() ?? "" : "") || spec.id)
    return {
      ...(line !== undefined ? { line } : {}),
      ...(spec.id ? { id: spec.id } : {}),
      ...(label ? { label } : {}),
      kind,
    }
  }

  if (diagramType === "flowchart" || diagramType === "graph") {
    const flowEdges = parseFlowchartEdges(block.lines)
    const pairLines = new Map<string, number[]>()
    for (const edge of flowEdges) {
      if (edge.from === undefined || edge.to === undefined) continue
      const key = pairKey(edge.from, edge.to)
      const list = pairLines.get(key) ?? []
      list.push(edge.line)
      pairLines.set(key, list)
    }
    const linesByNode = new Map<string, number | undefined>()
    for (const { spec } of nodeSpecs) linesByNode.set(spec.id, flowNodeLine(block, spec.id))

    for (const { spec, index } of nodeSpecs) {
      const line = linesByNode.get(spec.id)
      const label = spec.label || nodeLabels.get(spec.id) || spec.id
      targets[index] = {
        ...(line !== undefined ? { line } : {}),
        ...(spec.id ? { id: spec.id } : {}),
        label: clipLabel(label),
        kind: "node",
      }
    }

    for (const { spec, index } of groupSpecs) {
      const line = flowGroupLine(block, spec.id, spec.label)
      targets[index] = makeTarget(spec, "group", line)
    }

    const edgeOrdinal = new Map<number, number>()
    edgeSpecs.forEach((entry, ordinal) => edgeOrdinal.set(entry.index, ordinal))
    for (const { spec, index } of edgeSpecs) {
      const ordinal = edgeOrdinal.get(index) ?? 0
      let line: number | undefined
      const decoded = decodeFlowEdgeId(spec.id, knownNodeIds)
      if (decoded) {
        const lines = pairLines.get(pairKey(decoded.from, decoded.to))
        if (lines && lines.length > 0) {
          const occurrence = decoded.suffix === 0 ? 0 : decoded.suffix - 1
          line = lines[Math.min(occurrence, lines.length - 1)]
        } else {
          line = flowEdges[ordinal]?.line
        }
      } else {
        const customLine = genericLine(block, spec.id, "")
        line = customLine ?? flowEdges[ordinal]?.line
      }
      const explicit = edgeLabels.get(spec.id)?.trim()
      let label = explicit
      if (!label && decoded) {
        const fromLabel = nodeLabels.get(decoded.from) || decoded.from
        const toLabel = nodeLabels.get(decoded.to) || decoded.to
        label = `${fromLabel} → ${toLabel}`
      }
      const target = makeTarget(spec, "edge", line, label)
      targets[index] = target
      if (spec.id) edgeTargetsById.set(spec.id, target)
    }
  } else if (diagramType === "sequence") {
    const parsed = parseSequence(block.lines)
    const actorSpecs = new Map<string, DiagramElementSpec>()
    for (const { spec } of nodeSpecs) if (!actorSpecs.has(spec.id)) actorSpecs.set(spec.id, spec)

    const participantLine = (id: string, label: string): number | undefined => {
      const declared = parsed.participants.get(id)
      if (declared !== undefined) return declared
      for (let i = 0; i < block.lines.length; i++) {
        const trimmed = stripComment(block.lines[i]!).trim()
        if (!trimmed) continue
        if (hasToken(maskQuotes(trimmed), id) && !/^participant\b/i.test(trimmed)) return i + 1
      }
      const wanted = normalizeLabel(label)
      if (wanted) {
        for (let i = 0; i < block.lines.length; i++) {
          if (normalizeLabel(block.lines[i]!).includes(wanted)) return i + 1
        }
      }
      return undefined
    }

    for (const { spec, index } of nodeSpecs) {
      const line = participantLine(spec.id, spec.label)
      targets[index] = makeTarget(spec, nodeKind(spec, diagramType), line)
    }

    for (const { spec, index } of specs.map((s, i) => ({ spec: s, index: i })).filter((entry) => entry.spec.role === "lifeline" || entry.spec.role === "activation")) {
      const actor = actorSpecs.get(spec.id)
      const label = actor?.label || nodeLabels.get(spec.id) || spec.id
      const line = participantLine(spec.id, label)
      const kind = actor ? nodeKind(actor, diagramType) : "participant"
      targets[index] = {
        ...(line !== undefined ? { line } : {}),
        ...(spec.id ? { id: spec.id } : {}),
        label: clipLabel(label),
        kind,
      }
    }

    const messageTargets = alignSequence(
      edgeSpecs.map(({ spec, index }) => ({ specIndex: index, label: edgeLabels.get(spec.id) ?? spec.label })),
      parsed.messages,
    )
    for (const { spec, index } of edgeSpecs) {
      const line = messageTargets.get(index)
      const explicit = edgeLabels.get(spec.id)?.trim()
      const target = makeTarget(spec, "message", line, explicit)
      targets[index] = target
      if (spec.id) edgeTargetsById.set(spec.id, target)
    }

    const noteTargets = alignSequence(
      noteSpecs.map(({ spec, index }) => ({ specIndex: index, label: spec.label })),
      parsed.notes,
    )
    for (const { spec, index } of noteSpecs) {
      const line = noteTargets.get(index)
      targets[index] = makeTarget(spec, "note", line)
    }

    for (const { spec, index } of groupSpecs) {
      targets[index] = makeTarget(spec, "group", undefined)
    }
  } else if (diagramType === "state") {
    const transitionLinesList = transitionLines(block.lines)
    const edgeOrdinal = new Map<number, number>()
    edgeSpecs.forEach((entry, ordinal) => edgeOrdinal.set(entry.index, ordinal))

    for (const { spec, index } of nodeSpecs) {
      const kind = nodeKind(spec, diagramType)
      const line =
        kind === "state marker"
          ? stateMarkerLine(block, spec.id)
          : stateNodeLine(block, spec.id)
      const label = spec.label || nodeLabels.get(spec.id) || (kind === "state marker" ? spec.id.replace(/^root_|_start$|_end$/g, "") : spec.id)
      targets[index] = {
        ...(line !== undefined ? { line } : {}),
        ...(spec.id ? { id: spec.id } : {}),
        label: clipLabel(label || spec.id),
        kind,
      }
    }

    for (const { spec, index } of groupSpecs) {
      const range = stateCompositeRange(block.lines, spec.id)
      const line = range?.start ?? genericLine(block, spec.id, spec.label)
      targets[index] = makeTarget(spec, "group", line)
    }

    for (const { spec, index } of edgeSpecs) {
      const ordinal = edgeOrdinal.get(index) ?? 0
      const line = transitionLinesList[ordinal] ?? genericLine(block, spec.id, "")
      const explicit = edgeLabels.get(spec.id)?.trim()
      const target = makeTarget(spec, "transition", line, explicit)
      targets[index] = target
      if (spec.id) edgeTargetsById.set(spec.id, target)
    }
  } else if (diagramType === "class" || diagramType === "er") {
    const known = knownNodeIds
    const relations = parseRelationLines(block.lines, known)
    const pairLines = new Map<string, number[]>()
    for (const relation of relations) {
      const key = pairKey(relation.from, relation.to)
      const list = pairLines.get(key) ?? []
      list.push(relation.line)
      pairLines.set(key, list)
    }

    for (const { spec, index } of nodeSpecs) {
      const line =
        diagramType === "class"
          ? classNodeLine(block, spec.id)
          : entityNodeLine(block, spec.id)
      const kind = nodeKind(spec, diagramType)
      const label = spec.label || spec.id
      targets[index] = {
        ...(line !== undefined ? { line } : {}),
        ...(spec.id ? { id: spec.id } : {}),
        label: clipLabel(label),
        kind,
      }
    }

    for (const { spec, index } of groupSpecs) {
      targets[index] = makeTarget(spec, "group", genericLine(block, spec.id, spec.label))
    }

    for (const { spec, index } of edgeSpecs) {
      const ordinal = edgeOrdinalOf(edgeSpecs, index)
      let line: number | undefined
      const decoded = edgeIdEndpoints(spec.id, diagramType, known)
      if (decoded) {
        const lines = pairLines.get(pairKey(decoded.from, decoded.to))
        if (lines && lines.length > 0) {
          const occurrence = diagramType === "class" ? Math.max(0, decoded.suffix - 1) : decoded.suffix
          line = lines[Math.min(occurrence, lines.length - 1)]
        } else {
          line = relations[ordinal]?.line
        }
      } else {
        line = relations[ordinal]?.line ?? genericLine(block, spec.id, "")
      }
      const explicit = edgeLabels.get(spec.id)?.trim()
      let label = explicit
      if (!label && decoded) {
        label = `${decoded.from} → ${decoded.to}`
      }
      const target = makeTarget(spec, edgeKind(spec, diagramType), line, label)
      targets[index] = target
      if (spec.id) edgeTargetsById.set(spec.id, target)
    }
  } else {
    for (let index = 0; index < specs.length; index++) {
      const spec = specs[index]!
      if (spec.role === "edge-label") continue
      const line = genericLine(block, spec.id, spec.label)
      const kind =
        spec.role === "node"
          ? nodeKind(spec, diagramType)
          : spec.role === "note"
            ? "note"
            : spec.role === "group"
              ? "group"
              : spec.role === "legend"
                ? "slice"
                : spec.role === "lifeline" || spec.role === "activation"
                  ? "participant"
                  : "edge"
      const explicit = spec.role === "edge" ? edgeLabels.get(spec.id)?.trim() : undefined
      const target = makeTarget(spec, kind, line, explicit)
      targets[index] = target
      if (spec.role === "edge" && spec.id) edgeTargetsById.set(spec.id, target)
    }
  }

  // Edge labels share the edge's target (line, id, label); clicking a label annotates its edge/line.
  for (let index = 0; index < specs.length; index++) {
    const spec = specs[index]!
    if (spec.role !== "edge-label") continue
    const edgeTarget = spec.id ? edgeTargetsById.get(spec.id) : undefined
    if (edgeTarget) {
      targets[index] = edgeTarget
      continue
    }
    const line = genericLine(block, spec.id, spec.label)
    targets[index] = makeTarget(spec, edgeKind({ ...spec, role: "edge" }, diagramType), line)
  }

  return targets.map((target, index) => target ?? makeTarget(specs[index]!, "element", undefined))
}

function edgeOrdinalOf(edgeSpecs: readonly { readonly index: number }[], index: number): number {
  return edgeSpecs.findIndex((entry) => entry.index === index)
}
