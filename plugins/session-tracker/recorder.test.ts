import { describe, expect, test } from "bun:test"
import type { Plugin } from "@opencode/plugin"
import type { ContextEvent } from "./capture"
import { fromContext } from "./capture"
import { headKey, requestKey } from "./ledger"
import { Recorder } from "./recorder"

type Storage = Plugin.Context["storage"]

/** 内存里的假存储：和真实的一样按前缀扫描、按键排序。`failNextWrite` 让下一次写入失败。 */
function fakeStorage(): { storage: Storage; readonly map: Map<string, unknown>; failNextWrite(): void } {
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
      const entries = keys.slice(Math.max(start, 0)).map((key) => ({ key, value: map.get(key) }))
      return { entries }
    },
  }
  // SAFETY: the fake implements the storage interface; the loose types only avoid repeating JSON's type here.
  return { storage: loose as unknown as Storage, map, failNextWrite: () => void (failures++) }
}

/** 一次钩子事件。`system` 不同就是不同的头部。 */
function event(sessionID: string, system: string, messages: unknown = [{ role: "user", content: "hi" }]): ContextEvent {
  return {
    sessionID,
    agent: "build",
    model: { providerID: "p", id: "m" },
    system,
    messages,
    tools: { read: {} },
    options: {},
  }
}

function setup(keepPerSession: number) {
  const fake = fakeStorage()
  const warnings: string[] = []
  const recorder = new Recorder({ storage: fake.storage, keepPerSession, log: { warn: (message) => void warnings.push(message) } })
  const record = (sessionID: string, system: string, created: number, messages?: unknown) =>
    recorder.record(fromContext(event(sessionID, system, messages), created))
  return { ...fake, warnings, recorder, record }
}

const snapshots = (map: Map<string, unknown>) => [...map.keys()].filter((key) => key.startsWith("messages/")).sort()
const a = { role: "user", content: "a" }
const b = { role: "assistant", content: "b" }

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

describe("Recorder 的消息快照", () => {
  test("消息只增不减时覆盖同一份，每条记录都指向它", async () => {
    const { map, recorder, record } = setup(10)
    await record("ses_1", "A", 1, [a])
    await record("ses_1", "A", 2, [a, b])
    const listed = await recorder.list("ses_1")
    expect(listed.map((item) => item.snapshot)).toEqual([1, 1])
    expect(snapshots(map)).toHaveLength(1)
    expect(await recorder.messages("ses_1", 1)).toMatchObject({ count: 2, messages: [a, b] })
  })

  test("压缩后消息列表被重写，另存一份，旧的原样留着", async () => {
    const { map, recorder, record } = setup(10)
    await record("ses_1", "A", 1, [a])
    await record("ses_1", "A", 2, [a, b])
    await record("ses_1", "A", 3, [{ role: "user", content: "summary" }])
    expect((await recorder.list("ses_1")).map((item) => item.snapshot)).toEqual([1, 1, 3])
    expect(snapshots(map)).toHaveLength(2)
    expect(await recorder.messages("ses_1", 1)).toMatchObject({ count: 2, messages: [a, b] })
    expect(await recorder.messages("ses_1", 3)).toMatchObject({ count: 1, messages: [{ role: "user", content: "summary" }] })
  })

  test("前几条内容变了也算重写，哪怕条数没少", async () => {
    const { recorder, record } = setup(10)
    await record("ses_1", "A", 1, [a, b])
    await record("ses_1", "A", 2, [b, b, a])
    expect((await recorder.list("ses_1")).map((item) => item.snapshot)).toEqual([1, 2])
  })

  test("插件重启后接着用上一份快照，不另起一份", async () => {
    const first = setup(10)
    await first.record("ses_1", "A", 1, [a])
    await first.record("ses_1", "A", 2, [a, b])
    const again = new Recorder({ storage: first.storage, keepPerSession: 10, log: { warn: () => void 0 } })
    await again.record(fromContext(event("ses_1", "A", [a, b, a]), 3))
    expect((await again.list("ses_1")).map((item) => item.snapshot)).toEqual([1, 1, 1])
    expect(snapshots(first.map)).toHaveLength(1)
  })

  test("快照没有任何记录引用时删掉", async () => {
    const { map, record } = setup(2)
    await record("ses_1", "A", 1, [a, b])
    await record("ses_1", "A", 2, [{ role: "user", content: "summary" }])
    await record("ses_1", "A", 3, [{ role: "user", content: "summary" }, b])
    expect(snapshots(map)).toEqual(["messages/ses_1/000000000002"])
  })

  test("起标题这类小请求插在中间时，主请求的消息还是接着原来那份快照", async () => {
    const { recorder, record } = setup(10)
    await record("ses_1", "A", 1, [a, b])
    await record("ses_1", "A", 2, [{ role: "user", content: "title this" }])
    await record("ses_1", "A", 3, [a, b, a])
    expect((await recorder.list("ses_1")).map((item) => item.snapshot)).toEqual([1, 2, 1])
    expect(await recorder.messages("ses_1", 1)).toMatchObject({ count: 3, messages: [a, b, a] })
    expect(await recorder.messages("ses_1", 2)).toMatchObject({ count: 1 })
  })

  test("条数相同的小请求反复来，覆盖同一份，不一份一份攒", async () => {
    const { map, recorder, record } = setup(10)
    await record("ses_1", "A", 1, [{ role: "user", content: "title one" }])
    await record("ses_1", "A", 2, [{ role: "user", content: "title two" }])
    await record("ses_1", "A", 3, [{ role: "user", content: "title three" }])
    expect(snapshots(map)).toHaveLength(1)
    expect(await recorder.messages("ses_1", 1)).toMatchObject({ messages: [{ role: "user", content: "title three" }] })
  })

  test("别的会话的快照互不可见；序号不是整数或没有这份时返回 undefined", async () => {
    const { recorder, record } = setup(10)
    await record("ses_1", "A", 1, [a])
    await record("ses_2", "A", 2, [a])
    expect((await recorder.list("ses_2"))[0]?.snapshot).toBe(2)
    expect(await recorder.messages("ses_2", 1)).toBeUndefined()
    expect(await recorder.messages("ses_1", 1.5)).toBeUndefined()
    expect(await recorder.messages("ses_1", 999)).toBeUndefined()
  })
})
