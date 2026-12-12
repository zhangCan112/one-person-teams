# 执行计划：请做最终确认

五轮下来设计树上已经没有未问的分支。这份是把全部决定收拢成的执行计划。**你在这一页上点 Apply changes 且不带任何批注，就表示我们达成了共识，我随即从第 0 步开始执行；在那之前我不会动仓库里的任何文件。**

## 一、这个项目是什么

自有 Web UI：把官方 OpenCode v2.4.5 的 Web UI 源码拷一份进本仓库，作为初版；之后这份代码完全归我们、自行演进。官方 OpenCode 本身不 fork、不改一行，只通过它的公开 HTTP API 使用。形态是本机单人：UI 和官方的托管服务在同一台机器上。

```mermaid
flowchart LR
    B[浏览器\n127.0.0.1:5173] --> H[UI 托管进程\n静态文件 + 转发 /api]
    H -->|转发 /api 与事件流| S[官方托管服务\n本机后台常驻]
    C[你的 CLI / TUI] --> S
```

## 二、全部决定一览

**边界**

1. 只拷 Web UI 相关代码进本仓库，上游其余源码不进来。
2. 官方 OpenCode 不 fork、不改源码。
3. 公开 HTTP API 是自有 Web UI 与官方 OpenCode 之间唯一的契约。
4. API 客户端（@opencode/client 等）继续用官方 npm 发布的包，不拷。
5. 与上游 Web UI 硬分叉：只拷一次，之后不合并、不 cherry-pick。
6. CLI、TUI、Agent 等其余一切原样用官方的。

**拷什么、放哪里**

1. 放在本仓库的 apps/ 下，保持上游的多包结构：app、ui、session-ui、gui-plugins 四个包都拷。
2. util、plugin、client、schema、protocol 从 npm 拿。
3. 初始快照取发布标签 v2.4.5。
4. 另拷上游桌面端的 4 个图标文件（只拷 dev 渠道）到 apps/app/icons/dev/，并改 Vite 配置里的那一行路径。
5. 保留原 MIT 许可证文件，加一份出处说明。
6. 初版一字不改包名、目录名、界面名称和品牌外观。

**工具链**

1. 原样沿用 Bun、Vite、Tailwind 4、SolidJS。
2. 由我安装 Bun，仓库锁定 bun@1.4.4。
3. 上游打的 7 个依赖补丁全带：solid-js、vite、@corvu/drawer、@dnd-kit/dom、@kobalte/core、@tanstack/virtual-core、@pierre/trees。

**版本**

1. 仓库里钉住的是 API 客户端等 npm 包的版本，写在一个地方。
2. 实际在跑的 Server 以你机器上的全局安装为准（现在是 v2.4.5）。
3. 两者版本不一致时 UI 给提示，不阻止使用。Server 在 /api/info 里报告自己的版本，UI 托管进程用它来比对。
4. 升级动作：你升级全局 OpenCode → 我们把客户端包改到同一版本 → 跑检查。

**运行**

1. 我们的 UI 连你机器上的官方托管服务，不自己单起 Server。
2. UI 自己托管，/api 和事件流转发给托管服务；终端用的 WebSocket 也在 /api 路径下，一并转发。不走"挤进官方可执行文件"那条路。
3. 初版用上游自带的登录界面输密码；"自动带密码"放到初版验收之后。
4. 日常使用：bun start 启动 UI 托管进程（只监听 127.0.0.1:5173）、打开浏览器；托管服务地址写在我们自己的本地配置里（不入库）；托管服务没在跑时只提示，不替你启动。
5. 开发时：bun dev，Vite 开发服务器，端口 3000，/api 同样代理到托管服务。
6. 日常使用跑构建产物，不跑开发服务器（PWA 只在这个模式下生效）。

**初版**

1. 初版的完成标准：对着官方 v2.4.5 的托管服务，外观和功能与官方自带的 Web UI 一致，走通"选项目 → 开会话 → 对话 → 看改动"。
2. 初版不加任何自定义功能。
3. 上游自带的测试全部照搬并保持通过。
4. 拷贝拆成两个提交：一字不改的原始拷贝，和"让它在我们仓库里跑起来"的适配改动。

