import { describe, expect, test } from "bun:test"
import { analyzeFailure } from "./failure"
import { normalizeConfig } from "./config"
import { DRAIN_GRACE_MS, NAME_PREFIX, Wakeups, type Deps, type SessionInfo } from "./wakeup"

// 固定"现在"：2026-12-02 22:40:00 北京时间
const NOW = Date.UTC(2026, 11, 2, 14, 40, 0)
const RESET = NOW + 2 * 60 * 60_000
const BUFFER = 120_000
const DIRECTORY = "E:\\repo"

type Info = Record<string, any>

/** 内存版的 Automations 和插件存储。 */
function fake() {
  const rows = new Map<string, Info>()
  const storage = new Map<string, unknown>()
  const deleted: string[] = []
  let seq = 0
  const automation = {
    async create(input: Record<string, any>) {
      const info = { ...input, id: `auto_${++seq}`, status: "active" }
      rows.set(info.id, info)
      return info
    },
    async list(input?: { directory?: string }) {
      return [...rows.values()].filter((info) => input?.directory === undefined || info.directory === input.directory)
    },
    async delete(input: { automationID: string }) {
      deleted.push(input.automationID)
      rows.delete(input.automationID)
    },
  }
  const deps = {
    automation,
    storage: {
      get: async (key: string) => storage.get(key),
      set: async (key: string, value: unknown) => void storage.set(key, value),
      remove: async (key: string) => void storage.delete(key),
      scan: async () => ({ entries: [] }),
    },
    log: { info() {}, warn() {} },
  } as unknown as Deps
  return { rows, storage, deleted, deps }
}

const session = (id = "ses_1") => ({ id, title: "修登录bug", location: { directory: DIRECTORY } }) as unknown as SessionInfo
const quota = { ...analyzeFailure(["[1308][已达到 5 小时的使用上限]"], NOW), resetAt: RESET }

async function place(wakeups: Wakeups, info = session()) {
  await wakeups.place({ session: info, analysis: quota })
}

describe("Wakeups.place", () => {
  test("没有任务时建一条：到点 = 重置 + 缓冲，发给自己这个会话", async () => {
    const { deps, rows, storage } = fake()
    const wakeups = new Wakeups(deps, normalizeConfig({ wakeBufferSeconds: 120 }), () => NOW)
    await place(wakeups)
    const created = [...rows.values()][0]!
    expect(rows.size).toBe(1)
    expect(created.name).toBe(`${NAME_PREFIX} 修登录bug`)
    expect(created.trigger).toEqual({ type: "at", at: new Date(RESET + BUFFER).toISOString() })
    expect(created.action.type).toBe("prompt")
    expect(created.action.to.session).toBe("ses_1")
    expect(created.action.prompt).toContain("5 小时额度已于")
    expect(created.directory).toBe(DIRECTORY)
    expect(storage.get("wake/ses_1")).toMatchObject({ resetAt: RESET, weekly: false, shortRetries: 0 })
  })

  test("同一窗口再失败：保留，不重复建", async () => {
    const { deps, rows } = fake()
    const wakeups = new Wakeups(deps, normalizeConfig({ wakeBufferSeconds: 120 }), () => NOW)
    await place(wakeups)
    await place(wakeups)
    expect(rows.size).toBe(1)
  })

  test("托管服务重启后（存储是空的）：从任务自己的时间认出同一窗口，保留", async () => {
    const { deps, rows, storage } = fake()
    const wakeups = new Wakeups(deps, normalizeConfig({ wakeBufferSeconds: 120 }), () => NOW)
    await place(wakeups)
    storage.clear()
    await place(wakeups)
    expect(rows.size).toBe(1)
  })

  test("窗口滚动了：建新任务，删掉旧的", async () => {
    const { deps, rows, deleted } = fake()
    const wakeups = new Wakeups(deps, normalizeConfig({ wakeBufferSeconds: 120 }), () => NOW)
    await place(wakeups)
    const next = RESET + 5 * 60 * 60_000
    await wakeups.place({ session: session(), analysis: { ...quota, resetAt: next } })
    expect([...rows.values()][0]?.trigger.at).toBe(new Date(next + BUFFER).toISOString())
    expect(deleted).toEqual(["auto_1"])
  })

  test("用户暂停的任务不动", async () => {
    const { deps, rows, deleted } = fake()
    const wakeups = new Wakeups(deps, normalizeConfig({ wakeBufferSeconds: 120 }), () => NOW)
    await place(wakeups)
    const info = [...rows.values()][0]!
    info.status = "paused"
    await wakeups.place({ session: session(), analysis: { ...quota, resetAt: RESET + 9 * 60 * 60_000 } })
    expect(rows.size).toBe(1)
    expect(deleted).toEqual([])
  })

  test("别的会话、别的名字的任务不算自己的", async () => {
    const { deps, rows } = fake()
    const wakeups = new Wakeups(deps, normalizeConfig({ wakeBufferSeconds: 120 }), () => NOW)
    await place(wakeups, session("ses_other"))
    await place(wakeups, session())
    expect(rows.size).toBe(2)
  })
})

