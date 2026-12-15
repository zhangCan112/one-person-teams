---
status: proposed
date: 2026-12-08
---

# 轨迹页与 DSH 的界面对齐：规格与任务拆分

目标：轨迹页的界面尽量和 DSH（DeepSeek Harness）的「轨迹」页一致。功能数据来源不变，只改界面结构与外观。本文是实现的依据和验收标准。

> **修订（2026-12-09，提交 `91c4024`）**：轨迹页改读官方上下文接口 `experimental.session.contextUsage` 之后，下面几处被取代；正文里对应的句子已就地改正，任务拆分保留当时的记录。
>
> - 请求数据不再来自自定义插件的请求记录。一个请求就是一个步骤（助手消息），步骤行带 `requestNumber` 和 `attempt`；没有「只有请求、没有记录」的零高度行，`TrackedRequest`、`RequestRecord`、`records.ts`、`tracker.ts` 都已删除。
> - 请求的「选项」页不再列请求头部的 `options`，改为官方接口当前给出的模型（带变体）、提示词来源、上下文窗口、当前占用、压缩阈值和输出预留。
> - 系统提示词行是官方接口当前给出的那一份，检查器的页签是「概述／系统提示词／工具」；工具行的 Schema 按工具名从这里取。
> - 重试一栏写「第 N 次尝试」（`retry.attempt`），官方数据没有上限。

> **修订（2026-12-09，按用户看过页面后的意见）**：三处有意偏离 DSH。
>
> - 助手步骤的种类标签从 DSH 的「消息」改成「助手」（文案键 `kind.assistant`）。写了字或思考过的步骤是「助手」，既没写字也没思考、只调了工具的步骤是「工具」（紫、琥珀两种标签），具体的工具调用行照旧是「工具」。正文和标签是同一条规则（`stepTitle`）：思考过又调了工具的步骤，正文就是它的思考。
> - 时间概览条跟随选中：选中的行属于第 N 轮时只画这一轮的条，时间轴缩到这一轮，右上角写「第 N 轮」；没选中，或选中的行在轮次之间，画整个会话。
> - 再点一次选中的行或请求圆点就取消选中，概览条随之回到整个会话。DSH 没有这两种行为。

