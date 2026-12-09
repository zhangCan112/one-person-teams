// store.ts 状态机直测：计量挂起/配对、幂等、落账闸、LRU。
import assert from "node:assert/strict"
import { test } from "node:test"
import { TokenStore, type TokenStoreIO } from "./store.ts"

/** 内存 IO：get/set/remove 即时读写；probe 记数。 */
function memoryIO(): TokenStoreIO & { data: Map<string, unknown>; writes: number[] } {
  const data = new Map<string, unknown>()
  const writes: number[] = []

  return {
    data,
    writes,
    async get(key) {
      return data.get(key)
    },
    async set(key, value) {
      writes.push(data.size)
      data.set(key, value)
    },
    async remove(key) {
      data.delete(key)
    },
    probe() {},
    now: () => 1000,
  }
}

const USAGE = { input: 40, output: 25, reasoning: 35, cache: { read: 900, write: 60 } }

/** 等落盘链跑完（累计层在明细持久化成功后才入账——落账闸纪律）。 */
function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

test("hold → commitStep 配对缩放入账；累计层落账", async () => {
  const io = memoryIO()
  const store = new TokenStore(io)

  await store.init()
  store.holdMeasure("s1", { system: 300, user: 100, tool: 600 }, "glm-5")
  assert.equal(store.pendingCount(), 1)
  assert.equal(store.commitStep("s1", "m1", USAGE), true)
  assert.equal(store.pendingCount(), 0)
  await settle()

  const summary = store.summary()

  assert.equal(summary.steps, 1)
  assert.equal(summary.promptTotal, 1000)
  assert.equal(summary.prompt.system, 300)
  assert.equal(summary.reasoning, 35)

  // 明细已落盘、累计层落账、单会话构成在 summary 里
  assert.ok(io.data.has("meter:s1"))
  assert.ok((io.data.get("meter:totals") as Record<string, number>).system === 300)
  assert.deepEqual(summary.sessions, [
    {
      sessionID: "s1",
      purposes: [
        { key: "tool", tokens: 600 },
        { key: "system", tokens: 300 },
        { key: "user", tokens: 100 },
        { key: "reasoning", tokens: 35 },
        { key: "output", tokens: 25 },
      ],
    },
  ])
})

test("同 messageID 幂等：事件重放不双计", async () => {
  const io = memoryIO()
  const store = new TokenStore(io)

  await store.init()
  store.holdMeasure("s1", { user: 100 }, "glm-5")
  store.commitStep("s1", "m1", { input: 100, output: 10, reasoning: 0 })

  // 重放同一步：无挂起计量 → 不入账
  assert.equal(store.commitStep("s1", "m1", { input: 100, output: 10, reasoning: 0 }), false)
  await settle()
  assert.equal(store.summary().steps, 1)

  // 相同 messageID 的新挂起（钩子重入）→ 被幂等键挡住
  store.holdMeasure("s1", { user: 100 }, "glm-5")
  store.commitStep("s1", "m1", { input: 100, output: 10, reasoning: 0 })
  await settle()
  assert.equal(store.summary().steps, 1)
})

test("缺计量或缺真值不入账：宁缺毋错", async () => {
  const io = memoryIO()
  const store = new TokenStore(io)

  await store.init()

  // 没挂起计量（插件重载丢了）→ 不入账
  assert.equal(store.commitStep("s1", "m1", USAGE), false)

  // 有计量没真值 → 不入账
  store.holdMeasure("s2", { user: 50 }, "glm-5")
  assert.equal(store.commitStep("s2", "m2", {}), false)
  await settle()
  assert.equal(store.summary().steps, 0)
})

test("覆盖式挂起：新请求顶掉旧的，配对用最新计量", async () => {
  const io = memoryIO()
  const store = new TokenStore(io)

  await store.init()
  store.holdMeasure("s1", { system: 1000 }, "glm-5")
  store.holdMeasure("s1", { user: 200 }, "glm-5")

  store.commitStep("s1", "m1", { input: 100, output: 0, reasoning: 0 })
  await settle()

  const summary = store.summary()

  assert.equal(summary.prompt.user, 100)
  assert.equal(summary.prompt.system, 0)
})

test("多会话并行：按 sessionID 各自配对", async () => {
  const io = memoryIO()
  const store = new TokenStore(io)

  await store.init()
  store.holdMeasure("a", { system: 100 }, "glm-5")
  store.holdMeasure("b", { user: 100 }, "glm-5")

  store.commitStep("b", "b1", { input: 200, output: 5, reasoning: 5 })
  await settle()

  assert.equal(store.summary().prompt.user, 200)
  assert.equal(store.summary().prompt.system, 0)
  assert.equal(store.pendingCount(), 1)
})

test("LRU 截尾：窗口内记录保留，累计层不减", async () => {
  const io = memoryIO()
  const store = new TokenStore(io, { recordsPerSession: 2, sessionsInMemory: 8 })

  await store.init()

  for (let i = 1; i <= 4; i++) {
    store.holdMeasure("s1", { user: 100 }, "glm-5")
    store.commitStep("s1", `m${i}`, { input: 100, output: 0, reasoning: 0 })
  }

  await settle()

  const summary = store.summary()

  // 窗口只留 2 条，但累计层是终身：4 步 × 100
  assert.equal(summary.steps, 4)
  assert.equal(summary.prompt.user, 400)
})

test("init 恢复累计层：重启不丢账", async () => {
  const io = memoryIO()

  io.data.set("meter:totals", { system: 500, reasoning: 100, steps: 3, firstAt: 42 })

  const store = new TokenStore(io)
  await store.init()

  const summary = store.summary()

  assert.equal(summary.prompt.system, 500)
  assert.equal(summary.reasoning, 100)
  assert.equal(summary.steps, 3)
  assert.equal(summary.firstAt, 42)
})
