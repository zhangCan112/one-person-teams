import { createEffect } from "solid-js"
import type { PluginOptions } from "@opencode/plugin/gui"
import type { PluginInfo } from "@opencode/client/promise"
import { pluginIdAvailable, shipsPluginGui, type Bridge, type BridgeMessage, type Installed } from "@opencode/plugin/gui/host"
import { useGlobal } from "@/runtime/server/runtime"
import { ServerConnection, useServers } from "@/runtime/server/registry"
import type { ServerCtx } from "@/runtime/server/runtime"
import { usePlatform } from "@/runtime/platform/platform"
import { bundledPluginGuis } from "./bundled-guis"
import { builtins } from "./builtins"
import { createWebBridgeState, transitionWebBridge, type WebBridgeEffect, type WebBridgeEvent } from "./web-bridge-machine"

type LegacyGuiBundle = {
  readonly revision: string
  readonly options: PluginOptions
  readonly code: string
}

function failedGui(revision: string, message: string): LegacyGuiBundle {
  return { revision, options: {}, code: `throw new Error(${JSON.stringify(message)})` }
}

function legacyGuiBundle(bundle: unknown): LegacyGuiBundle | undefined {
  if (typeof bundle !== "object" || bundle === null) return
  const candidate = bundle as { revision?: unknown; options?: unknown; code?: unknown }
  if (typeof candidate.code !== "string") return
  return {
    revision: typeof candidate.revision === "string" ? candidate.revision : "legacy",
    options:
      typeof candidate.options === "object" && candidate.options !== null ? (candidate.options as PluginOptions) : {},
    code: candidate.code,
  }
}

