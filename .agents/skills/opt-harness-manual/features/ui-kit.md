# 组件库、主题、字体与动效

`apps/ui` 是自有 Web UI 的共享组件与设计令牌：按钮、表单、对话框、菜单、图标、主题、字体、滚动条、加载指示、动效和组件 Lab。应用、会话渲染和插件都从这里取。

## 入口

- 包入口：`apps/ui/package.json` 的 `exports`（`@opt-harness/ui/*`）
- 主题：`apps/ui/src/theme/context.tsx`，主题定义在 `apps/ui/src/theme/themes/`
- 字体组件：`apps/ui/src/components/font.tsx`；字体面在 `apps/app/src/index.css`
- 图标：`apps/ui/src/icons/catalog.ts`、`apps/ui/src/icons/registry.ts`
- 动效：`apps/ui/src/motion/`、`apps/ui/src/motion-tuning*.ts`

## 代码地图

- `apps/ui/src/actions/`、`forms/`、`overlays/`、`navigation/`、`data-display/`、`layout/` — 组件
- `apps/ui/src/feedback/` — `Loader`、`ActivityRing`、`ProgressCircle`、`toast`
- `apps/ui/src/components/spinner.tsx`、`apps/ui/src/components/menu-scroll.tsx`、`apps/ui/src/components/scroll-view.tsx`、`apps/ui/src/components/font.tsx` — 旋转指示、菜单滚动、时间线滚动、字体
- `apps/ui/src/styles/` — 全局样式、滚动条、设计令牌
- `apps/ui/src/theme/` — 主题解析、v2 变量、主题色、桌面主题 schema
- `apps/ui/src/typography/` — wordmark、slash、text-shimmer
- `apps/ui/src/lab/` — 组件 Lab 的夹具；应用里的 Lab 页在 `apps/app/src/lab/`
- `apps/ui/src/context/` — dialog、i18n、focus-rescue、file 等上下文
- `apps/ui/AGENTS.md` — 本地化、状态、时间线稳定、排版的包内规则

## 数据

- 主题、字体、动效偏好由设置写入：应用设置模型把字体写进 CSS 变量，主题 provider 应用颜色
- 组件库不发请求，不拥有服务端数据
- 组件状态尽量用 `createStore` 或显式机器；跨组件状态走 context

## 规则

读 `apps/ui/AGENTS.md`，以及 `apps/app/AGENTS.md` 的「Typography」「Fonts」「Loading Indicators」「Scrolling」「Floating surfaces over native pages」。最容易踩的：

- 字体只用角色变量（UI/代码/终端），不写 `Inter`、`monospace` 等字面族；字体面只加在 `apps/app/src/index.css`。
- `Spinner` 只表示 AI 在工作；其余加载用 `Loader`，不改共享指示器的样式来冒充另一种。
- 菜单/弹出列表用 `MenuScroll`，页面滚动用原生 `overflow` + `data-scrollable`；不要设 `scrollbar-width`。
- 浮动层覆盖原生页时要标 `data-floating-overlay`。
- 主题色和图标从 catalog 取，不在组件里内联 SVG 或颜色值。

## 官方对应

- 官方 `packages/ui/`（初始快照 v2.4.5）
- 本仓库把品牌图标换成自己的 `docs/brand/` 产物；字体规则与上游一致，OpenMono 图标字体随应用发布

## 测试

- `apps/ui/src/**/*.test.ts` — 组件、主题、动效、i18n、滚动
- `apps/ui/src/motion-tuning*.test.ts` — 动效参数
- 组件 Lab：`apps/app/src/lab/catalog.ts` 与 `*.lab.tsx` 页面，用于手工核对状态
