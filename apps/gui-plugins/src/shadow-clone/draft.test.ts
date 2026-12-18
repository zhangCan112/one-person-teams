import { describe, expect, test } from "bun:test"
import { draftChoiceKey, draftChoiceOf, nextDraftOf } from "./draft"

describe("shadow clone mode draft state", () => {
  test("keys draft choices per server and draft and resolves the next draft of a server", () => {
    const state = {
      drafts: { [draftChoiceKey("server", "draft-a")]: true, [draftChoiceKey("server", "draft-b")]: false },
      next: { server: draftChoiceKey("server", "draft-a") },
    }
    expect(draftChoiceOf(state, "server", "draft-a")).toBe(true)
    expect(draftChoiceOf(state, "server", "draft-b")).toBe(false)
    expect(draftChoiceOf(state, "other", "draft-a")).toBe(false)
    expect(nextDraftOf(state, "server")).toEqual({
      draftKey: draftChoiceKey("server", "draft-a"),
      enabled: true,
    })
    expect(nextDraftOf(state, "other")).toBeUndefined()
    expect(nextDraftOf({ drafts: {}, next: {} }, "server")).toBeUndefined()
  })
})
