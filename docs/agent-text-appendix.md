# 附录：Agent 文本的逐条归类与文件清单

由脚本从归类数据生成，不手工转录。归类对象是清理前的六份 `AGENTS.md`，共 274 条说明。

## 归类代码

| 代码 | 含义 |
| --- | --- |
| 1 | **1 重复**：代码、类型或别的章节已经表达了这件事 |
| 2 | **2 机制**：能由 lint、类型或测试强制执行 |
| 3 | **3 判断**：无法简化的主观权衡 |
| x | **不适用**：上游专有的工具或流程，本仓库已移除 |
| p | **指针**：指向另一章节 |

## 总计

| 类 | 条数 | 占比 |
| --- | --- | --- |
| 1 重复 | 75 | 27% |
| 2 机制 | 20 | 7% |
| 3 判断 | 138 | 50% |
| 不适用 | 24 | 9% |
| 指针 | 17 | 6% |
| 合计 | 274 | 100% |

## 逐条归类

### `AGENTS.md`

| 节 | # | 类 | 原文节选 |
| --- | --- | --- | --- |
| Search Before Building | 1 | 3 | Before building anything unfamiliar, search for an existing solution. Solutions fall into three  |
| Search Before Building | 2 | 3 | **Tried and true** — use it. |
| Search Before Building | 3 | 3 | **New and popular** — use it once scrutinized. |
| Search Before Building | 4 | 3 | **First principles** — prize above all: a solution re-derived from the problem itself outranks a |
| The reuse ladder | 1 | 3 | Before writing new code, check each rung in order and stop at the first one that holds: |
| The reuse ladder | 2 | 3 | A helper, util, or pattern **already in this repo**. Re-implementing what's a few files over is  |
| The reuse ladder | 3 | 3 | The **standard library**. |
| The reuse ladder | 4 | 3 | A **native platform feature**: CSS over JS, DB constraint over app code, `<input type="date">` o |
| The reuse ladder | 5 | 2 | An **already-installed dependency**. When a few lines cover it, write those lines; add a new dep |
| The reuse ladder | 6 | 3 | Every rung checked and ruled out is what admits the next one. What remains after the fourth rung |
| Search upstream first | 1 | 3 | The largest place to search is upstream OpenCode (<https://github.com/anomalyco/opencode>): most |
| Project context | 1 | 2 | Naming and UI copy follow [GLOSSARY.md](GLOSSARY.md): for each term, use its canonical name and  |
| Project context | 2 | 3 | When a change touches the boundary with official OpenCode, read [ADR 0001](docs/adr/0001-hard-fo |

小计 13 条：1 重复 0（0%）、2 机制 2（15%）、3 判断 11（85%）、不适用 0（0%）、指针 0（0%）。

### `apps/app/AGENTS.md`

| 节 | # | 类 | 原文节选 |
| --- | --- | --- | --- |
| Priorities | 1 | 3 | Prioritise, in this order: stability, simplicity, performance. |
| Priorities | 2 | x | Before changing session or timeline code, benchmark it against `origin/dev` with strobe (`packag |
| Debugging | 1 | 3 | NEVER try to restart the app, or the server process, EVER. |
| Local Dev | 1 | x | `opencode dev web` proxies `https://app.opencode.ai`, so local UI/CSS changes will not show ther |
| Local Dev | 2 | x | For local UI changes, run the backend and app dev servers separately. |
| Local Dev | 3 | x | Backend (from the repository root): `bun dev serve --port 4096` |
| Local Dev | 4 | x | App (from `packages/app`): `bun dev -- --port 4444` |
| Local Dev | 5 | x | Open `http://localhost:4444` to verify UI changes (it targets the backend at `http://localhost:4 |
| Insecure Origins (HTTP LAN) | 1 | 1 | The Web UI is served over plain HTTP on non-localhost LAN and Tailscale origins (`isSecureContex |
| Insecure Origins (HTTP LAN) | 2 | 2 | Never call `crypto.randomUUID()` directly in renderer or browser code; it is `[SecureContext]`-o |
| Insecure Origins (HTTP LAN) | 3 | 3 | Guard any other `[SecureContext]`-only Web API (`crypto.subtle`, `navigator.clipboard`, `navigat |
| SolidJS | 1 | 3 | Always prefer `createStore` over multiple `createSignal` calls |
| State Machines | 1 | p | This section is the single source for lifecycle state across `app`, `ui`, `session-ui`, `gui-plu |
| State Machines | 2 | 3 | Model the lifecycle as one discriminated union (`type` or `status` tag) in its own module next t |
| State Machines | 3 | 2 | Write one pure `transition(state, event)` over a closed event union that returns the next state, |
| State Machines | 4 | 3 | Keep only phases the user can observe. Merge phases nothing distinguishes, and model a variation |
| State Machines | 5 | 3 | Derive the UI with pure selectors or a `view(state)`: disabled, busy, spinner, error text, which |
| State Machines | 6 | 3 | Run async work in a thin driver at the edge. The driver turns effects into calls, dispatches the |
| State Machines | 7 | 3 | Reject stale results inside the machine. Carry an attempt id in the state variant and in each re |
| State Machines | 8 | 3 | Claim work synchronously. Leave `idle` in the same event that starts the work, before the first  |
| State Machines | 9 | 3 | Every async path ends in a state. A failure, timeout or cancel is a transition, never a log line |
| State Machines | 10 | 3 | A result that arrives late can still have side effects. When the user went back but the server a |
| State Machines | 11 | 3 | Serialize operations that touch the same data through one queue in the machine (`active` plus `p |
| State Machines | 12 | 3 | On an identity change (another session, server, window or credential), move to a new target with |
| State Machines | 13 | 3 | On hot paths (scroll, pointer, resize, streaming), keep the machine allocation-free: return the  |
| State Machines | 14 | 3 | Test the pure transition. Replay the bug's event sequence as a regression that fails on the old  |
| State Machines | 15 | 3 | Name new driver inputs so they cannot collide with existing ones (`appState`, not a second `stat |
| Suspense | 1 | 3 | A flash, a blanked area, a dialog that resizes or a reset scroll on first open almost always mea |
| Suspense | 2 | 1 | Reading `resource()` suspends while it loads. So does `resource.latest` until the resource has r |
| Suspense | 3 | 3 | Guard every render-time read on state, and show the data you already have until then: |
| Suspense | 4 | 1 | const loaded = () => resource.state === "ready" \|\| resource.state === "refreshing" |
| Suspense | 5 | 1 | const items = () => (loaded() ? resource.latest : cached) ?? [] |
| Suspense | 6 | 1 | Precedent: `src/new-session/workspace/controller.ts` (`worktreesLoaded`). |
| Suspense | 7 | 3 | When the source can change (a drilled project, a selected session), include its key in the fetch |
| Suspense | 8 | 1 | A `<Suspense>` boundary only chooses what blanks; it does not prevent the suspension. Without a  |
| Suspense | 9 | 3 | Suspend only on purpose, on first load, with a comment that says why. |
| Typography | 1 | 1 | Use `--line-height-compact` (`16px`) for `13px` compact UI text and `--line-height-base` (`20px` |
| Typography | 2 | 2 | Do not use `leading-none`, `line-height: 1`, or a `13px` line height for normal text. Inter desc |
| Typography | 3 | 3 | Keep control and row heights explicit. Fix font metrics directly rather than using transforms, n |
| Fonts | 1 | 1 | Users choose three fonts in Settings > Appearance. Every surface uses one of these roles. This s |
| Fonts | 2 | 1 | \| Role \| Use for \| Use \| |
| Fonts | 3 | 1 | \| ------------- \| ------------------------------------------------------------------ \| --------- |
| Fonts | 4 | 1 | \| UI font \| Prose, labels, titles, controls \| Inherit, or `var(--font-family-sans)`, `var(--v2-f |
| Fonts | 5 | 1 | \| Code font \| Shell commands, code, paths shown as code, diffs, logs, tool input \| `var(--font-f |
| Fonts | 6 | 1 | \| Terminal font \| Terminal output only \| `appearance.font("mono")` from the GUI plugin SDK \| |
| Fonts | 7 | 2 | Never write a literal family (`Inter`, `"OpenMono"`, `monospace`, `Menlo`, `system-ui`) in produ |
| Fonts | 8 | 2 | Never add an `@font-face`, font file, or font package outside `packages/app/src/index.css`. That |
| Fonts | 9 | 1 | The OpenMono files in `src/assets/fonts` are made from the app build of OpenMono Nerd: no ligatu |
| Fonts | 10 | 3 | Show shell commands with the timeline shell metrics: code font, `13px`, weight `440`, `-0.04px`  |
| Fonts | 11 | 3 | Prefer weight tokens (`font-medium`, `var(--font-weight-medium)`) over literal weights. Mono at  |
| Fonts | 12 | 1 | Do not read font settings directly. `src/settings/model.tsx` writes them to the CSS variables ab |
| Loading Indicators | 1 | p | This section is the single source for loading indicators across `app`, `ui`, `session-ui`, `gui- |
| Loading Indicators | 2 | 3 | The dot-matrix `Spinner` (`@opt-harness/ui/spinner`, and `SessionProgressIndicatorV2` and `Activ |
| Loading Indicators | 3 | 3 | Every other loading state uses `Loader` (`@opt-harness/ui/loader`): page, pane and file loads, b |
| Loading Indicators | 4 | 3 | Choose the indicator at each call site. Never restyle a shared indicator (`Loader`, `ActivityRin |
| Floating surfaces over native pages | 1 | 1 | A native page view, such as the browser pane's, paints above every DOM element, so `src/runtime/ |
| Floating surfaces over native pages | 2 | 3 | Mark the painted box of a floating surface with `data-floating-overlay` for its whole visible li |
| Floating surfaces over native pages | 3 | 3 | Popper positioners, `aria-modal` dialogs, open `<dialog>` elements and open popovers count witho |
| Floating surfaces over native pages | 4 | 3 | A positioned surface that takes pointer input and is portalled to `document.body` after the app  |
| Scrolling | 1 | p | This section is the single source for scroll containers across `app`, `ui`, `session-ui`, `gui-p |
| Scrolling | 2 | 3 | Pages, panels and documents scroll with a plain element: `overflow-y-auto` (or `overflow-x-auto` |
| Scrolling | 3 | 3 | Menus, popovers, dropdowns and the result lists in pickers and dialogs scroll with `MenuScroll`  |
| Scrolling | 4 | 1 | Put the list's padding on the viewport (`viewportClass`), not on the menu surface, so rows scrol |
| Scrolling | 5 | 3 | Use `viewportRef` for scroll-into-view and keyboard reveal. Style a grid of rows through `[data- |
| Scrolling | 6 | 3 | Mark each scroll container with `data-scrollable`. Nested-scroll handling (the timeline, Home, ` |
| Scrolling | 7 | 3 | Use one element when it both sizes and scrolls. Add an outer wrapper only for something that mus |
| Scrolling | 8 | 3 | A native scrollbar takes 8px from layout while the content overflows. Where text would visibly r |
| Scrolling | 9 | 3 | A ref runs before the element's children render and before it is in the document. Restore a scro |
| Scrolling | 10 | 3 | `ScrollView` (`@opt-harness/ui/scroll-view`) is only for the session timeline and Home, which dr |
| Scrolling | 11 | 2 | Never set `scrollbar-width: thin`, `scrollbar-width: auto` or `scrollbar-color`. Chromium then i |
| Timeline stability | 1 | p | This section is the single source for what may move or restyle the session timeline. It applies  |
| Transcript size | 1 | 1 | A session keeps every history page the reader loads, so a pass over the whole transcript costs m |
| Transcript size | 2 | 1 | Read a message's parts through a memo for that message (`mapArray` over the messages with a `cre |
| Transcript size | 3 | 1 | Do not read the transcript for something that cannot show: the todo pill reads it only while a t |
| Transcript size | 4 | 1 | Still whole-transcript: `Timeline.constructSessionMessageRows` and its indexes. It was 24 of 68  |
| Scroll position | 1 | 3 | The timeline moves when the reader scrolls it or asks to go somewhere (a jump, a search hit, a l |
| Scroll position | 2 | 3 | `element.focus()` scrolls its element into view. When code moves focus inside a scroll container |
| Scroll position | 3 | 1 | A virtualized row unmounts when it scrolls out of range, and a control that holds focus goes wit |
| Scroll position | 4 | 1 | A virtualized list therefore gives focus to its own viewport, without scrolling, before a row th |
| Scroll position | 5 | x | Keeper: "a focused control that scrolls out of the mounted rows leaves the timeline where it was |
| Scroll position | 6 | 3 | To check by hand: click a tool header, a link and a notice in the timeline, then scroll up and d |
| Scroll writes | 1 | 1 | A native scroll write (`scrollTo`, `scrollTop =`) forces a layout when anything is dirty. TanSta |
| Scroll writes | 2 | 1 | `scrollToFn` in `src/session/timeline/virtualizer.tsx` holds the corrections made while a batch  |
| Scroll writes | 3 | x | Keeper: "corrects the scroll position once for each batch of rows an older page measures" in `e2 |
| Scroll events | 1 | 3 | A scroll event must read before it writes. A style write followed by a read of `scrollTop`, `scr |
| Scroll events | 2 | 1 | `ScrollView` (`packages/ui/src/components/scroll-view.tsx`) therefore reads the thumb's geometry |
| Scroll events | 3 | x | Keeper: "handles a scroll event without a forced style or layout pass" in `e2e/regression/timeli |
| Rows that load above the reader | 1 | 1 | Older history loads above rows the reader is looking at. The virtualizer keeps the first row in  |
| Rows that load above the reader | 2 | 3 | Never give a row space, a divider or a label above its content that depends on the row before it |
| Rows that load above the reader | 3 | 1 | The row directly above holds the space between two rows, below its own content. A row that start |
| Rows that load above the reader | 4 | x | Keeper: "keeps the New timeline's rows fixed while older pages land in a turn and above a prompt |
| Rows that load above the reader | 5 | 3 | To check by hand: scroll to the top of the loaded history with the network throttled, and watch  |
| Stuck headers | 1 | 1 | An open group's header sticks under the session title. Collapsing the group from there scrolls t |
| Stuck headers | 2 | 1 | Measure that distance from where the header rests, not from the group's top. A header with a mar |
| Stuck headers | 3 | x | Keeper: "collapsing a group from its stuck header leaves the header where it was" in `e2e/regres |
| Transcript reads | 1 | 1 | The reader keeps their place only while the rows in view stay in the transcript. `session.messag |
| Transcript reads | 2 | 1 | A new read of the newest page keeps the loaded messages before it and their cursor. When the pag |
| Transcript reads | 3 | 3 | Never join a page to messages it does not adjoin. A transcript that skips messages is worse than |
| Transcript reads | 4 | 1 | A message counts as loaded history only where the server put it. The row of a waiting input sits |
| Transcript reads | 5 | x | Keepers: "reading the newest page again keeps the loaded history" and the cases after it in `pac |
| Transcript reads | 6 | 3 | To check by hand: scroll several screens back in a long session, then run `window.dispatchEvent( |
| `:has()` selectors | 1 | 1 | Chromium rechecks an element's `:has()` when focus moves, an attribute changes, or an element is |
| `:has()` selectors | 2 | 1 | When the selector ends at the `:has()` element (`x:has(…)`, `x:has(…)::after`), a recheck restyl |
| `:has()` selectors | 3 | 1 | When the selector continues (`x:has(…) y`, `x:has(…) ~ y`), a recheck restyles nearly every elem |
| `:has()` selectors | 4 | 3 | On an element that contains the timeline, a list, a panel or a page, end the selector at the `:h |
| `:has()` selectors | 5 | 3 | On a small component (a row, a tab, a card, a menu), the selector may continue after `:has()`. A |
| `:has()` selectors | 6 | 2 | Never select on `style` inside `:has()`. Every inline style write then rechecks the `:has()` of  |
| `:has()` selectors | 7 | 3 | To check: record a Chrome trace of the `devtools.timeline` category while you scroll through his |
| Work on every transcript change | 1 | 1 | The transcript changes with each message, tool update and history page. A memo that reads it and |
| Work on every transcript change | 2 | 1 | Code outside the timeline that needs one fact about the transcript reads it through a memo of th |
| Work on every transcript change | 3 | 1 | A control that shows a keybind reads `command.keybind()` or `command.keybindParts()`, which chan |
| Work on every transcript change | 4 | x | Keeper: "the header keeps its controls while the transcript changes" in `e2e/regression/session- |
| Localization | 1 | 2 | NEVER hardcode user-visible English strings in production code. ALWAYS use an i18n key for visib |
| Localization | 2 | 3 | Feature work adds English source strings only. Leave non-English keys absent so the runtime Engl |
| Localization | 3 | 3 | Render count-sensitive copy only through `language.plural(baseKey, count, params)`. Never select |
| Localization | 4 | 3 | When migrating existing copy to i18n, preserve the English text byte-for-byte unless the task ex |
| Localization | 5 | 3 | NEVER change existing English text or English keys to facilitate translation. English is intenti |
| Localization | 6 | 2 | Keep locale complexity behind the shared typed i18n APIs. Feature and component code should use  |
| Localization | 7 | 3 | Do not compose translated count phrases or sentence fragments in feature components. Add a focus |
| Localization | 8 | 3 | Prefer complete translated phrases. Do not concatenate grammatical fragments or make call sites  |
| Localization | 9 | 3 | If a translation cannot be expressed by the current API, deepen the shared language/UI i18n modu |
| Localization | 10 | 3 | Do not translate from model knowledge alone. Verify terminology and grammar with Unicode CLDR lo |
| Localization | 11 | 3 | For developer-facing terminology, prefer the words already used by the target language's develop |
| Localization | 12 | 3 | Translate complete UI phrases in context. A glossary hit is evidence, not permission to translat |
| Localization | 13 | 3 | Before a locale is ready, audit recurring concepts for one consistent translation and review eve |
| Localization | 14 | 3 | In translation review notes, name the corpora used and call out uncertain or region-specific ter |
| Localization | 15 | 3 | Also use the relevant language authority or official dictionary for the locale (for example RAE/ |
| Tests | 1 | 3 | A test must pay for its upkeep. Before adding one, answer three questions: which observable cont |
| Tests | 2 | 3 | One contract, one owner. Test each behavior once, at the strongest boundary that observes it: th |
| Tests | 3 | x | Do not unit-test what an e2e keeper already proves, what a dependency does (for example `@pierre |
| Tests | 4 | 3 | Never add production seams for tests: no test-only exports, parameters such as `now`, `delay` or |
| Tests | 5 | 3 | A test must be able to fail. Do not assert values the code under test produced, mock the behavio |
| Tests | 6 | 3 | Do not repeat a case per theme, text direction, viewport or channel. Use one table, and only whe |
| Tests | 7 | 3 | When you delete or move coverage, name the test that still proves the contract. When you move a  |
| Tests | 8 | x | A contract proven by a `packages/session-ui/component-tests` test does not also get an app e2e c |
| Tool Calling | 1 | 1 | ALWAYS USE PARALLEL TOOLS WHEN APPLICABLE. |
| Browser Automation | 1 | 1 | Use `agent-browser` for web automation. Run `agent-browser --help` for all commands. |
| Browser Automation | 2 | 1 | Core workflow: |
| Browser Automation | 3 | 1 | `agent-browser open <url>` - Navigate to page |
| Browser Automation | 4 | 1 | `agent-browser snapshot -i` - Get interactive elements with refs (@e1, @e2) |
| Browser Automation | 5 | 1 | `agent-browser click @e1` / `fill @e2 "text"` - Interact using refs |
| Browser Automation | 6 | 1 | Re-snapshot after page changes |

小计 142 条：1 重复 46（32%）、2 机制 9（6%）、3 判断 68（48%）、不适用 15（11%）、指针 4（3%）。

### `apps/gui-plugins/AGENTS.md`

| 节 | # | 类 | 原文节选 |
| --- | --- | --- | --- |
| Built-in GUI plugins | 1 | p | Built-in features of the desktop and web app, each behind the GUI plugin SDK, `@opencode/plugin/ |
| Structure | 1 | 1 | The SDK and the contracts `file`, `review`, `browser` and `updater` live in `packages/plugin/src |
| Structure | 2 | 1 | Keep the public SDK for third-party plugins. API only built-ins use goes in `@opencode/plugin/gu |
| Structure | 3 | 1 | Built-ins declare with `Plugin.define` like any plugin, as TUI built-ins do; "built-in" is only  |
| Structure | 4 | 1 | Every declaration field is declared once, in `Plugin.Declarations` (`packages/plugin/src/gui/dec |
| Structure | 5 | 3 | One folder per built-in: `index.ts` (`Plugin.define({ os?, stores?, icons?, i18n })`), `contract |
| Structure | 6 | 3 | `src/renderer.ts` and `src/main.ts` are the only files that list the built-ins, each through `co |
| Structure | 7 | x | `src/schemes.ts` collects built-in URL scheme declarations for registration before Electron is r |
| Structure | 8 | 3 | Every plugin here ships. Do not add a plugin, fixture or wrapper only to document or demonstrate |
| Structure | 9 | 2 | Another plugin may import only your `contract.ts` (tokens and schemas, no runtime code). Contrac |
| Structure | 10 | 3 | A contract that returns components binds each with `bindPlugin` in the provider's setup, so `use |
| Structure | 11 | 1 | SDK icon fields and `ctx.ui.Icon` take an `IconName`: an `AppIconName`, or a `PluginIconName` fr |
| Structure | 12 | 3 | Artwork that only one plugin shows belongs to that plugin, not to the app's icon catalog: keep t |
| Structure | 13 | 1 | The APIs the host always provides are context properties (`ctx.layout`, `ctx.sessions`, `ctx.sto |
| Structure | 14 | p | Fonts follow the Fonts section of `packages/app/AGENTS.md`. Terminal-rendered output uses `ctx.a |
| Structure | 15 | 2 | Never import `@opt-harness/app`, `@opencode/desktop`, or `@/` paths. Import CSS with `?inline` a |
| Structure | 16 | 2 | Never call `crypto.randomUUID()` directly in window code; use `uuid()` from `@opencode/util/uuid |
| Structure | 17 | x | `bun run lint:changed` must pass before you finish: every file you add or edit has no oxlint pro |
| SDK docs | 1 | 2 | Every exported declaration in `packages/plugin/src/gui/`, every interface member, every field of |
| SDK docs | 2 | x | `bun run lint` runs `script/sdk-docs.ts`, which fails on a missing doc comment or `@param`, a `@ |
| SDK docs | 3 | 3 | When you change the SDK, change its TSDoc and the guide in the same change. When the check names |
| Host boundary | 1 | 3 | Host code must not name a plugin or know its internals: no plugin ids, command ids, DOM selector |
| Host boundary | 2 | 3 | A plugin owns its settings: declare a store and render the toggle from your `SettingsPage`, as a |
| Host boundary | 3 | 1 | Accepted exceptions: the built-in lists, the keybind rename map in `packages/app/src/settings/ke |
| Lifetimes | 1 | 3 | An instance lives from `setup` until it is disabled, reloaded, removed, or its window closes. A  |
| Lifetimes | 2 | 1 | Everything registered through `ctx` (contributions, contracts, Ipc listeners, dialogs, embeds) i |
| Lifetimes | 3 | 1 | Window `setup` is synchronous: an async one fails to compile, and the host fails it at runtime.  |
| Lifetimes | 4 | 3 | Never keep a value from a shorter lifetime in a longer one. Read a server's `client`, `data` and |
| Lifetimes | 5 | 3 | Each routed session gets its own frozen `MountedSession`, and a new one when it moves to another |
| Lifetimes | 6 | x | Main: `builtinMainContext(ctx).lifecycle.restart(handoff)` disposes every other plugin and keeps |
| Failure is part of the contract | 1 | 1 | `ctx.use(token)` is a `Live` accessor: `pending` while the provider loads or restarts, `inactive |
| Failure is part of the contract | 2 | 3 | An Ipc that goes away is a suspension, not a failure: keep what the user had (for example the br |
| Failure is part of the contract | 3 | 3 | An Ipc call can reject while the event that explains it is still in flight; events and call repl |
| Failure is part of the contract | 4 | 3 | The host orders Ipc state for you: an event always wins over an older snapshot. Do not re-fetch  |
| Stored state | 1 | 1 | Desktop storage loads over IPC; web storage is synchronous, so a read before load passes every w |
| Stored state | 2 | x | Main-process state goes through `ctx.storage.store`, read synchronously and always loaded. |
| Stored state | 3 | 1 | Stored keys live in your plugin id's namespace (`plugin.<id>.<key>` in the window, namespace `pl |
| Stored state | 4 | 3 | When you rename a plugin that has shipped, migrate its stored keys with `from`, its command ids  |
| Stored state | 5 | 1 | `update` mutates a deep-mutable draft and returns nothing or `undefined`; a returned replacement |
| Stored state | 6 | 1 | `Storage.remove(key, { from })` takes the store's `from`, so the older key is never imported aga |
| Panels and layout | 1 | 3 | `Panel.focus(input)`: `input.restored` is true only for the selection the side region mounts wit |
| Panels and layout | 2 | 1 | The host selects the first tab with `fallback: true` in regular, `first` (`BuiltinPanelTab.first |
| Panels and layout | 3 | 1 | Map keys stored before plugins, or under your plugin's earlier id, with `BuiltinPanel.legacy`. A |
| Panels and layout | 4 | 1 | A `PanelTab.transient` tab is a launcher (e.g. "Open file"): the next preview replaces it, and n |
| Panels and layout | 5 | 1 | `Layout.stored(session)` returns your stored tab ids. Layout reads return nothing while `session |
| Panels and layout | 6 | 1 | No host API throws before the app interface mounts, as during setup: reads return their document |
| Panels and layout | 7 | 3 | `Layout.sidebar.opened()` is the inner sidebar preference side panels share, readable outside a  |
| Panels and layout | 8 | 3 | Narrow screens: a plain open switches to the panel's mobile view. Pass `background` when the use |
| Solid | 1 | p | Read [You Might Not Need an Effect](https://react.dev/learn/you-might-not-need-an-effect) and [S |
| Solid | 2 | 2 | `bun run lint` bans importing `createEffect`, `createRenderEffect` and `createComputed` in `pack |
| Solid | 3 | 3 | Derive, don't sync. A value computed from other state is a `createMemo` or a plain function, nev |
| Solid | 4 | 3 | An effect (`createKeyed`) synchronizes with something outside Solid: the DOM, a third-party widg |
| Solid | 5 | 3 | Logic caused by a user action belongs in that action's handler, not in an effect that watches th |
| Solid | 6 | 3 | Reset state on an identity change by keying the subtree (`<Show keyed>`) or by storing an id and |
| Solid | 7 | 3 | No effect chains, and no effect that notifies a parent: update everything in the same handler or |
| Solid | 8 | 3 | Don't destructure props; read `props.x` so the getter stays reactive (`splitProps` when you must |
| Solid | 9 | 3 | Use `createStore` for objects and collections, `createSignal` for single values. |
| Solid | 10 | 3 | Async data goes through `createLatest`, a resource, or a guarded promise that ignores stale resu |
| Solid | 11 | p | Lifecycles follow the State Machines section of `packages/app/AGENTS.md`: one union, a pure `tra |
| Performance | 1 | 3 | `renderer.tsx` loads with the app: `src/renderer.ts` imports every built-in entry eagerly, becau |
| Performance | 2 | 3 | A `<Suspense>` boundary decides what blanks when something beneath it suspends; it does not stop |
| Performance | 3 | 3 | Read async data through `createLatest`, a store with an explicit `loading` flag, a resource's `. |
| Performance | 4 | 3 | Wrap each `lazy()` component in its own `<Suspense>`, so a chunk that is still loading blanks on |
| Performance | 5 | 3 | Give a fallback the area's size when the area has fixed geometry, so nothing shifts; leave it em |
| Performance | 6 | 3 | Make a state change that may suspend inside `startTransition`, so the current content stays unti |
| Performance | 7 | 3 | Return stable objects from `Panel.list` and reactive contributions, so the host never remounts a |
| Performance | 8 | p | Plugin styles load into the same document as the timeline. Follow the Timeline stability section |
| Performance | 9 | 3 | Never add work to timeline rows. The session header slot is the only timeline surface, besides ` |
| Localization | 1 | 1 | Each plugin owns its copy in `i18n/en.ts` with short keys. `ctx.t` falls back to the app's keys  |
| Localization | 2 | 1 | A plugin bundle's catalog holds every locale inline. A built-in loads its other locales lazily:  |
| Localization | 3 | 3 | Labels follow the language only when the host reads them again. Contribute items with labels in  |
| Localization | 4 | 3 | When moving copy, keep the English byte-for-byte and carry every locale's translation. The local |
| Tests | 1 | p | Follow the Tests section of `packages/app/AGENTS.md`. |
| Tests | 2 | 3 | Unit-test pure logic that carries a contract: path and security checks, storage migration, proto |
| Tests | 3 | x | UI behavior is proven by the app e2e keeper suites in `packages/app/e2e/regression/`. Do not add |
| Tests | 4 | x | Test a main-process entry through its `Ipc` contract with real inputs, not through Electron mock |
| Tests | 5 | x | The hosts own their contracts, so a plugin does not test them again: main storage in `packages/d |
| Tests | 6 | 3 | For lifetime and ordering contracts, drive the race the user hits: a reload during async setup,  |
| Tests | 7 | x | The real window host runs only in the component tests (`packages/app/component-tests/plugin-*.sp |

小计 79 条：1 重复 21（27%）、2 机制 5（6%）、3 判断 38（48%）、不适用 9（11%）、指针 6（8%）。

### `apps/ui/AGENTS.md`

| 节 | # | 类 | 原文节选 |
| --- | --- | --- | --- |
| Localization | 1 | 2 | NEVER hardcode user-visible English strings in production code. ALWAYS use an i18n key for compo |
| Localization | 2 | 3 | Feature work adds English source strings only. Leave non-English keys absent so the runtime Engl |
| Localization | 3 | 3 | Render count-sensitive copy through `plural(baseKey, count, params)`. Never select or pass `.zer |
| Localization | 4 | 3 | When migrating existing copy to i18n, preserve the English text byte-for-byte unless the task ex |
| Localization | 5 | 3 | NEVER change existing English text or English keys to facilitate translation. English is intenti |
| Localization | 6 | 3 | Use `tDynamic(...)` when runtime-generated English source copy has keyed non-English alternative |
| Localization | 7 | 3 | Do not translate from model knowledge alone. Verify terminology and grammar with Unicode CLDR lo |
| Localization | 8 | 3 | For developer-facing terminology, prefer established usage in the target language's developer co |
| Localization | 9 | 3 | Translate whole UI phrases in context rather than substituting glossary words. Audit recurring c |
| Localization | 10 | 3 | Record the corpora used and flag uncertain or regional terminology in review notes. |
| Localization | 11 | 3 | Also use the relevant language authority or official dictionary for the locale (for example RAE/ |
| State | 1 | p | Lifecycles in shared components follow the State Machines section of `packages/app/AGENTS.md`. A |
| Timeline stability | 1 | p | Shared components and styles render inside the session timeline. Follow the Timeline stability s |
| Typography | 1 | 1 | Use the shared typography metrics instead of copying solid line heights from design exports: `-- |
| Typography | 2 | 2 | Inter text at `13px` must use at least the compact `16px` line height. A `13px` solid line box c |
| Typography | 3 | 3 | Reserve `line-height: 1` and `leading-none` for non-text glyphs, icons, or deliberately reviewed |
| Typography | 4 | 3 | `TextShimmer` inherits font metrics. Put typography overrides on its parent when they must super |
| Typography | 5 | p | Fonts follow the Fonts section of `packages/app/AGENTS.md`: use `var(--font-family-sans)` or `va |

小计 18 条：1 重复 1（6%）、2 机制 2（11%）、3 判断 12（67%）、不适用 0（0%）、指针 3（17%）。

### `apps/session-ui/AGENTS.md`

| 节 | # | 类 | 原文节选 |
| --- | --- | --- | --- |
| Localization | 1 | 2 | NEVER hardcode user-visible English strings in production code. ALWAYS use an i18n key for visib |
| Localization | 2 | 3 | Feature work adds English source strings only. Leave non-English keys absent so the runtime Engl |
| Localization | 3 | 3 | Render count-sensitive copy through `i18n.plural(baseKey, count, params)`. Never select or pass  |
| Localization | 4 | 3 | When migrating existing copy to i18n, preserve the English text byte-for-byte unless the task ex |
| Localization | 5 | 3 | NEVER change existing English text or English keys to facilitate translation. English is intenti |
| Localization | 6 | 3 | Do not translate from model knowledge alone. Verify terminology and grammar with Unicode CLDR lo |
| Localization | 7 | 3 | Also use the relevant language authority or official dictionary for the locale (for example RAE/ |
| State | 1 | p | Lifecycles follow the State Machines section of `packages/app/AGENTS.md`: one union, a pure `tra |
| Timeline stability | 1 | p | Everything here renders in timeline rows. Follow the Timeline stability section of `packages/app |
| Typography | 1 | 1 | Use `--line-height-compact` (`16px`) for `13px` transcript, tool, notice, and truncation text. U |
| Typography | 2 | 2 | Never copy Figma's generated `leading-none` onto text. Inter descenders clip when a solid `13px` |
| Typography | 3 | 3 | Keep fixed row dimensions explicit; correct inner line metrics do not require transforms, negati |
| Typography | 4 | 3 | `TextShimmer` inherits font metrics, so put typography overrides on its parent. |
| Typography | 5 | p | Fonts follow the Fonts section of `packages/app/AGENTS.md`. Commands, code and paths shown as co |

小计 14 条：1 重复 1（7%）、2 机制 2（14%）、3 判断 8（57%）、不适用 0（0%）、指针 3（21%）。

### `apps/plugin/AGENTS.md`

| 节 | # | 类 | 原文节选 |
| --- | --- | --- | --- |
| Plugin Package Guide | 1 | 1 | The server SDK has two versions: Effect and Promise. `src/tui/` is the TUI SDK and `src/gui/` th |
| Plugin Package Guide | 2 | 1 | In the Effect version, every domain must extend the corresponding Effect API client interface fr |
| Plugin Package Guide | 3 | 1 | Do not redefine functions that already exist on the Effect API client interface. |
| Plugin Package Guide | 4 | 3 | Plugin domains add only the additional functions that make sense in the plugin context. |
| Plugin Package Guide | 5 | 1 | The GUI SDK never loads in the server or the TUI, so `runtime-modules.ts` skips `gui/` and the C |
| Plugin Package Guide | 6 | p | `src/gui/` follows `packages/gui-plugins/AGENTS.md`: the built-ins there are its main users, and |
| Plugin Package Guide | 7 | 1 | `src/gui/host.ts` (`@opencode/plugin/gui/host`) is the app's and desktop's internal protocol, fo |
| Plugin Package Guide | 8 | 1 | `src/gui/builtin.ts` (`@opencode/plugin/gui/builtin`, the API only the app's built-in plugins us |

小计 8 条：1 重复 6（75%）、2 机制 0（0%）、3 判断 1（13%）、不适用 0（0%）、指针 1（13%）。

## 清理前的文件清单

token 数用 o200k 分词估算。入度的两列是引用该文件的文件数：前一类是 Agent 文本，后一类是代码。

| 加载方式 | 文件数 | 字节 | 约计 token |
| --- | --- | --- | --- |
| docs/ 下的记录 | 17 | 243,442 | 69,674 |
| 许可证与声明（非 Agent 文本） | 7 | 96,629 | 21,408 |
| 根级，每次会话注入 | 1 | 1,897 | 445 |
| 目录级，触到该目录的文件时注入 | 5 | 65,178 | 14,725 |
| 模式提示词（产品运行时注入） | 4 | 14,262 | 3,692 |
| README / PLAN | 15 | 139,542 | 30,443 |
| Skill（描述常驻，正文按需） | 36 | 160,732 | 45,730 |

| 文件 | 加载方式 | 字节 | 约计 token | 其中描述常驻 | 被 Agent 文本引用 | 被代码引用 | 最后修改 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `docs/agent-teams-research.md` | docs/ 下的记录 | 54,228 | 14,933 |  | 0 | 0 | 未跟踪 |
| `docs/trajectory-dsh-ui-parity.md` | docs/ 下的记录 | 24,625 | 7,370 |  | 0 | 1 | 9180b89 |
| `docs/initial-web-ui-plan.md` | docs/ 下的记录 | 23,577 | 7,051 |  | 0 | 0 | 2bf4452 |
| `docs/trajectory-view-analysis.md` | docs/ 下的记录 | 23,258 | 6,688 |  | 0 | 0 | 8c4c471 |
| `docs/trajectory-data-shapes.md` | docs/ 下的记录 | 20,470 | 6,447 |  | 0 | 0 | c84586a |
| `docs/upstream-2.5.1-review.md` | docs/ 下的记录 | 19,325 | 5,692 |  | 0 | 0 | 3dd76a1 |
| `docs/adr/0003-custom-plugins-under-plugins.md` | docs/ 下的记录 | 14,669 | 4,053 |  | 0 | 1 | 3ba34f7 |
| `docs/upstream-2.4.6-review.md` | docs/ 下的记录 | 13,382 | 3,882 |  | 0 | 0 | 34142ab |
| `docs/insights-skeleton-plan.md` | docs/ 下的记录 | 10,922 | 3,451 |  | 0 | 0 | c6ee57a |
| `docs/goal.md` | docs/ 下的记录 | 10,434 | 2,526 |  | 0 | 0 | b93ae6c |
| `docs/harness-modes.md` | docs/ 下的记录 | 7,511 | 1,729 |  | 0 | 0 | 35ddc32 |
| `GLOSSARY.md` | docs/ 下的记录 | 4,352 | 1,195 |  | 1 | 2 | b93ae6c |
| `THIRD_PARTY_NOTICES.md` | docs/ 下的记录 | 4,011 | 1,186 |  | 1 | 1 | 9f1e36a |
| `docs/adr/0004-bundled-modes-via-global-plugin.md` | docs/ 下的记录 | 3,709 | 1,020 |  | 0 | 0 | 35ddc32 |
| `docs/adr/0005-model-set-goals-through-official-goal.md` | docs/ 下的记录 | 3,664 | 1,001 |  | 0 | 0 | b93ae6c |
| `docs/adr/0002-plugin-gui-from-public-api.md` | docs/ 下的记录 | 3,347 | 912 |  | 0 | 0 | df651dd |
| `docs/adr/0001-hard-fork-web-ui-public-api-only.md` | docs/ 下的记录 | 1,958 | 538 |  | 1 | 0 | f442f61 |
| `apps/app/src/settings/about/notices/nerd-fonts-licenses.txt` | 许可证与声明（非 Agent 文本） | 61,182 | 12,646 |  | 0 | 0 | cae12a5 |
| `apps/ui/script/colors.txt` | 许可证与声明（非 Agent 文本） | 12,743 | 3,910 |  | 0 | 0 | cae12a5 |
| `apps/app/src/settings/about/notices/apache-2.0.txt` | 许可证与声明（非 Agent 文本） | 11,363 | 2,266 |  | 0 | 0 | cae12a5 |
| `apps/app/public/assets/OpenMono-OFL.txt` | 许可证与声明（非 Agent 文本） | 4,720 | 1,009 |  | 0 | 0 | cae12a5 |
| `apps/app/src/settings/about/notices/fonts/OFL-1.1.txt` | 许可证与声明（非 Agent 文本） | 4,303 | 882 |  | 0 | 0 | cae12a5 |
| `apps/app/src/settings/about/notices/nerd-fonts-notice.txt` | 许可证与声明（非 Agent 文本） | 2,256 | 677 |  | 0 | 0 | cae12a5 |
| `apps/app/src/settings/about/notices/betteroffice-notice.txt` | 许可证与声明（非 Agent 文本） | 62 | 18 |  | 0 | 0 | cae12a5 |
| `AGENTS.md` | 根级，每次会话注入 | 1,897 | 445 |  | 0 | 16 | 9f1e36a |
| `apps/app/AGENTS.md` | 目录级，触到该目录的文件时注入 | 31,680 | 7,078 |  | 0 | 0 | 73827d5 |
| `apps/gui-plugins/AGENTS.md` | 目录级，触到该目录的文件时注入 | 24,297 | 5,636 |  | 0 | 0 | 73827d5 |
| `apps/ui/AGENTS.md` | 目录级，触到该目录的文件时注入 | 4,421 | 931 |  | 0 | 0 | cae12a5 |
| `apps/session-ui/AGENTS.md` | 目录级，触到该目录的文件时注入 | 3,256 | 702 |  | 0 | 0 | cae12a5 |
| `apps/plugin/AGENTS.md` | 目录级，触到该目录的文件时注入 | 1,524 | 378 |  | 0 | 0 | 5679ab2 |
| `plugins/harness-modes/references/gui-rules.md` | 模式提示词（产品运行时注入） | 5,976 | 1,742 |  | 0 | 0 | 35ddc32 |
| `plugins/harness-modes/references/means.md` | 模式提示词（产品运行时注入） | 4,571 | 994 |  | 0 | 1 | 35ddc32 |
| `plugins/harness-modes/references/instructions.md` | 模式提示词（产品运行时注入） | 2,249 | 583 |  | 0 | 0 | 35ddc32 |
| `plugins/harness-modes/templates/page-plugin/README.md` | 模式提示词（产品运行时注入） | 1,466 | 373 |  | 0 | 0 | 35ddc32 |
| `apps/gui-plugins/README.md` | README / PLAN | 69,630 | 14,287 |  | 0 | 0 | 87c891e |
| `apps/plugin/src/effect/PLAN.md` | README / PLAN | 15,958 | 3,190 |  | 0 | 0 | 5679ab2 |
| `apps/app/src/runtime/persistence/README.md` | README / PLAN | 9,334 | 1,931 |  | 0 | 0 | cae12a5 |
| `apps/ui/src/motion/README.md` | README / PLAN | 7,107 | 1,799 |  | 0 | 0 | 73827d5 |
| `apps/plugin/src/README.md` | README / PLAN | 6,331 | 1,397 |  | 0 | 0 | 5679ab2 |
| `apps/plugin/src/effect/README.md` | README / PLAN | 6,169 | 1,341 |  | 0 | 0 | 5679ab2 |
| `README.md` | README / PLAN | 4,913 | 1,417 |  | 0 | 18 | 35ddc32 |
| `plugins/glm-quota-wakeup/README.md` | README / PLAN | 3,815 | 1,084 |  | 0 | 0 | 14bf657 |
| `apps/app/README.md` | README / PLAN | 3,494 | 728 |  | 0 | 0 | 45265b4 |
| `plugins/harness-modes/README.md` | README / PLAN | 3,456 | 833 |  | 0 | 0 | 35ddc32 |
| `plugins/goal-tool/README.md` | README / PLAN | 3,306 | 861 |  | 0 | 0 | 978f40f |
| `plugins/skill-trail/GLOSSARY.md` | README / PLAN | 2,449 | 678 |  | 0 | 0 | 3ba34f7 |
| `apps/plugin/README.md` | README / PLAN | 1,748 | 407 |  | 0 | 0 | 5679ab2 |
| `plugins/token-meter/GLOSSARY.md` | README / PLAN | 1,192 | 341 |  | 0 | 0 | cbe3997 |
| `apps/app/component-tests/README.md` | README / PLAN | 640 | 149 |  | 0 | 0 | 3c20d7c |
| `.agents/skills/opt-harness-manual/features/insights.md` | Skill（描述常驻，正文按需） | 11,486 | 3,291 |  | 0 | 0 | 3ba34f7 |
| `.agents/skills/opt-harness-manual/features/trajectory.md` | Skill（描述常驻，正文按需） | 10,572 | 2,979 |  | 0 | 0 | 9180b89 |
| `.agents/skills/opt-harness-manual/features/plugins.md` | Skill（描述常驻，正文按需） | 9,213 | 2,700 |  | 0 | 0 | b93ae6c |
| `.agents/skills/opt-harness-manual/references/index.md` | Skill（描述常驻，正文按需） | 7,713 | 2,185 |  | 0 | 0 | b93ae6c |
| `.agents/skills/opt-harness-manual/features/token-meter.md` | Skill（描述常驻，正文按需） | 6,065 | 1,706 |  | 0 | 0 | cbe3997 |
| `.agents/skills/opt-harness-manual/features/skill-trail.md` | Skill（描述常驻，正文按需） | 5,592 | 1,603 |  | 0 | 0 | 3ba34f7 |
| `.agents/skills/opt-harness-manual/features/automations.md` | Skill（描述常驻，正文按需） | 5,387 | 1,496 |  | 0 | 0 | 1c8e011 |
| `.agents/skills/opt-harness-manual/features/composer.md` | Skill（描述常驻，正文按需） | 5,362 | 1,514 |  | 0 | 0 | 35ddc32 |
| `.agents/skills/opt-harness-manual/references/authoring.md` | Skill（描述常驻，正文按需） | 5,191 | 1,488 |  | 0 | 0 | 8c4c471 |
| `.agents/skills/upstream-review/SKILL.md` | Skill（描述常驻，正文按需） | 4,937 | 1,405 | 106 | 0 | 0 | 12d272a |
| `.agents/skills/opt-harness-manual/features/goal.md` | Skill（描述常驻，正文按需） | 4,765 | 1,400 |  | 0 | 0 | b93ae6c |
| `.agents/skills/opt-harness-manual/features/timeline.md` | Skill（描述常驻，正文按需） | 4,544 | 1,249 |  | 0 | 0 | 9609f7a |
| `.agents/skills/opt-harness-manual/features/runtime.md` | Skill（描述常驻，正文按需） | 4,333 | 1,156 |  | 0 | 0 | 9609f7a |
| `.agents/skills/opt-harness-manual/SKILL.md` | Skill（描述常驻，正文按需） | 4,300 | 1,166 | 116 | 0 | 0 | 9609f7a |
| `.agents/skills/opt-harness-manual/features/workspaces-files.md` | Skill（描述常驻，正文按需） | 4,272 | 1,185 |  | 0 | 0 | 9609f7a |
| `.agents/skills/opt-harness-manual/features/shell.md` | Skill（描述常驻，正文按需） | 4,026 | 1,187 |  | 0 | 0 | 9609f7a |
| `.agents/skills/opt-harness-manual/features/session.md` | Skill（描述常驻，正文按需） | 4,008 | 1,139 |  | 0 | 0 | 87c891e |
| `.agents/skills/opt-harness-manual/features/hosting.md` | Skill（描述常驻，正文按需） | 3,801 | 1,121 |  | 0 | 0 | 35ddc32 |
| `.agents/skills/opt-harness-manual/features/modes.md` | Skill（描述常驻，正文按需） | 3,688 | 1,008 |  | 0 | 0 | 35ddc32 |
| `.agents/skills/opt-harness-manual/features/requests.md` | Skill（描述常驻，正文按需） | 3,577 | 967 |  | 0 | 0 | 9609f7a |
| `.agents/skills/opt-harness-manual/features/servers.md` | Skill（描述常驻，正文按需） | 3,371 | 933 |  | 0 | 0 | 9609f7a |
| `.agents/skills/opt-harness-manual/features/settings.md` | Skill（描述常驻，正文按需） | 3,276 | 925 |  | 0 | 0 | 9609f7a |
| `.agents/skills/opt-harness-manual/features/voice.md` | Skill（描述常驻，正文按需） | 3,267 | 973 |  | 0 | 0 | 9609f7a |
| `.agents/skills/upstream-review/references/compat-checklist.md` | Skill（描述常驻，正文按需） | 3,225 | 948 |  | 0 | 0 | 12d272a |
| `.agents/skills/opt-harness-manual/features/context-panel.md` | Skill（描述常驻，正文按需） | 3,129 | 887 |  | 0 | 0 | 9609f7a |
| `.agents/skills/opt-harness-manual/references/upstream.md` | Skill（描述常驻，正文按需） | 3,117 | 900 |  | 0 | 0 | 8c4c471 |
| `.agents/skills/opt-harness-manual/features/ui-kit.md` | Skill（描述常驻，正文按需） | 3,014 | 890 |  | 0 | 0 | 9609f7a |
| `.agents/skills/upstream-review/references/porting.md` | Skill（描述常驻，正文按需） | 3,001 | 880 |  | 0 | 0 | 12d272a |
| `.agents/skills/opt-harness-manual/features/providers-models.md` | Skill（描述常驻，正文按需） | 2,963 | 807 |  | 0 | 0 | 9609f7a |
| `.agents/skills/opt-harness-manual/features/home.md` | Skill（描述常驻，正文按需） | 2,954 | 806 |  | 0 | 0 | 9609f7a |
| `.agents/skills/upstream-review/assets/review-template.md` | Skill（描述常驻，正文按需） | 2,928 | 882 |  | 0 | 0 | 12d272a |
| `.agents/skills/opt-harness-manual/features/localization.md` | Skill（描述常驻，正文按需） | 2,900 | 875 |  | 0 | 0 | 9609f7a |
| `.agents/skills/upstream-review/references/method-three-way.md` | Skill（描述常驻，正文按需） | 2,866 | 864 |  | 0 | 0 | 12d272a |
| `.agents/skills/opt-harness-manual/features/new-session.md` | Skill（描述常驻，正文按需） | 2,861 | 779 |  | 0 | 0 | 9609f7a |
| `.agents/skills/upstream-review/references/method-openapi.md` | Skill（描述常驻，正文按需） | 2,667 | 749 |  | 0 | 0 | 12d272a |
| `.agents/skills/opt-harness-manual/features/usage.md` | Skill（描述常驻，正文按需） | 2,361 | 687 |  | 0 | 0 | 9609f7a |
