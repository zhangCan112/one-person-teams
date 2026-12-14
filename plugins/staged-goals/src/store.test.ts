import { describe, expect, test } from "bun:test"
import { planSucceeded } from "./machine"
import { createQueue, type Queue } from "./stages"
import { keyOf, list, load, readQueue, remove, save, type QueueIO } from "./store"

const T0 = 1_000

/** 内存里的存储，`pageSize` 是 scan 一页返回几条。 */
function memory(pageSize = 2) {
  const values = new Map<string, unknown>()
  const io: QueueIO = {
    get: async (key) => values.get(key),
    set: async (key, value) => {
      values.set(key, value)
    },
    remove: async (key) => {
      values.delete(key)
    },
    scan: async (query) => {
      const keys = [...values.keys()]
        .filter((key) => key.startsWith(query.prefix) && (query.after === undefined || key > query.after))
        .sort()
      const page = keys.slice(0, pageSize)

      return {
        entries: page.map((key) => ({ key, value: values.get(key) })),
        next: keys.length > pageSize ? page[page.length - 1] : undefined,
      }
    },
  }
  return { io, values }
}

function planned(sessionID: string, count = 2): Queue {
  const empty = createQueue({ sessionID, directory: "/repo", objective: "Build the shop", planID: "p", now: T0 })
  return planSucceeded(empty, Array.from({ length: count }, (_, index) => `Stage ${index + 1}`), T0 + 1).queue
}

describe("readQueue", () => {
  test("没有值、不是对象、缺关键字段，都当没有", () => {
    for (const value of [undefined, null, "x", 7, {}, { sessionID: "s", objective: "x" }, { sessionID: "s", objective: "x", status: "later", stages: [] }])
      expect(readQueue(value)).toBeUndefined()
  })

  test("一个阶段坏了，整个队列当没有", () => {
    const queue = planned("ses_1")
    const broken = { ...queue, stages: [...queue.stages, { id: "s9" }] }

    expect(readQueue(broken)).toBeUndefined()
    expect(readQueue({ ...queue, stages: [{ id: "s1", objective: "x", status: "later" }] })).toBeUndefined()
  })

  test("可选字段缺了就是没有，进行中的状态只认 active 和 paused", () => {
    const queue = planned("ses_1")
    const value = { ...queue, directory: undefined, error: undefined, planID: undefined }
    const stage = { id: "s1", objective: "Stage 1", status: "active", live: { status: "complete", rounds: 1, maxRounds: 50 } }

    expect(readQueue({ ...value, stages: [stage] })).toEqual({
      sessionID: "ses_1",
      directory: "",
      objective: "Build the shop",
      status: "running",
      stages: [{ id: "s1", objective: "Stage 1", status: "active" }],
      planID: "",
      createdAt: T0,
      updatedAt: T0 + 1,
    })
  })
})

describe("the plugin's storage", () => {
  test("一个会话一个键", () => {
    expect(keyOf("ses_1")).toBe("queue/ses_1")
  })

  test("存进去再读出来还是那个队列，值为 undefined 的可选字段不落盘", async () => {
    const { io, values } = memory()
    const queue = planned("ses_1")

    await save(io, queue)

    expect(await load(io, "ses_1")).toEqual(queue)
    expect(Object.keys(values.get("queue/ses_1") as object)).not.toContain("error")
    expect(Object.keys((values.get("queue/ses_1") as Queue).stages[0] as object)).not.toContain("live")
  })

  test("列出全部队列时会翻页，读不出来的条目跳过", async () => {
    const { io, values } = memory(2)

    await save(io, planned("ses_1"))
    await save(io, planned("ses_2"))
    await save(io, planned("ses_3"))
    values.set("queue/broken", { nope: true })
    values.set("other/key", planned("ses_9"))

    expect((await list(io)).map((queue) => queue.sessionID)).toEqual(["ses_1", "ses_2", "ses_3"])
  })

  test("清掉之后读不到", async () => {
    const { io } = memory()

    await save(io, planned("ses_1"))
    await remove(io, "ses_1")

    expect(await load(io, "ses_1")).toBeUndefined()
  })
})
