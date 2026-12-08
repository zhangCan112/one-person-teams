import { describe, expect, test } from "bun:test"
import type { Plugin } from "@opencode/plugin"
import type { ContextEvent } from "./capture"
import { fromContext } from "./capture"
import { headKey, requestKey } from "./ledger"
import { Recorder } from "./recorder"

type Storage = Plugin.Context["storage"]

/**
 * 内存里的假存储：和真实的一样按前缀扫描、按键排序。`pageSize` 模拟官方 `scan` 的每页上限：
 * 给了就一页最多返回这么多条，后面还有时在 `next` 里给出游标。`failNextWrite` 让下一次写入失败。
 */
function fakeStorage(pageSize?: number): { storage: Storage; readonly map: Map<string, unknown>; failNextWrite(): void } {
  const map = new Map<string, unknown>()
  let failures = 0
  const loose = {
    get: async (key: string) => map.get(key),
    set: async (key: string, value: unknown) => {
      if (failures > 0) {
        failures--
        throw new Error("disk full")
      }
      map.set(key, structuredClone(value))
    },
    remove: async (key: string) => void map.delete(key),
    scan: async (options: { prefix: string; after?: string }) => {
      const keys = [...map.keys()].filter((key) => key.startsWith(options.prefix)).sort()
      const start = options.after === undefined ? 0 : keys.findIndex((key) => key > (options.after ?? ""))
      const rest = keys.slice(Math.max(start, 0)).map((key) => ({ key, value: map.get(key) }))
      if (pageSize === undefined || rest.length <= pageSize) return { entries: rest }
      return { entries: rest.slice(0, pageSize), next: rest[pageSize - 1]!.key }
    },
  }
  // SAFETY: the fake implements the storage interface; the loose types only avoid repeating JSON's type here.
  return { storage: loose as unknown as Storage, map, failNextWrite: () => void (failures++) }
}

/** 一次钩子事件。`system` 不同就是不同的头部。 */
function event(sessionID: string, system: string): ContextEvent {
  return {
    sessionID,
    agent: "build",
    model: { providerID: "p", id: "m" },
    system,
    messages: [{ role: "user", content: "hi" }],
    tools: { read: {} },
    options: {},
  }
}

function setup(keepPerSession: number, pageSize?: number) {
  const fake = fakeStorage(pageSize)
  const warnings: string[] = []
  const recorder = new Recorder({ storage: fake.storage, keepPerSession, log: { warn: (message) => void warnings.push(message) } })
  const record = (sessionID: string, system: string, created: number) => recorder.record(fromContext(event(sessionID, system), created))
  return { ...fake, warnings, recorder, record }
}

const heads = (map: Map<string, unknown>) => [...map.keys()].filter((key) => key.startsWith("head/")).sort()

