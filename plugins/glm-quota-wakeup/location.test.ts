import { describe, expect, test } from "bun:test"
import { sameDirectory } from "./location"

describe("sameDirectory", () => {
  test("同一个目录", () => {
    expect(sameDirectory("E:\\repo", "E:\\repo")).toBe(true)
    expect(sameDirectory("E:\\repo\\", "E:\\repo")).toBe(true)
    expect(sameDirectory("/home/me/repo", "/home/me/repo")).toBe(true)
  })

  test("不同目录、子目录、任一方缺失都不算", () => {
    expect(sameDirectory("E:\\repo", "E:\\other")).toBe(false)
    expect(sameDirectory("E:\\repo", "E:\\repo\\apps")).toBe(false)
    expect(sameDirectory(undefined, "E:\\repo")).toBe(false)
  })

  test("Windows 上不区分大小写", () => {
    const expected = process.platform === "win32"
    expect(sameDirectory("E:\\Repo", "e:\\repo")).toBe(expected)
  })
})
