# opt-harness

## 自有 Web UI（`apps/`）

基于官方 OpenCode 的个人 Web 端 UI。初版是官方 v2.4.5 的 Web UI 原样拷贝，之后独立演进；官方 OpenCode 本身不 fork、不修改，只通过它的公开 HTTP API 使用。背景见 [ADR 0001](docs/adr/0001-hard-fork-web-ui-public-api-only.md)，术语见 [GLOSSARY.md](GLOSSARY.md)，整体计划见 [docs/initial-web-ui-plan.md](docs/initial-web-ui-plan.md)，代码出处见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

名字：界面和文档显示 `One Person Teams`（写在 `apps/app/src/app-name.ts`），不随语言翻译；代码标识符沿用改名前的包名 `opt-harness`，仓库里我们自己写的包用 `@opt-harness/*`。`@opencode/*` 是官方发布的 npm 包，只有 `@opencode/plugin`（`apps/plugin`，插件 SDK）是例外：它是我们拷贝的工作区包，保留原名是为了让为官方 OpenCode 写的第三方插件能直接加载。

### 前置条件

- Bun 1.4.4（`packageManager` 字段锁定）
- 本机装着官方 OpenCode（`opencode` 命令在 PATH 中）。启动命令会在托管服务没运行时自动执行 `opencode service start`

### 常用命令

| 命令 | 作用 |
| --- | --- |
| `bun install` | 安装依赖 |
| `bun dev` | 开发服务器，<http://127.0.0.1:3000>，`/api` 转发给官方托管服务 |
| `bun start` | 先构建，再启动 UI 托管进程，<http://127.0.0.1:5173>，并打开浏览器 |
| `bun run host` | 只启动 UI 托管进程（需要先构建） |
| `bun test` | 各包的单元测试 |

UI 托管进程、开发服务器和构建脚本都通过 `opencode service status` 找官方托管服务；没在运行就执行 `opencode service start` 并等它就绪。启动失败时打印 `opencode service start` 的退出码和输出，然后退出。想指定地址时设环境变量 `OPENCODE_SERVER_URL`。

### 发布版（双击启动的 Node 服务）

开发流程不变（`bun dev`、`bun start`、`bun run host` 仍然是 Bun 脚本）。只有需要分发时才构建发布形态：

```bash
bun run release
```

输出在 `release/one-person-teams/`：`server.mjs`（单文件 Node 服务，依赖已内联）、`web/`（静态页面，不含 source map）、`plugins/`（预构建的自带服务端插件）、Windows 的 `start.cmd` 和 macOS 的 `start.command`。

使用这台机器只需要 Node 20+ 和已经安装好的官方 OpenCode（`opencode` 命令在 PATH 中），不需要安装项目依赖，也不需要 Bun：

- 双击 `start.cmd`（Windows）或 `start.command`（macOS；如果外面拿到的副本丢了可执行位，先执行一次 `chmod +x start.command`）。
- 启动器先用 `opencode service status` 查官方托管服务地址；没在运行就执行 `opencode service start` 并等它就绪，再启动本地 Web 服务并打开 <http://127.0.0.1:5173>。启动失败时打印 `opencode service start` 的退出码和输出。
- 只启动官方托管服务，不停止或重启已经在运行的服务；找不到 `opencode` 命令时提示先安装官方 OpenCode。
- 自带的服务端插件在发布时已经预构建好，启动时只拷贝到全局插件目录，不再运行 `bun install`。
- 支持环境变量 `OPENCODE_SERVER_URL`（直接指定官方托管服务地址）、`UI_PORT`（默认 5173）、`UI_HOST`（默认 127.0.0.1）、`UI_OPEN=0`（不自动打开浏览器）。
- 同一份 `server.mjs`、`web/` 和 `plugins/` 在 Windows 和 macOS 上通用，不需要 Mac 构建机；macOS 上实际试跑一次确认路径即可。

### 配置 npm/Bun 镜像源

安装依赖时如果需要使用自定义的 npm 镜像源，可以运行：

```bash
bun run registry https://registry.example.com/
```

命令会以交互方式询问用户名和密码（不需要认证时用户名留空），并把配置写入当前用户的 `~/.npmrc`（npm 和 Bun 都会读取，全局生效）。

如果只想写入当前项目根目录的 `.npmrc`，加上 `--project`：

```bash
bun run registry https://registry.example.com/ --project
```

项目根目录的 `.npmrc` 已在 `.gitignore` 中忽略，不会进入 Git。

查看或移除配置（默认查看或移除全局配置）：

```bash
bun run registry show
bun run registry remove
```

`--project` 同样适用于 `show` 和 `remove`。

