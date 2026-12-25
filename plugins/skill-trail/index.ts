// skill-trail 插件 · server 部件 —— 技能加载的采集面 + 洞察页「技能加载」卡的取数出口。
// 目标只有洞察页：每个技能加载了多少次、失败几次、出现在哪些会话、哪些可见技能从未加载，
//   以及换时间范围（今天/近 7 天/近 30 天）后范围内是多少（按日分桶，见 store.ts）。
//   记录的形状由这几样倒推——每个技能（每个 location）一份累计，写入时加好；不存逐次明细，
//   不扫会话记录（/skill-trail 报告 2026-12-10 退役，为它存的数据一并退役）。
// 采集：每条来源都带天然身份，按身份只记一次（来源与去重见 track.ts 头注）：
//   ① 用户 @：session.inbox.enqueued（载荷带 skills[] 和这条输入的消息 ID）
//   ② 模型调用 skill 工具：tool.execute.before / after（带调用 ID 与 status）
//   ③ session.skill.activated：已废弃的显式装载接口才会发，留作兜底
// 实例：官方托管服务按工作目录（location）各建一套插件实例，共用 storage 和 JS realm。事件订阅
//   会送到全部实例（2026-12-10 实证：同一个事件 7 个实例同毫秒收到），所以事件只处理 location 与
//   本实例一致的；钩子本来就只在会话所属实例触发。
// 纪律：全链 try/catch 降级，采集失败绝不影响会话；探针 SKILL_TRAIL_PROBE=1 写 tmpdir JSONL——
//   console.log 不进 --print-logs，冒烟走探针文件。
import { Plugin } from "@opencode/plugin"
import { appendFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { coord } from "./coord.ts"
import { SkillTrail } from "./rpc.ts"
import { TrailStore, type TrailStoreIO } from "./store.ts"
import { obj, str } from "./trail.ts"
import { SkillTracker } from "./track.ts"

const PROBE_ENV = "SKILL_TRAIL_PROBE"
const PROBE_FILE = "opencode-skill-trail-probe.jsonl"

function probe(entry: Record<string, unknown>): void {
  if (process.env[PROBE_ENV] !== "1") return

  try {
    appendFileSync(join(tmpdir(), PROBE_FILE), JSON.stringify(entry) + "\n", "utf8")
  } catch {
    // 探针失败静默（观测件绝不反噬主流程；Windows 下探针文件被别的进程
    // 独占打开（如编辑器查看中）时 append 会 EBUSY——跳过该行即可）
  }
}

function evTime(ev: unknown): number {
  const direct = obj(obj(ev).time).created
  const nested = obj(obj(obj(ev).data).time).created
  const t = direct ?? nested
  return typeof t === "number" && t > 0 ? t : Date.now()
}

export default Plugin.define({
  id: "skill-trail",
  async setup(ctx: Plugin.Context) {
    const io: TrailStoreIO = {
      get: (key) => ctx.storage?.get?.(key) ?? Promise.resolve(undefined),
      set: (key, value) => ctx.storage?.set?.(key, value) ?? Promise.resolve(),
      remove: (key) => ctx.storage?.remove?.(key) ?? Promise.resolve(),
      scan: (query) => ctx.storage?.scan?.(query) ?? Promise.resolve(undefined),
      probe,
      now: () => Date.now(),
    }
    // 累计按 (技能, location) 分键：键里的 location 取本实例所在的目录，带 workspace 时再接上。
    // 协调器按插件 id 取进程里那一份：所有实例共用。
    const location = ctx?.location
    const scope = [str(location?.directory), str(location?.workspaceID)].filter(Boolean).join("#")
    const coordinator = coord("skill-trail")
    const store = new TrailStore(io, scope, coordinator)
    const tracker = new SkillTracker(store, coordinator)
    void store.prune() // 启动清理（fire-and-forget）：旧账定型、删旧明细

    /** skill.list 的形态兼容收窄：数组 / {data} / {skills}（实证未定，探针兜底——空/异常清单时
     *  记录实际形态）；失败返回空清单（未触发判定失效，不拦聚合） */
    async function listAvailableSkills(): Promise<Array<{ id: string; name?: string }>> {
      let available: Array<{ id: string; name?: string }> = []
      try {
        const res: unknown = await ctx?.skill?.list?.()
        const viaData = obj(res).data
        const viaSkills = obj(res).skills
        const list = Array.isArray(res) ? res
          : Array.isArray(viaData) ? viaData
          : Array.isArray(viaSkills) ? viaSkills
          : undefined
        if (list === undefined) {
          probe({
            hook: "report.skills.unrecognized",
            type: res === null ? "null" : typeof res,
            keys: res && typeof res === "object" ? Object.keys(res).slice(0, 12) : [],
          })
        }
        available = (list ?? [])
          .map((s) => {
            const sv = obj(s)
            return { id: str(sv.id), name: typeof sv.name === "string" ? sv.name : undefined }
          })
          .filter((s) => s.id !== "")
      } catch (e) {
        probe({ hook: "skills.list.failed", message: e instanceof Error ? e.message : String(e) })
      }
      return available
    }

    /** 事件只处理属于本 location 的会话：事件订阅会送到全部实例，location 一致的只有一个。 */
    function owns(ev: unknown): boolean {
      const eventLocation = obj(obj(ev).location)

      return (
        str(eventLocation.directory) === str(location?.directory) &&
        (str(eventLocation.workspaceID) || null) === (str(location?.workspaceID) || null)
      )
    }

    // ① 模型调用 skill 工具（钩子：只在会话所属的实例触发）
    try {
      await ctx?.tool?.hook?.("execute.before", (input) => {
        try {
          if (input?.tool !== "skill") return
          const callID = typeof input.id === "string" ? input.id : undefined
          const skillID = str(obj(input.input).id)
          tracker.toolStart(str(input.sessionID), callID, skillID, evTime(input))
          probe({ hook: "tool.before", sessionID: str(input.sessionID), skillID, agent: input.agent })
        } catch {
          // 降级：采集失败不影响工具执行
        }
      })
      await ctx?.tool?.hook?.("execute.after", (input) => {
        try {
          if (input?.tool !== "skill" || (input?.status !== "completed" && input?.status !== "error")) return
          const callID = typeof input.id === "string" ? input.id : undefined
          tracker.toolEnd(str(input.sessionID), callID, str(obj(input.input).id), input.status, evTime(input))
          probe({ hook: "tool.after", sessionID: str(input.sessionID), skillID: str(obj(input.input).id), status: input.status })
        } catch {
          // 降级
        }
      })
    } catch {
      // 钩子注册失败：采集面缺席，不反噬插件装载
    }

    // ② 用户 @、回合边界、兜底事件（事件订阅：只处理属于本 location 的）
    let cleanup: (() => void) | undefined
    try {
      const controller = new AbortController()
      void (async () => {
        try {
          const stream = ctx?.event?.subscribe?.({
            types: [
              "session.inbox.enqueued",
              "session.inbox.delivered",
              "session.skill.activated",
              "session.execution.succeeded",
              "session.execution.failed",
              "session.execution.interrupted",
              "session.deleted",
            ],
            signal: controller.signal,
          })
          if (!stream) return
          for await (const ev of stream) {
            try {
              const v = obj(ev) // 事件载荷按不可信数据处理（obj 收口，不直达属性）
              const d = obj(v.data)
              const sessionID = str(d.sessionID)
              if (v.type === "session.deleted") {
                if (sessionID) void store.forgetSessionReferences(sessionID)
                continue
              }
              if (!owns(ev)) continue
              if (v.type === "session.inbox.enqueued") {
                const item = obj(d.item)
                if (item.type !== "user") continue
                const payload = obj(item.payload)
                const skills = (Array.isArray(payload.skills) ? payload.skills : []).map((s) => str(obj(s).id))
                tracker.mention(sessionID, str(d.inboxID), skills, evTime(ev))
                probe({ hook: "mention", sessionID, skills })
              } else if (v.type === "session.inbox.delivered") {
                tracker.delivered(str(d.inboxID))
              } else if (v.type === "session.skill.activated") {
                tracker.activated(str(v.id), sessionID, str(d.id), evTime(ev))
                probe({ hook: "skill.activated", sessionID, skillID: str(d.id) })
              } else {
                tracker.turnEnd(sessionID)
              }
            } catch {
              // 单事件失败不影响后续
            }
          }
        } catch {
          // 订阅循环异常不影响主流程
        }
      })()
      cleanup = () => controller.abort()
    } catch {
      // event.subscribe 不可用：静默降级
    }

    // ③ RPC 出口：summary 给洞察页「技能加载」卡（契约见 rpc.ts，两端共用）。
    //    落在哪个实例上不一定——取数走 storage，任何实例都报得出全部技能；名称从可见技能清单现查。
    //    input.from 是洞察页选的时间范围起点：给了报范围内口径（按日分桶），缺省终身口径。
    //    处理器返回前 JSON 过一遍：optional 字段在 wire 上本就不存在，免校验面歧义。
    try {
      const registration = await ctx?.rpc?.register?.(SkillTrail, {
        summary: async (input) => {
          // 载荷按不可信数据收窄（契约是 JSON Schema，两端都拿不到静态类型）。
          const raw = obj(input)
          const from = typeof raw.from === "number" && Number.isFinite(raw.from) && raw.from > 0 ? raw.from : undefined
          const summary = await store.summary(await listAvailableSkills(), from)
          const wire: unknown = JSON.parse(
            JSON.stringify({
              generatedAt: summary.generatedAt,
              since: summary.since,
              availableCount: summary.availableCount,
              skills: summary.skills.map((row) => ({
                skillID: row.skillID,
                ...(row.name ? { name: row.name } : {}),
                total: row.total,
                errors: row.errors,
                sessionIDs: row.sessionIDs,
              })),
              unused: summary.unused,
            }),
          )

          return wire
        },
      })
      const prevCleanup = cleanup
      cleanup = () => {
        prevCleanup?.()
        try {
          void registration?.dispose?.()
        } catch {
          // 注销失败静默
        }
      }
    } catch {
      // RPC 注册失败：出口缺席，采集面不受影响
      probe({ hook: "rpc.register.failed" })
    }

    return () => {
      try {
        cleanup?.()
      } catch {
        // 清理失败静默
      }
    }
  },
})
