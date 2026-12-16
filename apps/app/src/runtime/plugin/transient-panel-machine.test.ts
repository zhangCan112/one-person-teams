import { describe, expect, test } from "bun:test"
import {
  createTransientSideState,
  planTransientCleanup,
  transitionTransientSide,
  type TransientPanelListing,
  type TransientPanelProvider,
  type TransientSideEffect,
  type TransientSideEvent,
  type TransientSideSnapshot,
  type TransientSideState,
} from "./transient-panel-machine"

type Region = {
  session?: string
  panels?: readonly TransientPanelListing[]
  order?: readonly string[]
  selected?: string
  sideOpen?: boolean
  sidePaneHasNewTab?: boolean
  otherStored?: boolean
}

const panels: readonly TransientPanelProvider[] = [
  { panel: "file", transient: false },
  { panel: "pinpoint", transient: true, closeSideOnLastTab: true },
  { panel: "terminal", transient: true },
]

function snapshot(region: Region): TransientSideSnapshot {
  return {
    session: region.session ?? "s1",
    panels: region.panels ?? [],
    order: region.order ?? [],
    selected: region.selected,
    sideOpen: region.sideOpen ?? true,
    sidePaneHasNewTab: region.sidePaneHasNewTab ?? false,
    otherStored: region.otherStored ?? true,
  }
}

const sync = (region: Region): TransientSideEvent => ({ type: "sync", snapshot: snapshot(region) })

function run(events: TransientSideEvent[], state: TransientSideState = createTransientSideState()) {
  return events.reduce(
    (current, event) => {
      const next = transitionTransientSide(current.state, event)

      return { state: next.state, effects: [...current.effects, ...next.effects] }
    },
    { state, effects: [] as TransientSideEffect[] },
  )
}

const pinpoint = (keys: readonly string[], dropped: readonly string[] = []): TransientPanelListing => ({
  panel: "pinpoint",
  keys,
  dropped,
})

