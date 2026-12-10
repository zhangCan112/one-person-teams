import { describe, expect, test } from "bun:test"
import {
  createSkeletonState,
  SKELETON_FADE_OUT_MS,
  SKELETON_MIN_HOLD_MS,
  selectSkeletonView,
  transitionSkeleton,
  type SkeletonEffect,
  type SkeletonEvent,
  type SkeletonState,
} from "./machine"

function replay(events: SkeletonEvent[], state = createSkeletonState()) {
  return events.reduce<{ state: SkeletonState; effects: readonly SkeletonEffect[] }>(
    (step, event) => transitionSkeleton(step.state, event),
    { state, effects: [] },
  )
}

describe("insights skeleton machine", () => {
  test("data that arrives during the hold waits for it, then the skeleton fades out", () => {
    // 页面一次加载 ~170ms：数据到时驻留还没过，骨架不许跟着 loading 一起消失（朴素门控的闪烁）。
    const early = transitionSkeleton(createSkeletonState(), { type: "loading" })
    expect(early.state).toEqual({ phase: "shown", held: false, settled: false })
    expect(early.effects).toEqual([{ type: "hold", delayMs: SKELETON_MIN_HOLD_MS }])

    const settled = transitionSkeleton(early.state, { type: "data" })
    expect(settled.state).toEqual({ phase: "shown", held: false, settled: true })
    expect(settled.effects).toEqual([])

    const leaving = transitionSkeleton(settled.state, { type: "hold.expired" })
    expect(leaving.state).toEqual({ phase: "leaving" })
    expect(leaving.effects).toEqual([{ type: "fade", delayMs: SKELETON_FADE_OUT_MS }])

    expect(replay([{ type: "loading" }, { type: "data" }, { type: "hold.expired" }, { type: "fade.done" }]).state).toEqual({
      phase: "hidden",
    })
  })

  test("a slow load keeps the skeleton past the hold until its data lands", () => {
    const held = transitionSkeleton(createSkeletonState(), { type: "loading" })
    const expired = transitionSkeleton(held.state, { type: "hold.expired" })
    expect(expired.state).toEqual({ phase: "shown", held: true, settled: false })
    expect(expired.effects).toEqual([])

    const leaving = transitionSkeleton(expired.state, { type: "data" })
    expect(leaving.state).toEqual({ phase: "leaving" })
    expect(leaving.effects).toEqual([{ type: "fade", delayMs: SKELETON_FADE_OUT_MS }])
  })

  test("cached data never shows the skeleton", () => {
    const hidden = createSkeletonState()
    const same = transitionSkeleton(hidden, { type: "data" })

    expect(same.state).toBe(hidden)
    expect(same.effects).toEqual([])
    expect(selectSkeletonView(same.state)).toEqual({ skeleton: false, leaving: false })
  })

  test("switching servers mid-fade starts a fresh hold instead of leaving", () => {
    const leaving = replay([{ type: "loading" }, { type: "hold.expired" }, { type: "data" }])
    expect(leaving.state).toEqual({ phase: "leaving" })

    const again = transitionSkeleton(leaving.state, { type: "loading" })
    expect(again.state).toEqual({ phase: "shown", held: false, settled: false })
    expect(again.effects).toEqual([{ type: "hold", delayMs: SKELETON_MIN_HOLD_MS }])
  })

  test("a second loading inside one episode does not restart the hold", () => {
    const shown = transitionSkeleton(createSkeletonState(), { type: "loading" })
    const same = transitionSkeleton(shown.state, { type: "loading" })

    expect(same.state).toBe(shown.state)
    expect(same.effects).toEqual([])
  })

  test("events that do not apply to the phase change nothing", () => {
    const hidden = createSkeletonState()
    expect(transitionSkeleton(hidden, { type: "hold.expired" }).state).toBe(hidden)
    expect(transitionSkeleton(hidden, { type: "fade.done" }).state).toBe(hidden)

    const shown = transitionSkeleton(hidden, { type: "loading" })
    expect(transitionSkeleton(shown.state, { type: "fade.done" }).state).toBe(shown.state)

    const settled = transitionSkeleton(shown.state, { type: "data" })
    expect(transitionSkeleton(settled.state, { type: "data" }).state).toBe(settled.state)

    const leaving = transitionSkeleton(settled.state, { type: "hold.expired" })
    expect(transitionSkeleton(leaving.state, { type: "data" }).state).toBe(leaving.state)
    expect(transitionSkeleton(leaving.state, { type: "hold.expired" }).state).toBe(leaving.state)
  })

  test("the view keeps the skeleton up through the fade", () => {
    const shown = transitionSkeleton(createSkeletonState(), { type: "loading" })
    expect(selectSkeletonView(shown.state)).toEqual({ skeleton: true, leaving: false })

    const held = transitionSkeleton(shown.state, { type: "hold.expired" })
    const leaving = transitionSkeleton(held.state, { type: "data" })
    expect(selectSkeletonView(leaving.state)).toEqual({ skeleton: true, leaving: true })

    const hidden = transitionSkeleton(leaving.state, { type: "fade.done" })
    expect(selectSkeletonView(hidden.state)).toEqual({ skeleton: false, leaving: false })
  })
})
