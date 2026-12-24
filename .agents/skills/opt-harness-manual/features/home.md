# 首页

用户打开应用后看到的项目与会话总览：选择项目、搜索并打开会话、新建会话、归档或删除会话、导入本地项目。开启新的项目导航后，首页还会直接进入单个项目的落地页。

## 入口

- 路由 `/`：`apps/app/src/shell/routes/routes.tsx`
- 页面装配：`apps/app/src/home/route.tsx`（`Home` 与 `HomeOverview`）
- 项目落地页：`apps/app/src/home/projects/landing.tsx`，由 `shell/project-navigation.ts` 决定走哪条分支

## 代码地图

- `apps/app/src/home/model.ts` — 首页控制器，组合项目、会话和搜索
- `apps/app/src/home/machine.ts` — 服务器与项目选择状态
- `apps/app/src/home/sessions/` — 会话分组、行、搜索、打开、归档（行右键菜单与 `archiveHomeSession`）、删除确认、导出菜单（JSON / Markdown 子菜单）
- `apps/app/src/home/projects/` — 项目列、导入、浏览目录、右键菜单、图标、落地页
- `apps/app/src/home/scroll.ts` — 首页滚动与外部滚动条
- `apps/app/src/shell/state/layout.tsx` — `layout.home.selection` 等跨页选择的存放处

## 数据

- 会话列表来自 `apps/app/src/runtime/server/data.ts`（含归档 override、最近使用排序），查询入口在 `apps/app/src/home/sessions/queries.ts`
- 项目列表与目录来自 `apps/app/src/runtime/server/sync.tsx` 的全局项目查询
- 项目导入是本地目录浏览 + 服务端项目接口，逻辑在 `apps/app/src/home/projects/import-machine.ts`
- 首页不在任何 server scope 内；需要 server 数据的区块自己用 `ServerProvider` 包起来（见 `HomeProviderTip`）

## 状态机

- `apps/app/src/home/machine.ts` — 服务器/项目选择：hydrating → verifying → ready
- `apps/app/src/home/sessions/load-machine.ts` — 会话列表加载与重试
- `apps/app/src/home/sessions/search-machine.ts` — 搜索框、结果与键盘选中
- `apps/app/src/home/sessions/row-machine.ts` — 会话行菜单与忙碌状态
- `apps/app/src/home/projects/import-machine.ts` — 导入项目的步骤与失败恢复

## 规则

- 改动前读 `apps/app/AGENTS.md` 的「Suspense」和「Scrolling」：首屏资源要按 `resource.state` 判断，不能直接读 `resource()` 把整页挂起。
- 首页的滚动容器是 `ScrollView` 的少数合法用法之一；列表不要在行上做全量 memo（见「Timeline stability」的 transcript 规则）。
- 会话归档、删除是乐观更新，失败回滚在 `runtime/server/data.ts`；不要在页面里另写一份状态。

## 官方对应

- 官方 `packages/app/src/home/`（初始快照 v2.4.5）；本仓库改了品牌、桌面入口和部分移动端布局。
- 官方 2.4.6 的新版导航列表、视图菜单与 Custom 行布局没有搬入；见 `docs/upstream-2.4.6-review.md` 第四节第 6 项。

## 测试

- `apps/app/src/home/**/*.test.ts` — 选择、搜索、加载、导入、行状态
- `apps/app/test-browser/` — 首页跨组件行为（命令面板、滚动等共享用例）
