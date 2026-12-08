import { describe, expect, test } from "bun:test"
import {
  clampInspectorWidth,
  inspectorWidthAt,
  INSPECTOR_MAX,
  INSPECTOR_MIN,
  layoutMode,
  NARROW_WIDTH,
  TABLE_MIN_WIDTH,
} from "./layout"

describe("layoutMode", () => {
  test("容器够宽：表和检查器并排；没选中行时检查器也占着位置", () => {
    expect(layoutMode(NARROW_WIDTH, false)).toBe("side")
    expect(layoutMode(1200, false)).toBe("side")
  })

  test("容器太窄：一行选中后检查器盖住表，没选中就只有表", () => {
    expect(layoutMode(NARROW_WIDTH - 1, false)).toBe("list")
    expect(layoutMode(NARROW_WIDTH - 1, true)).toBe("cover")
    expect(layoutMode(320, true)).toBe("cover")
  })
})

describe("clampInspectorWidth", () => {
  test("夹在最小值和最大值之间", () => {
    expect(clampInspectorWidth(10, 2000)).toBe(INSPECTOR_MIN)
    expect(clampInspectorWidth(5000, 2000)).toBe(INSPECTOR_MAX)
    expect(clampInspectorWidth(400, 2000)).toBe(400)
  })

  test("表至少留 TABLE_MIN_WIDTH；容器连这一点都给不出时，检查器退到最小值", () => {
    expect(clampInspectorWidth(640, 800)).toBe(800 - TABLE_MIN_WIDTH)
    expect(clampInspectorWidth(640, 400)).toBe(INSPECTOR_MIN)
  })
})

describe("inspectorWidthAt", () => {
  test("拖动条：检查器宽度是容器右边缘到指针的距离，再夹一次；贴到最小值就夹住", () => {
    expect(inspectorWidthAt(900, 200, 1000)).toBe(INSPECTOR_MIN)
    expect(inspectorWidthAt(0, 200, 1000)).toBe(1000 - TABLE_MIN_WIDTH)
  })
})
