// 进程内协调器 —— 官方托管服务按工作目录（location）给本插件各建一套实例，所有实例跑在同一个
// 进程、同一个 JS realm 里（2026-12-10 实证：globalThis 上的计数器跨实例、跨热装载代际递增）。
// 需要「全进程只有一份」的东西挂在 globalThis 上：
//   · serial(key, fn)：同一个存储键上的读-改-写串行执行——多个实例同时写（启动清理与正常入账撞上、
//     并行会话各记各的步）不会交错丢更新。
//   · shared：跨实例、跨重载存活的键值表。token-meter 用它放「挂起计量」。
// 宿主若改成每个实例一个隔离的 realm，这里自然退化成每实例一份：仍然正确，只是各管各的。
export interface Coord {
  /** 进程级键值表（跨实例、跨热装载存活）。 */
  readonly shared: Map<string, unknown>
  /** 同一个键上的临界区串行执行：后到的等前一个结束（成败都算结束）再跑。 */
  serial<T>(key: string, critical: () => Promise<T>): Promise<T>
}

interface Registry {
  chains: Map<string, Promise<void>>
  shared: Map<string, unknown>
}

/** 新建一份独立的协调器（测试里用它模拟「同一进程里的若干实例」）。 */
export function createCoord(): Coord {
  const registry: Registry = { chains: new Map(), shared: new Map() }

  return {
    shared: registry.shared,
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
