import { describe, expect, test } from "bun:test"
import type { Row } from "./rows"
import { countedToolNames, rowDecorations, uniqueToolNames } from "./story"

describe("rowDecorations", () => {
  const rows = [
    { kind: "system", id: "system/prompt" },
    { kind: "turn", id: "turn/u1" },
    { kind: "step", id: "step/a1", messageID: "a1" },
    { kind: "tool", id: "tool/a1/t1", messageID: "a1" },
    { kind: "subtool", id: "subtool/s/m/t1", call: "tool/a1/t1" },
    { kind: "tool", id: "tool/a1/t2", messageID: "a1" },
    { kind: "summary", id: "summary/more/step/a1", of: "more", target: "step/a1" },
    { kind: "step", id: "step/a2", messageID: "a2" },
    { kind: "summary", id: "summary/calls/step/a2", of: "calls", target: "step/a2" },
    // SAFETY: `rowDecorations` reads only `kind`, `id`, `messageID`, `of`, `target` and `call`.
  ] as unknown as Row[]
  const decor = rowDecorations(rows)
  const flags = (id: string) => [decor.get(id)?.first, decor.get(id)?.last]

  test("环境行和轮次行各自成组", () => {
    expect(flags("system/prompt")).toEqual([true, true])
    expect(flags("turn/u1")).toEqual([true, true])
  })

  test("一步的步骤行、行动、子调用和行动摘要连成一组", () => {
    expect(flags("step/a1")).toEqual([true, false])
    expect(flags("tool/a1/t1")).toEqual([false, false])
    expect(flags("subtool/s/m/t1")).toEqual([false, false])
    expect(flags("tool/a1/t2")).toEqual([false, false])
    expect(flags("summary/more/step/a1")).toEqual([false, true])
  })

  test("下一步从新的一组开始；只有步骤行和摘要的一步也算一组", () => {
    expect(flags("step/a2")).toEqual([true, false])
    expect(flags("summary/calls/step/a2")).toEqual([false, true])
  })

  test("筛选后缺了步骤行，工具行仍按同一步归组", () => {
    const partial = rowDecorations([
      { kind: "tool", id: "tool/a1/t1", messageID: "a1" },
      { kind: "tool", id: "tool/a1/t2", messageID: "a1" },
      { kind: "tool", id: "tool/b1/t1", messageID: "b1" },
      // SAFETY: `rowDecorations` reads only `kind`, `id` and `messageID`.
    ] as unknown as Row[])
    expect([partial.get("tool/a1/t1")?.first, partial.get("tool/a1/t1")?.last]).toEqual([true, false])
    expect([partial.get("tool/a1/t2")?.first, partial.get("tool/a1/t2")?.last]).toEqual([false, true])
    expect([partial.get("tool/b1/t1")?.first, partial.get("tool/b1/t1")?.last]).toEqual([true, true])
  })
})

describe("tool name summaries", () => {
  test("去重清单保持第一次出现的先后", () => {
    expect(uniqueToolNames(["read", "grep", "read", "shell"])).toEqual(["read", "grep", "shell"])
  })

  test("带次数的清单", () => {
    expect(countedToolNames(["read", "shell", "read"])).toEqual(["read ×2", "shell ×1"])
  })
})