依据的版本：本机正在运行的 DSH 前端包 `@deepseek-ai/dsh-client-ui-trajectory` 0.2.2-rc.5（用户实际看到的那一份，源码在 `C:\Users\user\AppData\Local\npm-cache\_npx\1e7f6d9597241db0\node_modules\@deepseek-ai\dsh-client-ui-trajectory\src\client\`，下称「DSH 源码」）。结论全部来自读它的样式表和组件，没有截图；拿不准的以源码为准。

## 一、DSH 的界面事实

从上到下四块：工具栏、时间概览条、账本（记录表）、检查器。

### 账本（`TrajectoryTable.tsx`、`TrajectoryTable.module.css`）

- 两列，没有表头。事件列中文 84px（英文 122px），内容列占其余。行高 30px，行间 0.5px 分隔线。
- **事件列**从左到右：
  - 请求圆点：5px 的圆点，离开行顶 8px，悬停或聚焦时旁边浮出「请求 #N」的提示，点它打开请求检查器。**请求分隔不是一行文字**；只有请求、没有记录的行高度为 0。出错时圆点是红的。
  - 轮次竖轨：当前轮次（选中记录所在的轮次）的每一行左侧有 2px 的浅色竖条。
  - 选中竖条：选中行左侧 3px 的强调色。
  - 轮次标签：贴在一轮第一行的左上角，8px 等宽字，灰底灰字，圆角只在下面两个角；写「第 N 轮」，窄的时候只写「#N」。不属于任何一轮的行写「轮次之间」。
  - 种类标签：右对齐，19px 高，10px 字、字重 650，内边距 0 5px，圆角 2px。
- **内容列**：单行省略。工具行是两栏：`工具名 参数` 和 `→ 结果`，两栏各占一半左右，等宽字体。工具名用主文字色，参数用次文字色，箭头用最淡的文字色，出错时结果标红。助手消息只调了工具时，内容写「（仅工具调用）」，用弱文字色。
- 表里**没有**每行的耗时、词元、成本列；这些都在检查器里。
- 折叠：一轮折起来后，用户行下面留一条 20px 的「… N 个步骤」摘要行；一步的调用折起来后留一条「… N 个工具调用」；子调用收起后，subagent 调用行下面留一条「… N 个子调用」。
- **子调用**（DSH 的 `subtool` 行）：子会话里的每次工具调用缩进挂在父会话对应的 subagent 调用下面（内容列左缩进 26px），标签是更淡的琥珀（文字色是琥珀 62% 混次文字色）。调用行被「调用」开关藏掉时，子调用跟着藏；点摘要行单独展开那一次调用。
- 选中行底色是「激活」底色，悬停是「悬停」底色。时间概览条拖选区间后，区间外的行不透明度降到 0.24；筛选时没命中的行不参与（DSH 是只留命中行）。

种类标签的配色（DSH 用 `color-mix` 从它的调色板调出来）：

| 种类 | DSH 的文字色 | DSH 的底色 |
| --- | --- | --- |
| 用户 | 强调蓝 | 蓝的淡底 |
| 系统、已压缩 | 次文字色 | 浅灰 |
| 上下文 | 绿 68% 混次文字色 | 绿的淡底 |
| 消息（助手） | 品牌紫 60% 混红 | 紫的更淡底 |
| 工具 | 琥珀 | 琥珀的淡底 |

### 工具栏（`TrajectoryToolbar.*`）

高 30px，吸顶。左边一排 20px 高的无边框文字按钮：「时长」（带时钟图标，按下表示按实际时长显示）、「轮次」「调用」「子调用」（各带 ⊟/⊞ 图标，按下表示全部收起）。窄时自动换行。

### 筛选栏（2026-12-15 起取代 DSH 的搜索框）

用户要的不是「找到一处跳过去」，而是「把某一类行全列出来数一数」，所以做成筛选栏：

- 工具栏第一行右边是 22px 高的输入框（最窄 160px，宽时伸展），占位「筛选：文字、kind:tool、skill:…」。输入框里的文字就是查询：`字段:值` 是分面条件，其余的词是文字。同一个分面的多个值取或，不同分面和各段文字之间取与。输入框右边写符合条件的行数「N 条」，有一个清除按钮。
- 分面七个：`kind`（照账本的种类标签：`user`、`assistant`、`tool`、`subtool`、`context`、`system`、`compaction`、`event`）、`tool`（工具名，含子调用）、`skill`（技能名；不带值表示任何技能调用）、`source`（上下文来源）、`event`（事件的消息类型）、`trigger`（`proactive`、`auto`、`manual`）、`status`（`completed`、`error`、`running`）。文字范围五个：`user`、`assistant`、`args`、`result`、`context`；不带字段的词在所有范围里找。
- 候选列表：输入框有焦点、光标在空处或正在写字段名时列字段（带行数）；写已知分面的值时列这个分面的值（带行数）。上下键移动，回车接受，Escape 先收起列表、再按一次清除筛选。接受一项之后列表收起，等下一次输入再开。
- 工具栏第二行是一排带计数的快捷芯片：「全部」、用户、助手、工具、子调用、上下文、压缩、技能、事件。芯片上的数不算种类和技能自己的条件。点芯片就是在查询里加上或去掉 `kind:<值>` / `skill:`，所以输入框是查询的唯一来源。「技能」芯片的悬停提示写着其中用户点名和模型调用各多少。
- 筛选时表里只留符合条件的行，不看折叠；连续同轮的命中在第一行画轮次标签和分隔线。时间概览条淡出没命中的条。没有符合条件的行时表里写「没有符合筛选的记录」。关掉筛选回到筛选前的位置。

### 时间概览条（`TrajectoryTimeline.*`）

高 50px，浅底。左边 44px 宽的泳道标签：输入、模型、工具（10px，最淡的文字色）。右边是轨道，三条泳道，每条 8px 高的小条：用户和上下文在第一条（蓝、绿），助手在第二条（紫，且首 token 前浅、之后深），工具在第三条（琥珀），出错是红的。条与条之间留一点缝，最窄 2px。轮次交界处有 0.5px 的竖线。悬停半秒出提示：总计时长、开始时间、首 token 与解码时长。点一条选中那条记录。

### 检查器（`TrajectoryTable.tsx` 里的 `aside.details`）

只在选中了记录或请求时出现，宽度 `clamp(320px, 38%, 440px)`，左边 8px 宽的可拖把手，双击恢复默认。高 42px 的头：左边是种类标签和位置（「第 3 轮 · 第 2 步」），右边是 ×。下面一排 34px 高的页签，激活页签是强调色字加 2px 下划线。

| 选中的是什么 | 页签 |
| --- | --- |
| 用户、助手、上下文、系统这类消息 | 概述、预览、原始内容、来源（有来源信息时） |
| 工具 | 概述、参数、结果、Schema、计时 |
| 请求（点圆点） | 概述、选项、用量、计时 |
| 压缩 | 概述、原始输出 |

概述页先是一张两列的清单（标签在左、值在右），例如状态、Token（输出，下面缩进列出推理、内容）；再是几个带「打开」入口的小节（预览、参数、结果、Schema、请求计时），点了跳到对应页签。

- 请求的「用量」页分「本次请求」「会话累计」两组：输入（合计，下面缩进列出缓存读取、缓存写入、其他）、输出（下面缩进列出推理、内容）。
- 计时：开始时间（点一下在本地时间和 Unix 时间戳间切换）、总时长、首 token 延迟、生成、吞吐量。生成 = 回复结束 − 首 token；吞吐量 = 输出词元 ÷ 生成秒数，时长不大于 0 时写「时长过短」。

文案沿用 DSH 的中文（`locales.ts` 的 `zh`）：种类「系统／用户／上下文／已压缩／消息／工具」，页签「概述／预览／原始内容／来源／参数／结果／Schema／计时／选项／用量」，计时「首 token 延迟／生成／吞吐量」，用量「输入／缓存读取／缓存写入／其他／输出／推理／内容」。

## 二、和现状的差距

| 现状 | DSH | 处理 |
| --- | --- | --- |
| 每步上面有一整行「请求 · 时间」 | 一个 5px 的圆点 | 去掉分隔行，请求数据并到步骤行 |
| 轮次是一行加粗的标题行 | 用户消息是普通行，轮次号是左上角的小标签 | 轮次行按普通记录行渲染，加轮次标签 |
| 每行右侧有耗时、词元、成本 | 表里没有，在检查器里 | 去掉行内指标列 |
| 标签全灰（`text-blue-600` 这类类名在主题里不存在） | 五种彩色标签 | 用 `color-mix` 和主题变量重写 |
| 助手行分「助手」「思考」两种标签 | 只有一种「消息」 | 统一成「消息」 |
| 折叠后什么也不留 | 留一条摘要行 | 加摘要行 |
| 工具栏是带边框的按钮，搜索要点开 | 无边框小按钮，搜索框常驻 | 重做工具栏 |
| 没有时间概览条 | 有 | 新做 |
| 检查器是一长条滚动的内容，没选中时放用量表 | 页签式，没选中时不出现 | 重做检查器；用量表并入请求的「用量」页 |
| 「仅工具调用」前面还有个点 | 只有文字 | 去掉点 |
| 选中、当前轮次没有竖条 | 有 | 加 |

## 三、目标设计

目录 `apps/gui-plugins/src/trajectory/`。模块职责：

| 文件 | 职责 |
| --- | --- |
| `rows.ts` | 纯逻辑：会话消息 → 行（见下面的数据模型变更） |
| `machine.ts` | 纯逻辑：折叠、可见行（含摘要行）、轮次分区 |
| `ledger.tsx`、`ledger.css` | 账本：一行的画法（事件列、内容列）、种类标签、轮次标签、请求圆点 |
| `toolbar.tsx` | 工具栏 |
| `timeline.ts`、`overview.tsx` | 时间概览条：`timeline.ts` 纯逻辑（行 → 泳道条），`overview.tsx` 画出来。选中某一轮里的行时只用这一轮的行（`turnRows`），右上角写明第几轮 |
| `inspector.tsx` | 检查器：头、页签、各页内容 |
| `prompt.ts` | 纯逻辑：官方上下文接口返回值的解码、会话核对、重读依据（修订时新增） |
| `tab.tsx` | 组装：工具栏、概览条、账本与检查器的分栏；虚拟列表、滚动记忆、筛选接线；官方上下文接口的读取 |
| `filter.ts` | 纯逻辑：筛选的查询语法、分面、技能调用的记账、匹配、计数、候选和状态机 |
| `renderer.tsx` | 注册样式（`ctx.add(Style, css)`） |

### 数据模型变更（`rows.ts`）

- 删除 `boundary` 行。步骤行加两个字段：`step`（本轮第几步，从 1 起）和 `requestNumber`（会话里按时间排的第几次请求）。
- 一个请求就是一个步骤，没有单独的请求记录。步骤行另有 `attempt`：重试之后仍然失败的那一次是第几次尝试（官方消息的 `retry.attempt`），其余步骤没有这个数。
- 有步骤时最前面加一行系统提示词（`kind: "system"`），代表官方接口当前给出的系统提示词和工具定义。
- 新增摘要行：
  ```ts
  | {
      readonly kind: "summary"
      readonly id: string
      /** 折起来的是一轮、一步的调用，还是一次调用的子调用。 */
      readonly of: "turn" | "calls" | "subcalls"
      /** 被折叠的那一轮、那一步或那次调用的行 id。 */
      readonly target: string
      /** 折掉的步骤数（`of: "turn"` 时有）。 */
      readonly steps: number
      /** 折掉的工具调用名，按出现顺序（`of: "calls"`、`"subcalls"` 时有）。 */
      readonly toolNames: readonly string[]
    }
  ```
- 其余行种类和字段不变。

### 纯逻辑（`machine.ts`）

- `visibleRows`：一轮折起来时，轮次行后面跟一条摘要行；一步的调用折起来时，步骤行后面跟一条摘要行；子调用收起时，调用行后面跟一条 `summary/subcalls/<调用行 id>`。
- 子调用行（`kind: "subtool"`）由 `buildSubcalls` 从子会话的消息生成，`withSubcalls` 插在对应的调用行后面；父子怎么对见功能手册的「规则」。
- 新增 `turnSections(rows)`：给每一行标出它属于第几轮（`number | null`，`null` 是「轮次之间」）以及它是不是这一轮的第一行。
- `leadingTurnNeedsParent`：摘要行不算。
- 请求号的分配放在 `buildRows`：每个步骤（助手消息）依次编号，从 1 起。

### 配色映射

DSH 的 `--dsw-alias-*` 换成我们主题的变量（`apps/ui/src/styles/theme.css`），写进 `ledger.css` 等样式文件，类名一律 `trj-` 开头：

| 用途 | 主题变量 |
| --- | --- |
| 页面底色 | `--background-base` |
| 悬停底色、浅灰底、概览条底色 | `--background-weak` |
| 选中行底色 | `--background-strong` |
| 行分隔线 | `--border-weaker-base` |
| 区块分隔线 | `--border-weak-base` |
| 主文字 | `--text-strong` |
| 次文字 | `--text-base` |
| 弱文字 | `--text-weak` |
| 最淡文字（箭头、圆点、泳道标签） | `--text-weaker` |
| 强调色（用户标签、选中竖条、轮次竖轨） | `--text-interactive-base` |
| 绿（上下文） | `--trj-green`（浅色 `--v2-green-800`，深色 `--v2-green-500`） |
| 琥珀（工具） | `--trj-orange`（浅色 `--v2-orange-800`，深色 `--v2-orange-500`） |
| 紫（助手） | `--trj-purple`（浅色 `--v2-purple-700`，深色 `--v2-purple-400`） |
| 红（错误） | `--icon-critical-base` |
| 等宽字体 | `--font-family-mono` |

用户、绿、琥珀、紫四种在 `ledger.css` 的 `.trj-root` 上定义成 `--trj-*`（标签的字色）、`--trj-*-bg`（标签的底色）和 `--trj-*-bar`（概览条上小条的颜色，比字色亮一级），种类标签、检查器的头和时间概览条共用。它们取自调色板 `--v2-*-N`（`apps/ui/src/styles/tokens/colors.css`），深色主题在 `prefers-color-scheme: dark` 里换成亮的一级。早先用的 `--icon-success-active`、`--icon-warning-active`、`--icon-info-active` 在浅色主题里偏暗（琥珀是棕色），标签和概览条看着发闷，2026-12-09 换掉。

淡底一律用 `color-mix(in srgb, <颜色> 10%–14%, transparent)`（深色 22%）；轮次竖轨用 `color-mix(in srgb, var(--text-interactive-base) 22%, var(--background-base))`。只引用变量，不写死颜色，深浅色主题都能用。

### 组件接口

```ts
// ledger.tsx
export function LedgerRow(props: {
  row: Row
  section: { turn: number | null; start: boolean }   // 来自 turnSections；筛选时 start 由 filteredStarts 决定
  activeTurn: number | null                            // 选中记录所在的轮次
  selected: boolean
  outside: boolean                                     // 概览条框选的区间之外
  onSelect: (row: Row) => void
  onRequest: (row: Row) => void   // 步骤行：一个步骤就是一个请求
  onToggleTurn: (turnID: string) => void
  onToggleCalls: (stepID: string) => void
  recordsInTurn: (turnID: string) => number
}): JSX.Element

