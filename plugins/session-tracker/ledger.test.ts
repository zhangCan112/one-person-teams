import { describe, expect, test } from "bun:test"
import { headKey, isHash, requestKey, requestPrefix, seqKey, seqOf, toPrune, release } from "./ledger"

describe("requestKey", () => {
  test("同会话的键按序号排，序号多的不串位", () => {
    expect(requestKey("ses_1", 2) < requestKey("ses_1", 10)).toBe(true)
    expect(requestKey("ses_1", 999_999_999_999)).toBe("request/ses_1/999999999999")
  })

  test("会话 id 里有斜杠时拒绝，避免前缀互相包含", () => {
    expect(() => requestKey("a/b", 1)).toThrow()
  })
})

describe("seqOf", () => {
  test("从记录键取回序号", () => {
    expect(seqOf(requestKey("ses_1", 42), "ses_1")).toBe(42)
  })

  test("别的会话的键或不是序号的键返回 undefined", () => {
    expect(seqOf(requestKey("ses_2", 1), "ses_1")).toBeUndefined()
    expect(seqOf(`${requestPrefix("ses_1")}abc`, "ses_1")).toBeUndefined()
  })
})

describe("toPrune", () => {
  test("没超过上限时不删", () => {
    expect(toPrune(["a", "b"], 2)).toEqual([])
    expect(toPrune(["a"], 5)).toEqual([])
  })

  test("超过上限时删最旧的多出部分", () => {
    expect(toPrune(["a", "b", "c", "d"], 2)).toEqual(["a", "b"])
  })
})

describe("isHash", () => {
  test("只认 sha256 的十六进制，别的键进不了头部前缀", () => {
    expect(isHash("a".repeat(64))).toBe(true)
    expect(isHash("ABC")).toBe(false)
    expect(isHash(`x/${"a".repeat(64)}`)).toBe(false)
    expect(isHash(1)).toBe(false)
  })
})

describe("release", () => {
  test("引用减一，减到 0 该删", () => {
    expect(release({ refs: 3 })).toBe(2)
    expect(release({ refs: 1 })).toBeUndefined()
    expect(release({ refs: 0 })).toBeUndefined()
  })
})

test("键的格式", () => {
  expect(headKey("abc")).toBe("head/abc")
  expect(requestPrefix("ses_1")).toBe("request/ses_1/")
  expect(seqKey()).toBe("seq")
})
