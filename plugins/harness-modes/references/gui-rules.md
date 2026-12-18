# GUI plugins: rules and limits

A condensed version for third-party plugin authors. The exact meaning of every field is decided by the comments in the `.d.ts` files under `node_modules/@opencode/plugin` in the plugin's directory; this file records only what those comments do not say but that breaks the plugin when done wrong. The starting template is at `templates/page-plugin/`.

## Directory and build

- `package.json` needs a `name`, and `./gui-experimental` must point at the compiled output: `"exports": { "./gui-experimental": "./dist/gui-experimental.cjs" }`.
- The source entry defaults to `src/gui.tsx`, which exports `Plugin.define({ i18n, setup })` by default, with `Plugin` imported from `@opencode/plugin/gui`.
- Compile with the official build plugin. The whole `vite.config.ts` is:

  ```ts
  import { defineConfig } from "vite"
  import { gui } from "@opencode/plugin/gui/vite"

  export default defineConfig({ plugins: [gui()] })
  ```

- The output must be **one** precompiled CommonJS file. Never point `./gui-experimental` at `.ts`, `.tsx`, or an ES module; the UI will not compile it for you.
- After changing source, run `npm run build` again. The managed service notices the changed output and reloads it automatically; no restart.
- Put `@opencode/plugin` in `dependencies` (the same version as the user's installed One Person Teams), and `vite`, `vite-plugin-solid`, `solid-js`, `typescript` in dev dependencies.

## Only the modules the host provides

The output may `require` only the packages below — the build plugin keeps them external, and every other dependency is bundled into the output:

- `@opencode/plugin/gui`, `@opencode/plugin/gui/main`, `@opencode/plugin/gui/file`, `@opencode/plugin/gui/review`, `@opencode/plugin/gui/browser`
- `@opencode/plugin/rpc`, `@opencode/schema/rpc`
- `@opencode/client`, `@opencode/client/effect`, `@opencode/client/solid`
- `solid-js`, `solid-js/web`, `solid-js/store`
- `effect`

Importing any other subpath of `effect`, `solid-js`, or `@opencode` fails the build. Never import `@opencode/plugin/gui/host`, `gui/builtin`, or `gui/updater`: those three are reserved for One Person Teams's own built-in plugins.

## What can be registered

Everything goes through `ctx.add(registry, entry)`: panels `Panel` (`region: "side"` is a sidebar tab, `region: "main"` is a full page in the top tab strip), commands `Command`, menu items `MenuItem`, settings pages `SettingsPage`, title bar items `TitlebarItem`, composer pills `ComposerPill` above the input box, code block renderers `CodeBlock` with their actions `CodeBlockAction`, UI slots `Slot`, styles `Style`, themes `Theme`, file viewers `FileViewer`, server connections `Server`, and link handlers `LinkHandler`.

- To share a capability between plugins, use `Contract`: the provider side calls `ctx.provide`, the consumer side calls `ctx.use(token)`.
- A plugin's id must not equal a built-in plugin's id, must not have one as a prefix or be one's prefix, and must not fall under `opencode`. The built-in plugin ids: `context`, `btw`, `debug`, `terminal`, `file`, `review`, `details`, `updater`, `microsoft-office`, `sources`, `goal`, `trajectory`, `shadow-clone`.

## Hard rules for the code

- **`setup` must be synchronous.** Put asynchronous work in components, using the SDK's helpers such as `createKeyed` and `createLatest`; after every `await`, check first whether `ctx.signal` is already aborted.
- **No state at module top level.** Keep state inside `setup` or inside components.
- **Clean up what you start.** Timers, event listeners, and subscriptions are closed in the cleanup function `setup` returns, or in Solid's `onCleanup`. Anything registered through `ctx` is removed automatically together with the plugin.
- **Use only the components in `ctx.ui.*` and the icons in `ctx.icons`.** Never import One Person Teams's internal packages. Write styles as CSS files, import them with `?inline`, and hand them over with `ctx.add(Style, css)`.
- **Never call `crypto.randomUUID()` directly.** The UI may be opened over plain HTTP on a LAN, where that function does not exist. Use `createUniqueId()` from `solid-js`.
- **`ctx.use(token)` may not be ready yet.** It has two states, "loading" and "unavailable", and every user action that touches it must handle both: show an unavailable notice; never silently do nothing, and never spin forever.
- **Declare storage to persist state.** Declare it with `Store.global` or `Store.session`, register it in `Plugin.define`'s `stores`, and read and write it through `ctx.storage.store`; never write `localStorage` directly.

## Multiple languages

- User-facing copy lives in `Plugin.define`'s `i18n`, and **every language is inlined in the package** — never a dynamic `import()`. `en` is required; keys missing in another language fall back to English.
- Fetch copy with `ctx.t("key")`, and use `ctx.plural` when counts are involved. Never hard-code user-facing English in code.
- Titles and anything else the host caches must be a function or a getter (`get title() { return ctx.t("…") }`), or they will not update after a language switch.

## What cannot be done in One Person Teams's Web UI

The Web UI has no desktop main process. The following are unavailable here; design around them:

- The plugin's `main` part does not run, and every main-process call (anything related to `ctx.main`) fails outright. Put logic that needs to stay resident or use system capabilities into the server half.
- Native embedded views and a native menu bar are not provided.
- The plugin switch in the UI turns off only the GUI. To disable the whole plugin, add `-<plugin id>` to the `plugins` list in the config file.

## Panel essentials

- Sidebar tabs: `list` returns the tabs to show right now. To keep a tab always visible, set `pinned: true` on it.
- Full pages: list them in `list` whether or not the user has saved one, set `closable: false`, and remember that no other tab sits beside them.
- When `list` returns a tab it returned before, return the same object; a fresh object every time makes the label re-render.
- The `tab` and `session` that `render` receives are reactive getters: read `props.tab` and `props.session` where you use them, and never destructure them.
- When `render` throws, that region shows nothing and the error is logged.

## Verify

1. Run `npm run typecheck` and `npm run build` in the plugin directory.
2. Ask the user to open Settings › Extensions › Plugins and check that the plugin is there without errors.
3. Ask the user to enter any session and see whether the tab or page shows up.