**验收之后的清理步骤**（独立进行，有自己的提交）

1. 砍掉 5 个桌面端专用插件：browser、ssh、pairing、wsl，以及 debug、updater 的桌面那一半；一并甩掉只被它们用到的依赖。
2. 删掉 Sentry、"Go"套餐升级面板、用量超限对话框。
3. 连接其他 Server、Server 注册表：保留代码，隐藏入口。
4. 保留：PWA、官方账号登录、关于页贡献者名单。
5. 改名换 logo 在这一步做。

**文档**

1. 写第一份 ADR：UI 硬分叉、官方 OpenCode 只当外部依赖、只走公开 HTTP API。
2. GLOSSARY.md 已建立，后续新词随时补。

**更远的**

1. 自有后端现在不搭；将来第一个真实的服务端需求出现时，在 UI 托管进程里长出来。

## 三、执行步骤

```mermaid
flowchart TD
    S0[第 0 步\n装 Bun、建仓库骨架] --> S1[第 1 步\n写 ADR]
    S1 --> S2[第 2 步\n提交一：原始拷贝]
    S2 --> S3[第 3 步\n提交二：适配改动]
    S3 --> S4[第 4 步\n初版验收]
    S4 --> S5[第 5 步\n清理步骤]
    S5 --> S6[之后\n自动带密码、自定义开发]
```

**第 0 步：准备**
安装 Bun 1.4.4；在仓库根建 `package.json`（workspace 指向 `apps/*`，`packageManager` 写明 `bun@1.4.4`）。

**第 1 步：ADR**
写 `docs/adr/0001-…`，记下理由和被放弃的选项：fork 官方、挤进官方可执行文件、继续合并上游 UI、自己单起 Server。

**第 2 步：提交一，原始拷贝**
从标签 `v2.4.5` 取四个包的源码和许可证文件，一字不改地放进 `apps/`。

**第 3 步：提交二，适配改动**
把 workspace 引用改成 npm 依赖并钉住 2.4.5；带进 7 个补丁；拷图标并改那一行路径；加 UI 托管进程、`bun dev` 和 `bun start`、本地配置样例、出处说明、最简 README。

**第 4 步：初版验收**
构建通过；上游测试通过；你在浏览器里走通主线。这一步需要你做一件事：在登录界面输入托管服务的密码。

**第 5 步：清理步骤**
按上面第 30 到 34 条执行，逐项提交。

## 四、我预见到的不确定之处

这几条不是待你决定的事，而是执行中可能碰到的问题，以及我会怎么处理：

- 可能还缺包：session-ui 和 gui-plugins 还引用了几个 @opencode/\* 包，我没逐个确认它们在 npm 上都有。碰到时按第 8 条的规则办：npm 有就用 npm，没有就拷，并告诉你。
- 终端插件：已核实，它需要的终端接口在官方托管服务上始终注册、没有开关，官方默认端口在 Windows 上是 28766。UI 托管进程需要支持转发 WebSocket，这会写进第 3 步。
- 桌面端依赖：被砍的插件引用了 electron 这类很重的开发依赖。初版期间只在构建确实需要时才装，否则不装。
- 我不会做的事：不改你全局 OpenCode 的任何配置，不读它的状态文件，不替你启停托管服务。

## 五、执行记录（2026-12-07）

第 0 到第 3 步已完成。**第 4 步初版验收已于 2026-12-07 由用户在浏览器里走通，通过。** 第 5 步清理的进行情况见下面"第 5 步清理记录"。提交历史：

| 提交 | 内容 |
| --- | --- |
| `d2caeaa` | 仓库骨架、词汇表、本计划 |
| `f442f61` | ADR 0001 |
| `cae12a5` | 提交一：`app`、`ui`、`session-ui`、`gui-plugins` 原始拷贝（4930 个文件，一字未改） |
| `086501e`、`5679ab2` | 补两个原始拷贝：`patchmark`（npm 上没有）、`plugin`（npm 上的包缺少 GUI 宿主用到的几个子路径） |
| `eba59bd` | 提交二：适配改动 |

