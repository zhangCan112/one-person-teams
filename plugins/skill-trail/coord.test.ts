// coord.ts 直测：进程内协调器的契约——同键临界区不重叠、失败不挡后续、同插件 id 只有一份、按身份去重。
import assert from "node:assert/strict"
import { test } from "node:test"
import { coord, createCoord } from "./coord.ts"

/** 让出一轮微任务（模拟临界区里的一次 storage 往返）。 */
const tick = () => new Promise<void>((resolve) => queueMicrotask(resolve))

test("serial：同一个键上的临界区一个跑完再跑下一个，不同的键互不等待", async () => {
  const c = createCoord()
  const log: string[] = []

  const slow = c.serial("k", async () => {
    log.push("A.start")
    await tick()
    await tick()
    log.push("A.end")
  })
  const fast = c.serial("k", async () => {
    log.push("B.start")
    log.push("B.end")
  })
  const other = c.serial("k2", async () => {
    log.push("C.start")
    log.push("C.end")
  })

  await Promise.all([slow, fast, other])

  assert.deepEqual(log, ["A.start", "C.start", "C.end", "A.end", "B.start", "B.end"])
})

test("serial：前一个临界区失败不挡后一个；返回各自的成败", async () => {
  const c = createCoord()

  const failed = c.serial("k", async () => {
    throw new Error("boom")
  })
  const next = c.serial("k", async () => 42)

  await assert.rejects(failed, /boom/)
  assert.equal(await next, 42)
})

test("once：同一个身份在窗口内只放行一次，过了窗口再放行；不同身份互不影响", () => {
  let now = 1_000
  const c = createCoord(() => now)

  assert.equal(c.once("c:call_1", 60_000), true)
  assert.equal(c.once("c:call_1", 60_000), false) // 重复投递
  assert.equal(c.once("c:call_2", 60_000), true)

  now += 59_999
  assert.equal(c.once("c:call_1", 60_000), false)
  now += 1
  assert.equal(c.once("c:call_1", 60_000), true)
})

test("once：去重表满了先清过期的，仍满就丢最旧的——绝不误伤刚记下的", () => {
  let now = 0
  const c = createCoord(() => now)

  for (let i = 0; i < 20_000; i++) c.once(`old:${i}`, 1_000)

  now = 10_000 // 全部过期
  assert.equal(c.once("c:call_1", 60_000), true)
  assert.equal(c.once("c:call_1", 60_000), false)

  // 没有过期条目时丢最旧的：最旧的那个身份被丢掉后会被再次放行（宁可少拦，不拦新的）
  now = 1_000_000
  for (let i = 0; i < 20_000; i++) c.once(`fill:${i}`, 1_000_000)
  assert.equal(c.once("c:new", 1_000_000), true)
  assert.equal(c.once("c:new", 1_000_000), false)
  assert.equal(c.once("fill:0", 1_000_000), true)
})

test("coord：同一个插件 id 在进程里拿到的是同一份，不同插件 id 各一份", () => {
  const a1 = coord("probe.plugin.a")
  const a2 = coord("probe.plugin.a")
  const b = coord("probe.plugin.b")

  assert.equal(a1, a2)
  assert.notEqual(a1, b)

  // 去重表是共享的：一个实例见过的身份，另一个实例不再放行
  a1.once("c:shared", 60_000)
  assert.equal(a2.once("c:shared", 60_000), false)
  assert.equal(b.once("c:shared", 60_000), true)
})
