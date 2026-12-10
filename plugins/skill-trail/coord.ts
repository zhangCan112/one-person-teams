// 进程内协调器 —— 官方托管服务按工作目录（location）给本插件各建一套实例，所有实例跑在同一个
// 进程、同一个 JS realm 里（2026-12-10 实证：globalThis 上的计数器跨实例、跨热装载代际递增）。
// 需要「全进程只有一份」的东西挂在 globalThis 上：
//   · serial(key, fn)：同一个存储键上的读-改-写串行执行——并行的几个会话同时用到同一个技能时不交错
//     丢更新。
//   · once(id, ttl)：按身份去重。每一次技能加载都有天然身份（用户输入的消息 ID、工具调用 ID、
//     事件 ID）；同一个身份在 ttl 内被任何实例、任何一代再次处理都返回 false——这是「同一条数据
//     只记一次」的第二道闸（第一道是只处理属于本 location 的事件）。
// 宿主若改成每个实例一个隔离的 realm，这里自然退化成每实例一份：第一道闸仍然生效。
export interface Coord {
  /** 同一个键上的临界区串行执行：后到的等前一个结束（成败都算结束）再跑。 */
  serial<T>(key: string, critical: () => Promise<T>): Promise<T>
  /** 第一次见到这个标识返回 true；ttl 毫秒内再见到返回 false。 */
  once(id: string, ttlMs: number): boolean
}

/** 去重表的上限：只在「重复投递」这个场景里有意义，重复总在毫秒到秒级到来，留足余量即可。 */
const SEEN_MAX = 20_000

interface Registry {
  chains: Map<string, Promise<void>>
  seen: Map<string, number>
}

/** 新建一份独立的协调器（测试里用它模拟「同一进程里的若干实例」）。 */
export function createCoord(now: () => number = Date.now): Coord {
  const registry: Registry = { chains: new Map(), seen: new Map() }

  return {
    serial(key, critical) {
      const run = (registry.chains.get(key) ?? Promise.resolve()).then(critical)
      const tail = run.then(
        () => undefined,
        () => undefined,
      )

      registry.chains.set(key, tail)
      void tail.then(() => {
        if (registry.chains.get(key) === tail) registry.chains.delete(key)
      })

      return run
    },
    once(id, ttlMs) {
      const at = now()
      const last = registry.seen.get(id)

      if (last !== undefined && at - last < ttlMs) return false

      if (registry.seen.size >= SEEN_MAX) {
        for (const [key, seenAt] of registry.seen) {
          if (at - seenAt >= ttlMs) registry.seen.delete(key)
        }
        for (const key of registry.seen.keys()) {
          if (registry.seen.size < SEEN_MAX) break
          registry.seen.delete(key)
        }
      }

      registry.seen.set(id, at)

      return true
    },
  }
}

/** 取本插件在当前进程里的那一份协调器。 */
export function coord(pluginID: string): Coord {
  const root = globalThis as unknown as Record<symbol, unknown>
  const key = Symbol.for(`opencode.plugin.coord:${pluginID}`)
  const existing = root[key]

  if (existing) return existing as Coord

  const created = createCoord()

  root[key] = created

  return created
}
