import { describe, expect, test } from "bun:test"
import { createTrajectoryFormatter } from "./format"

const fmt = createTrajectoryFormatter("en-US")

describe("bytes", () => {
  test("不到 1 KB 给字节，其余按 KB、MB 缩放", () => {
    expect(fmt.bytes(0)).toBe("0 B")
    expect(fmt.bytes(1023)).toBe("1,023 B")
    expect(fmt.bytes(1536)).toBe("1.5 KB")
    expect(fmt.bytes(10240)).toBe("10 KB")
    expect(fmt.bytes(3 * 1024 * 1024)).toBe("3.0 MB")
  })

  test("没有数时给破折号", () => {
    expect(fmt.bytes(undefined)).toBe("—")
  })
})
