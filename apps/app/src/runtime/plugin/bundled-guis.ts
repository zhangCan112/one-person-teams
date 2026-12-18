/**
 * Our own bundled server plugins' legacy CommonJS GUI bundles, built into the Web UI at build time.
 *
 * Official OpenCode 2.6.0 moved GUI plugins to Psychoscript (`./gui-experimental` manifest + sidecar) and stopped
 * serving legacy `./gui-experimental` code from `GET /api/plugin/gui`. This Web UI still runs the SolidJS GUI plugin
 * host, so its own bundled plugins load their bundles directly instead of asking the server for code.
 */
export const bundledPluginGuis: Readonly<Record<string, () => Promise<string>>> = {
  "staged-goals": () =>
    import("../../../../../plugins/staged-goals/dist/gui-experimental.cjs?raw").then((module) => module.default),
}
