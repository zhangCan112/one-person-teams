import { describe, expect, test } from "bun:test"
import { clampViewport, focusRange, panViewport, rangeGeometry, visibleRange, zoomViewport } from "./viewport"

describe("viewport", () => {
  const full = { start: 0, end: 1_000 }

  test("没有视口就是整个会话；总长为零时什么都不画", () => {
    expect(visibleRange(undefined, 1_000)).toEqual(full)
    expect(zoomViewport(undefined, 0, 0.5, 100)).toBeUndefined()
    expect(clampViewport({ start: 0, length: 500 }, 0)).toBeUndefined()
  })

  test("滚轮以指针那一点为中心缩放：那一点在轨道上的位置不动", () => {
    const zoomed = zoomViewport(undefined, 1_000, 0.25, -400)
    expect(zoomed).toBeDefined()
    // 指针指着显示坐标 250；缩放后它仍在轨道的 25% 处。
    expect(zoomed!.start + 0.25 * zoomed!.length).toBeCloseTo(250, 6)
    expect(zoomed!.length).toBeCloseTo(1000 * Math.exp(-0.6), 6)
    // 放大回几乎整个会话时回到没有视口。
    expect(zoomViewport(zoomed, 1_000, 0.5, 400)).toBeUndefined()
  })

  test("缩放贴边时视口不出界；最短是整个会话的 2%", () => {
    const tiny = zoomViewport({ start: 0, length: 500 }, 1_000, 0, -5_000)
    expect(tiny).toEqual({ start: 0, length: 20 })
    const right = zoomViewport({ start: 500, length: 500 }, 1_000, 1, -5_000)
    expect(right).toEqual({ start: 980, length: 20 })
  })

  test("平移跟着指针走，到两头就停", () => {
    expect(panViewport({ start: 100, length: 400 }, 1_000, 0.1)).toEqual({ start: 60, length: 400 })
    expect(panViewport({ start: 100, length: 400 }, 1_000, 10)).toEqual({ start: 0, length: 400 })
    expect(panViewport({ start: 100, length: 400 }, 1_000, -10)).toEqual({ start: 600, length: 400 })
    expect(panViewport(undefined, 1_000, 0.1)).toBeUndefined()
  })

  test("新消息来了整个会话变长：视口还在原来的位置；长得盖住整个会话就取消", () => {
    expect(clampViewport({ start: 900, length: 500 }, 1_000)).toEqual({ start: 500, length: 500 })
    expect(clampViewport({ start: 0, length: 1_000 }, 1_000)).toBeUndefined()
  })
})

describe("focusRange", () => {
  test("拖出一段就是那一段，从右往左拖也一样", () => {
    expect(focusRange(200, 500, 10, 1_000)).toEqual({ start: 200, end: 500 })
    expect(focusRange(500, 200, 10, 1_000)).toEqual({ start: 200, end: 500 })
  })

  test("拖得太短或只是点了一下：以那一点为中心取最短的一段，贴边不出界", () => {
    expect(focusRange(300, 300, 100, 1_000)).toEqual({ start: 250, end: 350 })
    expect(focusRange(10, 10, 100, 1_000)).toEqual({ start: 0, end: 100 })
    expect(focusRange(995, 995, 100, 1_000)).toEqual({ start: 900, end: 1_000 })
    expect(focusRange(0, 0, 5_000, 1_000)).toEqual({ start: 0, end: 1_000 })
  })
})

describe("rangeGeometry", () => {
  test("范围画在轨道上的位置随视口走", () => {
    expect(rangeGeometry({ start: 100, end: 300 }, undefined, 1_000)).toEqual({ left: 10, width: 20 })
    expect(rangeGeometry({ start: 100, end: 300 }, { start: 200, length: 200 }, 1_000)).toEqual({ left: -50, width: 100 })
  })
})
