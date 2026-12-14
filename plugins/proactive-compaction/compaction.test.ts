import { describe, expect, test } from "bun:test"
import {
  buildSoftSummaryPrompt,
  requestProactiveCompaction,
  selectKeepMessageId,
  serializeTranscriptForSummary,
  type CompactionMessageLike,
} from "./compaction"

describe("proactive compaction tool & summary helpers", () => {
  test("refuses when disabled or in a subagent", async () => {
    let compacted = false
    const disabled = await requestProactiveCompaction(
      {},
      {
        isEnabled: async () => false,
        session: async () => ({}),
        markPending: () => {},
        clearPending: () => {},
        compact: async () => {
          compacted = true
        },
      },
    )
    expect(disabled.metadata.outcome).toBe("disabled")
    expect(compacted).toBe(false)

    const sub = await requestProactiveCompaction(
      {},
      {
        isEnabled: async () => true,
        session: async () => ({ parentID: "ses_parent" }),
        markPending: () => {},
        clearPending: () => {},
        compact: async () => {
          compacted = true
        },
      },
    )
    expect(sub.metadata.outcome).toBe("subagent")
    expect(compacted).toBe(false)
  })

  test("marks pending before calling compact and clears pending if compact fails", async () => {
    const events: string[] = []
    const failed = await requestProactiveCompaction(
      { focus: "keep migration notes", reason: "phase done" },
      {
        isEnabled: async () => true,
        session: async () => ({}),
        markPending: (meta) => events.push(`mark:${meta.focus}`),
        clearPending: () => events.push("clear"),
        compact: async () => {
          events.push("compact")
          throw new Error("busy")
        },
      },
    )
    expect(failed.metadata.outcome).toBe("failed")
    expect(events).toEqual(["mark:keep migration notes", "compact", "clear"])

    const okEvents: string[] = []
    const queued = await requestProactiveCompaction(
      { focus: "preserve API contract" },
      {
        isEnabled: async () => true,
        session: async () => ({}),
        markPending: (meta) => okEvents.push(`mark:${meta.focus}`),
        clearPending: () => okEvents.push("clear"),
        compact: async () => {
          okEvents.push("compact")
        },
      },
    )
    expect(queued.metadata.outcome).toBe("queued")
    expect(okEvents).toEqual(["mark:preserve API contract", "compact"])
  })

  test("selectKeepMessageId respects 0, exact N, short conversations, and ignores checkpoints", () => {
    const messages: CompactionMessageLike[] = [
      { id: "cmp_0", role: "user", content: [{ type: "text", text: "<conversation-checkpoint>old</conversation-checkpoint>" }] },
      { id: "m1", role: "user", content: [{ type: "text", text: "turn 1" }] },
      { id: "m2", role: "assistant", content: [{ type: "text", text: "reply 1" }] },
      { role: "tool", content: [{ type: "tool-result", name: "read", result: { type: "text", value: "data" } }] },
      { id: "m3", role: "user", content: [{ type: "text", text: "turn 2" }] },
      { id: "m4", role: "assistant", content: [{ type: "text", text: "reply 2" }] },
      { id: "m5", role: "user", content: [{ type: "text", text: "turn 3" }] },
    ]

    expect(selectKeepMessageId(messages, 0)).toBeUndefined()
    expect(selectKeepMessageId(messages, 2)).toBe("m4")
    expect(selectKeepMessageId(messages, 3)).toBe("m3")
    expect(selectKeepMessageId(messages, 4)).toBe("m2")
    // Requesting more than available still leaves m1 for the summary body
    expect(selectKeepMessageId(messages, 10)).toBe("m2")
    expect(selectKeepMessageId([{ id: "only", role: "user", content: "hi" }], 3)).toBeUndefined()
    expect(selectKeepMessageId([], 3)).toBeUndefined()
  })

  test("serializeTranscriptForSummary strips system reminders, clips long tool output, and separates kept tail", () => {
    const huge = "x".repeat(5_000)
    const messages: CompactionMessageLike[] = [
      {
        id: "m1",
        role: "user",
        content: [
          { type: "text", text: "Build feature A" },
          { type: "text", text: "<system-reminder>Context usage 70%</system-reminder>" },
        ],
      },
      {
        id: "m2",
        role: "assistant",
        content: [{ type: "tool-call", name: "read", input: { path: "a.ts" } }],
      },
      {
        role: "tool",
        content: [{ type: "tool-result", name: "read", result: { type: "text", value: huge } }],
      },
      {
        id: "m3",
        role: "user",
        content: [{ type: "text", text: "Recent tail message" }],
      },
    ]

    const text = serializeTranscriptForSummary(messages, "m3")
    expect(text).toContain("Build feature A")
    expect(text).not.toContain("Context usage 70%")
    expect(text).toContain("characters omitted")
    expect(text).toContain("kept verbatim beside your summary")
    expect(text).toContain("Recent tail message")

    const prompt = buildSoftSummaryPrompt({ summaryPrompt: "Summarize concisely." }, text, "Keep DB schema")
    expect(prompt).toContain("Summarize concisely.")
    expect(prompt).toContain("Keep DB schema")
    expect(prompt).toContain("Conversation to summarize:")
  })
})
