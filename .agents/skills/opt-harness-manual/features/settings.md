# 设置窗口

设置是独立路由和可选独立窗口，包含偏好、外观、通知、快捷键、项目、工作区、供应商、模型、模型价格、主动压缩、扩展、服务器、实验性和关于，并提供跨页搜索。

## 入口

- 路由 `/settings`：`apps/app/src/shell/routes/routes.tsx`
- 窗口外壳：`apps/app/src/settings/shell.tsx`
- 页面状态与 URL：`apps/app/src/settings/surface.tsx`、`settings/route.ts`
- 设置页清单：`apps/app/src/settings/pages.ts`（`pageIcons`、`pageLabels`）
- 命令与快捷键：`apps/app/src/settings/command.tsx`、`settings/keybinds/keybinds.tsx`

## 代码地图

- `apps/app/src/settings/model.tsx` — 设置模型与持久化；字体、主题等写 CSS 变量
- `apps/app/src/settings/navigation.tsx`、`list.tsx`、`row.tsx` — 侧栏导航与行
- `apps/app/src/settings/search.tsx`、`apps/app/src/settings/search-machine.ts`、`apps/app/src/settings/scroller.ts` — 设置搜索、高亮、滚动
- `apps/app/src/settings/general/`、`appearance/`、`notifications/`、`experimental/`、`about/` — 各根页面
- `apps/app/src/settings/providers/`、`models/`、`pricing/`、`proactive-compaction/`、`servers/`、`workspaces/` — 数据型设置页（模型价格见 [model-pricing](model-pricing.md)，主动压缩见 [proactive-compaction](proactive-compaction.md)）
- `apps/app/src/settings/keybinds/` — 快捷键编辑与旧 id 迁移
- `apps/app/src/runtime/plugin/settings-page-view.tsx`、`settings-pages.ts` — 插件贡献的设置页
- `apps/app/src/settings/server-scope.tsx` — 服务器范围选择

## 数据

- 偏好通过 `persisted(...)` 存在 `runtime/persistence`，键与 schema 在 `settings/model.tsx`
- 设置不直接读后端；供应商、模型、服务器、工作区页面各自用公开 HTTP API 查询（见各页面）
- 插件设置页由插件宿主提供，设置窗口只渲染；插件自己拥有存储键；插件可用 `SettingsPage` 作为独立页、宿主页分区（`general`、`servers`、`experimental`），或用 `section` 把设置行放进宿主页主列表（`general`、`experimental`）
- 独立设置窗口通过 `platform.settingsWindow` 分支（`shell/shell.tsx`），同一套路由在窗口里复用

## 状态机

- `apps/app/src/settings/search-machine.ts` — 搜索框、结果、键盘选中
- `apps/app/src/settings/keybinds/machine.ts` — 快捷键录制
- 各页面目录内的 `machine.ts`：`general/`、`appearance/theme-picker-machine.ts`、`providers/machine.ts`、`servers/machine.ts`、`workspaces/project-machine.ts`、`about/machine.ts`、`extension-load-machine.ts`
- `apps/app/src/settings/rename-machine.ts` — 重命名项目/工作区

## 规则

- 读 `apps/app/AGENTS.md` 的「Localization」和「Fonts」：设置里的文案、字体预览都走 i18n 与字体角色，不写死字体族。
- 快捷键 id 改名要加迁移（`settings/keybinds/migration.ts` 与插件的 rename map）；不要让用户的旧绑定静默失效。
- 新增设置页时同时改 `pages.ts`（图标和标签）和设置搜索索引；只加组件不会出现在导航里。
- 实验性设置要能被构建开关关闭（`experimentalSettingsAvailable`），不要只在界面上隐藏。

## 官方对应

- 官方 `packages/app/src/settings/`（初始快照 v2.4.5）；2.4.6 的设置快捷键 `Mod+Shift+,` 与 Go 用量入口未搬，见 `docs/upstream-2.4.6-review.md` 第四节第 5 项。
- 2.6.5 的 Prompt 快捷键（#73023）接入 Shortcuts 面板的 `prompt.*` 行，见 [composer](composer.md)。
- 2.6.7 的 MCP Sign out（#74812）与 2.6.3 的集成登录提示在设置 › 供应商 / 扩展的 MCP 行提供入口，见 [providers-models](providers-models.md)。

## 测试

- `apps/app/src/settings/**/*.test.ts` — 搜索、路由、导航、快捷键、各页面机器
- `apps/app/test-browser/command-palette*.test.ts` — 设置命令与面板