**和计划不一样的地方**

- 多拷了两个包：`patchmark`（`session-ui` 依赖，npm 未发布）和 `plugin`（`app` 的插件宿主要用它的 `gui/host`、`gui/builtin`、`gui/updater` 子路径，npm 上的构建产物没有这几个文件）。按第 8 条的规则办的：npm 没有就拷。
- 图标拷了 `dev`、`beta`、`prod` 三个渠道，而不是只有 `dev`。上游的图标测试会逐个渠道构建，只拷一个渠道会让测试失败。
- 根 `package.json` 多了三个开发依赖：`prettier`（上游 `ui` 的一个测试要用）、`ws`（UI 托管进程转发终端的 WebSocket 要用）、以及 `electron` 被列入 `trustedDependencies`（上游测试要用真 Electron）。
- `app` 的开发依赖里加了 `@opencode/plugin-browser`，因为上游有一个测试通过 workspace 相对路径引用它，改成从 npm 包引用。
- `app`、`session-ui` 的 Playwright 组件测试依赖上游的 `packages/lab`，没有拷。初版期间 `bun run typecheck` 因此在这两个包里报错；第 5 步把这批测试删掉之后，类型检查整个仓库是干净的。
- "UI 给出版本不一致提示"目前只在 UI 托管进程的终端里打印，没有做进界面（做进界面算自定义功能）。

**测试现状**

| 包 | 结果 |
| --- | --- |
| `app` | 单元 3151 通过，浏览器 394 通过，0 失败 |
| `ui` | 696 通过，0 失败 |
| `session-ui` | 756 通过，3 跳过，0 失败 |
| `plugin` | 38 通过，0 失败 |
| `patchmark` | 23 通过，0 失败 |
| `gui-plugins` | 2131 通过，21 失败 |

`gui-plugins` 的 21 个失败全在 `src/browser/` 下，是内置浏览器插件用真 Electron 跑的桌面端测试。这台机器上 Electron 必须加 `--no-sandbox` 才能启动，而测试夹具自己拉起 Electron，改不了参数。这个插件本来就是清理步骤里要砍的。

**这台机器特有的两件事**

- 本机有一个本地代理把 `github.com` 的证书换成了自己的（SteamTools）。Bun 不信任那张证书，所以 `bun install` 从 GitHub 拉终端组件时会失败。临时的绕法是先把那张根证书导出成 PEM，再给 Bun 设 `NODE_EXTRA_CA_CERTS` 指向它。以后重新 `bun install` 时如果再遇到 `UNABLE_TO_VERIFY_LEAF_SIGNATURE`，就是这个原因。
- 官方托管服务的地址是 `http://127.0.0.1:28894`（`opencode service status` 查到的），不是官方默认端口。所以 UI 托管进程和 `bun dev` 都不写死端口，而是问 `opencode service status`；也可以用环境变量 `OPENCODE_SERVER_URL` 直接指定。

**第 5 步清理记录（2026-12-07）**

按第 30 到 34 条逐项提交。测试全部通过，0 失败；`gui-plugins` 原有的 21 个 Electron 失败随插件一起消失。

| 提交 | 内容 |
| --- | --- |
| `5e1a83c` | 砍掉 `browser`、`ssh`、`pairing`、`wsl` 四个内置插件，以及 `debug`、`updater` 的主进程入口和只被它们用到的依赖。`debug`、`updater` 窗口那一侧原样保留 |
| `9857bdb` | 去掉 `electron` 依赖；删掉引导安装浏览器扩展的提示 |
| `3c20d7c` | 删掉 Playwright e2e 和组件测试，只留插件宿主的三个参考文件 |
| `45265b4` | 删掉 `apps/app/perf` 的基准测试 |
| `f35cdcc` | 删掉 Sentry |
| `75524c6` | 删掉 "Go" 套餐升级面板和用量超限对话框 |
| `ec78b58` | 隐藏"添加 Server"和 Server 切换器的入口，连接界面、编辑对话框和 Server 列表保留 |

