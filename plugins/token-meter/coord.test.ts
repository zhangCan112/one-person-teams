// coord.ts 直测：进程内协调器的三条契约——同键临界区不重叠、失败不挡后续、同插件 id 只有一份。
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

test("coord：同一个插件 id 在进程里拿到的是同一份，不同插件 id 各一份", () => {
  const a1 = coord("probe.plugin.a")
  const a2 = coord("probe.plugin.a")
  const b = coord("probe.plugin.b")

  assert.equal(a1, a2)
  assert.notEqual(a1, b)

  // 跨实例共享的键值表：一个实例放进去，另一个拿得到
  a1.shared.set("k", 1)
  assert.equal(a2.shared.get("k"), 1)
  assert.equal(b.shared.has("k"), false)
})