// toolbar.tsx
export function Toolbar(props: {
  actualDuration: boolean
  onActualDurationChange: (value: boolean) => void
  turnsFolded: boolean        // 能折叠的轮次是否都折着
  callsFolded: boolean
  onToggleTurns: () => void
  onToggleCalls: () => void
  filter: FilterState         // 关，或者开着（原文和条件）
  onFilter: (event: FilterEvent) => void
  index: () => FilterIndex    // 全部的行在分面上的值和文字：候选和芯片上的数从这里数
  count: () => number | undefined   // 符合条件的行数；没在筛选时 undefined
}): JSX.Element

// timeline.ts
export type Span = {
  readonly rowID: string
  readonly lane: 0 | 1 | 2          // 0 输入、1 模型、2 工具
  readonly kind: "user" | "context" | "message" | "tool"
  readonly start: number            // 毫秒时间戳
  readonly end: number
  readonly ttft?: number            // 模型条：首 token 距开始的毫秒数
  readonly error: boolean
}
export function timelineSpans(rows: readonly Row[]): Span[]

// overview.tsx
export function Overview(props: {
  spans: readonly Span[]
  actualDuration: boolean          // false 时等宽排列
  selectedID: string | undefined
  hitIDs: ReadonlySet<string> | undefined   // 筛选时的命中；undefined 表示没在筛选
  onSelect: (rowID: string) => void
}): JSX.Element
```

### 检查器

选中分两种：记录（行）和请求（圆点）。`tab.tsx` 的 `view.selected` 存 `{ key, selection }`，记录是 `{ kind: "row", id }`，请求是 `{ kind: "request", id }`（`id` 是那个步骤行的 id）。再点同一个选中的行或圆点就取消选中（`toggleSelection`）；同一行从记录换成请求不算再点。

页签内容：

- 概述：清单（状态；消息类有 Token：输出、推理、内容），下面的小节按种类给预览／参数／结果／Schema／请求计时。
- 预览：Markdown 渲染（`@opt-harness/session-ui/markdown`）；思考内容也在这里，用紧凑样式。
- 原始内容：消息的内容片段逐块列出（文字、思考、工具调用、附件），字符串原样、其余 JSON。
- 来源：上下文行的来源信息（路径、后台任务、子智能体、变了的提示词来源）和原始消息 JSON，加「在「上下文」中查看」按钮。
- 参数／结果：工具的输入、输出（`JsonBlock`）。Schema：按工具名从官方上下文接口给的工具定义里取（`prompt.ts` 的 `toolDefinition`），没有就写「Schema 不可用」。
- 计时：助手用上面五个数；工具列创建、开始、结束三个时刻和时长。
- 请求：概述（状态、提供方、模型、错误、重试、结果链接，都取自那条助手消息）、选项（官方接口当前给出的模型、提示词来源、上下文窗口、当前占用、压缩阈值、输出预留）、用量（本次请求、会话累计；会话累计下面附「每步用量表」）、计时。
- 系统提示词行：概述（说明这是服务端按当前配置生成的、当前模型、来源、每段一行）、系统提示词（每段一个折叠块，展开是全文）、工具（每个工具一个折叠块，展开是描述和参数定义）。
- 压缩行：概述、原始输出。

## 四、任务拆分

按顺序做，每一步结束都要 `bun run typecheck:tsc` 和 `bun test src/trajectory` 通过（在 `apps/gui-plugins` 下）。

1. **T1 行模型**（`rows.ts`、`machine.ts`、两个测试；`tab.tsx`、`inspector.tsx` 只做让它编译的最小改动）：按「数据模型变更」和「纯逻辑」改，先写测试。
2. **T2 文案**（`i18n/en.ts`、`zh.ts`、`zht.ts`）：把第四节末尾列的键一次加齐，和 T1 并行。
3. **T3 账本**（`ledger.tsx`、`ledger.css`、`renderer.tsx`、`tab.tsx` 的列表部分）：按「账本」一节。
4. **T4 工具栏**（`toolbar.tsx`）：按「工具栏」一节。
5. **T5 时间概览条**（`timeline.ts`、`timeline.test.ts`、`overview.tsx`）：按「时间概览条」一节。
6. **T6 检查器**（`inspector.tsx`）：按「检查器」一节。
7. **T7 组装**（`tab.tsx`）：把 T3–T6 接起来，去掉旧行渲染、旧的折叠按钮栏和行内指标列；更新功能手册 `.agents/skills/opt-harness-manual/features/trajectory.md`，跑 `bun .agents/skills/opt-harness-manual/scripts/check.ts`。

T3–T6 互不相交，可以并行；它们只依赖 T1 定下的类型和本文的接口。

### 文案键（T2 一次加齐）

已有的键不动（`turn.title`、`row.gutter.between`、`search.*`、`inspector.*`、`usage.*` 等）。下面是新增的键和中文值；英文和繁体各照同一个意思写，取自 DSH 的条目英文也照 DSH 的 `en`。键名沿用 DSH 的命名，方便以后对照。修订时改动的键一并写在表里。

| 键 | 中文 |
| --- | --- |
| `toolbar.aria` | 轨迹工具栏 |
| `toolbar.duration` | 时长 |
| `toolbar.useActualDuration` | 使用实际时长 |
| `toolbar.useEqualWidth` | 使用等宽操作 |
| `toolbar.turns` | 轮次 |
| `toolbar.expandTurns` | 展开所有轮次 |
| `toolbar.collapseTurns` | 收起所有轮次 |
| `toolbar.calls` | 调用 |
| `toolbar.expandCalls` | 展开所有调用 |
| `toolbar.collapseCalls` | 收起所有调用 |
| `toolbar.subcalls` | 子调用 |
| `toolbar.expandSubcalls` | 展开所有子调用 |
| `toolbar.collapseSubcalls` | 收起所有子调用 |
| `toolbar.filter` | 筛选轨迹 |
| `toolbar.filterPlaceholder` | 筛选：文字、kind:tool、skill:… |
| `toolbar.filterClear` | 清除筛选 |
| `toolbar.filterCount` | {count} 条 |
| `toolbar.filterEmpty` | 没有符合筛选的记录 |
| `toolbar.filterChips` | 快捷筛选 |
| `toolbar.filterAll` | 全部 |
| `toolbar.filterSkills` | 技能 |
| `toolbar.filterSkillRoutes` | 用户点名 {user} · 模型调用 {model} |
| `toolbar.filterSuggestions` | 筛选候选 |
| `filter.field.kind` … `filter.field.context` | 种类、工具、技能、上下文来源、事件类型、压缩触发、状态、用户正文、助手正文和思考、工具参数、工具结果、上下文和事件 |
| `kind.system` | 系统 |
| `kind.user` | 用户 |
| `kind.context` | 上下文 |
| `kind.compacted` | 已压缩 |
| `kind.assistant` | 助手 |
| `kind.tool` | 工具 |
| `kind.subtool` | 子调用 |
| `kind.event` | 事件 |
| `group.step` | 第 {step} 步 |
| `request.label` | 请求 #{request} |
| `request.attempt` | 第 {attempt} 次尝试 |
| `tab.summary` | 概述 |
| `tab.preview` | 预览 |
| `tab.raw` | 原始内容 |
| `tab.source` | 来源 |
| `tab.payload` | 参数 |
| `tab.result` | 结果 |
| `tab.schema` | Schema |
| `tab.timing` | 计时 |
| `tab.options` | 选项 |
| `tab.usage` | 用量 |
| `tab.rawOutput` | 原始输出 |
| `tab.systemPrompt` | 系统提示词 |
| `tab.tools` | 工具 |
| `prompt.loading` | 正在读取系统提示词 |
| `prompt.failed` | 读取系统提示词失败 |
| `system.current` | 这份系统提示词由服务端按当前配置生成，不是早先的步骤当时收到的那份。 |
| `system.empty` | 服务端没有给出这个会话的系统提示词 |
| `tools.empty` | 服务端没有给出这个会话的工具定义 |
| `options.source` | 提示词来源 |
| `options.source.live` | 本会话实测 |
| `options.source.estimated` | 估算 |
| `options.window` | 上下文窗口 |
| `options.window.unknown` | 服务端没有报告窗口上限 |
| `options.measured` | 当前占用 |
| `options.compactionTrigger` | 压缩阈值 |
| `options.reserve` | 为回复预留 |
| `timing.started` | 开始时间 |
| `timing.totalDuration` | 总时长 |
| `timing.ttft` | 首 token 延迟 |
| `timing.generation` | 生成 |
| `timing.throughput` | 吞吐量 |
| `timing.duration` | 时长 |
| `timing.notAvailable` | 不可用 |
| `timing.notRecorded` | 未记录 |
| `timing.durationTooShort` | 时长过短 |
| `timing.showLocalTime` | 显示本地时间 |
| `timing.showUnixTimestamp` | 显示 Unix 时间戳 |
| `timing.created` | 创建时间 |
| `timing.ran` | 开始执行 |
| `timing.completed` | 结束时间 |
| `unit.milliseconds` | {value} 毫秒 |
| `unit.seconds` | {value} 秒 |
| `unit.tokens` | {value} tok |
| `unit.tokensPerSecond` | {value} tok/s |
| `usage.input` | 输入 |
| `usage.cached` | 缓存读取 |
| `usage.cacheCreated` | 缓存写入 |
| `usage.other` | 其他 |
| `usage.output` | 输出 |
| `usage.reasoning` | 推理 |
| `usage.content` | 内容 |
| `usage.thisRequest` | 本次请求 |
| `usage.sessionCumulative` | 会话累计 |
| `usage.notReported` | 未报告用量 |
| `usage.cacheHit` | 缓存命中率 |
| `details.event` | 事件详情 |
| `details.resize` | 调整事件详情宽度 |
| `details.status` | 状态 |
| `details.provider` | 提供方 |
| `details.model` | 模型 |
| `details.toolCalls` | 工具调用 |
| `details.error` | 错误 |
| `details.retry` | 重试 |
| `details.result` | 结果 |
| `details.source` | 来源 |
| `details.assistantMessage` | 助手消息 |
| `record.toolCallOnly` | （仅工具调用） |
| `record.noContent` | 无内容 |
| `record.noOutput` | 无输出 |
| `record.schemaUnavailable` | Schema 不可用 |
| `record.thinking` | 思考 |
| `record.block` | 块 #{index} {type} |
| `status.failed` | 失败 |
| `status.pending` | 等待中 |
| `status.running` | 运行中 |
| `status.completed` | 已完成 |
| `summary.steps` | {count} 个步骤 |
| `summary.toolCalls` | {count} 个工具调用 |
| `summary.subcalls` | {count} 个子调用 |
| `timeline.aria` | 轨迹时间线 |
| `timeline.turn` | 第 {index} 轮的时间线 |
| `timeline.noTimingData` | 无计时数据 |
| `timeline.total` | 总计 {duration} |
| `timeline.started` | 开始于 {time} |
| `timeline.ttftDecoding` | 首 token {ttft} · 解码 {decoding} |
| `column.input` | 输入 |
| `column.model` | 模型 |
| `column.tools` | 工具 |

## 五、验收

- 打开一个长会话的轨迹页：从上到下是工具栏、概览条、账本；没选中时账本占满，选中后右边出现检查器。
- 账本里没有「请求 · 时间」行；每步左上有请求圆点，悬停能看到「请求 #N」。
- 标签有颜色：用户蓝、上下文绿、助手紫、工具琥珀、系统和已压缩灰。
- 每轮第一行左上有「第 N 轮」小标签；选中行左边有强调色竖条。
- 一轮折叠后留「… N 个步骤」；调用折叠后留「… N 个工具调用」；子调用收起后留「… N 个子调用」，默认展开。
- 概览条三条泳道和账本对得上；点一条选中对应行。
- 检查器有页签，内容和「检查器」一节一致。
- 筛选栏：点「压缩」芯片，输入框里出现 `kind:compaction`，表里只剩压缩行，输入框右边写着「N 条」；再点一下芯片就回去。芯片上的数和表里的行数对得上，哪怕那一轮是折着的。
- 聚焦空的输入框列出全部字段；输入 `tool:ed` 列出 `tool:edit` 和它的行数，回车补全；输入 `edit` 这样的普通词不出候选，所有范围里含 `edit` 的行都留下，芯片上的数跟着变。
- 点「技能」芯片，模型调用的 skill 工具行和用户 @ 过的轮次行都列出来，芯片的悬停提示写着两样各多少。
- 关掉筛选回到筛选前的位置。
- 类型检查和测试通过；功能手册条目和索引是最新的。