第 33 条（保留 PWA、官方账号登录、贡献者名单）不需要改动；第 34 条（改名换 logo）见下面的改名记录。

**改名记录（2026-12-07，第 34 条的名称部分）**

名字由用户定为 `OPT-harness`（One-Person Teams 的缩写 + harness）。logo 在同一天稍后选定，见下面的"logo 记录"。

| 位置 | 改动 |
| --- | --- |
| 根 `package.json` 的 `name` | `one-person-teams` 改为 `opt-harness`（npm 包名只能小写） |
| 工作区包 `apps/app`、`ui`、`session-ui`、`gui-plugins`、`patchmark` | `@opencode/*` 改为 `@opt-harness/*`，引用它们的 455 个文件一并改。`apps/plugin`（插件 SDK）**保留 `@opencode/plugin`**：第三方插件按这个名字写，下一个任务"支持第三方插件的界面"要靠它 |
| 界面显示的名字 | `OPT Harness`，集中写在 `apps/app/src/app-name.ts`。用到的地方：浏览器标题（首页、会话页、设置页）、PWA 清单 `manifest.json`、Windows 应用菜单的分组标题、连接界面的无障碍标签 |
| 反馈入口（指向官方桌面版的 `opencode.ai/desktop-feedback`） | 删掉 4 处：崩溃页的"报告给 OpenCode 团队 / Discord"、标题栏移动端抽屉的"帮助"、首页项目列表的"帮助"、设置页的"Help & feedback"，以及设置搜索里指向它的条目 |
| 界面文案里指"本应用"的 `OpenCode` | 8 个文案键改为 `OPT Harness`（显示语言、配色、主题、工作树空状态、连接服务、浏览器提示、API 密钥说明、深链接）。英、简中、繁中由人改；其余语言是把名字原位替换，其中芬兰语、匈牙利语、丹麦语、瑞典语的后缀和冠词手工修过 |

没有改、有意保留的 `OpenCode`：

- 指官方 OpenCode 本身或它的服务：`OPENCODE_SERVER_URL`、`opencode service status`、OpenCode Go / Zen / Console、`opencode.ai/docs` 等文档链接、"服务器运行的是 OpenCode x.y" 这类版本提示。
- "关于"页：仍然写着 OpenCode、官网和商标声明。这份代码来自官方 OpenCode，这是如实的出处说明；要不要改成我们自己的关于页，待定。
- 内置主题 `oc-2` 的显示名、图标、`Wordmark` 和 `Logo` 组件：后来已随 logo 一起处理，见"logo 记录"（`Logo` 例外，见该节末尾）。
- 测试、lab 文件、注释里的 `OpenCode`。
- `@opencode/client` 等官方 npm 包的类型名（如 `OpenCodeClient`）。

删掉入口后不再有人用的 4 个文案键（`error.page.report.prefix`、`error.page.report.discord`、`sidebar.help`、`settings.helpFeedback`）已从所有语言文件删除。

**logo 记录（2026-12-07）**

用户选定的是一张舞狮头的红白图（纸剪风格），不是最初设想的"线条雄狮"。原图存在 `docs/brand/lion-source.png`，所有图标和界面里用的图都由 `docs/brand/make-assets.py` 从它生成（需要 Python 和 Pillow：`python docs/brand/make-assets.py docs/brand/lion-source.png .`）。脚本把偏灰的背景压成透明，红色统一成一种（`#C1181B`，取自原图），裁掉边距后按各个目标尺寸导出。