describe("transient side region machine", () => {
  test.each([
    ["the review tab is selected", "pinpoint:f1"],
    ["another stored tab is selected", "file:a.ts"],
    ["nothing is selected", undefined],
  ] as const)("closing an opted-in panel's last tab closes the side region when %s", (_label, selected) => {
    const cleanup = planTransientCleanup({
      stored: ["file:a.ts", "pinpoint:f1"],
      listed: new Set(["file:a.ts"]),
      panels,
    })

    expect(cleanup.stored).toEqual(["file:a.ts"])
    expect(cleanup.side).toEqual([{ panel: "pinpoint", keys: [], dropped: ["pinpoint:f1"] }])

    const result = run([
      sync({
        order: ["file:a.ts", "pinpoint:f1"],
        panels: [pinpoint(["pinpoint:f1"])],
        selected: "pinpoint:f1",
      }),
      sync({
        order: ["file:a.ts", "pinpoint:f1"],
        panels: cleanup.side,
        selected,
        otherStored: cleanup.stored.length > 0,
      }),
    ])

    expect(result.effects).toEqual([{ type: "close" }])
  })

  test("a closed side region stays closed and keeps the other stored tabs when the last tab leaves", () => {
    const cleanup = planTransientCleanup({
      stored: ["file:a.ts", "terminal:t1", "pinpoint:f1"],
      listed: new Set(["file:a.ts"]),
      panels,
    })

    // The terminal is transient but not opted into closing the side region; the file stays stored.
    expect(cleanup.stored).toEqual(["file:a.ts"])
    expect(cleanup.side).toEqual([{ panel: "pinpoint", keys: [], dropped: ["pinpoint:f1"] }])

    const closed = run([
      sync({
        order: ["file:a.ts", "terminal:t1", "pinpoint:f1"],
        panels: [pinpoint(["pinpoint:f1"])],
        selected: "pinpoint:f1",
      }),
      sync({
        order: ["file:a.ts", "terminal:t1", "pinpoint:f1"],
        panels: cleanup.side,
        selected: "pinpoint:f1",
        sideOpen: false,
      }),
    ])

    expect(closed.effects).toEqual([])

    // Opening the side region later does not replay the old drop.
    const reopened = run(
      [
        sync({
          order: ["file:a.ts", "terminal:t1", "pinpoint:f1"],
          panels: cleanup.side,
          selected: "pinpoint:f1",
          sideOpen: true,
        }),
      ],
      closed.state,
    )

    expect(reopened.effects).toEqual([])
  })

  test.each([
    [
      "the removed review was selected",
      ["file:a.ts", "pinpoint:f1", "pinpoint:f2"],
      ["pinpoint:f1", "pinpoint:f2"],
      ["pinpoint:f2"],
      ["pinpoint:f1"],
      "pinpoint:f1",
      [{ type: "select", key: "pinpoint:f2" }],
    ],
    [
      "the removed review was after the remaining review",
      ["pinpoint:f1", "pinpoint:f2", "file:a.ts"],
      ["pinpoint:f1", "pinpoint:f2"],
      ["pinpoint:f1"],
      ["pinpoint:f2"],
      "pinpoint:f2",
      [{ type: "select", key: "pinpoint:f1" }],
    ],
    [
      "the next review in strip order remains",
      ["pinpoint:f1", "pinpoint:f2", "pinpoint:f3"],
      ["pinpoint:f1", "pinpoint:f2", "pinpoint:f3"],
      ["pinpoint:f1", "pinpoint:f3"],
      ["pinpoint:f2"],
      "pinpoint:f2",
      [{ type: "select", key: "pinpoint:f3" }],
    ],
    [
      "another remaining review is already selected",
      ["pinpoint:f1", "pinpoint:f2"],
      ["pinpoint:f1", "pinpoint:f2"],
      ["pinpoint:f1"],
      ["pinpoint:f2"],
      "pinpoint:f1",
      [],
    ],
    [
      "a file is selected while a review remains",
      ["file:a.ts", "pinpoint:f1", "pinpoint:f2"],
      ["pinpoint:f1", "pinpoint:f2"],
      ["pinpoint:f2"],
      ["pinpoint:f1"],
      "file:a.ts",
      [{ type: "select", key: "pinpoint:f2" }],
    ],
  ] as const)(
    "keeping another pending review selects the next one: %s",
    (_label, order, before, keys, dropped, selected, expected) => {
      const result = run([
        sync({ order, panels: [pinpoint(before)], selected }),
        sync({ order, panels: [pinpoint(keys, dropped)], selected }),
      ])

      expect(result.effects).toEqual(expected as unknown as TransientSideEffect[])
    },
  )

  test.each([
    ["the side region was closed", { sideOpen: false }],
    ["a New tab is shown in the side pane", { sidePaneHasNewTab: true }],
    ["no other stored tab remains", { otherStored: false }],
  ] as const)("dropping the last opted-in tab does not close when %s", (_label, options) => {
    const result = run([
      sync({ order: ["file:a.ts", "pinpoint:f1"], panels: [pinpoint(["pinpoint:f1"])] }),
      sync({
        order: ["file:a.ts", "pinpoint:f1"],
        panels: [pinpoint([], ["pinpoint:f1"])],
        ...options,
      }),
    ])

    expect(result.effects).toEqual([])
  })

  test("a tab removed without a transient drop (a manual close) does not close the side region", () => {
    const result = run([
      sync({ order: ["pinpoint:f1", "file:a.ts"], panels: [pinpoint(["pinpoint:f1"])] }),
      sync({ order: ["file:a.ts"], panels: [pinpoint([])] }),
    ])

    expect(result.effects).toEqual([])
  })

  test("closing an ordinary tab manually does not trigger the transient side rule", () => {
    const cleanup = planTransientCleanup({
      stored: ["pinpoint:f1"],
      listed: new Set(["pinpoint:f1"]),
      panels,
    })

    expect(cleanup.stored).toEqual(["pinpoint:f1"])
    expect(cleanup.side).toEqual([{ panel: "pinpoint", keys: ["pinpoint:f1"], dropped: [] }])

    const result = run([
      sync({
        order: ["file:a.ts", "pinpoint:f1"],
        panels: [pinpoint(["pinpoint:f1"])],
        selected: "file:a.ts",
      }),
      sync({
        order: ["pinpoint:f1"],
        panels: cleanup.side,
        selected: "pinpoint:f1",
      }),
    ])

    expect(result.effects).toEqual([])
  })

  test("a stale stored key that was never listed does not close the side region", () => {
    const result = run([
      sync({ order: ["file:a.ts", "pinpoint:stale"], panels: [pinpoint([])] }),
      sync({
        order: ["file:a.ts", "pinpoint:stale"],
        panels: [pinpoint([], ["pinpoint:stale"])],
        otherStored: true,
      }),
    ])

    expect(result.effects).toEqual([])
  })

  test("another session does not inherit the previous session's tabs or close its side region", () => {
    const result = run([
      sync({ session: "s1", order: ["pinpoint:f1"], panels: [pinpoint(["pinpoint:f1"])] }),
      sync({
        session: "s2",
        order: ["pinpoint:f1"],
        panels: [pinpoint([], ["pinpoint:f1"])],
        otherStored: true,
      }),
    ])

    expect(result.effects).toEqual([])
    expect(result.state.session).toBe("s2")
  })

  test("a sync that changes nothing returns the same state", () => {
    const initial = sync({ order: ["file:a.ts", "pinpoint:f1"], panels: [pinpoint(["pinpoint:f1"])] })
    const state = run([initial]).state

    expect(transitionTransientSide(state, initial).state).toBe(state)
  })
})
