import { For, Show, createMemo, createSignal, onCleanup, onMount } from "solid-js"
import { createResizeObserver } from "@solid-primitives/resize-observer"
import { Icon } from "@opt-harness/ui/icon"
import { createKeyed, usePlugin } from "@opencode/plugin/gui"
import { renderMermaidSvg } from "@opt-harness/session-ui/markdown-mermaid"
import type definition from "./index"
import { diagramTargetKey, type PinpointDiagramAnnotation, type PinpointSelectionAnnotation } from "./codec"
import { prepareDiagram, markAnnotatedLines } from "./diagram-dom"
import { diagramWidth } from "./diagrams"
import type { MermaidBlock } from "./mermaid-source"

type PinpointContext = ReturnType<typeof usePlugin<typeof definition>>

type MermaidState =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly svg: string }
  | { readonly status: "failed" }

export interface PinpointMermaidProps {
  readonly ctx: PinpointContext
  readonly source: string
  readonly blocks: readonly MermaidBlock[]
  readonly initialBlock: number
  readonly fallback: () => void
  readonly annotations: () => readonly PinpointSelectionAnnotation[]
  readonly disabled: boolean
  readonly onAnnotate: (target: PinpointDiagramAnnotation, quote: string) => void
  readonly onMaximize: (svg: SVGSVGElement) => void
}