describe("Wakeups.forget", () => {
  test("会话删除：删掉任务（包括暂停的）并清掉存储记录", async () => {
    const { deps, rows, deleted, storage } = fake()
    const wakeups = new Wakeups(deps, normalizeConfig({}), () => NOW)
    await place(wakeups)
    const info = [...rows.values()][0]!
    info.status = "paused"

    await wakeups.forget({ sessionID: "ses_1", directory: DIRECTORY })

    expect(rows.size).toBe(0)
    expect(deleted).toEqual(["auto_1"])
    expect(storage.has("wake/ses_1")).toBe(false)
  })
})

describe("Wakeups.cancel", () => {
  test("紧跟失败而来的收尾事件不取消：OpenCode 会在失败后补发收尾，那不算恢复", async () => {
    const { deps, rows } = fake()
    const wakeups = new Wakeups(deps, normalizeConfig({}), () => NOW)
    await place(wakeups)
    await wakeups.cancel({ sessionID: "ses_1", directory: DIRECTORY })
    expect(rows.size).toBe(1)
  })

  test("保留路径也记下失败时间：第二次失败（保留）之后的收尾同样不取消", async () => {
    const { deps, rows } = fake()
    let clock = NOW
    const wakeups = new Wakeups(deps, normalizeConfig({ wakeBufferSeconds: 120 }), () => clock)
    await place(wakeups)
    clock += 10 * 60_000
    await place(wakeups)
    await wakeups.cancel({ sessionID: "ses_1", directory: DIRECTORY })
    expect(rows.size).toBe(1)
  })

  test("过了宽限期（正常收尾、被打断）：删掉尚未触发的任务", async () => {
    const { deps, rows } = fake()
    let clock = NOW
    const wakeups = new Wakeups(deps, normalizeConfig({}), () => clock)
    await place(wakeups)
    clock += DRAIN_GRACE_MS + 1_000
    await wakeups.cancel({ sessionID: "ses_1", directory: DIRECTORY })
    expect(rows.size).toBe(0)
  })

  test("用户暂停的保留，没有任务时什么都不做", async () => {
    const { deps, rows } = fake()
    let clock = NOW
    const wakeups = new Wakeups(deps, normalizeConfig({}), () => clock)
    await wakeups.cancel({ sessionID: "ses_1", directory: DIRECTORY })
    await place(wakeups)
    clock += DRAIN_GRACE_MS + 1_000
    ;[...rows.values()][0]!.status = "paused"
    await wakeups.cancel({ sessionID: "ses_1", directory: DIRECTORY })
    expect(rows.size).toBe(1)
  })
})

describe("重复的任务", () => {
  test("两份实例同时各建了一条：下次处理时只留 id 最小的", async () => {
    const { deps, rows, deleted } = fake()
    const wakeups = new Wakeups(deps, normalizeConfig({ wakeBufferSeconds: 120 }), () => NOW)
    await place(wakeups)
    const [first] = [...rows.values()]
    rows.set("auto_9", { ...first, id: "auto_9" })
    await place(wakeups)
    expect([...rows.keys()]).toEqual(["auto_1"])
    expect(deleted).toEqual(["auto_9"])
  })

  test("建完后发现别的实例已经建了更小 id 的那条：删掉自己刚建的", async () => {
    const { deps, rows, deleted } = fake()
    const create = deps.automation.create.bind(deps.automation)
    let injected = false
    deps.automation.create = (async (input: Parameters<typeof create>[0]) => {
      const created = await create(input)
      if (!injected) {
        injected = true
        rows.set("auto_0", { ...created, id: "auto_0" })
      }
      return created
    }) as typeof deps.automation.create
    const wakeups = new Wakeups(deps, normalizeConfig({ wakeBufferSeconds: 120 }), () => NOW)
    await place(wakeups)
    expect([...rows.keys()]).toEqual(["auto_0"])
    expect(deleted).toEqual(["auto_1"])
  })
})
