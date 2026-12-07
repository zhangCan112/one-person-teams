# opt-harness

## 自有 Web UI（`apps/`）

基于官方 OpenCode 的个人 Web 端 UI。初版是官方 v2.4.5 的 Web UI 原样拷贝，之后独立演进；官方 OpenCode 本身不 fork、不修改，只通过它的公开 HTTP API 使用。背景见 [ADR 0001](docs/adr/0001-hard-fork-web-ui-public-api-only.md)，术语见 [GLOSSARY.md](GLOSSARY.md)，整体计划见 [docs/initial-web-ui-plan.md](docs/initial-web-ui-plan.md)，代码出处见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

名字：界面显示 `OPT Harness`（写在 `apps/app/src/app-name.ts`），包名 `opt-harness`。仓库里我们自己写的包用 `@opt-harness/*`；`@opencode/*` 是官方发布的 npm 包，只有 `@opencode/plugin`（`apps/plugin`，插件 SDK）是例外：它是我们拷贝的工作区包，保留原名是为了让为官方 OpenCode 写的第三方插件能直接加载。

### 前置条件

- Bun 1.4.4（`packageManager` 字段锁定）
- 本机装着官方 OpenCode，并且官方托管服务在运行：`opencode service start`

### 常用命令

| 命令 | 作用 |
| --- | --- |
| `bun install` | 安装依赖 |
| `bun dev` | 开发服务器，<http://127.0.0.1:3000>，`/api` 转发给官方托管服务 |
| `bun start` | 先构建，再启动 UI 托管进程，<http://127.0.0.1:5173>，并打开浏览器 |
| `bun run host` | 只启动 UI 托管进程（需要先构建） |
| `bun test` | 各包的单元测试 |

UI 托管进程和开发服务器都通过 `opencode service status` 找官方托管服务；想指定地址时设环境变量 `OPENCODE_SERVER_URL`。

### 结构

```
apps/app          Web UI 本体（SolidJS + Vite + Tailwind 4）
apps/ui           组件库与设计令牌
apps/session-ui   会话时间线与消息渲染
apps/gui-plugins  内置 GUI 插件
apps/plugin       插件 SDK
apps/patchmark    流式 Markdown 补丁解析
patches/          上游给 7 个依赖打的补丁
scripts/host.ts   UI 托管进程：静态文件 + 转发 /api、事件流与终端 WebSocket
docs/             ADR 与计划
```

官方 API 客户端等 `@opencode/*` 包的版本只写在根 `package.json` 的 `catalog` 里（`@opencode/client` 等均为 2.4.5）。升级：先升级全局 OpenCode，再把这些版本改到同一版本，然后 `bun install && bun test`。