describe("Recorder", () => {
  const headOf = async (map: Map<string, unknown>, sessionID: string, seq: number) =>
    (map.get(requestKey(sessionID, seq)) as { head: string }).head

  test("存进去的能列出来，带序号", async () => {
    const { recorder, record } = setup(10)
    await record("ses_1", "A", 1)
    const listed = await recorder.list("ses_1")
    expect(listed).toHaveLength(1)
    expect(listed[0]).toMatchObject({ sessionID: "ses_1", seq: 1, created: 1, messages: { count: 1 } })
  })

  test("列表里每条都能用它的哈希取到头部全文", async () => {
    const { recorder, record } = setup(10)
    await record("ses_1", "A", 1)
    const head = await recorder.head((await recorder.list("ses_1"))[0]!.head)
    expect(head).toMatchObject({ system: "A", refs: 1 })
  })

  test("头部相同只存一份，引用数跟着涨；不同会话共用", async () => {
    const { map, record } = setup(10)
    await record("ses_1", "A", 1)
    await record("ses_1", "A", 2)
    await record("ses_2", "A", 3)
    await record("ses_2", "B", 4)
    expect(heads(map)).toHaveLength(2)
    const refs = [...map.values()].filter((value) => typeof value === "object" && value !== null && "refs" in value)
    expect(refs.map((value) => (value as { refs: number }).refs).sort()).toEqual([1, 3])
  })

  test("不同会话的记录互不可见，但共用一个流水号", async () => {
    const { recorder, record } = setup(10)
    await record("ses_1", "A", 1)
    await record("ses_2", "A", 2)
    await record("ses_1", "A", 3)
    expect((await recorder.list("ses_1")).map((item) => item.seq)).toEqual([1, 3])
    expect((await recorder.list("ses_2")).map((item) => item.seq)).toEqual([2])
  })

  test("超过保留上限时删掉最旧的，没人引用的头部一起删", async () => {
    const { map, record } = setup(2)
    await record("ses_1", "A", 1)
    await record("ses_1", "B", 2)
    await record("ses_1", "C", 3)
    expect(map.has(requestKey("ses_1", 1))).toBe(false)
    expect(heads(map)).toEqual([await headOf(map, "ses_1", 2), await headOf(map, "ses_1", 3)].map(headKey).sort())
  })

  test("头部还被别的记录引用时不删", async () => {
    const { map, record } = setup(1)
    await record("ses_1", "A", 1)
    await record("ses_2", "A", 2)
    await record("ses_1", "B", 3)
    expect(map.has(requestKey("ses_1", 1))).toBe(false)
    expect(heads(map)).toHaveLength(2)
  })

  test("流水号在存储里接着上次的用", async () => {
    const { map, recorder, record } = setup(10)
    map.set("seq", 41)
    await record("ses_1", "A", 1)
    expect((await recorder.list("ses_1"))[0]?.seq).toBe(42)
  })

  test("并发写入不丢记录，序号不重复", async () => {
    const { recorder, record } = setup(50)
    await Promise.all(Array.from({ length: 10 }, (_, i) => record("ses_1", "A", i)))
    expect((await recorder.list("ses_1")).map((item) => item.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
    const head = (await recorder.head((await recorder.list("ses_1"))[0]!.head))!
    expect(head.refs).toBe(10)
  })

  test("记录超过一页时 list 翻页读完，顺序和写入一致", async () => {
    const { recorder, record } = setup(1000, 100)
    await Promise.all(Array.from({ length: 250 }, (_, i) => record("ses_1", "A", i)))
    const listed = await recorder.list("ses_1")
    expect(listed).toHaveLength(250)
    expect(listed.map((item) => item.seq)).toEqual(Array.from({ length: 250 }, (_, i) => i + 1))
  })

  test("保留上限 120、写入 250 条时裁剪翻页读完：最旧的 130 条删掉，头部引用数跟着减", async () => {
    const { map, recorder, record } = setup(120, 100)
    await Promise.all(Array.from({ length: 250 }, (_, i) => record("ses_1", "A", i)))
    expect((await recorder.list("ses_1")).map((item) => item.seq)).toEqual(Array.from({ length: 120 }, (_, i) => i + 131))
    expect(map.has(requestKey("ses_1", 130))).toBe(false)
    expect(map.has(requestKey("ses_1", 131))).toBe(true)
    const refs = [...map.values()].filter((value) => typeof value === "object" && value !== null && "refs" in value)
    expect(refs.map((value) => (value as { refs: number }).refs)).toEqual([120])
  })

  test("一次写入失败只记日志，后面的写入照常", async () => {
    const { failNextWrite, warnings, recorder, record } = setup(10)
    failNextWrite()
    await record("ses_1", "A", 1)
    await record("ses_1", "A", 2)
    expect(warnings).toEqual(["disk full"])
    expect(await recorder.list("ses_1")).toHaveLength(1)
  })

  test("hash 不是哈希或没有这份头部时 head 返回 undefined", async () => {
    const { recorder } = setup(10)
    expect(await recorder.head("nonsense")).toBeUndefined()
    expect(await recorder.head("a".repeat(64))).toBeUndefined()
  })
})
