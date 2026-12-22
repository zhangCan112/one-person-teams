# UI 托管进程、开发服务器与构建

把构建产物提供给浏览器，并把 `/api` 与 `/auth` 请求、事件流和终端 WebSocket 转交给本机官方托管服务。这个进程只做托管和转发，不读官方状态文件，也不启停官方服务。

## 入口

- 托管进程：`scripts/host.ts`（`bun run host`、`bun start`）
- 开发服务器：`scripts/dev.ts`（`bun dev`、`bun dev:lan`）
- 构建与启动：`scripts/build.ts`（`bun run build`）
- 自带的服务端插件的同步：`scripts/bundled-plugins.ts`（`bun run plugins:sync` 手动重新同步；两个启动脚本启动时自动调用）
- 地址解析：`scripts/service-url.ts`
- 监听地址与局域网：`scripts/listen-address.ts`
- 终端二维码：`scripts/qr.ts`

## 代码地图

- `scripts/host.ts` — 静态文件、SPA 回落、`/api` 与 `/auth` 转发、事件流/终端 WebSocket 转发、启动提示与二维码
- `scripts/dev.ts` — Vite 开发服务器，同样把 `/api` 代理给托管服务
- `scripts/build.ts` — 先解析托管服务地址，再直接运行 Vite 的 `vite.js`（绕过 `bun run` 启动垫片导致的 PWA 临时目录问题）
- `scripts/bundled-plugins.ts` — 自带的服务端插件（`BUNDLED_PLUGINS`）：算源码指纹，和全局副本的 `.source-hash` 比对，变了才拷贝、把 `catalog:` 和 `workspace:` 版本换成固定版本、在副本里 `bun install`；见 [modes](modes.md)
- `scripts/service-url.ts` — `OPENCODE_SERVER_URL` 优先，否则重试 `opencode service status`；把 `0.0.0.0` 换成 `127.0.0.1`
- `scripts/listen-address.ts` — `--lan`、`UI_HOST`、局域网地址与安全警告
- `scripts/cli-i18n.ts` — 终端输出语言的探测（`detectCliLocale`）：按 `ONE_PERSON_TEAMS_LANG`、`LC_ALL`、`LC_MESSAGES`、`LANG` 取第一个非空的，再退到进程 locale
- `apps/app/vite.config.ts`、`apps/app/vite.pwa.ts`、`apps/app/vite.icons.ts` — 构建、PWA、图标与代理；`OPENCODE_SERVER_URL` 在构建时注入

## 数据

- 不持久化任何数据；托管进程是静态服务器 + 反向代理
- 唯一写磁盘的地方是自带的服务端插件的副本：`~/.config/opencode/plugins/<插件名>`，带一个记录源码指纹的 `.source-hash`
- 请求分流：`/api`、`/auth` 前缀转给托管服务；无扩展名且不在 `/_assets`、`/icons` 下的路径回落 `index.html`，带扩展名但文件不存在就 404
- 托管服务地址来自环境变量或官方 CLI；不读官方内部状态文件
- 启动时探测 `/api/info`：带密码时返回 401 也算服务在跑，连不上才提示用户先启动
- 局域网访问没有密码，终端会打印地址和二维码，并给出警告
- 启动脚本（`scripts/host.ts`、`dev.ts`、`build.ts`、`scripts/bundled-plugins.ts`）和 `apps/app/vite.config.ts` 的终端提示按系统语言输出中文或英文：简体中文环境输出中文，其余输出英文；可用环境变量 `ONE_PERSON_TEAMS_LANG=zh` 或 `=en` 指定（`scripts/cli-i18n.ts`；Vite 配置里内联同一份探测）

## 规则

- 只通过公开 HTTP API 与官方服务对话；不修改官方 OpenCode，不替用户启停托管服务。见 ADR 0001。
- 托管服务没在跑时只提示；任何 HTTP 响应都当作“在跑”，带密码的接口由服务端返回 401。
- 转发时托管服务连不上返回 502，响应体中途断开时正常结束该响应流，不抛未处理异常；事件流由浏览器自行重连，托管服务恢复后继续可用。
- 转发要保持 WebSocket 与事件流的语义；不要把事件流改成轮询。
- 局域网监听必须保留“无密码、只在可信网络使用”的提示；不要在代码里悄悄加默认密码或默认对外开放。
- 端口、监听地址和自动打开浏览器的行为由 README 记载；改环境变量时同步 README。
- 自带的服务端插件装不上时只告警，不挡界面启动；不要让它变成启动的硬前提。

## 官方对应

- 无直接官方对应：官方以可执行文件内置 Web UI，本仓库用独立托管进程提供自有 Web UI。开发服务器基于官方 Vite 配置改造。
- 官方公开 API 是转发目标；版本差异见 [upstream](upstream.md) 与 `/api/info`。

## 测试

- `scripts/cli-i18n.test.ts` — 终端语言的探测（仓库根目录 `bun run test:scripts`）
- 其余脚本没有单元测试；改动后按 README 冒烟：
  - `bun dev` 打开开发地址，确认 `/api` 请求成功
  - `bun start` 确认构建产物、SPA 回落、事件流与终端可用
  - `bun start:lan` 确认局域网地址、二维码和警告