| 位置 | 内容 |
| --- | --- |
| `apps/app/icons/{dev,beta,prod}/` | 构建时读取的 12 个图标文件（`vite.icons.ts`）：`icon.png` 512、`icon.ico`（16 到 256 共 7 层）、iOS 180、Android 192。三个渠道用同一张图 |
| `apps/app/public/` 和 `apps/ui/src/assets/favicon/` | `favicon.ico`、`favicon-v3.ico`、`favicon-96x96*.png`、`apple-touch-icon*.png`、`web-app-manifest-*.png`、`social-share*.png` 全部换成狮子；两个 `favicon*.svg` 删除（它们是上游的 OpenCode 标志） |
| `apps/ui/src/assets/brand/lion.png` | 透明底的 256px，给界面里的 `Mark`、`Lockup` 用 |
| `@opt-harness/ui/logo` | `Mark`、`Splash` 改为显示狮子；新增 `Lockup`（狮子 + "OPT HARNESS"），崩溃页用它 |
| 连接界面 | 左上角显示狮子（96px），不再用字标 `Wordmark` |
| 内置主题 `oc-2` 的显示名、`site.webmanifest`、`Favicon` 组件的标题 | 改为 `OPT Harness` |
| 浏览器通知的图标 | 从 `opencode.ai` 的外链改为本地的 `/web-app-manifest-192x192.png` |

同一天稍后，用户决定把新会话页的大字标换成静态的并去掉彩蛋，已做：

- 新会话页现在显示狮子加 "OPT HARNESS"（`view.tsx` 的 `NewSessionBrand`，用的是 `Lockup`），保留原来 129px 的高度，输入框位置不变。
- 删掉整套交互：`wordmark.tsx`、`pin-board.tsx`、`pin-quads.ts`、`pin-sound.ts`、`brick-breaker.tsx`，以及 `wordmark-machine`、`pin-board-machine`、`brick-breaker-machine` 和它们的测试、lab、`wordmark.css`。约三千行。
- `@opt-harness/ui/logo` 里上游字母的 `Logo` 一并删除；该文件现在只有 `Mark`、`Splash`、`Lockup`。
- 设置里"界面音效"那一项保留（别处还在用），英文说明里提到字标的措辞改掉了；其他语言的对应说明还是旧措辞，等翻译时再改。

`OpenCodeLogo`（`apps/app/src/providers/opencode-logo.tsx`）是 OpenCode 模型提供方的标志，不属于我们的品牌，不改。

**"关于"页记录（2026-12-07）**

`apps/app/src/settings/about/about.tsx` 改成我们自己的关于页，经用户同意：

- 顶部是 `Lockup`（狮子加名字）、可复制的版本号、MIT 许可证，然后一句话说明 OPT Harness 是什么（`settings.about.description`）。
- 往下是**出处说明**，保留：界面代码来自 OpenCode、上游的作者和插画作者名单、其他贡献者数、`opencode.ai`、上游的版权和商标声明、字体说明、第三方声明入口。这些是如实署名，不能删。
- 删掉：上游的口号、首次出版地和首次插画地、Anomaly 的法务图和笔刷图、会跳字母的上游字标动画（`animated-wordmark.tsx`）。对应的 3 个文案键（`firstPublished`、`firstIllustrated`、`tagline`）从所有语言删除。
- 新增文案键 `settings.about.upstream`，并改写 `settings.about.description`；两者只有英、简中、繁中，其他语言回退到英文。

**改名记录（2026-12-12，名称部分）**

名字由用户定回 `One Person Teams`，不再突出 harness。这次只改显示名，代码标识符不动。

