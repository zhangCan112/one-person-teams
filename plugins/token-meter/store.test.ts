// store.ts 状态机直测：计量挂起/配对、恰好入账一次（多实例收到同一事件、重载交接）、终身层分桶、
// 旧版数据兼容、降级。官方托管服务按工作目录各建一套插件实例、共用一份 storage 和一个 JS realm，
// 这里的「多个实例」= 共用一个协调器的多个 TokenStore。
import assert from "node:assert/strict"
import { test } from "node:test"
import { createCoord } from "./coord.ts"
import { TokenStore, type TokenStoreIO } from "./store.ts"

/** 内存 IO：读写过一遍 JSON（和真 storage 一样跨序列化边界）；scan 按键名序分页，pageSize 可调；
 *  failKey 上的写一律失败（验降级）；时钟是外部可设的定值。 */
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

/** 一个 location 上的实例：scope 是它的目录，c 是进程级协调器（多个实例传同一个）。 */
function instance(io: TokenStoreIO, scope = "E:\\repo", c = createCoord()) {
  return new TokenStore(io, scope, c)
}

const scopeKey = (scope: string) => `meter:scope:${scope}`
function stored<T = Record<string, number>>(io: { data: Map<string, unknown> }, key: string): T {
  return JSON.parse(io.data.get(key) as string) as T
}

const USAGE = { input: 40, output: 25, reasoning: 35, cache: { read: 900, write: 60 } }

/** 等落盘链跑完。 */
function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

/** 一步到位：挂起计量 → 步结束真值 → 入账。这一步的 prompt 真值就是 tokens，整步都记在 purpose 这一类上。 */
function step(store: TokenStore, sid: string, mid: string, purpose: string, tokens: number): boolean {
  store.holdMeasure(sid, { [purpose]: tokens }, "glm-5")
  return store.commitStep(sid, mid, { input: tokens, output: 0, reasoning: 0 })
}

/** 旧版持久层里的逐步记录（按 assistantMessageID 记一行）。 */
function legacyRecord(mid: string, purpose: string, tokens: number, ts = 1000): Record<string, unknown> {
  const prompt = { system: 0, tools: 0, user: 0, injected: 0, skill: 0, tool: 0, history: 0 }

  return { messageID: mid, ts, model: "glm-5", prompt: { ...prompt, [purpose]: tokens }, promptTotal: tokens, reasoning: 0, output: 0 }
}

