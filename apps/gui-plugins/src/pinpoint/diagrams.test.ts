import { describe, expect, test } from "bun:test"
import { diagramWidth, MIN_DIAGRAM_SCALE } from "./diagrams"

describe("diagramWidth", () => {
  test("keeps a narrow diagram at its natural size and centers it with CSS", () => {
    expect(diagramWidth(80, 448)).toBe(80)
    expect(diagramWidth(448, 448)).toBe(448)
  })

  test("fits a moderately wide diagram to the column", () => {
    expect(diagramWidth(520, 448)).toBe(448)
    expect(diagramWidth(520, 448.7)).toBe(448)
    expect(diagramWidth(526, 448)).toBe(448)
  })

  test("keeps wide diagrams at the readable floor so the card scrolls horizontally", () => {
    const floor = Math.ceil(528 * MIN_DIAGRAM_SCALE)
    expect(diagramWidth(528, 448)).toBe(floor)
    expect(diagramWidth(948, 448)).toBe(Math.ceil(948 * MIN_DIAGRAM_SCALE))
    expect(diagramWidth(948, 448)).toBeGreaterThan(448)
  })

  test("handles missing or unusable measurements without throwing", () => {
    expect(diagramWidth(0, 448)).toBe(0)
    expect(diagramWidth(Number.NaN, 448)).toBe(0)
    expect(diagramWidth(-10, 448)).toBe(0)
    expect(diagramWidth(300, 0)).toBe(300)
    expect(diagramWidth(300, Number.NaN)).toBe(300)
  })
})
