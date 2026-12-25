import { describe, expect, test } from "bun:test"
import { forkTaskPrompt, SUBAGENT_FORK_DESCRIPTION, SUBAGENT_FORK_INPUT } from "./delegation"
import { SHADOW_CLONE_POLICY } from "./policy"

const PROMPT_TEXTS = {
  policy: SHADOW_CLONE_POLICY,
  forkDescription: SUBAGENT_FORK_DESCRIPTION,
  forkInputPrompt: SUBAGENT_FORK_INPUT.properties.prompt.description,
  forkInputName: SUBAGENT_FORK_INPUT.properties.name.description,
  forkTaskPrompt: forkTaskPrompt({
    name: "worker",
    childSessionID: "fork-1",
    delegatingSessionID: "root",
    prompt: "task body",
  }),
}

describe("shadow clone prompt style guard", () => {
  test("model-facing copy stays positive and avoids negative or limiting directives", () => {
    for (const [name, text] of Object.entries(PROMPT_TEXTS)) {
      expect(text, name).not.toMatch(/\b(do not|don't|never|cannot|can't|not|avoid)\b/i)
      expect(text, name).not.toMatch(/(?<!-)\bonly\b/i)
    }
  })

  test("retired, conflicting, and file-count phrasing stays out of prompt copy", () => {
    const forbidden = [
      "worktree",
      "leaf worker",
      "structured concurrency",
      "mechanism costs",
      "limit files per phase",
      "clear file set",
      "unbiased perspective",
      "raw context",
      "handoff pointer",
      "multi-axis review",
      "planner, orchestrator, and verifier of record",
      "planning, orchestration, and acceptance",
    ]
    for (const [name, text] of Object.entries(PROMPT_TEXTS)) {
      for (const phrase of forbidden) {
        expect(text, `${name} contains ${phrase}`).not.toContain(phrase)
      }
    }
  })
})
