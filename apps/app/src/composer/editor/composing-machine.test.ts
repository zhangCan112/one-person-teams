import { describe, expect, test } from "bun:test"
import { COMPOSE_BEGAN, FOCUS_LEFT, INITIAL_COMPOSING_STATE, transitionComposing } from "./composing-machine"

describe("transitionComposing", () => {
  test("a tap, a key or a returned focus begins writing", () => {
    expect(transitionComposing(INITIAL_COMPOSING_STATE, COMPOSE_BEGAN).status).toBe("writing")
  })

  test("focus leaving the composer while idle keeps the idle state", () => {
    expect(transitionComposing(INITIAL_COMPOSING_STATE, FOCUS_LEFT)).toBe(INITIAL_COMPOSING_STATE)
  })

  test("focus leaving the composer ends writing", () => {
    const writing = transitionComposing(INITIAL_COMPOSING_STATE, COMPOSE_BEGAN)

    expect(transitionComposing(writing, FOCUS_LEFT)).toBe(INITIAL_COMPOSING_STATE)
  })

  test("beginning again while already writing returns the same state, so no signal writes", () => {
    const writing = transitionComposing(INITIAL_COMPOSING_STATE, COMPOSE_BEGAN)

    expect(transitionComposing(writing, COMPOSE_BEGAN)).toBe(writing)
  })
})