### 局域网访问

默认只监听本机（`127.0.0.1`），别的设备访问不了。要让手机或另一台电脑打开，用带 `:lan` 的命令：

| 命令 | 作用 |
| --- | --- |
| `bun start:lan` | 先构建，再让 UI 托管进程监听所有网卡（`0.0.0.0`），端口 5173（`UI_PORT` 可改） |
| `bun run host:lan` | 同上，但不构建（需要先构建） |
| `bun dev:lan` | 开发服务器监听所有网卡，端口 3000 |

也可以用环境变量指定任意地址：`UI_HOST`（托管进程）、`DEV_HOST`（开发服务器），设了就优先于 `--lan`。PowerShell 里写成 `$env:UI_HOST = "0.0.0.0"; bun start`。启动后会打印局域网地址，例如 `http://192.168.1.20:5173`；Windows 第一次会弹防火墙提示，需要放行 Bun。

启动后终端会打印每个局域网地址和一个二维码（二维码里就是 `http://<局域网 IP>:5173` 这个网址），手机用相机或微信扫一下就能打开，不用手输地址。

终端里启动提示的语言跟随系统：简体中文环境输出中文，其余输出英文；想指定就用 `ONE_PERSON_TEAMS_LANG=zh` 或 `=en`（PowerShell 里写成 `$env:ONE_PERSON_TEAMS_LANG = "en"; bun start`）。

**没有密码，只在可信的网络里这样做。** 任何能打开这个地址的人都能用这个界面驱动官方托管服务，包括执行命令。在公共 Wi-Fi 上不要打开。

UI 托管进程和开发服务器都通过 `opencode service status` 找官方托管服务；没在运行就自动执行 `opencode service start`，失败时打印原因。想指定地址时设环境变量 `OPENCODE_SERVER_URL`。

### 结构

```
apps/app          Web UI 本体（SolidJS + Vite + Tailwind 4）
apps/ui           组件库与设计令牌
apps/session-ui   会话时间线与消息渲染
apps/gui-plugins  内置 GUI 插件
apps/plugin       插件 SDK
apps/patchmark    流式 Markdown 补丁解析
apps/ghostty-web  ghostty-web 终端模拟器的内部副本（预编译产物，出处见该目录的 UPSTREAM.md）
plugins/          我们自己的插件，由官方托管服务加载，见 docs/adr/0003-custom-plugins-under-plugins.md
patches/          上游给 7 个依赖打的补丁
scripts/host.ts   UI 托管进程：静态文件 + 转发 /api、事件流与终端 WebSocket
docs/             ADR 与计划
```

`plugins/` 下每个目录是一个插件的源码，都是跑在官方托管服务里的服务端插件，装在全局插件目录才生效。

- `plugins/harness-modes`：One Person Teams 自带的两个模式（id：`minimal`、`creator`），在 Agent 选择器里和官方的 `build`、`plan` 并列，插件里的说明是英文。**极简模式**（英文 `Minimal`）默认只有终端和读文件两种工具，配固定的系统提示词，用来测试和对比模型的基础表现；新会话发送第一条消息前可在输入区为这个会话额外开放工具或技能（会话级权限，不改默认基线）。**创造模式**（英文 `Creator`）帮用户扩展 One Person Teams，它知道有哪些扩展手段、放在哪、怎样验证。自有 Web UI 的模式选择器按语言显示这两个标签，选择时发出的仍是 id。不用手动装：`bun dev` 和 `bun run host` 启动时会自动把它同步到全局插件目录并保持最新（见 `docs/adr/0004-bundled-modes-via-global-plugin.md`）。
- `plugins/pinpoint-tool`：Pinpoint 的模型工具 `pinpoint`，把方案按要点交给用户逐点评审，经官方 `session.form` 请求与内置 GUI 插件 `apps/gui-plugins/src/pinpoint` 配合；启动时自动同步到全局插件目录。决定见 `docs/adr/0010-pinpoint-review-panel.md`。
- `plugins/glm-quota-wakeup`：智谱额度耗尽后按重置时间自动唤醒会话。要手动装：`bun run --cwd plugins/<插件名> scripts/sync-global.ts`，改了代码重新拷一次。

每个插件目录里有说明和选项。「轨迹」页签不需要插件：它读官方公开接口 `experimental.session.contextUsage`，任何项目的会话都有请求圆点和系统提示词。

官方 API 客户端等 `@opencode/*` 包的版本只写在根 `package.json` 的 `catalog` 里（`@opencode/client` 等均为 2.6.7）。升级：先升级全局 OpenCode，再把这些版本改到同一版本，然后 `bun install && bun test`。