/** One Pinpoint Mermaid card: render, theme and annotate diagram elements or source lines without touching the source. */
export function PinpointMermaid(props: PinpointMermaidProps) {
  const [state, setState] = createSignal<MermaidState>({ status: "loading" })
  const [blockNumber, setBlockNumber] = createSignal(props.initialBlock)
  const [view, setView] = createSignal<"diagram" | "source">("diagram")
  const [availableWidth, setAvailableWidth] = createSignal(0)
  const [naturalWidth, setNaturalWidth] = createSignal(0)
  let cardRef!: HTMLDivElement
  let svgHost!: HTMLDivElement
  let currentSvg: SVGSVGElement | undefined
  let prepared: ReturnType<typeof prepareDiagram> | undefined
  let pointerStart: { x: number; y: number } | undefined

  const block = createMemo<MermaidBlock>(
    () => props.blocks[blockNumber() - 1] ?? { source: props.source, lines: props.source.split("\n") },
  )
  const displayWidth = createMemo(() => diagramWidth(naturalWidth(), availableWidth()))
  const blockAnnotations = createMemo(() =>
    props.annotations().filter((item) => item.diagram?.block === blockNumber()),
  )
  const annotatedLines = createMemo(() => {
    const lines = new Set<number>()
    for (const item of blockAnnotations()) {
      const line = item.diagram?.line
      if (line !== undefined) lines.add(line)
    }
    return lines
  })
  const wholeAnnotated = createMemo(() =>
    blockAnnotations().some((item) => item.diagram && diagramTargetKey(item.diagram) === "whole"),
  )
  const highlightKey = createMemo(() =>
    state().status === "ready" ? [...annotatedLines()].sort((a, b) => a - b).join(",") : "",
  )

  createResizeObserver(
    () => svgHost,
    (rect) => {
      if (rect.width > 0) setAvailableWidth(rect.width)
    },
  )

  const quoteForLine = (line: number) => {
    const raw = block().lines[line - 1] ?? ""
    return raw.trim() || raw
  }
  const quoteForWhole = () => block().lines.find((line) => line.trim())?.trim() ?? ""

  const targetForLine = (line: number): PinpointDiagramAnnotation => {
    const canonical = prepared?.lineTargets.get(line)
    return {
      block: blockNumber(),
      line,
      ...(canonical?.kind ? { kind: canonical.kind } : {}),
      ...(canonical?.id ? { id: canonical.id } : {}),
      ...(canonical?.label ? { label: canonical.label } : {}),
    }
  }

  const annotateLine = (line: number) => {
    if (props.disabled) return
    props.onAnnotate(targetForLine(line), quoteForLine(line))
  }

  const annotateWhole = () => {
    if (props.disabled) return
    props.onAnnotate({ block: blockNumber() }, quoteForWhole())
  }

  const selectionInside = (node: Node) => {
    const selection = window.getSelection()
    return !!selection && !selection.isCollapsed && !!selection.anchorNode && node.contains(selection.anchorNode)
  }

  const handlePointerDown = (event: PointerEvent) => {
    pointerStart = { x: event.clientX, y: event.clientY }
  }

  const handleCardClick = (event: MouseEvent) => {
    if (props.disabled) return
    if (pointerStart) {
      const dx = event.clientX - pointerStart.x
      const dy = event.clientY - pointerStart.y
      pointerStart = undefined
      if (dx * dx + dy * dy > 16) return
    }
    if (selectionInside(cardRef)) return
    const element = event.target instanceof Element ? event.target.closest("[data-pp-element]") : null
    if (element instanceof Element && svgHost.contains(element)) {
      const mapped = prepared?.elements.get(element)
      if (mapped) {
        const quote = mapped.line !== undefined ? quoteForLine(mapped.line) : mapped.label || quoteForWhole()
        props.onAnnotate(
          {
            block: blockNumber(),
            ...(mapped.line !== undefined ? { line: mapped.line } : {}),
            ...(mapped.id ? { id: mapped.id } : {}),
            ...(mapped.label ? { label: mapped.label } : {}),
            ...(mapped.kind ? { kind: mapped.kind } : {}),
          },
          quote,
        )
        return
      }
    }
    annotateWhole()
  }

  const toggleView = () => setView((value) => (value === "diagram" ? "source" : "diagram"))

  const maximize = () => {
    if (currentSvg) props.onMaximize(currentSvg)
  }

  const resolveBlockNumber = () => {
    const wrapper = svgHost.closest('[data-component="markdown-code"]')
    const point = svgHost.closest('[data-slot="pinpoint-point-content"]')
    if (!wrapper || !point) return
    const wrappers = Array.from(point.querySelectorAll('[data-component="markdown-code"][data-language="mermaid"]'))
    const index = wrappers.indexOf(wrapper) + 1
    if (index > 0 && props.blocks[index - 1]?.source === props.source) setBlockNumber(index)
  }

  onMount(() => {
    resolveBlockNumber()
    let alive = true
    onCleanup(() => {
      alive = false
    })
    void renderMermaidSvg(props.source).then(
      (svgText) => {
        if (!alive) return
        if (!svgText) {
          setState({ status: "failed" })
          props.fallback()
          return
        }
        svgHost.innerHTML = svgText
        const svg = svgHost.querySelector("svg")
        if (!(svg instanceof SVGSVGElement)) {
          setState({ status: "failed" })
          props.fallback()
          return
        }
        currentSvg = svg
        prepared = prepareDiagram(svg, block())
        setNaturalWidth(prepared.naturalWidth)
        markAnnotatedLines(svg, annotatedLines())
        setState({ status: "ready", svg: svgText })
      },
      () => {
        if (!alive) return
        setState({ status: "failed" })
        props.fallback()
      },
    )
  })

  createKeyed(highlightKey, (key) => {
    if (!currentSvg) return
    markAnnotatedLines(
      currentSvg,
      new Set(
        key
          .split(",")
          .filter(Boolean)
          .map(Number),
      ),
    )
  })

  return (
    <div
      class="pp-diagram"
      data-slot="pinpoint-mermaid"
      data-view={view()}
      data-disabled={props.disabled || undefined}
      data-annotated={wholeAnnotated() || undefined}
      data-ready={state().status === "ready" || undefined}
      style={{ "--pp-diagram-width": displayWidth() > 0 ? `${displayWidth()}px` : undefined }}
    >
      <div
        class="pp-diagram-card"
        data-slot="pinpoint-mermaid-card"
        ref={cardRef}
        onPointerDown={handlePointerDown}
        onClick={handleCardClick}
      >
        <div class="pp-diagram-svg" data-slot="pinpoint-mermaid-svg" ref={svgHost} />
      </div>
      <div class="pp-diagram-source" data-slot="pinpoint-mermaid-source">
        <div class="pp-diagram-source-head">
          <span class="pp-diagram-source-title">{props.ctx.t("diagram.sourceLabel")}</span>
        </div>
        <div class="pp-diagram-source-lines" dir="ltr">
          <For each={block().lines}>
            {(line, index) => {
              const lineNumber = () => index() + 1
              return (
                <button
                  type="button"
                  class="pp-diagram-source-line"
                  data-action="pinpoint-diagram-line"
                  data-line={lineNumber()}
                  data-pp-annotated={annotatedLines().has(lineNumber()) || undefined}
                  disabled={props.disabled}
                  aria-label={props.ctx.t("diagram.sourceLineAria", { line: String(lineNumber()) })}
                  onClick={() => annotateLine(lineNumber())}
                >
                  <span class="pp-diagram-source-number" aria-hidden="true">
                    {lineNumber()}
                  </span>
                  <code class="pp-diagram-source-code">{line || "\u00a0"}</code>
                </button>
              )
            }}
          </For>
        </div>
      </div>
      <div class="pp-diagram-toolbar">
        <button
          type="button"
          class="pp-diagram-tool"
          aria-label={view() === "source" ? props.ctx.t("diagram.showDiagram") : props.ctx.t("diagram.showSource")}
          onClick={toggleView}
        >
          {view() === "source" ? props.ctx.t("diagram.diagram") : props.ctx.t("diagram.source")}
        </button>
        <Show when={view() === "diagram" && state().status === "ready"}>
          <button
            type="button"
            class="pp-diagram-tool pp-diagram-tool--icon"
            aria-label={props.ctx.t("diagram.maximize")}
            aria-haspopup="dialog"
            onClick={maximize}
          >
            <Icon name="outline-maximize" size="small" />
          </button>
        </Show>
      </div>
    </div>
  )
}
