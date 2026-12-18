import { expect, test } from "bun:test"
import type { PluginInfo } from "@opencode/client/promise"
import { createWebPluginBridge, type WebBridgeSource } from "./web-bridge"

const plugin = (id: string): PluginInfo => ({
  id,
  source: { type: "local", path: `/plugins/${id}` },
  features: { server: true, gui: true },
  state: { status: "active" },
})

function source(input: {
  plugins: PluginInfo[]
  gui: (input: { id: string }) => Promise<unknown>
}): WebBridgeSource {
  return {
    sdk: {
      api: {
        plugin: {
          list: async () => ({ location: { directory: "/project" }, data: input.plugins }),
          gui: input.gui,
        },
      },
      event: { on: () => () => {} },
    } as unknown as WebBridgeSource["sdk"],
  }
}

test("a server Psychoscript GUI descriptor is reported as unsupported legacy shape, not passed through as undefined code", async () => {
  const bridge = createWebPluginBridge()
  bridge.attach(
    source({
      plugins: [plugin("psycho")],
      gui: async () => ({
        data: { directory: "/plugins/psycho", manifest: "/plugins/psycho/plugin.toml", revision: "rev-1", options: {} },
      }),
    }),
  )

  const guis = await bridge.pluginGuis()

  expect(guis.plugins).toHaveLength(1)
  expect(guis.plugins[0]?.revision).toBe("rev-1")
  expect(guis.plugins[0]?.code).toContain("only runs legacy CommonJS GUI bundles")
})

test("a legacy code bundle from the server still passes through", async () => {
  const bridge = createWebPluginBridge()
  bridge.attach(
    source({
      plugins: [plugin("legacy")],
      gui: async () => ({ data: { code: "exports.default = {}", revision: "rev-0", options: { flag: true } } }),
    }),
  )

  const guis = await bridge.pluginGuis()

  expect(guis.plugins).toEqual([
    { id: "legacy", revision: "rev-0", code: "exports.default = {}", options: { flag: true } },
  ])
})