| 位置 | 改动 |
| --- | --- |
| 界面显示的名字 | `One Person Teams`，集中写在 `apps/app/src/app-name.ts`。用到的地方：浏览器标题、PWA 清单 `manifest.json` 与 `site.webmanifest`、`apple-mobile-web-app-title`、内置主题 `oc-2` 的显示名 |
| 界面文案里的名字 | 所有语言文件里指"本应用"的 `OPT Harness` 原位换成 `One Person Teams`。英、简中通读，其余语言只换名字，后缀和冠词的写法沿用 2026-12-07 那次 |
| `Lockup` | 字标改为 "ONE PERSON TEAMS"；`viewBox` 宽度 234 → 318，用 Inter SemiBold 25、字距 1 量得文字到 x≈317.7；三处调用处按 318/234 放大宽度、高度不变：新会话页 `w-[400px]` → `w-[545px]`，崩溃页 `w-48 sm:w-58.5` → `w-[261px] sm:w-79.5`，关于页 `.settings-about-mark` 267px → 363px；SVG 设 `overflow="visible"`：宽度按默认界面字体 Inter 量，用户换了更宽的界面字体时名字不会被裁掉（会略超出右侧） |
| 模式 | 两个自带模式的 id 改为 `minimal`、`creator`，插件里的说明与参考文件为英文；自有 Web UI 按语言显示 `Minimal`／`极简模式`、`Creator`／`创造模式`；旧的中文 id 不再映射、不做兼容（用户决定不迁移）：之前选中旧模式的会话重新选一次模式即可，新会话不受影响 |
| Agent 团队 | 中文统一叫「Agent 团队」，英文不变 |
| 终端提示 | 启动脚本（`scripts/host.ts`、`dev.ts`、`build.ts`、`scripts/bundled-plugins.ts`）和 `apps/app/vite.config.ts` 的终端提示按系统语言输出中文或英文（`scripts/cli-i18n.ts`）；可用环境变量 `ONE_PERSON_TEAMS_LANG=zh` 或 `=en` 指定 |
| 词汇表 lint | `scripts/lint-styles.ts` 的 `AVOIDED_TERM` 把 `OPT Harness`、`OPT-Harness`、`OPT HARNESS` 列为界面文案禁用词 |
| 文档与手册 | `README.md`、`GLOSSARY.md`、`docs/`、`.agents/skills/` 里的名字全部换掉；本文件 2026-12-07 的三条记录是历史，原样保留 |

没有改、有意保留的名字：

- 根包名 `opt-harness` 与工作区包 `@opt-harness/*`。
- 技能目录 `.agents/skills/opt-harness-manual`（只改显示名）。
- 插件 id 与目录 `harness-modes`（全局副本装在 `~/.config/opencode/plugins/harness-modes`，改目录名会让旧副本留在那里被重复加载）。
- 主题 id `oc-2`。

要改这些就单独立项（涉及几百个文件的 import、`bun.lock`、lint 规则和已装副本的迁移）。

**本地化记录（2026-12-12，中英文）**

目标：界面只维护中文（简体）和英文两份，英文给海外用户看，中文给国内用户看。其他语言包保留，不在维护范围内。

| 位置 | 改动 |
| --- | --- |
| 简体中文词典 | 补齐全部缺失的键：`apps/app` 401 个、`apps/ui` 21 个、内置 GUI 插件 21 个；`goal`、`btw`、`microsoft-office`、`sources` 四个插件新建 `zh.ts` 并接入 `builtinCatalog`。现在 15 份词典的中英文键集逐一对应、占位符一致 |
| 默认语言 | 没有保存过偏好时，浏览器是简体中文进 `zh`，其余一律进 `en`（`apps/app/src/runtime/i18n/language.tsx` 的 `detectDefaultLocale`）。之前会按浏览器语言自动选中德语、日语等，而新功能只有英文，页面一半外语一半英文。设置里仍可手动选任一语言包 |
| 英文界面里的中文 | `plugins/harness-modes` 的模式 id 和说明改为英文（见上面的改名记录）；`references/` 的三份参考文件改为英文，并要求 Agent 用用户写消息的语言回答；启动脚本和 `apps/app/vite.config.ts` 的终端提示按系统语言输出中文或英文 |
| 键的编译期检查 | `apps/app/src/runtime/i18n/language.tsx` 的 `Dictionary` 之前被组件库词典的 `Record<string, string>` 放宽成任意字符串，拼错的键也能通过编译。现在按键收窄，`language.t`、`rich`、`tDynamic` 的键在编译期检查；由此修掉两处运行时取不到值的键（`insights.skills.note` 被写成 `insights.section.skills.note`；`sidebar.recent.view.options` 缺键） |
| 英文单复数 | `insights.project.sessions`、`insights.kpi.tokens.sub`、trajectory 的 `row.turn.skill` 改走 `plural` |
| 数字与时间 | `toLocaleString`、`toLocaleTimeString`、`Intl` 一律传界面语言（`language.intl()`），修了五处漏传或写死 24 小时制的 |

