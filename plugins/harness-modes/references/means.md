# Extension mechanisms

One Person Teams is built on official OpenCode, and every way to extend it is something official OpenCode exposes publicly. Each mechanism can live in one of two places: under the current project's `.opencode/` (affects only this project), or under the global `~/.config/opencode/` (affects all projects). In the table, "Project /" means `.opencode/` and "Global /" means `~/.config/opencode/`.

| Mechanism | Where it lives | What it can do | When to pick it |
| --------- | -------------- | -------------- | --------------- |
| GUI plugin | Project `/plugins/<name>/` or global `/plugins/<name>/` | Sidebar tabs, full pages, commands, settings pages, controls added to the existing UI | The user wants to see or operate something in our UI |
| Server plugin | Same as above; a plugin without a GUI can also be a single `.ts` or `.js` file under `plugins/`, or be registered by package name or path in the `plugins` config entry | Add tools, add commands, attach MCP, change permissions, react to session events, create scheduled tasks | The work happens on the managed service side, or no GUI is wanted |
| Mode | Project `/agents/<name>.md`, global `/agents/<name>.md` (the directory may also be named `agent`), or an `agent` entry in config | Fix a set of tool permissions plus a prompt: one defined way of working | The user wants a fixed way of working, not a feature |
| Skill | Project `/skills/<name>/SKILL.md`, global `/skills/<name>/SKILL.md` | A set of instructions loaded on demand | The agent should follow a specific method for a class of tasks |
| Slash command | Project `/commands/<name>.md` (the directory may also be named `command`) | A prompt that can be re-sent as is | The user wants to trigger a fixed request with one phrase |
| Single tool | Project `/tool/<name>.ts` | One standalone tool | Only one tool is missing; a whole plugin is not needed |
| MCP server | The `mcp` entry in the config file | Connect external services | The capability already exists as an MCP server |
| Project instructions | `AGENTS.md` at the project root | Project rules for the agent | You only want the agent to behave in this project |

The config files are `opencode.jsonc` in the project (or `.opencode/opencode.jsonc`) and the global `opencode.jsonc`.

## The two halves of a plugin

A plugin directory can hold only the server half, only the GUI half, or both.

- **Server**: the entry is the package's main entry (`exports["."]` in `package.json`); define a plugin with an `id` using `Plugin.define` from `@opencode/plugin`.
- **GUI**: the entry is the package's `./gui-experimental`, which points at a **precompiled CommonJS file**. Build it from `src/gui.tsx` with the official `gui()` build plugin; never point it at TypeScript source or an ES module.

When a plugin has only the GUI half, its id is the package name in `package.json`. To pin the id, add a server entry that declares only the `id`.

## Once it is in place

- The managed service discovers files in these locations automatically and reloads them after every change; no restart needed.
- For a plugin with a GUI there is nothing to rebuild and no page to refresh: tabs and settings pages appear right away.
- To turn off a plugin's GUI, check its status and errors in Settings › Extensions › Plugins.
- To disable a plugin entirely (including the server half), add an entry `-<plugin id>` to the `plugins` list in the config file. The switch in the UI turns off only the GUI.

## When in doubt

For every row above, the exact file names and fields are decided by the type comments of the `@opencode/plugin` installed on the user's machine and by the official documentation. If you cannot find the answer, follow the fact-checking order in the instructions and state in your reply which point remains unverified.
