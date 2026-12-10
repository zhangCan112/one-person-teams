// track.ts 直测：每一次技能加载按身份只记一次——重复投递、多个实例收到同一事件、同一回合里
// 「@ 之后模型又调用」都只有一条账。store 用记下调用的假实现（落盘在 store.test.ts 测）。
import assert from "node:assert/strict"
import { test } from "node:test"
import { createCoord } from "./coord.ts"
import type { TrailStore } from "./store.ts"
import { SkillTracker } from "./track.ts"

class FakeStore {
  records: Array<[string, string, number]> = [] // skillID, sessionID, at
  fails: string[] = []

  record(skillID: string, sessionID: string, at: number): Promise<void> {
    this.records.push([skillID, sessionID, at])
    return Promise.resolve()
  }

  fail(skillID: string): Promise<void> {
    this.fails.push(skillID)
    return Promise.resolve()
  }
}

/** 一个 location 上的实例：store 各一份，coordinator 共用（同一进程）。 */
function instance(c = createCoord(), options?: { ttlMs?: number; turnMaxMs?: number; now?: () => number }) {
  const store = new FakeStore()

  return { store, tracker: new SkillTracker(store as unknown as TrailStore, c, options) }
}

test("用户 @ 记一次；同一条输入重复投递只记一次，另一条输入照记", () => {
  const { store, tracker } = instance()

  tracker.mention("s1", "msg_1", ["tdd", "code-review"], 1000)
  tracker.mention("s1", "msg_1", ["tdd", "code-review"], 1000) // 同一事件又来一遍
  tracker.mention("s1", "msg_1", ["tdd"], 1000)
  tracker.mention("s1", "msg_2", ["tdd"], 2000) // 用户下一条输入又 @ 了它

  assert.deepEqual(store.records, [
    ["tdd", "s1", 1000],
    ["code-review", "s1", 1000],
    ["tdd", "s1", 2000],
  ])
})

test("同一个事件送到多个实例：共用去重表，只记一次", () => {
  const shared = createCoord()
  const a = instance(shared)
  const b = instance(shared)

  a.tracker.mention("s1", "msg_1", ["tdd"], 1000)
  b.tracker.mention("s1", "msg_1", ["tdd"], 1000) // 另一个实例也收到了这条事件

  assert.equal(a.store.records.length + b.store.records.length, 1)
})

test("模型调用记一次；同调用 ID 重复只记一次，另一次调用照记", () => {
  const { store, tracker } = instance()

  tracker.toolStart("s1", "call_1", "tdd", 1000)
  tracker.toolStart("s1", "call_1", "tdd", 1000)
  tracker.toolStart("s1", "call_2", "tdd", 2000)

  assert.deepEqual(store.records, [
    ["tdd", "s1", 1000],
    ["tdd", "s1", 2000],
  ])
})

test("同一回合里 @ 之后模型又调用同一技能 → 算一次；回合结束后再调用各算一次", () => {
  const { store, tracker } = instance()

  tracker.mention("s1", "msg_1", ["tdd"], 1000)
  tracker.delivered("msg_1")
  tracker.toolStart("s1", "call_1", "tdd", 3000) // 模型随即又加载了它

  assert.equal(store.records.length, 1)

  tracker.turnEnd("s1")
  tracker.toolStart("s1", "call_2", "tdd", 9000) // 下一回合的调用是另一次加载

  assert.equal(store.records.length, 2)
})

test("@ 的那条输入还没交付时，模型的调用各算各的", () => {
  const { store, tracker } = instance()

  tracker.mention("s1", "msg_1", ["tdd"], 1000) // 排队中，还没交付
  tracker.toolStart("s1", "call_1", "tdd", 3000) // 这是上一回合里模型的调用

  assert.equal(store.records.length, 2)
})

test("失败只在 status 为 error 时记，同一次调用只记一次", () => {
  const { store, tracker } = instance()

  tracker.toolStart("s1", "call_1", "tdd", 1000)
  tracker.toolEnd("s1", "call_1", "tdd", "completed", 2000)
  assert.equal(store.fails.length, 0)

  tracker.toolStart("s1", "call_2", "tdd", 3000)
  tracker.toolEnd("s1", "call_2", "tdd", "error", 4000)
  tracker.toolEnd("s1", "call_2", "tdd", "error", 4000) // 结束事件重复到达

  assert.deepEqual(store.fails, ["tdd"])
})

test("没有调用 ID 时：调用按「会话 + 技能 + 时刻」去重，失败也记得上", () => {
  const { store, tracker } = instance()

  tracker.toolStart("s1", undefined, "tdd", 1000)
  tracker.toolStart("s1", undefined, "tdd", 1000)
  tracker.toolEnd("s1", undefined, "tdd", "error", 2000)
  tracker.toolEnd("s1", undefined, "tdd", "error", 2000)

  assert.equal(store.records.length, 1)
  assert.deepEqual(store.fails, ["tdd"])
})

test("activated 兜底：按事件 ID 去重；本回合已由 @ 加载过的技能不再记", () => {
  const { store, tracker } = instance()

  tracker.activated("evt_1", "s1", "tdd", 1000)
  tracker.activated("evt_1", "s1", "tdd", 1000)
  tracker.mention("s1", "msg_1", ["pinpoint"], 2000)
  tracker.delivered("msg_1")
  tracker.activated("evt_2", "s1", "pinpoint", 3000)

  assert.deepEqual(store.records, [["tdd", "s1", 1000], ["pinpoint", "s1", 2000]])
})

test("去重有窗口：同一个身份过了窗口会被再次接受", () => {
  let now = 0
  const { store, tracker } = instance(createCoord(() => now), { ttlMs: 100 })

  tracker.toolStart("s1", "call_1", "tdd", 1000)
  now = 100
  tracker.toolStart("s1", "call_1", "tdd", 1000)

  assert.equal(store.records.length, 2)
})

test("回合结束事件丢了：「本回合已加载」过了有效期就不再吞掉模型的调用", () => {
  let now = 0
  const { store, tracker } = instance(createCoord(() => now), { turnMaxMs: 1000, now: () => now })

  tracker.mention("s1", "msg_1", ["tdd"], 1000)
  tracker.delivered("msg_1")

  now = 1001
  tracker.toolStart("s1", "call_1", "tdd", 5000)

  assert.equal(store.records.length, 2)
})

test("没有技能 id、没有消息 ID 的输入不记", () => {
  const { store, tracker } = instance()

  tracker.mention("s1", "", ["tdd"], 1000)
  tracker.mention("s1", "msg_1", ["", "tdd"], 1000)
  tracker.toolStart("s1", "call_1", "", 1000)

  assert.deepEqual(store.records, [["tdd", "s1", 1000]])
})
