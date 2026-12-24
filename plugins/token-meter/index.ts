// token-meter 插件 · server 部件 —— 按用途的词元归因（洞察页「词元去向」取数路）。
// 采集两路（钩子载荷形状 2026-12-10 用诊断插件实证，见 docs/adr/0003 修订）：
//   ① ctx.session.hook("context")——每次 agent 主循环请求发出前，结构化上下文。载荷里的
//      messages 是「模型消息」（role + content 部件），不是会话记录的 type/text 形状：
//      user（真实输入；metadata.instruction 标记的是指令文件注入）/ assistant（reasoning
//      回放、text 回显、tool-call、tool-result）/ tool（tool-result，name=skill 的是技能注入）；
//      system 分段、tools 定义照旧。compaction/title/generate 有各自独立钩子，不会混入本钩子。
//   ② ctx.event.subscribe("session.step.ended" / "session.step.failed")——一步=一次请求，
//      载荷带 tokens 真值（input/output/reasoning/cache）。
// 计量：prompt 总量（input+cacheRead+cacheWrite 真值）按各类别字符占比摊分；思考分两股账
//   （回放摊分=估算、生成真值=usage），存储分键、展示合并；模型回复取 usage 真值。字符占比
//   跨语言/JSON 有畸变——总量真值、比例估算，界面文案要标注（见 GLOSSARY「计量模型」）。
// 配对：context 钩子把计量按会话挂起（覆盖式），step 事件取走即配对入账。挂起的计量挂在进程级
//   键值表上（coord.shared），重载不丢；取走即删——同一个 step 事件被多个实例收到也只入账一次。
// 实例：官方托管服务按工作目录（location）各建一套插件实例、共用 storage 和 JS realm。事件订阅
//   送到全部实例，钩子只在会话所属的实例触发。取数走 storage，读写纪律见 store.ts 头注「多实例」。
// 记录的形状由洞察页要什么倒推：每个会话一份用途累计、每个 location 一份终身累计，都是写时
//   加好的数；不存逐步记录（没有谁读它），所以也没有「每会话最多几步」「最多留几个会话」的上限。
// 纪律：全链 try/catch 降级，采集失败绝不影响会话；探针 SKILL_TRAIL_PROBE 同款——
//   TOKEN_METER_PROBE=1 写 tmpdir JSONL。
import { Plugin } from "@opencode/plugin"
import { appendFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { TokenMeter } from "./rpc.ts"
import { coord } from "./coord.ts"
import { measureContext, str, sumChars } from "./meter.ts"
import { TokenStore, type TokenStoreIO } from "./store.ts"

const PROBE_ENV = "TOKEN_METER_PROBE"
const PROBE_FILE = "opencode-token-meter-probe.jsonl"

function probe(entry: Record<string, unknown>): void {
  if (process.env[PROBE_ENV] !== "1") return

  try {
    appendFileSync(join(tmpdir(), PROBE_FILE), JSON.stringify(entry) + "\n", "utf8")
  } catch {
    // 探针失败静默（观测件绝不反噬主流程）
  }
}

export default Plugin.define({
  id: "token-meter",
  async setup(ctx: Plugin.Context) {
    const io: TokenStoreIO = {
      get: (key) => ctx.storage?.get?.(key) ?? Promise.resolve(undefined),
      set: (key, value) => ctx.storage?.set?.(key, value) ?? Promise.resolve(),
      remove: (key) => ctx.storage?.remove?.(key) ?? Promise.resolve(),
      scan: (query) => ctx.storage?.scan?.(query) ?? Promise.resolve(undefined),
      probe,
      now: () => Date.now(),
    }
    // 终身累计按 location 分桶（见 store.ts 头注）：桶键取本实例所在的目录，带 workspace 时再接上。
    // 协调器按插件 id 取进程里那一份：所有实例共用。
    const location = ctx?.location
    const scope = [str(location?.directory), str(location?.workspaceID)].filter(Boolean).join("#")
    const store = new TokenStore(io, scope, coord("token-meter"))
    void store.prune() // 启动清理（fire-and-forget）：把旧版的逐步记录折成会话累计
    let registration: { readonly dispose: () => Promise<void> } | undefined

    // ① 主采集：每次请求发出前量一次分部字符（防御式 ?. ——钩子缺席只少采集面）
    try {
      await ctx?.session?.hook?.("context", (input) => {
        try {
          const payload = (input ?? {}) as { sessionID?: unknown; model?: unknown }

          const sessionID = str(payload.sessionID)
          const modelRef = (payload.model ?? {}) as { id?: unknown }
          const model = str(modelRef.id) || undefined
          const measure = measureContext(input)
          const total = sumChars(measure.chars)

          store.holdMeasure(sessionID, measure.chars, model)
          probe({ hook: "context", sessionID, model, charsTotal: total })
        } catch {
          // 降级：计量失败不影响请求
        }
      })
    } catch {
      // 钩子注册失败：采集面缺席，不反噬插件装载
      probe({ hook: "context.register.failed" })
    }

    // ② 真值锚：步结束（含失败）事件的 tokens 与挂起计量配对入账。
    //    事件订阅会送到全部 location 的实例（2026-12-10 实证：同一个事件 7 个实例同毫秒收到），
    //    不必按 location 过滤——挂起计量只有一份，谁先取到谁入账，其余实例取不到就不动。
    let cleanup: (() => void) | undefined
    try {
      const controller = new AbortController()
      void (async () => {
        try {
          const stream = ctx?.event?.subscribe?.({
            types: ["session.step.ended", "session.step.failed", "session.deleted"],
            signal: controller.signal,
          })

          if (!stream) return

          for await (const ev of stream) {
            try {
              const eventType = (ev as { type?: unknown })?.type
              const data = (ev as { data?: unknown })?.data as { sessionID?: unknown; assistantMessageID?: unknown; tokens?: unknown } | undefined
              const sessionID = str(data?.sessionID)

              if (eventType === "session.deleted") {
                await store.forgetSession(sessionID)
                probe({ hook: "session.deleted", sessionID })
                continue
              }

              const messageID = str(data?.assistantMessageID)
              const ok = store.commitStep(sessionID, messageID, data?.tokens)
              probe({ hook: "step", sessionID, messageID, committed: ok })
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
      probe({ hook: "event.subscribe.failed" })
    }

    // ③ RPC 出口：summary 暴露按用途的终身归因（契约见 rpc.ts，两端共用）。
    //    官方托管服务按工作目录各建一套插件实例、共用 storage，这次调用落在哪个实例上不一定——
    //    所以取数走 storage（store.summary），任何实例都报得出全部会话。
    //    JSON 过一遍再返回：optional 字段在 wire 上本就不存在，免校验面歧义。
    try {
      registration = await ctx?.rpc?.register?.(TokenMeter, {
        summary: async () => {
          const summary = await store.summary()
          const wire: unknown = JSON.parse(JSON.stringify(summary))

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
