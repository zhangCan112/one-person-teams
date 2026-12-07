import { describe, expect, test } from "bun:test"
import { analyzeFailure } from "./failure"
import { FALLBACK_WAIT_MS, formatInstant, planWake, renderPrompt, SHORT_RETRY_MS, type Previous } from "./plan"

// 固定"现在"：2026-12-02 22:40:00 北京时间
const NOW = Date.UTC(2026, 11, 2, 14, 40, 0)
const RESET = NOW + 2 * 60 * 60_000
const BUFFER = 120_000

/** 额度耗尽，重置时间在两小时后。 */
const quota = { ...analyzeFailure(["[1308][已达到 5 小时的使用上限]"], NOW), resetAt: RESET }
const quotaNoTime = analyzeFailure(["[1308][已达到 5 小时的使用上限]"], NOW)
const previous = (overrides: Partial<Previous> = {}): Previous => ({
  resetAt: RESET,
  wakeAt: RESET + BUFFER,
  weekly: false,
  shortRetries: 0,
  active: true,
  paused: false,
  ...overrides,
})

describe("planWake", () => {
  test("没有已有任务：按错误文本里的重置时间 + 缓冲唤醒", () => {
    const plan = planWake({ analysis: quota, now: NOW, bufferMs: BUFFER })
    expect(plan).toEqual({
      action: "place",
      resetAt: RESET,
      wakeAt: RESET + BUFFER,
      weekly: false,
      shortRetries: 0,
      origin: "error-message",
    })
  })

  test("同一窗口已有未触发的任务：保留", () => {
    const plan = planWake({ analysis: quota, previous: previous({ resetAt: RESET + 60_000 }), now: NOW, bufferMs: BUFFER })
    expect(plan.action).toBe("keep")
  })

  test("每周额度的任务不被 5 小时窗口的任务改期", () => {
    const plan = planWake({ analysis: quota, previous: previous({ weekly: true, resetAt: NOW + 40 * 60 * 60_000 }), now: NOW, bufferMs: BUFFER })
    expect(plan.action).toBe("keep")
  })

  test("被用户暂停的任务不动", () => {
    const plan = planWake({ analysis: quota, previous: previous({ paused: true, resetAt: 1 }), now: NOW, bufferMs: BUFFER })
    expect(plan.action).toBe("keep")
  })

  test("窗口滚动了：按新的重置时间重建", () => {
    const next = RESET + 5 * 60 * 60_000
    const plan = planWake({ analysis: { ...quota, resetAt: next }, previous: previous(), now: NOW, bufferMs: BUFFER })
    expect(plan.action).toBe("place")
    if (plan.action !== "place") return
    expect(plan.resetAt).toBe(next)
    expect(plan.shortRetries).toBe(0)
  })

  test("拿不到重置时间且已有未触发的任务：保留", () => {
    const plan = planWake({ analysis: quotaNoTime, previous: previous(), now: NOW, bufferMs: BUFFER })
    expect(plan.action).toBe("keep")
  })

  test("刚唤醒不久又失败且拿不到重置时间：15 分钟短重试，最多 3 次", () => {
    const fired = previous({ active: false, wakeAt: NOW - 5 * 60_000 })
    const first = planWake({ analysis: quotaNoTime, previous: fired, now: NOW, bufferMs: BUFFER })
    expect(first).toMatchObject({ action: "place", origin: "short-retry", shortRetries: 1, resetAt: NOW + SHORT_RETRY_MS })
    const third = planWake({ analysis: quotaNoTime, previous: { ...fired, shortRetries: 2 }, now: NOW, bufferMs: BUFFER })
    expect(third).toMatchObject({ action: "place", origin: "short-retry", shortRetries: 3 })
    const fourth = planWake({ analysis: quotaNoTime, previous: { ...fired, shortRetries: 3 }, now: NOW, bufferMs: BUFFER })
    expect(fourth).toMatchObject({ action: "place", origin: "fallback", resetAt: NOW + FALLBACK_WAIT_MS })
  })

  test("唤醒超过 30 分钟后才失败：按 5 小时兜底", () => {
    const fired = previous({ active: false, wakeAt: NOW - 60 * 60_000 })
    const plan = planWake({ analysis: quotaNoTime, previous: fired, now: NOW, bufferMs: BUFFER })
    expect(plan).toMatchObject({ action: "place", origin: "fallback", resetAt: NOW + FALLBACK_WAIT_MS })
  })

  test("没有重置时间也没有已有任务：按 5 小时兜底", () => {
    const plan = planWake({ analysis: quotaNoTime, now: NOW, bufferMs: BUFFER })
    expect(plan).toMatchObject({ action: "place", origin: "fallback" })
  })

  test("重置时间很近时至少留一分钟", () => {
    const plan = planWake({ analysis: { ...quota, resetAt: NOW + 40_000 }, now: NOW, bufferMs: 0 })
    expect(plan).toMatchObject({ action: "place", wakeAt: NOW + 60_000 })
  })
})

describe("renderPrompt", () => {
  test("填掉 window 和 time", () => {
    expect(renderPrompt("{window}额度于 {time} 重置", { resetAt: NOW, weekly: false })).toBe(`5 小时额度于 ${formatInstant(NOW)} 重置`)
    expect(renderPrompt("{window}", { resetAt: NOW, weekly: true })).toBe("每周")
  })
})
