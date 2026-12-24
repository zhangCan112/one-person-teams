# 会话页

单个会话的主屏幕：解析路由、加载会话与消息、显示头部和侧边面板，并承载分叉、回退、会话交接、重命名、导出和删除等会话级操作。时间线和输入区各有一条，见 [timeline](timeline.md) 与 [composer](composer.md)。

## 入口

- 路由 `/server/:serverKey/session/:id`：`apps/app/src/shell/routes/routes.tsx`
- 路由装配：`apps/app/src/session/route.tsx`（`TargetSessionRouteContent`）
- 屏幕：`apps/app/src/session/screen.tsx`（`SessionScreenView`）
- 会话标签：`apps/app/src/shell/tabs/tabs.tsx`；路由与标签的同步在 `shell/titlebar/route-sync.ts`

## 代码地图

- `apps/app/src/session/route.tsx` — 解析参数、选择 server、装配 provider
- `apps/app/src/session/session-resolution.ts`、`resolution-machine.ts` — 会话是否存在、是否属于该 server、重定向与错误
- `apps/app/src/session/model.ts` — 会话页控制器：身份、数据、历史、标题、忙碌状态
- `apps/app/src/session/screen.tsx` — 屏幕布局：时间线、输入区、侧边面板、主页签层、移动端视图
- `apps/app/src/runtime/plugin/main-tabs.tsx` — 顶级页签条（对话 + `region: "main"` 的面板页）与整页内容层
- `apps/app/src/session/session-frame.tsx` — 会话面板外观
- `apps/app/src/session/session-identity-header.tsx` — 会话标题、位置、分支与菜单
- `apps/app/src/session/header/` — 头部动作、适配测量、工作指示器
- `apps/app/src/session/commands/` — 会话命令（导出 JSON / Markdown、分叉、跳转、重命名、重新生成标题）
- `apps/app/src/session/session-export-menu.tsx` — 会话菜单里的 `Export` 子菜单（JSON / Markdown）
- `apps/app/src/session/` 根目录 — `fork*`、`revert*`、`handoff*`、`delete-machine.ts`、`session-copy-menu.tsx`、`archive-session.ts`（行右键菜单的统一归档动作：调用公开 HTTP API、刷新缓存列表并关闭标签）等会话操作
- `apps/app/src/session/route-error.tsx`、`server-unavailable-panel.tsx` — 找不到会话、server 不可用、登录失效

## 数据

- 会话与消息通过 `useData()`（`apps/app/src/runtime/server/current.tsx`）读取；查询、乐观更新与事件合并在 `runtime/server/data.ts` 和 `runtime/server/sync.tsx`
- server 连接由路由里的 `serverKey` 解析到 `runtime/server/registry.tsx`，再经 `ServerProvider` 提供当前 server
- 会话列表排序、归档、删除等集合级状态在 `runtime/server/data.ts`，不要在页面复制
- 导出会话走 `session/commands/export.ts`（读取、序列化、MIME 与文件名）和 `export-markdown.ts`（Markdown 序列化）；导出状态机按 server + session + 格式记录进行中的导出，JSON 与 Markdown 可并行；分叉、回退、交接都调用公开 HTTP API，具体方法看各自模块

## 状态机

- `apps/app/src/session/viewed-machine.ts` — 当前会话被查看/离开
- `apps/app/src/session/sizing-machine.ts` — 侧边面板宽度
- `apps/app/src/session/resolution-machine.ts` — 路由解析：加载、就绪、重定向、错误
- `apps/app/src/session/fork-machine.ts`、`revert-machine.ts`、`handoff-machine.ts`、`delete-machine.ts` — 各会话操作的步骤与失败恢复
- `apps/app/src/session/header/fit-machine.ts` — 头部控件放不下时的折叠

## 规则

- 读 `apps/app/AGENTS.md` 的「Timeline stability」：头部和命令不能每次转写变化都重建；命令列表只读转写的派生事实，不读整棵转写。
- 面板是插件贡献的，宿主在 `apps/app/src/runtime/plugin/`；会话页只提供 `MountedSession` 和槽位，不要在这里识别具体插件 id（见 `apps/gui-plugins/AGENTS.md` 的 Host boundary）。
- server 认证失效、server 消失、会话属于子会话，都要走到一个可见状态，不允许空白页或无限 loading。

## 官方对应

- 官方 `packages/app/src/session/`（初始快照 v2.4.5）；本仓库随 2.4.6 适配移除了模型速度档位，并把 `provider.go-access` 加入失败召回。
- 2.6.7 搬入：会话导出 Markdown（#74448，命令面板、会话头、Home 行、标签/置顶/侧栏/Inbox 菜单与 Context 面板），见 `docs/upstream-2.6.7-review.md`。
- 侧边面板体系与官方一致，但第三方插件的界面代码包改由托管服务的公开接口获取，见 ADR 0002。

## 测试

- `apps/app/src/session/**/*.test.ts` — 解析、分叉、回退、交接、删除、头部适配
- `apps/app/test-browser/` — 会话页与命令面板、输入区、模型选择的协作
