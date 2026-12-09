// store.ts 状态机直测：计量挂起/配对、幂等、落账闸、LRU，以及多实例（官方托管服务按工作目录
// 各建一套插件实例、共用一份 storage）下的读写纪律。
import assert from "node:assert/strict"
import { test } from "node:test"
import { TokenStore, type TokenStoreLimits, type TokenStoreIO } from "./store.ts"

/** 内存 IO：读写过一遍 JSON（和真 storage 一样跨序列化边界）；scan 按键名序分页，pageSize 可调；
 *  failKey 上的写一律失败（验落账闸与读-改-写的降级）；时钟是外部可设的定值。 */
function memoryIO(pageSize = 100): TokenStoreIO & { data: Map<string, unknown>; failKey?: string; clock: number } {
  const data = new Map<string, unknown>()
  const io = {
    data,
    failKey: undefined as string | undefined,
    clock: 1000,
    async get(key: string) {
      return data.has(key) ? JSON.parse(data.get(key) as string) : undefined
    },
    async set(key: string, value: unknown) {
      if (key === io.failKey) throw new Error("storage write failed")
      data.set(key, JSON.stringify(value))
    },
    async remove(key: string) {
      data.delete(key)
    },
    async scan({ prefix, limit, after }: { prefix: string; limit: number; after?: string }) {
      const keys = [...data.keys()]
        .filter((k) => k.startsWith(prefix) && (after === undefined || k > after))
        .sort()
      const page = keys.slice(0, Math.min(limit, pageSize))

      return {
        entries: page.map((k) => ({ key: k, value: JSON.parse(data.get(k) as string) })),
        next: keys.length > page.length ? page[page.length - 1] : undefined,
      }
    },
    probe() {},
    now: () => io.clock,
  }

  return io
}

/** 一个 location 上的实例（scope 缺省同一个目录）。 */
function instance(io: TokenStoreIO, scope = "E:\\repo", limits?: Partial<TokenStoreLimits>) {
  return new TokenStore(io, scope, limits)
}

const scopeKey = (scope: string) => `meter:scope:${scope}`
function stored<T = Record<string, number>>(io: { data: Map<string, unknown> }, key: string): T {
  return JSON.parse(io.data.get(key) as string) as T
}

const USAGE = { input: 40, output: 25, reasoning: 35, cache: { read: 900, write: 60 } }

/** 等落盘链跑完（累计层在明细持久化成功后才入账——落账闸纪律）。 */
function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

/** 一步到位：挂起计量 → 步结束真值 → 入账。这一步的 prompt 真值就是 tokens，整步都记在 purpose 这一类上。 */
function step(store: TokenStore, sid: string, mid: string, purpose: string, tokens: number): boolean {
  store.holdMeasure(sid, { [purpose]: tokens }, "glm-5")
  return store.commitStep(sid, mid, { input: tokens, output: 0, reasoning: 0 })
}

test("hold → commitStep 配对缩放入账；累计层落账", async () => {
  const io = memoryIO()
  const store = instance(io)
  io.clock = 5000

  store.holdMeasure("s1", { system: 300, user: 100, tool: 600 }, "glm-5")
  assert.equal(store.pendingCount(), 1)
  assert.equal(store.commitStep("s1", "m1", USAGE), true)
  assert.equal(store.pendingCount(), 0)
  await settle()

  const summary = await store.summary()

  assert.equal(summary.steps, 1)
  assert.equal(summary.promptTotal, 1000)
  assert.equal(summary.prompt.system, 300)
  assert.equal(summary.reasoning, 35)
  assert.equal(summary.firstAt, 5000)

  // 明细已落盘、累计层落进本 location 的桶、单会话构成在 summary 里
  assert.ok(io.data.has("meter:s1"))
  assert.equal(stored(io, scopeKey("E:\\repo")).system, 300)
  assert.equal(stored(io, scopeKey("E:\\repo")).firstAt, 5000)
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
  const store = instance(memoryIO())

  step(store, "s1", "m1", "user", 100)

  // 重放同一步：无挂起计量 → 不入账
  assert.equal(store.commitStep("s1", "m1", { input: 100 }), false)
  await settle()
  assert.equal((await store.summary()).steps, 1)

  // 相同 messageID 的新挂起（钩子重入）→ 被幂等键挡住
  assert.equal(step(store, "s1", "m1", "user", 100), true)
  await settle()
  assert.equal((await store.summary()).steps, 1)
})

test("缺计量或缺真值不入账：宁缺毋错", async () => {
  const store = instance(memoryIO())

  // 没挂起计量（插件重载丢了）→ 不入账
  assert.equal(store.commitStep("s1", "m1", USAGE), false)

  // 有计量没真值 → 不入账
  store.holdMeasure("s2", { user: 50 }, "glm-5")
  assert.equal(store.commitStep("s2", "m2", {}), false)
  await settle()
  assert.equal((await store.summary()).steps, 0)
})