没有改、有意保留的：

- 指向本应用却写着 `OpenCode` 的十来处文案（如 `project.settings.name.description`、更新器的提示）。
- 中文里 `词元` 与 `Token`、`智能体` 与 `Agent` 的混用；自带模式和 Agent 团队按用户决定用 `Agent`。
- `plugins/glm-quota-wakeup` 全部是中文，只在国内使用。
- 自动化的「重复间隔」在中文下显示托管服务给的英文时长（如「每 30 minutes」），因为编辑框只接受英文时长。
- 没有加「中英文键集必须一致」的测试：新增功能仍按 `AGENTS.md` 只加英文键，中文随后补。

**版本不一致提示（2026-12-07，原来只在终端打印）**

`apps/app/src/runtime/server/runtime.tsx`：健康检查每次拿到托管服务的版本时，和界面期望的版本（`platform.version`，来自 `apps/app/package.json`）比较。不同就弹一个提示（toast），同一对版本只提示一次。不拦截任何功能。文案键是 `server.versionMismatch.title` 和 `server.versionMismatch.description`（英、简中、繁中）。UI 托管进程在终端里的那条提示保留。

**第三方插件的界面（2026-12-07，讨论后定下的方向）**

目标是让自有 Web UI 能加载第三方插件的界面，并且做到三件事：不重新构建 UI 就能用新插件；不刷新页面就出现；插件代码变了只重载那一个插件。方向和理由记在 ADR 0002，这里只列决定。

调研结论（前两条已在本机对 v2.4.5 实测，后两条来自官方文档和接口定义）：

- 托管服务的公开接口能直接给出界面代码包：`GET /api/plugin` 列出插件、状态和功能，`GET /api/plugin/gui?id=…` 返回版本号、选项和代码。本机唯一带界面的插件 `cache-hit-meter` 实测返回 200。
- 插件文件一动，托管服务就自动重读：对 `cache-hit-meter` 的两个文件只更新修改时间（内容不变）后 1 秒内，`plugin.gui` 返回的 `revision` 就变了，插件状态保持 `active`。所以版本号不是内容哈希，只 `touch` 也会让窗口重新求值一次，和官方桌面端行为一致。
- 原先"UI 托管进程扫描自己约定的插件目录"的设想作废，`scripts/host.ts` 不需要为插件改动。
- 公开接口没有启用、禁用插件的方法；官方文档写明插件页的开关只关桌面端的界面，整个插件的启停靠配置文件 `plugins` 里的 `-插件id`。
- 官方文档写明受监听的配置目录下插件文件改动会自动重载，并推送 `plugin.updated` 事件。自动重载已实测（见上）；事件本身要在实现桥接时验证。

决定：

1. 插件放在官方 OpenCode 认识的位置（全局目录、项目的 `.opencode/plugins/`、配置里的路径），不另约定目录。
2. 自有 Web UI 实现一个 Web 版插件桥接：`pluginGuis()`、`on()`、`manager.list()` 真做；主进程才有的能力（IPC 调用、原生嵌入视图、原生菜单）返回"不提供"。
3. 第一版不做界面开关；插件页里第三方插件的开关置灰，提示去改配置文件。
4. 服务器那一半的"检查并提示"不需要另做：`GET /api/plugin` 的 `failed` 状态直接显示在插件页里。
5. 第三方插件能注册的东西和内置插件用同一套 SDK，不另加限制。

动手顺序，每步单独提交：桥接的核心三个方法 → 刷新页面后能看到插件的界面 → 收到 `plugin.updated` 后不刷新就更新 → `revision` 变化后只重载该插件。