function bundledRevision(code: string) {
  let hash = 2166136261
  for (let index = 0; index < code.length; index++) {
    hash ^= code.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return `${code.length.toString(36)}-${(hash >>> 0).toString(36)}`
}

/** What the bridge reads of the built-in server: its API client and event stream. */
export type WebBridgeSource = Pick<ServerCtx, "sdk">

/**
 * The web's plugin bridge. The desktop's comes from main, which reads the plugin bundles itself; the web has no main, so
 * this one asks the built-in server's public API: `GET /api/plugin` lists the plugins and `GET /api/plugin/gui` gives a
 * plugin's GUI bundle (ADR 0002). Our bundled plugins' legacy GUI bundles are built into the Web UI instead, because
 * OpenCode 2.6.0 stopped serving legacy `./gui-experimental` code from the server. Main-process capabilities (Ipc calls,
 * embeds, the native menu) are not provided.
 */
export type WebPluginBridge = Bridge & {
  /** The window attaches the built-in server's controller here; nothing loads until it does. */
  attach(source: WebBridgeSource | undefined): void
}

export function isWebPluginBridge(bridge: Bridge | undefined): bridge is WebPluginBridge {
  return !!bridge && "attach" in bridge
}

export function createWebPluginBridge(): WebPluginBridge {
  const listeners = new Set<(message: BridgeMessage) => void>()
  let source: WebBridgeSource | undefined
  let machine = { state: createWebBridgeState() }
  let stopEvents: (() => void) | undefined

  const dispatch = (event: WebBridgeEvent) => {
    const next = transitionWebBridge(machine.state, event)

    machine.state = next.state
    next.effects.forEach(run)
  }

  // One refresh at a time; the machine queues a request that arrives meanwhile.
  const run = async (effect: WebBridgeEffect) => {
    if (effect.type !== "refresh") return

    try {
      const read = await list()

      listeners.forEach((listener) => listener({ type: "installed", list: read.installed }))
      listeners.forEach((listener) => listener({ type: "pluginGuis", plugins: read.plugins, reserved: read.reserved }))
    } catch (cause) {
      console.error("[plugin] failed to read the server's plugins", cause)
    } finally {
      dispatch({ type: "settled" })
    }
  }

  const api = () => {
    if (!source) throw new Error("The built-in server is not connected")

    return source.sdk.api
  }

  /** The server's plugins as the host lists them: the app's built-ins, then the server's own plugins. */
  const list = async () => {
    const { data } = await api().plugin.list()
    const plugins = []
    const reserved = []

    for (const plugin of data) {
      if (!plugin.id) continue

      const bundled =
        plugin.source.type !== "builtin" && plugin.state.status === "active"
          ? bundledPluginGuis[plugin.id]
          : undefined
      if (!bundled && !shipsPluginGui(plugin)) continue

      if (!pluginIdAvailable(plugin.id, builtins)) {
        reserved.push(plugin.id)
        continue
      }

      // A bundle that is missing or fails to evaluate still reaches the window as one that fails to evaluate:
      // Extensions › Plugins then reports the plugin, and the other plugins load.
      const bundle = bundled
        ? await bundled().then(
            (code): LegacyGuiBundle => ({ revision: bundledRevision(code), options: {}, code }),
            (cause: unknown) =>
              failedGui("failed", `This Web UI could not load the bundled GUI for ${plugin.id}: ${String(cause)}`),
          )
        : await api()
            .plugin.gui({ id: plugin.id })
            .then(
              (output): LegacyGuiBundle => {
                const legacy = legacyGuiBundle(output.data)
                if (legacy) return legacy
                const revision =
                  typeof output.data === "object" &&
                  output.data !== null &&
                  "revision" in output.data &&
                  typeof output.data.revision === "string"
                    ? output.data.revision
                    : "unsupported"
                return failedGui(
                  revision,
                  `This Web UI only runs legacy CommonJS GUI bundles; ${plugin.id} exposes a Psychoscript GUI.`,
                )
              },
              (cause: unknown) =>
                failedGui("failed", `The server did not provide this plugin's GUI bundle: ${String(cause)}`),
            )

      plugins.push({ id: plugin.id, revision: bundle.revision, code: bundle.code, options: bundle.options })
    }

    const error = (state: PluginInfo["state"]) => (state.status === "failed" ? state.error : undefined)

    const installed: Installed[] = [
      ...builtins.map((definition) => ({ id: definition.id, builtin: true, enabled: true })),
      ...data.flatMap((plugin) =>
        plugin.id && plugin.source.type !== "builtin"
          ? [
              {
                id: plugin.id,
                builtin: false,
                enabled: true,
                server: plugin.features.server,
                tui: plugin.features.tui,
                error: error(plugin.state),
              },
            ]
          : [],
      ),
    ]

    return { plugins, reserved, installed }
  }

  return {
    attach(next) {
      if (next === source) return

      stopEvents?.()
      stopEvents = undefined
      source = next

      if (!next) return

      // The server reloads a plugin itself when its files change and says so in `plugin.updated`; listing again is
      // cheap, and the machine coalesces a burst of events into one refresh.
      stopEvents = next.sdk.event.on("plugin.updated", () => dispatch({ type: "requested" }))
      dispatch({ type: "requested" })
    },
    packaged: false,
    call: () => Promise.reject(new Error("Plugin main-process calls are not available on the web")),
    subscribe: async () => ({ available: false }),
    on(listener) {
      listeners.add(listener)

      return () => {
        listeners.delete(listener)
      }
    },
    embed: () => {},
    capture: async () => undefined,
    runMenubarItem: () => {},
    configure: () => {},
    async pluginGuis() {
      const read = await list()

      return { plugins: read.plugins, reserved: read.reserved }
    },
    manager: {
      list: async () => (await list()).installed,
      // The server's public API has no enable or disable; a plugin is turned off in `plugins` in opencode.json.
      enable: () => Promise.reject(new Error("Plugin switches are not available on the web")),
      disable: () => Promise.reject(new Error("Plugin switches are not available on the web")),
      reload: async () => {},
    },
  }
}

/** Attaches the web bridge to the built-in server's controller, so it reads plugins once that server is reachable. */
export function WebPluginBridgeSource() {
  const global = useGlobal()
  const servers = useServers()
  const bridge = usePlatform().plugins

  if (!isWebPluginBridge(bridge)) return null

  createEffect(() => {
    // The app's own server: the desktop sidecar, or on the web the server that served the app.
    const conn = servers.list.find((conn) => servers.current(conn))

    bridge.attach(conn ? global.serverCtx(ServerConnection.key(conn)) : undefined)
  })

  return null
}
