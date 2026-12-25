import { describe, expect, test } from "bun:test"
import { discussionPrompt, REFLECT_PROMPT, SHOW_ME_YOUR_WORK_PROMPT } from "./prompts"

describe("prompts", () => {
  test("show-me-your-work prompt is self-contained and demands only a JSON decision record", () => {
    expect(SHOW_ME_YOUR_WORK_PROMPT).toContain("ONLY a JSON object")
    expect(SHOW_ME_YOUR_WORK_PROMPT).toContain("Do not edit any files and do not call tools")
    expect(SHOW_ME_YOUR_WORK_PROMPT).toContain("d01, d02, d03")
    expect(SHOW_ME_YOUR_WORK_PROMPT).toContain("evidence: a pointer")
    expect(SHOW_ME_YOUR_WORK_PROMPT).toContain("phase `start`")
    expect(SHOW_ME_YOUR_WORK_PROMPT).toContain("`verified`, `open`, or `info`")
    for (const key of [
      "reviewedBy",
      "audit",
      "checkedRows",
      "summary",
      "attention",
      "rowId",
      "rows",
      "decision",
      "why",
      "evidence",
      "result",
      "outcome",
    ]) {
      expect(SHOW_ME_YOUR_WORK_PROMPT).toContain(`"${key}"`)
    }
  })

  test("reflect prompt requires durable proposals only and routes enforceables to backlog", () => {
    expect(REFLECT_PROMPT).toContain("six months")
    expect(REFLECT_PROMPT).toContain("Drop one-offs")
    expect(REFLECT_PROMPT).toContain("lint, script, or check")
    expect(REFLECT_PROMPT).toContain("goes to backlog")
    expect(REFLECT_PROMPT).toContain("do not edit any skills or files")
    expect(REFLECT_PROMPT).toContain("must approve any change")
    expect(REFLECT_PROMPT).toContain("ONLY a JSON object")
    expect(REFLECT_PROMPT).toContain("Never target a skill under plugins/cache/")
    for (const key of ["summary", "accepted", "backlog", "rejected", "proposal", "target", "finding", "reason"]) {
      expect(REFLECT_PROMPT).toContain(`"${key}"`)
    }
  })

  test("discussion prompt points to the source session and tool without inline report content or branch mention", () => {
    const prompt = discussionPrompt("ses_source_42")
    expect(prompt).toContain("ses_source_42")
    expect(prompt).toContain("final merged decision-review report")
    expect(prompt).toContain("original session")
    expect(prompt).toContain("worth doing")
    expect(prompt).toContain("which one to do first")
    expect(prompt).toContain("`read_decision_review`")
    expect(prompt).toContain("namespace `review`")
    expect(prompt).toContain("`tools.review.read_decision_review`")
    expect(prompt).toContain("proactively")
    expect(prompt.toLowerCase()).not.toContain("branch")
    expect(prompt).not.toContain("fork-1")
    expect(prompt).not.toContain('"rows"')
    expect(prompt).not.toContain('"accepted":')
    expect(prompt).not.toContain("one durable lesson")
  })
})
