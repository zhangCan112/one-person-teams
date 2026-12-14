// 进程内协调器：托管服务按 location 各建一套插件实例、共用 storage 和同一个 JS realm（ADR 0003）。
// 这里提供跨实例、跨热重载共享的键值表，以及按键串行化读-改-写的临界区。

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
