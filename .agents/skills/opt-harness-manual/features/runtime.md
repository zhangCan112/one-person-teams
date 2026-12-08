# 数据层：公开 HTTP API、事件流、缓存与持久化

自有 Web UI 与官方 OpenCode 之间只有公开 HTTP API。这个条目覆盖客户端创建、事件流、跨页数据、乐观更新、本地持久化和平台适配。具体的页面查询写在各功能条目里。

## 入口

- 全局 server 上下文：`apps/app/src/runtime/server/runtime.tsx`（`GlobalProvider`）
- 当前 server：`apps/app/src/runtime/server/current.tsx`（`ServerProvider`、`useServer`、`useData`）
- SDK 与事件：`apps/app/src/runtime/server/client.tsx`
- 本地持久化：`apps/app/src/runtime/persistence/`

## 代码地图

网络与事件：

- `apps/app/src/runtime/server/api.ts` — 用 `@opencode/client/promise` 创建每个 server 的客户端；Basic 认证、媒体引用
- `apps/app/src/runtime/server/client.tsx` — 连接状态、SDK、事件源（按 location 过滤）
- `apps/app/src/runtime/server/request-queue.ts`、`refcount.ts`、`scoped-cache.ts` — 串行请求、引用计数、按作用域缓存
- `apps/app/src/runtime/server/health.ts`、`health-machine.ts` — 健康与未授权
- `apps/app/src/runtime/server/media.ts`、`image.ts`、`tool-file.ts` — 媒体与工具文件读取
- `apps/app/src/runtime/server/errors.ts` — 服务端错误到界面错误的转换

数据与同步：

- `apps/app/src/runtime/server/data.ts` — 会话集合、乐观更新、删除/归档、最近使用
- `apps/app/src/runtime/server/sync.tsx` — 全局/项目/配置查询（TanStack Query）
- `apps/app/src/runtime/server/global-sync/` — 初始化、子 store、类型与工具
- `apps/app/src/runtime/server/server-sync/` — 连接、endpoint 同步机器
- `apps/app/src/runtime/server/types.ts` — 服务端数据类型别名

持久化与平台：

- `apps/app/src/runtime/persistence/persist.ts`、`storage.ts`、`schema.ts` — `persisted(...)`、schema、读写
- `apps/app/src/runtime/persistence/drafts.ts`、`drafts-machine.ts` — 草稿
- `apps/app/src/runtime/persistence/namespace.ts` — 键命名空间
- `apps/app/src/runtime/platform/` — 路由基路径、外部链接、PWA、键盘与平台判断
- `apps/app/src/runtime/server/errors.ts`、`apps/app/src/runtime/i18n/` — 错误描述与语言，见 [localization](localization.md)

## 数据

- 所有服务端数据以 `@opencode/client` 为唯一入口；版本写在根 `package.json` 的 `catalog`，不手写 fetch 绕过客户端
- 事件是增量来源；重连后按 [timeline](timeline.md) 的历史修复规则重新对齐，不要自己轮询补齐
- 持久化键有版本和迁移；`runtime/persistence/README.md` 是 schema/默认值/恢复规则的权威说明
- 服务端 experimental 接口在使用处标注；升级客户端版本时先比对类型

## 状态机

- `apps/app/src/runtime/server/health-machine.ts`、`connection` 状态 — server 可用性
- `apps/app/src/runtime/server/request-queue-machine.ts` — 串行请求
- `apps/app/src/runtime/server/plugin-machine.ts` — 插件状态
- `apps/app/src/runtime/persistence/persist-machine.ts`、`storage-machine.ts`、`namespace-machine.ts`、`drafts-machine.ts` — 存储加载与迁移

## 规则

- 只通过公开 HTTP API 与官方 OpenCode 对话，不读它的状态文件、数据库或内部模块。见 ADR 0001。
- 不绕过 `runtime/server/api.ts` 建第二个客户端；认证、媒体引用和基地址都在那里处理。
- 事件与请求可能交错到达：以事件为准，旧的快照不能覆盖新事件；见 `apps/app/AGENTS.md` 的「State Machines」。
- 持久化 schema 改动必须能读旧数据；损坏的单个字段按初始值恢复，不让整个 store 失效。
- 前台重连、切 server、切会话都是身份变化，旧结果要按 attempt/key 丢弃。

## 官方对应

- 官方 `packages/app/src/runtime/`（初始快照 v2.4.5）；本仓库去掉了 Electron 主进程路径，server 连接改由页面直连。
- 官方 2.4.6 的事件订阅上游过滤（#68027）随客户端包升级获得。

## 测试

- `apps/app/src/runtime/server/**/*.test.ts` — 客户端、数据、健康、队列、作用域、事件
- `apps/app/src/runtime/persistence/**/*.test.ts` — schema、恢复、迁移、草稿
- `apps/app/src/runtime/platform/**/*.test.ts` — 基路径、拖出、外部链接
