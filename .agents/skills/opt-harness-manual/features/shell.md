# 外壳：布局、标签页、侧栏、命令面板与通知

应用的常驻外壳：路由根布局、侧栏与会话标签、标题栏、移动端抽屉、命令面板与快捷键、通知/toast、深链和错误页。

## 入口

- 根布局：`apps/app/src/shell/shell.tsx`（`Layout`，设置窗口走 `SettingsWindowShell` 分支）
- 路由挂载：`apps/app/src/app.tsx` 的 `AppInterface` 与 `shell/routes/routes.tsx`
- 标题栏与侧栏：`apps/app/src/shell/titlebar/titlebar.tsx`、`shell/sidebar-toggle.tsx`、`shell/sidebar-peek.ts`

## 代码地图

布局与导航：

- `apps/app/src/shell/state/layout.tsx` — 路由、首页选择、面板布局的跨页状态
- `apps/app/src/shell/titlebar/` — 标签条、最近会话、项目行、标签组、标题栏菜单
- `apps/app/src/shell/tabs/` — 标签模型、预览、固定、恢复、持久化
- `apps/app/src/shell/navigation/` — 新导航的列表、分组、筛选、行布局
- `apps/app/src/shell/project-navigation.ts` — 首页/项目落地页的分支
- `apps/app/src/shell/mobile-drawer.tsx`、`mobile-panel-drawer.tsx`、`panel-motion.ts` — 移动端与面板动效

命令与输入：

- `apps/app/src/shell/commands/command.tsx` — 命令注册表与执行
- `apps/app/src/shell/commands/palette.ts`、`command-search.tsx`、`search-machine.ts` — 命令面板
- `apps/app/src/shell/commands/keymap.ts`、`desktop-menu.ts`、`key-sequence.tsx` — 快捷键、菜单、序列提示
- `apps/app/src/shell/commands/session-search.tsx` — 会话搜索

通知与外部入口：

- `apps/app/src/shell/notifications/notification.tsx`、`coordinator.ts`、`toast.tsx`、`sound.ts` — 通知与声音
- `apps/app/src/shell/deep-links/` — `opencode://` 等链接的路由与提示词预览
- `apps/app/src/shell/errors/` — 错误页与错误描述
- `apps/app/src/tips/` — 启动提示的 toast 队列

## 数据

- 标签、侧栏、面板宽度等通过 `runtime/persistence` 持久化；标签 schema 在 `shell/tabs/schema.ts`
- 会话列表/最近会话来自 `runtime/server/data.ts`；标签只存引用（server + session id）
- 命令面板搜索本地命令 + 会话/文件结果，不直接请求服务端全量数据
- 通知由 `coordinator.ts` 合并；声音与系统通知受设置控制（`settings/notifications/`）

## 状态机

- `apps/app/src/shell/state/layout.tsx` 的路由/选择状态
- `apps/app/src/shell/tabs/hydration-machine.ts`、`preview-machine.ts`、`promotion-machine.ts` — 标签恢复、预览、提升
- `apps/app/src/shell/panel-motion-machine.ts`、`sidebar-peek-machine.ts` — 面板与侧栏手势
- `apps/app/src/shell/commands/suspend-machine.ts`、`highlight-machine.ts`、`search-machine.ts` — 命令面板
- `apps/app/src/shell/titlebar/tab-*-machine.ts`、`route-machine.ts` — 标签组、拖拽、路由同步
- `apps/app/src/shell/notifications/focus-lock-machine.ts`、`machine.ts` — 通知

## 规则

- 读 `apps/app/AGENTS.md` 的「Floating surfaces over native pages」：覆盖浏览器面板等原生页的浮动层要标 `data-floating-overlay`，否则会被原生页盖住。
- 会话标签只存引用（server + session id），不存会话副本；草稿标签另有草稿状态。会话改名、归档、删除由 data 层驱动标签显示。
- 新增命令时同时考虑命令面板、快捷键和菜单；快捷键 id 改名要迁移（见 [settings](settings.md)）。
- 移动端与桌面共用一套路由；新布局先看 `shell/mobile-*.tsx` 的断点与安全区变量。

## 官方对应

- 官方 `packages/app/src/shell/`（初始快照 v2.4.5）；本仓库改了品牌、移动端安全区、去掉了桌面端反馈入口
- 官方 2.4.6 的侧栏“+”菜单与空面板（#68593）未搬；见 `docs/upstream-2.4.6-review.md`

## 测试

- `apps/app/src/shell/**/*.test.ts` — 标签、命令、通知、深链、布局机器
- `apps/app/test-browser/command-palette*.test.ts`、`auto-scroll.test.ts` — 面板与外壳交互