test("hold → commitStep 配对缩放入账；会话累计与终身桶落盘", async () => {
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

  // 会话键存的是 10 个数的累计；终身桶记在本 location 的桶里
  assert.deepEqual(stored(io, "meter:s1"), { system: 300, user: 100, tool: 600, reasoning: 35, output: 25 })
  assert.equal(stored(io, scopeKey("E:\\repo")).steps, 1)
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

test("会话删除：清掉该会话累计与挂起计量，终身桶和其他会话不动", async () => {
  const io = memoryIO()
  const store = instance(io)

  step(store, "s1", "m1", "system", 300)
  step(store, "s2", "m2", "user", 50)
  await settle()
  store.holdMeasure("s1", { user: 100 }, "glm-5")

  await store.forgetSession("s1")

  assert.equal(io.data.has("meter:s1"), false)
  assert.equal(store.pendingCount(), 0)
  assert.equal(io.data.has("meter:s2"), true)
  assert.equal((await store.summary()).sessions.some((s) => s.sessionID === "s1"), false)
  assert.equal(stored<{ steps: number }>(io, scopeKey("E:\\repo")).steps, 2)
})

test("同一个 step 事件送到多个实例，只入账一次", async () => {
  const io = memoryIO()
  const shared = createCoord()
  const instances = ["a", "b", "c", "d", "e", "f", "g"].map((name) => instance(io, `E:\\${name}`, shared)) // 7 个目录各一个实例

  instances[0]!.holdMeasure("s1", { system: 1000 }, "glm-5") // 只有会话所属实例的 context 钩子记下计量
  const accepted = instances.map((store) => store.commitStep("s1", "m1", USAGE)) // 事件订阅：7 个实例同时收到

  // 取走即删：恰好一个实例受理
  assert.equal(accepted.filter(Boolean).length, 1)
  await settle()

  assert.equal(stored(io, "meter:s1").system, 1000) // 不是 7000
  // 受理的那个实例把这一步记进自己目录的终身桶；七个桶加起来恰好一步
  const bucketSteps = [...io.data.keys()]
    .filter((k) => k.startsWith("meter:scope:"))
    .reduce((n, k) => n + (stored<{ steps: number }>(io, k).steps ?? 0), 0)

  assert.equal(bucketSteps, 1)
  assert.equal((await instances[6]!.summary()).steps, 1)
})

test("挂起计量挂在进程级，不随实例走：重载后新实例接得上那一步", async () => {
  const io = memoryIO()
  const shared = createCoord()
  const old = instance(io, "E:\\repo", shared)

  old.holdMeasure("s1", { user: 100 }, "glm-5")
  // 热装载：旧实例销毁、新实例建立——计量还在，由新实例把这一步入账
  const fresh = instance(io, "E:\\repo", shared)

  assert.equal(fresh.commitStep("s1", "m1", { input: 100 }), true)
  await settle()
  assert.equal((await fresh.summary()).steps, 1)
})

test("同一步重复到达不入账：取走后再来的事件没有计量可配", async () => {
  const store = instance(memoryIO())

  step(store, "s1", "m1", "user", 100)
  assert.equal(store.commitStep("s1", "m1", { input: 100 }), false)
  await settle()
  assert.equal((await store.summary()).steps, 1)
})

test("缺计量或缺真值不入账：宁缺毋错", async () => {
  const store = instance(memoryIO())

  // 没挂起计量 → 不入账
  assert.equal(store.commitStep("s1", "m1", USAGE), false)

  // 有计量没真值 → 不入账
  store.holdMeasure("s2", { user: 50 }, "glm-5")
  assert.equal(store.commitStep("s2", "m2", {}), false)
  assert.equal(store.pendingCount(), 0)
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

test("会话累计不随步数截断：长会话的环覆盖整段", async () => {
  const io = memoryIO()
  const store = instance(io)

  for (let i = 1; i <= 300; i++) step(store, "s1", `m${i}`, "tool", 10)
  await settle()

  const summary = await store.summary()
  const ring = summary.sessions.find((s) => s.sessionID === "s1")

  assert.deepEqual(ring?.purposes, [{ key: "tool", tokens: 3000 }])
  assert.equal(summary.steps, 300)
  assert.equal(stored(io, "meter:s1").tool, 3000) // 存的还是那 9 个数
})

test("多实例：别的实例记的会话，本实例的 summary 也看得到", async () => {
  const io = memoryIO()
  const writer = instance(io, "E:\\a") // 会话所在目录的实例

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

test("多实例：终身层按 location 分桶，两个实例同时记账不互覆", async () => {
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

test("旧版全局累计只读保留：新账记进本 location 的桶，汇总两处相加", async () => {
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

test("旧版的逐步记录：读时折成会话累计，启动清理改写成累计", async () => {
  const io = memoryIO()

  io.data.set("meter:s1", JSON.stringify([legacyRecord("m1", "system", 300), legacyRecord("m2", "user", 100), legacyRecord("m3", "tool", 50)]))
  const store = instance(io)

  // 还没清理：读的时候当场折
  const before = await store.summary()

  assert.deepEqual(
    before.sessions[0]?.purposes.map((p) => `${p.key}:${p.tokens}`),
    ["system:300", "user:100", "tool:50"],
  )

  await store.prune()
  await store.prune() // 多个实例各跑一遍，结果一样

  assert.deepEqual(stored(io, "meter:s1"), { system: 300, user: 100, tool: 50 })
  assert.deepEqual((await instance(io).summary()).sessions, before.sessions)
})

test("旧会话续写：接在折出来的累计后面", async () => {
  const io = memoryIO()

  io.data.set("meter:s1", JSON.stringify([legacyRecord("m1", "system", 300), legacyRecord("m2", "user", 100)]))
  const store = instance(io)

  step(store, "s1", "m3", "tool", 50)
  await settle()

  assert.deepEqual(stored(io, "meter:s1"), { system: 300, user: 100, tool: 50 })
})

test("启动清理与入账同时写同一个会话键，不丢步", async () => {
  const io = memoryIO()
  const store = instance(io)

  io.data.set("meter:s1", JSON.stringify([legacyRecord("m1", "system", 300), legacyRecord("m2", "user", 100)]))
  const pruning = store.prune()
  step(store, "s1", "m3", "tool", 50) // 清理还没跑完，这一步就来了

  await pruning
  await settle()

  assert.deepEqual(stored(io, "meter:s1"), { system: 300, user: 100, tool: 50 })
  assert.equal((await store.summary()).steps, 1)
})

test("会话累计写失败：这一步不入账", async () => {
  const io = memoryIO()
  const store = instance(io)

  io.failKey = "meter:s1"
  assert.equal(step(store, "s1", "m1", "user", 100), true)
  await settle()

  assert.equal(io.data.has("meter:s1"), false)
  assert.equal((await store.summary()).steps, 0)
})

test("终身桶写回失败：增量留队，summary 照报，下次落账补上", async () => {
  const io = memoryIO()
  const store = instance(io)

  io.failKey = scopeKey("E:\\repo")
  step(store, "s1", "m1", "user", 100)
  await settle()

  // 会话累计已 durable、终身桶还没写回：取数 = storage + 未落账增量
  assert.equal(io.data.has(scopeKey("E:\\repo")), false)
  assert.equal((await store.summary()).steps, 1)

  io.failKey = undefined
  step(store, "s1", "m2", "user", 100)
  await settle()

  assert.equal(stored(io, scopeKey("E:\\repo")).steps, 2)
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

  io.data.set("meter:bad", JSON.stringify([{ broken: true }, legacyRecord("ok", "user", 7)]))
  io.data.set("meter:junk", JSON.stringify({ system: "many", user: -3, tool: Number.NaN, history: 900 }))
  io.data.set("meter:totals", JSON.stringify({ steps: "many", system: 700, user: -3, reasoning: Number.NaN }))
  io.data.set(scopeKey("E:\\elsewhere"), JSON.stringify({ tool: 900, steps: 2 }))

  const summary = await instance(io).summary()

  // 逐步记录里畸形的一行丢弃，有效的一行照折；会话累计里畸形的数丢弃，有效的照记
  assert.deepEqual(
    summary.sessions.map((s) => `${s.sessionID}=${s.purposes.map((p) => `${p.key}:${p.tokens}`).join(",")}`).sort(),
    ["bad=user:7", "junk=history:900"],
  )
  assert.equal(summary.steps, 2)
  assert.equal(summary.prompt.system, 700)
  assert.equal(summary.prompt.user, 0)
  assert.equal(summary.prompt.tool, 900)
})
