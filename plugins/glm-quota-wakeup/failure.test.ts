import { describe, expect, test } from "bun:test"
import { analyzeFailure, extractCodes, parseResetTime } from "./failure"

// 固定"现在"：2026-12-02 22:40:00 北京时间
const NOW = Date.UTC(2026, 11, 2, 14, 40, 0)

describe("extractCodes", () => {
  test("JSON 体、拍平的方括号、键值三种形式都能取出", () => {
    expect(extractCodes('429 {"error":{"code":"1308","message":"已达到 5 小时的使用上限"}}')).toEqual(["1308"])
    expect(extractCodes("[1308][已达到 5 小时的使用上限。]")).toEqual(["1308"])
    expect(extractCodes("429 code: 1302 您的账户已达到速率限制")).toEqual(["1302"])
  })
})

describe("analyzeFailure", () => {
  const analyze = (message: string, body?: string) => analyzeFailure([message, body], NOW)

  test("个人版 1308：额度耗尽，重置时间按北京时间解析", () => {
    const info = analyze('429 {"code":"1308","message":"已达到 5 小时的使用上限。您的限额将在 2026-12-03 03:22:54 重置。"}')
    expect(info.exhausted).toBe(true)
    expect(info.weekly).toBe(false)
    expect(info.resetAt).toBe(Date.UTC(2026, 11, 2, 19, 22, 54))
  })

  test("海外 z.ai 的英文版", () => {
    const info = analyze('429 {"error":{"code":"1308","message":"Usage limit reached for 5 hour. Your limit will reset at 2026-12-03 16:25:56"}}')
    expect(info.exhausted).toBe(true)
    expect(info.resetAt).toBe(Date.UTC(2026, 11, 3, 8, 25, 56))
  })

  test("业务码只出现在响应体里时也能命中", () => {
    const info = analyze("429 Too Many Requests", '{"error":{"code":"1316","message":"您的限额将在 2026-12-03 01:00:00 重置。"}}')
    expect(info.exhausted).toBe(true)
    expect(info.resetAt).toBe(Date.UTC(2026, 11, 2, 17, 0, 0))
  })

  test("带显式时区的重置时间按其解析，`+0800` 和 `+08:00` 都认", () => {
    expect(analyze("limit will reset at 2026-12-03T03:22:54+08:00").resetAt).toBe(Date.UTC(2026, 11, 2, 19, 22, 54))
    expect(analyze("limit will reset at 2026-12-03T03:22:54+0800").resetAt).toBe(Date.UTC(2026, 11, 2, 19, 22, 54))
    expect(analyze("limit will reset at 2026-12-03T03:22:54Z").resetAt).toBe(Date.UTC(2026, 11, 3, 3, 22, 54))
  })

  test("每周额度", () => {
    expect(analyze("429 [1310][您已达到每周/每月使用上限，您的限额将在 2026-12-05 00:00:00 重置]").weekly).toBe(true)
    expect(analyze("429 [1317][已达到 7 天使用上限。您的限额将在 2026-12-05 00:00:00 重置。]").weekly).toBe(true)
    expect(analyze("429 [1308][已达到 5 小时的使用上限。您的限额将在 2026-12-03 03:22:54 重置。]").weekly).toBe(false)
  })

  test("并发限流、模型繁忙、套餐到期、欠费都不算", () => {
    expect(analyze('429 {"error":{"code":"1302","message":"您的账户已达到速率限制，请您控制请求频率"}}').exhausted).toBe(false)
    expect(analyze('429 {"error":{"code":"1305","message":"该模型当前访问量过大，请您稍后再试"}}').exhausted).toBe(false)
    expect(analyze('429 {"error":{"code":"1309","message":"您的 GLM Coding Plan 套餐已到期，暂无法使用"}}').exhausted).toBe(false)
    expect(analyze('429 {"error":{"code":"1113","message":"账户欠费"}}').exhausted).toBe(false)
  })

  test("没有业务码时，只有带重置措辞的才算", () => {
    expect(analyze("429 Your limit will reset at 2026-12-03 03:22:54").exhausted).toBe(true)
    expect(analyze("429 rate limit exceeded, please retry later").exhausted).toBe(false)
    expect(analyze("You exceeded your current quota, please check your plan and billing details").exhausted).toBe(false)
  })

  test("业务码命中但重置时间已过：算额度耗尽，但不采用那个时间", () => {
    const info = analyze('500 {"error":{"code":"1308","message":"您的限额将在 2026-12-01 03:22:54 重置"}}')
    expect(info.exhausted).toBe(true)
    expect(info.resetAt).toBeUndefined()
  })
})

describe("parseResetTime", () => {
  test("没有时间、30 秒内、8 天以外都不采用", () => {
    expect(parseResetTime("no time here", NOW)).toBeUndefined()
    expect(parseResetTime("限额将在 2026-12-02 22:40:10 重置", NOW)).toBeUndefined()
    expect(parseResetTime("限额将在 2027-01-05 00:00:00 重置", NOW)).toBeUndefined()
  })
})
