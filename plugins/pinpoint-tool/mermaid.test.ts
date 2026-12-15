import { describe, expect, test } from "bun:test"
import { mermaidBlocks } from "./mermaid"

describe("mermaidBlocks", () => {
  test("extracts every Mermaid fence with stable 1-based blocks and line numbers", () => {
    const content = [
      "Intro",
      "",
      "```mermaid",
      "flowchart LR",
      "  A --> B",
      "```",
      "",
      "```ts",
      "const ignored = true",
      "```",
      "",
      "```mermaid",
      "sequenceDiagram",
      "  A->>B: hi",
      "```",
    ].join("\n")

    expect(mermaidBlocks(content)).toEqual([
      { source: "flowchart LR\n  A --> B", lines: ["flowchart LR", "  A --> B"] },
      { source: "sequenceDiagram\n  A->>B: hi", lines: ["sequenceDiagram", "  A->>B: hi"] },
    ])
  })

  test("accepts fence attributes, longer fences, tildes, and indented fences", () => {
    const content = [
      "   ```mermaid title=\"Flow\"",
      "graph TD",
      "  A --> B",
      "   ```",
      "~~~~ Mermaid extra",
      "  x",
      "~~~~",
      "````md",
      "```mermaid",
      "inside a longer fence is not a diagram",
      "```",
      "````",
    ].join("\r\n")

    expect(mermaidBlocks(content)).toEqual([
      { source: "graph TD\n  A --> B", lines: ["graph TD", "  A --> B"] },
      { source: "  x", lines: ["  x"] },
    ])
  })

  test("keeps blank lines and does not rewrite CRLF or trailing spaces", () => {
    const content = "```mermaid\r\nflowchart LR  \r\n  \r\n  A --> B\r\n```"

    expect(mermaidBlocks(content)).toEqual([
      { source: "flowchart LR  \n  \n  A --> B", lines: ["flowchart LR  ", "  ", "  A --> B"] },
    ])
  })

  test("ignores non-Mermaid fences and text mentioning a fence", () => {
    const content = "Use ```mermaid for diagrams.\n\n```text\n```mermaid\nfake\n```\n"

    expect(mermaidBlocks(content)).toEqual([])
  })
})
