// store.ts 状态机直测（TrailStore，IO 注入）：按 (技能, location) 分键的累计、同键读-改-写串行、
// 会话列表上限、跨 location 合并、旧版账的保留与定型、畸形载荷。
import assert from "node:assert/strict"
import { test } from "node:test"
import { createCoord } from "./coord.ts"
import { DAY_WINDOW, SESSIONS_MAX, TrailStore, dayKeyOf, type TrailStoreIO } from "./store.ts"

/** 内存 IO：读写过一遍 JSON（和真 storage 一样跨序列化边界）；scan 按键名序分页，pageSize 可调；
 *  failKey 上的写一律失败（验降级）。 */
function memoryIO(pageSize = 100): TrailStoreIO & { data: Map<string, unknown>; failKey?: string; clock: number } {
  const data = new Map<string, unknown>()
  const io = {
    data,
    failKey: undefined as string | undefined,
    clock: 1_000_000,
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
function instance(io: TrailStoreIO, scope = "E:\\repo", c = createCoord()) {
  return new TrailStore(io, scope, c)
}

const skillKey = (skill: string, scope = "E:\\repo") => `skill:${encodeURIComponent(skill)}@${scope}`
function stored<T = Record<string, unknown>>(io: { data: Map<string, unknown> }, key: string): T {
  return JSON.parse(io.data.get(key) as string) as T
}

test("record 落成该技能在该 location 的累计；summary 给出一行", async () => {
  const io = memoryIO()
  const store = instance(io)

  await store.record("tdd", "s1", 1000)
  await store.record("tdd", "s2", 2000)

  assert.deepEqual(stored(io, skillKey("tdd")), {
    n: 2,
    errors: 0,
    first: 1000,
    last: 2000,
    sessions: [{ id: "s2", t: 2000 }, { id: "s1", t: 1000 }],
    days: { [dayKeyOf(1000)]: { n: 2, errors: 0 } }, // 同一本地日：分桶累加
  })

  const summary = await store.summary([{ id: "tdd", name: "TDD" }])

  assert.deepEqual(summary.skills, [{ skillID: "tdd", name: "TDD", total: 2, errors: 0, sessionIDs: ["s2", "s1"], first: 1000, last: 2000 }])
  assert.equal(summary.since, 1000)
  assert.equal(summary.availableCount, 1)
  assert.deepEqual(summary.unused, [])
})

test("同一个技能同时记两次不丢（同键的读-改-写串行）", async () => {
  const io = memoryIO()
  const store = instance(io)

  await Promise.all([store.record("tdd", "s1", 1000), store.record("tdd", "s2", 2000)])

  assert.equal(stored<{ n: number }>(io, skillKey("tdd")).n, 2)
})

test("失败数单独累计", async () => {
  const io = memoryIO()
  const store = instance(io)

  await store.fail("tdd")
  await store.fail("tdd")

  assert.equal(stored<{ n: number; errors: number }>(io, skillKey("tdd")).errors, 2)
  assert.equal(stored<{ n: number }>(io, skillKey("tdd")).n, 0)
})

test("会话列表：最近在前、同一会话只留一条、上限 " + SESSIONS_MAX, async () => {
  const io = memoryIO()
  const store = instance(io)

  for (let i = 1; i <= SESSIONS_MAX + 2; i++) await store.record("tdd", `s${i}`, i)
  await store.record("tdd", "s5", 99_999) // 老会话又有加载：挪到最前

  const sessions = stored<{ sessions: Array<{ id: string }> }>(io, skillKey("tdd")).sessions

  assert.equal(sessions.length, SESSIONS_MAX)
  assert.deepEqual(sessions.slice(0, 3).map((s) => s.id), ["s5", `s${SESSIONS_MAX + 2}`, `s${SESSIONS_MAX + 1}`])
  assert.equal(new Set(sessions.map((s) => s.id)).size, SESSIONS_MAX)
  assert.equal(sessions.some((s) => s.id === "s1"), false) // 最早的那个被挤掉
})

test("多实例：每个技能在每个 location 各一份键，summary 跨 location 合并", async () => {
  const io = memoryIO()
  const a = instance(io, "E:\\a")
  const b = instance(io, "E:\\b")

  await a.record("tdd", "s1", 1000)
  await b.record("tdd", "s2", 2000)
  await b.fail("tdd")

  // 两个实例各写各的键，互不覆盖
  assert.equal(stored<{ n: number }>(io, skillKey("tdd", "E:\\a")).n, 1)
  assert.equal(stored<{ n: number }>(io, skillKey("tdd", "E:\\b")).n, 1)

  const summary = await a.summary([])

  assert.deepEqual(summary.skills, [{ skillID: "tdd", total: 2, errors: 1, sessionIDs: ["s2", "s1"], first: 1000, last: 2000 }])
})

test("旧版终身账只读保留、汇总时相加；名称从可见技能清单现查", async () => {
  const io = memoryIO()

  io.data.set("stats:totals", JSON.stringify({ tdd: { total: 221, userTriggers: 0, modelTriggers: 221, errors: 3, firstUsedAt: 42, lastUsedAt: 500 }, gone: { total: 0 } }))
  const store = instance(io)

  await store.record("tdd", "s1", 1000)
  await store.record("pinpoint", "s2", 2000)

  const summary = await store.summary([{ id: "tdd", name: "TDD" }, { id: "ghost", name: "Ghost" }])

  assert.deepEqual(summary.skills, [
    { skillID: "tdd", name: "TDD", total: 222, errors: 3, sessionIDs: ["s1"], first: 42, last: 1000 },
    { skillID: "pinpoint", total: 1, errors: 0, sessionIDs: ["s2"], first: 2000, last: 2000 },
  ])
  assert.equal(summary.since, 42)
  assert.deepEqual(summary.unused, [{ id: "ghost", name: "Ghost" }])
  assert.equal(stored<Record<string, { total: number }>>(io, "stats:totals").tdd?.total, 221) // 旧账没被改写
})

test("启动清理：旧账定型（终身不少于明细窗）后删掉旧明细；跑几遍结果一样", async () => {
  const io = memoryIO()
  const store = instance(io)

  io.data.set("trail:s1", JSON.stringify([{ skillID: "a", ts: 10 }, { skillID: "a", ts: 20, status: "error" }]))
  io.data.set("trail:s2", JSON.stringify([{ skillID: "b", ts: 30 }, { broken: true }]))
  io.data.set("stats:totals", JSON.stringify({ a: { total: 1, userTriggers: 0, modelTriggers: 1, errors: 0, firstUsedAt: 10, lastUsedAt: 10 } }))

  await store.prune()
  await store.prune()

  assert.deepEqual(stored(io, "stats:totals"), {
    a: { total: 2, errors: 1, firstUsedAt: 10, lastUsedAt: 20 }, // 累计落后于明细：被拉平
    b: { total: 1, errors: 0, firstUsedAt: 30, lastUsedAt: 30 }, // 只有明细、没有累计：补上
  })
  assert.equal(io.data.has("trail:s1"), false)
  assert.equal(io.data.has("trail:s2"), false)

  const summary = await store.summary([])

  assert.deepEqual(summary.skills.map((row) => [row.skillID, row.total]), [["a", 2], ["b", 1]])
})

test("技能 id 里有 : @ / 中文，键照样还原", async () => {
  const io = memoryIO()
  const store = instance(io)
  const ids = ["plugin:skill@v2", "a/b", "技能"]

  for (const id of ids) await store.record(id, "s1", 1000)

  assert.deepEqual((await store.summary([])).skills.map((row) => row.skillID).sort(), [...ids].sort())
})

test("范围口径：summary 给了 from 只数范围内按日分桶，旧版账与范围外不计入", async () => {
  const io = memoryIO()
  const store = instance(io)
  io.clock = 1_800_000_000_000 // 近现在的时间：范围起点为正才走范围口径
  const now = io.clock

  await store.record("tdd", "s1", now)
  await store.record("tdd", "s2", now)
  await store.record("old", "s3", now - 86_400_000) // 前一天
  io.data.set("stats:totals", JSON.stringify({ legacy: { total: 5, errors: 0, firstUsedAt: 42, lastUsedAt: now - 86_400_000 } }))

  // 终身口径（不给 from）：现成合计 + 旧账
  assert.deepEqual((await store.summary([])).skills.map((r) => [r.skillID, r.total]), [["legacy", 5], ["tdd", 2], ["old", 1]])

  // 范围 = 今天（from 取今天里的任一时刻）：只数今天的桶；旧账没有按天数据，范围口径不计入
  const today = await store.summary([{ id: "tdd", name: "TDD" }, { id: "old", name: "Old" }, { id: "ghost", name: "Ghost" }], now)
  assert.deepEqual(today.skills, [{ skillID: "tdd", name: "TDD", total: 2, errors: 0, sessionIDs: ["s2", "s1"], first: now, last: now }])
  assert.equal(today.skills.some((r) => r.skillID === "legacy"), false)
  assert.equal(today.skills.some((r) => r.skillID === "old"), false)
  assert.deepEqual(today.unused, [{ id: "ghost", name: "Ghost" }]) // 范围外有账的 old 不算「从未加载」
  assert.equal(today.since, 42) // 统计起点保持终身口径（旧账的最早一次）

  // 范围起点往前推一天：昨天的加载回到口径里，旧账仍不计入
  const yesterday = await store.summary([], now - 86_400_000)
  assert.deepEqual(yesterday.skills.map((r) => [r.skillID, r.total]), [["tdd", 2], ["old", 1]])
  assert.equal(yesterday.since, 42)
})

test("失败也进按日分桶：范围内口径报得出失败数", async () => {
  const io = memoryIO()
  const store = instance(io)
  io.clock = 1_800_000_000_000

  await store.record("tdd", "s1", io.clock)
  await store.fail("tdd")

  assert.deepEqual(stored(io, skillKey("tdd")), {
    n: 1,
    errors: 1,
    first: io.clock,
    last: io.clock,
    sessions: [{ id: "s1", t: io.clock }],
    days: { [dayKeyOf(io.clock)]: { n: 1, errors: 1 } },
  })

  const summary = await store.summary([], io.clock)

  assert.deepEqual(summary.skills, [{ skillID: "tdd", total: 1, errors: 1, sessionIDs: ["s1"], first: io.clock, last: io.clock }])
})

test("范围口径跨 location 合并：两个实例各记各的，按日求和", async () => {
  const io = memoryIO()
  const a = instance(io, "E:\\a")
  const b = instance(io, "E:\\b")
  io.clock = 1_800_000_000_000

  await a.record("tdd", "s1", io.clock)
  await b.record("tdd", "s2", io.clock)
  await b.record("tdd", "s3", io.clock - 86_400_000)

  const summary = await a.summary([], io.clock)

  assert.deepEqual(summary.skills.map((r) => [r.skillID, r.total, r.errors]), [["tdd", 2, 0]])
})

test("按日分桶只留窗口内（DAY_WINDOW 天）：写入时清掉窗口外的旧桶", async () => {
  const io = memoryIO()
  const store = instance(io)
  io.clock = 1_800_000_000_000
  const stale = dayKeyOf(io.clock - (DAY_WINDOW + 5) * 86_400_000)

  await store.record("tdd", "s1", io.clock)
  // 塞一个窗口外的旧桶（模拟长期没写再回来的技能），再记一次 → 旧桶被清
  io.data.set(
    skillKey("tdd"),
    JSON.stringify({ ...stored(io, skillKey("tdd")), days: { ...stored<{ days: Record<string, unknown> }>(io, skillKey("tdd")).days, [stale]: { n: 3, errors: 0 } } }),
  )

  await store.record("tdd", "s2", io.clock)

  const days = stored<{ days: Record<string, { n: number }> }>(io, skillKey("tdd")).days

  assert.equal(days[stale], undefined)
  assert.equal(days[dayKeyOf(io.clock)]?.n, 2)
})

test("扫描翻页：技能键多于一页时全部取回", async () => {
  const io = memoryIO(2)
  const store = instance(io)

  for (let i = 1; i <= 5; i++) await store.record(`skill-${i}`, "s1", 1000 + i)

  assert.equal((await store.summary([])).skills.length, 5)
})

test("畸形载荷丢弃，不抛错（宁缺毋错）", async () => {
  const io = memoryIO()

  io.data.set(
    skillKey("junk"),
    JSON.stringify({ n: "many", errors: -1, first: Number.NaN, sessions: [{ id: "s1" }, { t: 5 }, "x"], days: { bogus: { n: 9 }, "1970-01-02": "x", "1970-01-03": { n: "x" } } }),
  )
  io.data.set(skillKey("bad@scope"), JSON.stringify("not-an-object"))
  io.data.set("stats:totals", JSON.stringify({ ok: { total: 7 }, broken: { total: "x" }, neg: { total: -3 } }))
  io.data.set("skill:", JSON.stringify({ n: 9 }))

  const summary = await instance(io).summary([])

  assert.deepEqual(summary.skills, [{ skillID: "ok", total: 7, errors: 0, sessionIDs: [], first: 0, last: 0 }])
  assert.equal(summary.since, undefined)

  // 范围口径同样宁缺毋错：畸形分桶丢弃，旧账没有按天数据，谁都不剩
  const ranged = await instance(io).summary([], 1)

  assert.deepEqual(ranged.skills, [])
})

test("写失败静默：不抛，下一次照记", async () => {
  const io = memoryIO()
  const store = instance(io)

  io.failKey = skillKey("tdd")
  await store.record("tdd", "s1", 1000) // 不抛

  io.failKey = undefined
  await store.record("tdd", "s2", 2000)

  assert.equal(stored<{ n: number }>(io, skillKey("tdd")).n, 1)
})

test("forgetSessionReferences 只剔除被删除的会话 id：计数、首末时间、按日分桶与其它会话不动，重复调用安全", async () => {
  const io = memoryIO()
  const store = instance(io)
  const base = new Date(2027, 0, 15, 12, 0, 0).getTime()
  io.clock = base

  await store.record("tdd", "s1", base)
  await store.record("tdd", "s2", base + 1000)
  await store.record("pinpoint", "s1", base + 2000)
  await store.fail("tdd")

  await store.forgetSessionReferences("s1")
  await store.forgetSessionReferences("s1")

  const tdd = stored<{
    n: number
    errors: number
    first: number
    last: number
    sessions: Array<{ id: string; t: number }>
    days: Record<string, { n: number; errors: number }>
  }>(io, skillKey("tdd"))

  assert.equal(tdd.n, 2)
  assert.equal(tdd.errors, 1)
  assert.equal(tdd.first, base)
  assert.equal(tdd.last, base + 1000)
  assert.deepEqual(tdd.sessions, [{ id: "s2", t: base + 1000 }])
  assert.deepEqual(tdd.days, { [dayKeyOf(base)]: { n: 2, errors: 1 } })

  const pinpoint = stored<{ n: number; sessions: Array<{ id: string; t: number }> }>(io, skillKey("pinpoint"))

  assert.equal(pinpoint.n, 1)
  assert.deepEqual(pinpoint.sessions, [])

  const summary = await store.summary([])

  assert.deepEqual(summary.skills.find((row) => row.skillID === "tdd")?.sessionIDs, ["s2"])
  assert.deepEqual(summary.skills.find((row) => row.skillID === "pinpoint")?.sessionIDs, [])

  await store.forgetSessionReferences("")
  assert.deepEqual(stored<{ sessions: Array<{ id: string }> }>(io, skillKey("tdd")).sessions.map((s) => s.id), ["s2"])
})

test("forgetSessionReferences 写失败静默：不抛，之后仍能清掉", async () => {
  const io = memoryIO()
  const store = instance(io)
  io.clock = 1_800_000_000_000

  await store.record("tdd", "s1", io.clock)
  await store.record("tdd", "s2", io.clock + 1)
  io.failKey = skillKey("tdd")
  await store.forgetSessionReferences("s1")

  assert.equal(
    stored<{ sessions: Array<{ id: string }> }>(io, skillKey("tdd")).sessions.some((s) => s.id === "s1"),
    true,
  )

  io.failKey = undefined
  await store.forgetSessionReferences("s1")
  assert.deepEqual(stored<{ sessions: Array<{ id: string }> }>(io, skillKey("tdd")).sessions.map((s) => s.id), ["s2"])
})
