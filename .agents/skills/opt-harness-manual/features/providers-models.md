# 供应商连接与模型选择

连接模型供应商（API key、OAuth、远程/自定义供应商、MCP 登录），列出与筛选模型，处理模型变体、付费/未付费状态和默认模型。

## 入口

- 模型选择器：`apps/app/src/providers/models/select-dialog.tsx`，命令与输入区模型 chip 打开
- 设置 › 供应商：`apps/app/src/settings/providers/providers.tsx`
- 设置 › 模型：`apps/app/src/settings/models/models.tsx`
- 供应商目录：`apps/app/src/providers/catalog/providers.ts`

## 代码地图

- `apps/app/src/providers/catalog/` — 供应商目录、排序、集成、插件贡献、重试
- `apps/app/src/providers/connect/` — 连接流程：对话框、表单、远程、MCP（含 Sign out）、扫码/登录、OAuth notice 与集成登录提示、账户
- `apps/app/src/providers/models/` — 模型列表、分组、搜索、详情、变体（含 `defaultVariant`）、agent、未付费提示、模型图标
- `apps/app/src/providers/models/models.tsx` — 模型上下文 provider
- `apps/app/src/providers/provider-icon.ts` — 供应商图标解析（2.4.6 从 `provider-group.tsx` 抽出）
- `apps/app/src/usage/go-meter.tsx` — 选择器头部的用量条，见 [usage](usage.md)

## 数据

- 供应商与模型列表来自公开 HTTP API，经 `runtime/server/current.tsx` 的 server scope 读取；类型在 `runtime/server/types.ts`；`runtime/server/global-sync/utils.ts` 的 `normalizeProviderList` 保留 `Model.Info.experimental.defaultVariant`（仅当其命中模型 variants）
- 连接、断开、设置默认模型、MCP 登录都调用公开 API；连接失败的提示在 `providers/connect/controller.ts`
- 供应商目录会合并配置里的自定义供应商和插件贡献；模型过滤/排序在 `providers/models/models.tsx`
- 最近的模型、可见性等偏好通过 `persisted(...)` 存储

## 状态机

- `apps/app/src/providers/connect/machine.ts`、`dialog-machine.ts`、`form-machine.ts` — 连接流程
- `apps/app/src/providers/connect/mcp-machine.ts` — MCP 登录、启用/停用与 Sign out（`apps/gui-plugins/src/details/mcp-machine.ts` 是插件面板侧的同构实现）
- `apps/app/src/providers/models/paint-machine.ts`、`select-dialog-machine.ts`、`selection-machine.ts` — 选择器渲染与选择
- `apps/app/src/providers/catalog/retry.ts` — 目录加载重试

## 规则

- 读 `apps/app/AGENTS.md` 的「Suspense」：模型选择器首屏不能因为重新取数而清空；`paint.ts` 与 `paint-machine.ts` 就是为此存在。
- 列表与菜单滚动用 `MenuScroll`，不要给选择器加原生滚动条（见「Scrolling」）。
- 供应商图标是唯一入口：新增供应商时改 `provider-icon.ts` 和图标资源，不在各处内联 logo。
- 2.4.6 删除了模型速度（`Model.Speed`）；不要重新引入 speed 选择或持久化字段，见 `docs/upstream-2.4.6-review.md`。

## 官方对应

- 官方 `packages/app/src/providers/`（初始快照 v2.4.5）
- 2.4.6 的子代理模型图标来自官方 `provider-icon.ts` 抽取；Go 用量设置项未搬
- 2.6.7 搬入：已登录 MCP 服务器的 Sign out（#74812），通过 `integration.get`、逐个 `credential.remove` 清除凭据后刷新 MCP 列表，不调用 connect/disconnect；app 侧与 details 插件侧各有一套状态机
- 2.6.3 遗留搬入：`Integration.Attempt.notice`（OAuth 连接步骤提示）、`Integration.Info.experimental.status`（需要登录提示）、`Model.Info.experimental.defaultVariant`（模型默认 effort 展示与选择回落），见 `docs/upstream-2.6.3-review.md`

## 测试

- `apps/app/src/providers/**/*.test.ts` — 目录、连接、模型过滤、选择器、变体
- `apps/app/test-browser/model-*.test.ts` — 模型选择器的可见性、选择与持久化