**进度（2026-12-08）**

| 提交 | 内容 | 状态 |
| --- | --- | --- |
| `320e625` | Web 版插件桥接：`pluginGuis()`、`manager.list()`、`on()`；插件页开关置灰并换说明文字 | 已提交 |
| `03b41e0` | 修"自己的服务器"的判断（见下面第一条教训） | 已提交；用户在手机端 Web 上确认 `cache-hit-meter` 的界面出现 |
| `1662401` | 桥接订阅服务器的 `plugin.updated`，收到后重新读取并推送 | 已提交；**2026-12-08 用户实测通过**（不刷新页面就有新的 `/api/plugin` 请求） |
| `822a11e` | 插件 SDK 的 `server.builtin` 在 Web 上认应用自己的服务器（`host-apis.tsx`、`mounted-session.ts` 和 SDK 注释） | 已提交；本仓库内置插件不读这个属性，无需单独测 |

2026-12-08 用户实测通过的四项：刷新后 `cache-hit-meter` 的界面出现；插件页的开关置灰、说明文字和"重新加载"正常；`touch` 插件文件后不刷新页面就有新的 `/api/plugin` 请求；连续 `touch` 时胶囊不消失也不重复，页面其余部分不闪动。

2026-12-08 用户同意后，`cde50dd` 及之前的提交已推送到 `origin/main`。

第三步"只重载变化的插件"不需要新代码，读代码确认如下：`plugin-gui-machine.ts` 按 `revision` 缓存已求值的定义，没变的插件沿用同一个定义对象；`instance-machine.ts` 的 `reconcile` 发现某个 id 的定义对象换了，就先 `teardown` 旧实例再从头启动，定义离开列表的插件被 `teardown` 并 `forget`（`instance-machine.test.ts` 里有对应用例）。`host.tsx` 的实例 `dispose` 在一个 batch 里撤掉该插件全部的贡献和契约。

实现中学到的：

- "应用自己的服务器"在 Web 上不是 `ServerConnection.builtin(conn)`（那只认桌面端的 sidecar 连接），要用 `useServers().current(conn)`，它在 Web 上认提供页面的那台。`host-apis.tsx` 和 `mounted-session.ts` 里暴露给插件的 `server.builtin` 仍是旧判断，这次没动。
- `useServers().list` 是属性不是函数；`useGlobal().servers.list()` 才是函数。
- 应用注册了 Service Worker，构建产物更新后浏览器可能仍跑旧版本。自己用无头 Edge 截图验证时要清掉配置目录里的 `Service Worker`、`Cache`、`Code Cache`；但登录页过不去，登录后的界面只能由用户看。构建后先等类型检查和测试的结果，再请人刷新。
- 本机托管服务所有接口都要密码（401），密码只在用户浏览器里；需要直接调接口时请用户在控制台跑脚本，脚本写成文件让用户从文件复制（从对话里复制会被改字符）。

**清理中和计划不一样的地方**

- 为了去掉 `electron`，改了 `apps/plugin` 这份原始拷贝：`src/gui/main.ts` 把用到的三个 Electron 值改成按形状本地声明，包里不再依赖 `electron`。SDK 其余部分没动。
- 清单之外一并删掉的：`apps/app/perf`（依赖已删的 e2e 工具，且要和上游 `origin/dev` 对比才能跑）；两个只用于发布到 npm 的小脚本（引用上游的包）；只为 Sentry 服务的崩溃页"上报"按钮；只为已删对话框服务的几个组件。
- 用量超限对话框删掉以后，免费额度用完时不再弹窗，也不再把输入框换成升级面板，只会在时间线里看到那一步的报错，输入框照常可用。
- 已知的残留：各语言文件里还留着不再引用的文案（`tips.browse.*`、`error.page.action.report*`、Go 套餐相关）；`apps/gui-plugins/README.md` 的指南里仍有引用已删插件的代码块，顶部加了说明。