test("覆盖式挂起：新请求顶掉旧的，配对用最新计量", async () => {
  const store = instance(memoryIO())

  store.holdMeasure("s1", { system: 1000 }, "glm-5")
  store.holdMeasure("s1", { user: 200 }, "glm-5")

  store.commitStep("s1", "m1", { input: 100 })
  await settle()

  const summary = await store.summary()

  assert.equal(summary.prompt.user, 100)
  assert.equal(summary.prompt.system, 0)
})

test("多会话并行：按 sessionID 各自配对", async () => {
  const store = instance(memoryIO())

  store.holdMeasure("a", { system: 100 }, "glm-5")
  store.holdMeasure("b", { user: 100 }, "glm-5")

  store.commitStep("b", "b1", { input: 200, output: 5, reasoning: 5 })
  await settle()

  const summary = await store.summary()

  assert.equal(summary.prompt.user, 200)
  assert.equal(summary.prompt.system, 0)
  assert.equal(store.pendingCount(), 1)
})

test("LRU 截尾：窗口内记录保留，累计层不减", async () => {
  const store = instance(memoryIO(), "E:\\repo", { recordsPerSession: 2, sessionsInMemory: 8 })

  for (let i = 1; i <= 4; i++) step(store, "s1", `m${i}`, "user", 100)

  await settle()

  const summary = await store.summary()

  // 窗口只留 2 条（m3、m4），但累计层是终身：4 步 × 100
  assert.equal(summary.steps, 4)
  assert.equal(summary.prompt.user, 400)
  assert.deepEqual(summary.sessions[0]?.purposes, [{ key: "user", tokens: 200 }])
})

test("落账闸：明细持久化成功才计进累计层", async () => {
  const io = memoryIO()
  const store = instance(io)

  io.failKey = "meter:s1"
  assert.equal(step(store, "s1", "m1", "user", 100), true)
  await settle()

  // 明细没落盘：会话窗看得见（内存），累计层不计——防「明细丢、累计双计」
  assert.equal(io.data.has("meter:s1"), false)
  assert.equal(io.data.has(scopeKey("E:\\repo")), false)
  const blocked = await store.summary()

  assert.equal(blocked.steps, 0)
  assert.deepEqual(blocked.sessions[0]?.purposes, [{ key: "user", tokens: 100 }])

  // 同会话下一步落盘成功：整份窗口（含上一步）一起 durable，两步的增量一并释放
  io.failKey = undefined
  step(store, "s1", "m2", "user", 100)
  await settle()

  assert.equal(stored(io, scopeKey("E:\\repo")).steps, 2)
  assert.equal(stored<unknown[]>(io, "meter:s1").length, 2)
})

test("累计桶写回失败：增量留队，summary 照报，下次落账补上", async () => {
  const io = memoryIO()
  const store = instance(io)

  io.failKey = scopeKey("E:\\repo")
  step(store, "s1", "m1", "user", 100)
  await settle()

  // 明细已 durable、累计桶还没写回：取数 = storage（空）+ 未落账增量
  assert.equal(io.data.has(scopeKey("E:\\repo")), false)
  assert.equal((await store.summary()).steps, 1)

  io.failKey = undefined
  step(store, "s1", "m2", "user", 100)
  await settle()

  assert.equal(stored(io, scopeKey("E:\\repo")).steps, 2)
})

test("重载后的新实例：累计层不丢账，会话窗接着旧记录续写", async () => {
  const io = memoryIO()
  const first = instance(io)

  io.clock = 5000
  step(first, "s1", "m1", "system", 300)
  io.clock = 6000
  step(first, "s1", "m2", "user", 100)
  await settle()

  // 新实例（热装载/重启）只靠持久层：窗口从 storage 水合，不从头截断
  const second = instance(io)
  io.clock = 7000
  step(second, "s1", "m3", "tool", 50)

  // 刚入账、不等落盘：summary 就看得到整份窗口（内存并上 storage）
  const before = await second.summary()

  assert.deepEqual(
    before.sessions[0]?.purposes.map((p) => `${p.key}:${p.tokens}`),
    ["system:300", "user:100", "tool:50"],
  )

  await settle()

  const summary = await second.summary()

  assert.equal(summary.steps, 3)
  assert.equal(summary.firstAt, 5000)
  assert.deepEqual(
    stored<Array<{ messageID: string }>>(io, "meter:s1").map((r) => r.messageID),
    ["m1", "m2", "m3"],
  )
})

