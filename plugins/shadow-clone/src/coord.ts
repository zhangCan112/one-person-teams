// 进程内协调器：托管服务按 location 各建一套插件实例，同一进程共享 JS realm 和 globalThis。
// 每个根会话的读-改-写用 serial 串行；事件去重、启动状态与 waiter 表可挂在 shared 上跨热装载存活。

export interface Coord {
  readonly shared: Map<string, unknown>
  serial<T>(key: string, critical: () => Promise<T>): Promise<T>
}

interface Registry {
  chains: Map<string, Promise<void>>
  shared: Map<string, unknown>
}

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

export function coord(pluginID: string): Coord {
  const root = globalThis as unknown as Record<symbol, unknown>
  const key = Symbol.for(`opencode.plugin.coord:${pluginID}`)
  const existing = root[key]
  if (existing) return existing as Coord

  const created = createCoord()
  root[key] = created
  return created
}
