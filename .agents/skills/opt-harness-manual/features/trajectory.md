# 轨迹页签

本仓库自研的会话观察器：按轮次列出每一步、工具调用与结果、注入的上下文和自动唤醒，点一行在右侧的检查器里看概述、预览、原始内容和计时。界面照 DSH（DeepSeek Harness）的「轨迹」页做，两者读起来一样；它不是官方 Web UI 的功能，没有可搬运的官方实现。

## 入口

- 会话顶部的页面条（对话｜轨迹）：`apps/gui-plugins/src/trajectory/renderer.tsx` 注册 `region: "main"` 的页面，选中时铺满会话区。
- 页签主体从上到下是工具栏、时间概览条、账本，选中后在右边出检查器：`apps/gui-plugins/src/trajectory/tab.tsx`。
- 检查器宽度存在插件存储的 `inspector` 键（`plugin.trajectory` 命名空间），默认 440，范围 320–720。

## 代码地图

- `apps/gui-plugins/src/trajectory/index.ts` — 插件定义、检查器宽度存储、i18n
- `apps/gui-plugins/src/trajectory/renderer.tsx` — 页面注册、懒加载、账本样式的注册
- `apps/gui-plugins/src/trajectory/tab.tsx` — 组装：工具栏、概览条、账本与检查器的分栏，虚拟列表，滚动位置记忆，选中状态，拖宽
- `apps/gui-plugins/src/trajectory/toolbar.tsx` — 时长／轮次／调用三个开关和常驻的搜索框
- `apps/gui-plugins/src/trajectory/ledger.tsx`、`ledger.css` — 账本的一行：请求圆点、轮次标签、种类标签、选中竖条、工具行两栏、摘要行
- `apps/gui-plugins/src/trajectory/overview.tsx`、`timeline.ts` — 时间概览条；`timeline.ts` 把行换算成泳道条
- `apps/gui-plugins/src/trajectory/inspector.tsx` — 检查器：头、页签、概述／预览／原始内容／来源／参数／结果／Schema／计时／选项／用量
- `apps/gui-plugins/src/trajectory/rows.ts` — 会话消息加请求记录 → 行（请求号、步骤号、摘要行）
- `apps/gui-plugins/src/trajectory/machine.ts` — 折叠、可见行、轮次分区（`turnSections`）、请求记录的加载状态、跟随底部
- `apps/gui-plugins/src/trajectory/search.ts` — 搜索的匹配和状态机
- `apps/gui-plugins/src/trajectory/layout.ts` — 宽屏并排、窄屏覆盖的判定和宽度夹取
- `apps/gui-plugins/src/trajectory/usage.ts`、`format.ts` — 每步用量、计时和数值写法
- `apps/gui-plugins/src/trajectory/records.ts`、`tracker.ts` — 经 `rpc.call` 读 session-tracker 插件的请求记录并校验形状
- `plugins/session-tracker/` — 数据来源：记录请求头部、消息哈希和序号。它是 harness 自带的服务端插件，启动时自动装进全局插件目录（`scripts/bundled-plugins.ts`），对所有项目的会话生效；装不上时轨迹页没有请求圆点

## 数据

- 消息正文来自托管服务已保存的会话消息（公开 API）；请求头部来自自定义插件 `session-tracker`，经官方插件 SDK 写入。
- `session-tracker` 只记官方不保存的部分：系统提示词全文、工具定义、请求选项；消息只记条数、哈希、字节数。它的 `list` 会顺着官方 `storage.scan` 的游标翻页读完整个前缀。
- 数据形状的完整分析在 `docs/trajectory-data-shapes.md`；界面的规格、与 DSH 的差距表、配色映射在 `docs/trajectory-dsh-ui-parity.md`。条目不复述，改数据前先读这两份。
- 官方消息的 `tokens.output` 和 `tokens.reasoning` 是两个分开的数（DSH 的输出含推理）：合计要相加，内容就是 `output`。
- 本页不修改会话，也不改请求；记录失败只写日志。

## 状态机

- `apps/gui-plugins/src/trajectory/machine.ts` — 请求记录的加载、跟随底部、折叠（`Fold` 的整体开关加例外清单）、可见行（折叠处插摘要行）
- `apps/gui-plugins/src/trajectory/search.ts` — 搜索：关、开，命中列表变化时保持当前位置
- 选中状态在 `tab.tsx` 的 store 里：一行（`{ kind: "row", id }`）或一个请求（`{ kind: "request", seq }`），换了会话或行消失就当作没选中
- 虚拟列表要等滚动容器进了文档再启用：`ref` 执行时元素还没插入，`ownerDocument.defaultView` 是空，虚拟列表会静默跳过滚动监听；判断走 signal，直接读 `isConnected` 没人追踪

## 规则

- 官方 SDK 的 `ctx.session.hook("context")` 是唯一数据入口；不要读官方内部文件或数据库。
- 注入内容（嵌套 `AGENTS.md`、后台任务、子代理、技能正文、自动唤醒）都是已保存的会话消息，从消息读，不要另建快照。
- 自动唤醒（automation）不新开一轮。
- 颜色只写主题的 CSS 变量和 `color-mix`；Tailwind 的调色板类名（`text-blue-600` 这类）在这套主题里没有定义，会变成灰色。
- 行渲染遵守 `apps/app/AGENTS.md` 的「Timeline stability」：虚拟列表、焦点、滚动写入和 `:has()` 规则同样适用。
- 文案有简体和繁体（`i18n/zh.ts`、`zht.ts`），新增文案两份都要补；计数文案用 `.one`／`.other`，占位符用双花括号。

## 官方对应

- 无官方对应。设计照 DSH 的轨迹页（`@deepseek-ai/dsh-client-ui-trajectory`，文案沿用它的词典）；数据来源的官方部分是官方 OpenCode 的会话消息与公开插件 API，界面实现全部自研。
- 第一个可用版本提交是 `9f9cf2b`；照 DSH 重做界面是 `2eea243`。

## 测试

- `apps/gui-plugins/src/trajectory/*.test.ts` — 行、折叠与分区、时间概览的换算、布局、格式、搜索、用量
- `plugins/session-tracker/*.test.ts` — 记录、去重、翻页读取、存储账本