test("多实例：别的实例记的会话，本实例的 summary 也看得到", async () => {
  const io = memoryIO()
  const writer = instance(io, "E:\\a") // 会话所在目录（location）的实例

  step(writer, "s1", "m1", "system", 300)
  step(writer, "s2", "m2", "tool", 600)
  await settle()

  // 另一个目录的实例：从没经手这两个会话，却可能被叫去应答 RPC
  const summary = await instance(io, "E:\\b").summary()

  assert.equal(summary.steps, 2)
  assert.deepEqual(
    summary.sessions.map((s) => s.sessionID).sort(),
    ["s1", "s2"],
  )
  assert.deepEqual(summary.sessions.find((s) => s.sessionID === "s2")?.purposes, [{ key: "tool", tokens: 600 }])
})

test("多实例：累计层按 location 分桶，两个实例同时记账不互覆", async () => {
  const io = memoryIO()
  const a = instance(io, "E:\\a")
  const b = instance(io, "E:\\b") // 两个实例的内存态互相看不见，落盘在同一瞬间交错

  step(a, "s1", "m1", "system", 300)
  step(b, "s2", "m2", "user", 50)
  await settle()

  // 共用一个累计键、各写各的内存态时，后落盘的实例会抹掉先落盘的那个的步数
  assert.equal(stored(io, scopeKey("E:\\a")).steps, 1)
  assert.equal(stored(io, scopeKey("E:\\b")).steps, 1)

  for (const store of [a, b]) {
    const summary = await store.summary()

    assert.equal(summary.steps, 2)
    assert.equal(summary.prompt.system, 300)
    assert.equal(summary.prompt.user, 50)
    assert.equal(summary.sessions.length, 2)
  }
})

test("旧版的全局累计只读保留：新账记进本 location 的桶，汇总两处相加", async () => {
  const io = memoryIO()

  io.data.set("meter:totals", JSON.stringify({ system: 500, steps: 3, firstAt: 42 }))
  const store = instance(io)
  io.clock = 9000

  step(store, "s1", "m1", "user", 100)
  await settle()

  const summary = await store.summary()

  assert.equal(summary.steps, 4)
  assert.equal(summary.prompt.system, 500)
  assert.equal(summary.prompt.user, 100)
  assert.equal(summary.firstAt, 42)
  assert.deepEqual(stored(io, "meter:totals"), { system: 500, steps: 3, firstAt: 42 })
})

test("多实例：重载前的旧实例已记过同一步，新实例重放不双计", async () => {
  const io = memoryIO()
  const old = instance(io)

  step(old, "s1", "m1", "system", 300)
  await settle()

  const fresh = instance(io) // 冷会话：内存里没有 m1，幂等键要在水合时按 storage 再查一次
  assert.equal(step(fresh, "s1", "m1", "system", 300), true)
  await settle()

  assert.equal(stored(io, scopeKey("E:\\repo")).steps, 1)
  assert.equal(stored<unknown[]>(io, "meter:s1").length, 1)
  assert.equal((await fresh.summary()).steps, 1)
})

test("扫描翻页：会话键多于一页时全部取回", async () => {
  const io = memoryIO(2)
  const store = instance(io)

  step(store, "s1", "m1", "user", 10)
  step(store, "s2", "m2", "user", 10)
  step(store, "s3", "m3", "user", 10)
  await settle()

  const summary = await instance(io).summary()

  assert.equal(summary.sessions.length, 3)
  assert.equal(summary.steps, 3)
})

test("畸形的明细与累计丢弃，不抛错（宁缺毋错）", async () => {
  const io = memoryIO()

  io.data.set("meter:bad", JSON.stringify([{ broken: true }]))
  io.data.set("meter:ok", JSON.stringify("not-an-array"))
  io.data.set("meter:totals", JSON.stringify({ steps: "many", system: 700, user: -3, reasoning: Number.NaN }))
  io.data.set(scopeKey("E:\\elsewhere"), JSON.stringify({ tool: 900, steps: 2 }))
  io.data.set("meter:index", JSON.stringify(["bad", 5, null, "ok"]))

  const summary = await instance(io).summary()

  assert.deepEqual(summary.sessions, [])
  // 旧版全局桶里的畸形值丢弃，有效值照记；别的 location 的桶照加
  assert.equal(summary.steps, 2)
  assert.equal(summary.prompt.system, 700)
  assert.equal(summary.prompt.user, 0)
  assert.equal(summary.prompt.tool, 900)
})

test("启动清理：删旧版会话单；明细层超限时删最旧的会话", async () => {
  const io = memoryIO()
  const store = instance(io, "E:\\repo", { sessionsInStorage: 1 })

  io.clock = 1000
  step(store, "s1", "m1", "user", 10)
  io.clock = 2000
  step(store, "s2", "m2", "user", 20)
  await settle()
  io.data.set("meter:index", JSON.stringify(["s1", "s2"]))
  await store.prune()

  assert.equal(io.data.has("meter:index"), false)

  const summary = await instance(io).summary()

  assert.deepEqual(
    summary.sessions.map((s) => s.sessionID),
    ["s2"],
  )
  // 累计层是终身计数：明细被清理，账不减
  assert.equal(summary.steps, 2)
})
