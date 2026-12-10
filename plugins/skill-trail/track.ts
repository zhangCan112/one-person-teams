// skill-trail 采集逻辑 —— 每一次技能加载都有天然身份，按身份只记一次。
// 三条来源（2026-12-10 在官方 OpenCode 2.4.2 上实测的载荷）：
//   ① 用户 @：session.inbox.enqueued——data.item.payload.skills[] 带 {id,name,text}，data.inboxID 是
//      这条输入的消息 ID。身份 = 消息 ID + 技能 id。
//   ② 模型调用：tool.execute.before / after（tool === "skill"）——input.id 是工具调用 ID，after 带
//      status。身份 = 调用 ID。
//   ③ session.skill.activated——只由已废弃的显式装载接口发射，留作兜底。身份 = 事件 ID。
// 「只记一次」两道闸：
//   · 调用方只把属于本 location 的事件交进来（事件订阅会送到全部实例，钩子本来就只在会话所属实例触发）；
//   · 这里按身份经 coord.once 去重——同一个身份被任何实例、任何一代重复处理都不再记。
// 同一回合里「用户 @ 了某技能，模型随即又调用它」算一次加载（与旧版口径一致）：@ 入账后把这个技能
//   记进该会话的「本回合已加载」，回合内模型的同一技能调用不再记；回合结束清掉。
// 不存逐次明细、不扫会话记录：洞察页要的是每个技能的合计，合计由 TrailStore 在写入时加好。
import type { Coord } from "./coord.ts"
import type { TrailStore } from "./store.ts"

/** 身份去重的窗口：重复投递总在毫秒到秒级到来，这里留足余量。 */
const DEDUPE_TTL_MS = 10 * 60_000
/** 「本回合已加载」的有效期：回合结束事件万一丢了，过了这么久就不再吞掉模型的调用。 */
const TURN_MAX_MS = 15 * 60_000
/** 内存里等配对的表的上限（防事件丢了之后无限长）。 */
const TABLE_MAX = 500

export class SkillTracker {
  readonly #store: TrailStore
  readonly #coord: Coord
  readonly #ttlMs: number
  readonly #turnMaxMs: number
  readonly #now: () => number
  #staged = new Map<string, { sessionID: string; skills: string[] }>() // inboxID → 已入账的 @（等交付）
  #loaded = new Map<string, Map<string, number>>() // sessionID → 本回合已加载的技能 → 时刻
  #calls = new Map<string, string>() // 工具调用身份 → 技能 id（等 after 回填失败数）

  constructor(store: TrailStore, coordinator: Coord, options?: { ttlMs?: number; turnMaxMs?: number; now?: () => number }) {
    this.#store = store
    this.#coord = coordinator
    this.#ttlMs = options?.ttlMs ?? DEDUPE_TTL_MS
    this.#turnMaxMs = options?.turnMaxMs ?? TURN_MAX_MS
    this.#now = options?.now ?? Date.now
  }

  /** 用户输入入队：带 @ 的每个技能各记一次加载。 */
  mention(sessionID: string, inboxID: string, skills: readonly string[], at: number): void {
    if (!sessionID || !inboxID) return

    const recorded: string[] = []

    for (const skillID of new Set(skills)) {
      if (!skillID) continue

      // 同一条输入被重复投递：只记第一次
      if (!this.#coord.once(`u:${inboxID}:${skillID}`, this.#ttlMs)) continue

      void this.#store.record(skillID, sessionID, at)
      recorded.push(skillID)
    }

    if (recorded.length === 0) return

    this.#cap(this.#staged)
    this.#staged.set(inboxID, { sessionID, skills: recorded })
  }

  /** 这条输入交给了会话（开始一个回合）：它带的 @ 从现在起算「本回合已加载」。 */
  delivered(inboxID: string): void {
    const staged = this.#staged.get(inboxID)

    if (!staged) return

    this.#staged.delete(inboxID)

    const loaded = this.#loaded.get(staged.sessionID) ?? new Map<string, number>()

    for (const skillID of staged.skills) loaded.set(skillID, this.#now())

    this.#loaded.set(staged.sessionID, loaded)
  }

  /** 模型开始调用 skill 工具。 */
  toolStart(sessionID: string, callID: string | undefined, skillID: string, at: number): void {
    if (!skillID) return

    const key = callID ? `c:${callID}` : `c:${sessionID}:${skillID}:${at}`

    if (!this.#coord.once(key, this.#ttlMs)) return

    this.#cap(this.#calls)
    this.#calls.set(key, skillID)

    // 用户这一回合刚 @ 过它：算同一次加载
    if (this.#consume(sessionID, skillID)) return

    void this.#store.record(skillID, sessionID, at)
  }

  /** 模型的 skill 工具调用结束：失败的记一次。 */
  toolEnd(sessionID: string, callID: string | undefined, skillID: string, status: unknown, at: number): void {
    const key = callID ? `c:${callID}` : undefined
    const skill = (key !== undefined ? this.#calls.get(key) : undefined) ?? skillID

    if (key !== undefined) this.#calls.delete(key)

    if (status !== "error" || !skill) return

    // 没有调用 ID 时身份退化为「会话 + 技能 + 时刻」
    if (this.#coord.once(`e:${key ?? `${sessionID}:${skill}:${at}`}`, this.#ttlMs)) void this.#store.fail(skill)
  }

  /** 兜底来源：session.skill.activated（已废弃的显式装载接口才会发）。 */
  activated(eventID: string | undefined, sessionID: string, skillID: string, at: number): void {
    if (!skillID) return

    if (!this.#coord.once(`a:${eventID ?? `${sessionID}:${skillID}:${at}`}`, this.#ttlMs)) return

    if (this.#consume(sessionID, skillID)) return

    void this.#store.record(skillID, sessionID, at)
  }

  /** 回合结束：清掉「本回合已加载」。 */
  turnEnd(sessionID: string): void {
    this.#loaded.delete(sessionID)
    this.#cap(this.#loaded)
  }

  /** 这个会话本回合已经（由用户的 @）加载过该技能：是则消费掉并返回 true。 */
  #consume(sessionID: string, skillID: string): boolean {
    const loaded = this.#loaded.get(sessionID)
    const at = loaded?.get(skillID)

    if (at === undefined) return false

    loaded!.delete(skillID)

    return this.#now() - at <= this.#turnMaxMs
  }

  /** 表长了就丢最旧的。 */
  #cap(table: Map<string, unknown>): void {
    for (const oldest of table.keys()) {
      if (table.size < TABLE_MAX) return

      table.delete(oldest)
    }
  }
}
