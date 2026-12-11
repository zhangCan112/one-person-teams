# 服务器连接与切换

管理自有 Web UI 连接的官方 OpenCode 服务器：本机托管服务、局域网/远程 server、配对链接与二维码、健康检查、登录失效、切换与移除。

## 入口

- 连接页：`apps/app/src/servers/connect/screen.tsx`，无可用 server 或登录失效时由 `shell/routes/routes.tsx` 显示
- 设置 › 服务器：`apps/app/src/settings/servers/servers.tsx`
- 服务器切换器：`apps/app/src/settings/servers/switcher.tsx`、`apps/app/src/servers/registry/row.tsx`
- 服务器行与菜单：`apps/app/src/servers/registry/row-menu.tsx`、`management.ts`

## 代码地图

- `apps/app/src/runtime/server/registry.tsx` — server 列表、当前 server、持久化与去重
- `apps/app/src/runtime/server/health.ts`、`health-machine.ts` — `/api/info` 健康检查与状态
- `apps/app/src/runtime/server/loopback.ts` — 判断同一个本机托管服务，避免重复添加
- `apps/app/src/runtime/server/current.tsx`、`scope.ts` — 当前 server 的 provider 与作用域
- `apps/app/src/servers/connect/machine.ts` — 连接流程（地址、配对、健康检查、超时）
- `apps/app/src/servers/connect/pairing.ts`、`redeem.ts` — 配对链接与兑换
- `apps/app/src/servers/connect/scanner.tsx`、`scanner-machine.ts` — 摄像头扫码
- `apps/app/src/servers/connect/browser.ts`、`method.tsx` — 环境判断与连接方式
- `apps/app/src/servers/registry/controller.ts`、`add-menu.tsx`、`label.tsx`、`plugin-row.tsx` — 列表与操作

## 数据

- server 列表是本地持久化状态：`runtime/server/persistence.ts` 的 `ServerState`，经 `registry.tsx` 读写
- 健康检查请求 `/api/info`；认证用 Basic 密码或配对得到的 token，编码在 `runtime/server/api.ts`
- server 返回的插件状态（`plugin.updated` 等）通过 `runtime/server/plugin-machine.ts` 合并
- 事件流按 server 分开：`runtime/server/client.tsx` 的 `createOpenCodeEventSource` 带 location 过滤

## 状态机

- `apps/app/src/servers/connect/machine.ts` — 地址解析、配对待兑换、健康检查、回调
- `apps/app/src/servers/connect/scanner-machine.ts` — 摄像头探测与扫码
- `apps/app/src/runtime/server/health-machine.ts` — 在线/离线/未授权
- `apps/app/src/servers/registry/controller.ts` 内的编辑/删除状态

## 规则

- 只通过公开 HTTP API 与服务器对话；不读官方状态文件，不启动/停止托管服务。见 ADR 0001。
- 密码和 token 不放进 DOM URL、图片地址或日志；媒体读取走 `runtime/server/media.ts` 的 API 路径。
- 明文 HTTP 的局域网来源不是安全上下文：窗口代码遵守 `apps/app/AGENTS.md` 的「Insecure Origins」。
- 同一个本机托管服务只能有一条记录；用 `loopback.ts` 判等，不要比较原始 URL 字符串。
- 连接失败要落到可重试状态，并保留用户已填地址；见机器的超时常量与 `unavailable.tsx`。

## 官方对应

- 官方 `packages/app/src/servers/` 与 `packages/app/src/runtime/server/`（初始快照 v2.4.5）
- 官方桌面端用主进程管理 server；本仓库改由页面直连，配对与扫码按浏览器能力降级

## 测试

- `apps/app/src/servers/**/*.test.ts` — 配对、地址、扫码、注册表
- `apps/app/src/runtime/server/*.test.ts` — 健康、去重、作用域、事件
