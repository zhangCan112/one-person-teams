# 自有 Web UI

本上下文指的是基于官方 OpenCode 构建的个人 Web 端 UI：只接管 Web UI 这一层，其余能力全部沿用官方发布的 OpenCode。

## Language

### 边界

**官方 OpenCode**:
上游发布、原样使用的 OpenCode 整体（CLI、Server、TUI、Agent 等），本项目的代码不修改其中任何一行。
_Avoid_: 核心、上游、OpenCode 2、Server（单独指代整体时）

**自有 Web UI**:
本项目拥有并自行演进的 Web 端界面，起点是某一次从官方 OpenCode 拷来的 Web UI 源码。
_Avoid_: 前端、客户端、App、Web 端

**初始快照**:
把官方 OpenCode 某个固定版本的 Web UI 源码拷进本仓库的那一次性动作及其产物；此后不再从官方拷贝或合并任何 Web UI 代码。
_Avoid_: fork、同步、合并上游

**公开 HTTP API**:
官方 OpenCode 的 Server 对外公开的 HTTP 接口，是自有 Web UI 与官方 OpenCode 之间唯一的契约。
_Avoid_: SDK、内部接口、私有 API

**自有后端**:
为自有 Web UI 提供官方 OpenCode 所没有的服务端能力的独立服务，与官方 OpenCode 的 Server 并列存在，互不修改。
_Avoid_: 中间件、BFF、扩展 Server

**UI 托管进程**:
把自有 Web UI 提供给浏览器、并把界面发出的 API 请求转交给官方 OpenCode 的那个进程。
_Avoid_: 反向代理、网关、静态服务器

### 插件

**界面代码包**:
第三方插件通过 `./gui-experimental` 导出的、在窗口里执行的那段代码。在自有 Web UI 里它取自托管服务的公开接口 `plugin.gui`，不由我们自己读文件。
_Avoid_: GUI 插件、gui-experimental 包、插件前端、插件资源

**自定义插件**:
仓库 `plugins/` 下我们自己写的插件，由官方 OpenCode 托管服务加载，只依赖官方公开的插件 SDK。
_Avoid_: 扩展、内置插件、自有后端

**插件桥接**:
窗口里的插件宿主和"插件来源"之间的那层接口（代码里的 `Bridge`）。官方桌面端由主进程提供；自有 Web UI 里是一个从托管服务公开接口取数的实现。
_Avoid_: 插件通道、IPC、preload

**插件开关**:
插件页里每个插件旁边的开关，只关掉该插件在窗口里的界面；插件在托管服务那一半的启停由官方 OpenCode 的配置文件决定。
_Avoid_: 启用插件、禁用插件、插件总开关

### 版本

**One Person Teams**:
自有 Web UI 的名字。界面和文档里显示 `One Person Teams`，不随语言翻译。代码标识符沿用改名前的名字：包名 `opt-harness`，我们自己写的工作区包用 `@opt-harness/*`。例外是插件 SDK `@opencode/plugin`，它保留官方的名字，第三方插件按这个名字写。
_Avoid_: OpenCode（指本应用时）、OPT Harness、OPT-harness、one-person-teams（界面里）

**初版**:
自有 Web UI 的第一个可用版本，外观与功能与初始快照来源的那个官方版本保持一致，不含任何自定义功能。
_Avoid_: MVP、v0、beta

### 扩展

**模式**:
Agent 选择器里的一种工作方式，约定 Agent 能用哪些工具、带什么提示词。「极简模式」和「创造模式」是 One Person Teams 自带的模式，由自定义插件 `plugins/harness-modes` 向托管服务注册；官方自带的 `build`、`plan` 也是模式。
_Avoid_: Agent 预设、preset、内置 Agent、agent mode

**影分身模式**:
开启后由主 Agent 以“上下文分叉（context fork / shadow clone）”方式工作的会话启动选项，核心是 context engineering 与事前上下文隔离（ex-ante context isolation）：用户通过该模式要求主 Agent 掌握全局，主要承担规划、编排、整合与验证，并对使用子 Agent 保持积极、主动的态度；主 Agent 主动寻找可委派的实质性工作，并主动守护上下文窗口（Guard the Context Window：按任务的自然边界切分阶段、控制规模、设置相称的轮次预算，并计入简报、验证、并行 token 与延迟等委派开销），按任务上下文选择路径：依赖当前对话继承的上下文、约束与决策且执行过程留在分支里的工作交给继承前缀的 Fork 分身（fork，真实子 Agent，继承分叉点之前的历史并通过官方 background-result 回传 `verified handoff` 与证据，主会话回到主线核对事实后继续），中间过程留在分支里；需要干净独立上下文与独立视角的任务交给 fresh 子 Agent；被网络、额度或限流、服务重启等意外中断时，由委派它的会话带上原 fresh 子 Agent 的 `sessionID` 继续同一会话，用户取消时尊重取消，任务进入下一阶段时再新起一个 fresh 子 Agent；fork 失败、被中断或被取消时，由主 Agent 选择重新定范围、重新分派 fork、改用 fresh 子 Agent 或接手，并在最终回答中说明结果状态；小步骤或紧耦合改动由主线直接处理。阶段按任务的自然边界切分，不按文件数限制；提示词不承诺未接线的 worktree 隔离。英文显示 `Shadow clone mode`。由自定义插件 `plugins/shadow-clone` 与内置 GUI 插件 `apps/gui-plugins/src/shadow-clone` 提供；代码标识符、策略段 `shadow-clone:policy` 与存储前缀 `shadow-clone/` 同用此名。
_Avoid_: 团队模式、Team mode、Team mode 模式、多人协作模式

**影分身工作台**:
开启影分身模式的会话里展示成员、协作动态与会话树/拓扑的页面，英文显示 `Shadow clone workbench`。已并入内置 GUI 插件 `apps/gui-plugins/src/shadow-clone`，仅在影分身模式会话出现；Fork 会话按 `forkOfSessionID` 作为根会话子会话展示。
_Avoid_: Agent 团队、团队工作台、智能体团队、代理团队

**Pinpoint**:
模型把方案或长文本按要点交给用户逐点评审的内置能力，界面和文档显示 `Pinpoint`：会话里打开原生评审面板，用户逐点写批注或对纯文本要点逐点同意、回答选择题、填总体意见，并显式选择剩余未批注要点是「未表态」还是「同意」；提交或取消后把结构化结果返回给模型。界面是内置 GUI 插件 `apps/gui-plugins/src/pinpoint`，工具 `pinpoint` 由自带服务端插件 `plugins/pinpoint-tool` 注册。
_Avoid_: pinpoint-skill、批注工具、评审弹窗

### 目标

**目标**:
会话要达成的一件事，一个会话至多一个。由 `/goal` 命令或模型的 `create_goal` 工具设定；进行中时会话一空闲就自动续行，直到评审确认达成。业务逻辑属于官方 OpenCode 的 goal 插件。
_Avoid_: 任务目标、objective（指代这件事时）

**续行**:
目标进行中，会话空闲、评审判定尚未达成时自动再发的一轮。
_Avoid_: 续跑、goal round、自动继续

**评审**:
目标进行中，会话空闲时对照会话里的证据判断目标是否达成的那次模型调用，由官方 OpenCode 的 goal 插件发起。
_Avoid_: judge、裁判

### 阶段目标

**阶段目标**:
把一个总目标规划成几个阶段、逐阶段交给官方 `/goal` 的做法，由自定义插件 `plugins/staged-goals` 提供：`/stages` 命令、输入框上方的阶段胶囊和侧栏的「设置阶段目标」页签。每个阶段都是一条独立的目标。
_Avoid_: 多阶段目标、阶段化目标、分步目标、staged goal（界面里）

**总目标**:
用户交给 `/stages` 的那件完整的事，阶段目标由它规划出来。
_Avoid_: 大目标、母目标、原始目标

**阶段**:
总目标规划出来的一段，是队列里的一项；轮到它时它就是会话的目标。进行中的那一个叫当前阶段，还没开始的叫待开始阶段。
_Avoid_: 步骤、子目标、里程碑

**队列**:
一个会话的阶段目标全部内容：总目标、按顺序排好的阶段和它当前的状态。一个会话至多一个队列。
_Avoid_: 阶段计划、plan（指这份清单时）

**规划**:
把总目标拆成阶段的那次模型调用，由自定义插件 `plugins/staged-goals` 在侧通道里发起，不进入会话记录。
_Avoid_: planning（指这个过程时）、分解目标

### 跨会话交接计划

**交接计划**:
把规划会话里谈好的事写成交给新会话执行的结构化方案：交接简报与一组阶段目标。由自定义插件 `plugins/staged-goals` 的起草、Pinpoint 评审与派发流程产生；草稿存在 `transfer/<会话 id>`，派发后保留记录。
_Avoid_: handoff plan、staged handoff、多阶段计划

**交接简报**:
交接计划里给执行会话的公共背景：背景、已定决策、约束与非目标、关键文件与环境命令、术语、验收标准、已知风险。固定小节的 Markdown 文档，提炼而非复制规划对话，不含后续阶段。
_Avoid_: handoff brief、背景包、上下文摘要

**派发**:
用户在「设置阶段目标」侧栏选好目标模式和模型后点击「在新会话执行」，创建执行会话、放入交接简报并交 `/goal` 第一个阶段目标的动作。
_Avoid_: dispatch（界面里）、启动交接

**交接确认**:
交接计划里第一个阶段完成后是否要等用户明确确认再继续，在规划讨论时决定，记为 `confirmAfterOpening`；为真时第一个阶段达成后队列停在「等待确认」，用户点「确认并继续」才进入下一阶段。具体阶段怎么划分、第一个阶段做什么由规划讨论决定，提示词不固定阶段模板；阶段目标文字不带序号。
_Avoid_: 阶段 0、确认按钮（当指固定阶段时）

### 决策复盘

**决策复盘**:
「轨迹」页签内「过程｜决策复盘」二级视图里的功能：用户点击后，在一条旁路分支会话里先按复制进功能的 show-me-your-work 提示词写决策记录，再把 reflect 提示词发回同一条分支会话生成复盘报告；两步都成功才替换旧结果，失败或取消保留上次结果。英文显示 `Decision review`，繁体显示 `決策復盤`。由自定义插件 `plugins/decision-review` 与内置 GUI 插件 `apps/gui-plugins/src/trajectory` 提供；RPC id `decision-review` 与存储前缀 `review/` 同用此名。
_Avoid_: 工作复盘、Work review、决策台账、Decision ledger、决策脉络、Decision trail（指这个功能时）、独立顶层页签

**决策复盘最终报告**:
决策复盘保存下来的合并结果：第 1 步的决策记录（决策、原因、证据、结果、核对记录、需要留意）与第 2 步 Reflect 的复盘报告（摘要、建议采纳、待办、暂不采纳）。在新会话讨论改进时只传它的引用和原始会话引用，由模型用工具 `read_decision_review` 读取，不内联内容，也不把分析用的旁路分支会话交给讨论会话。
_Avoid_: 复盘原文（指整份合并结果时）、分支会话报告

### 主动压缩

**主动压缩**:
会话上下文占用达到水位线时，不强制压缩，而是向模型注入一次客观的当前用量提醒，引导模型自行判断是否处于合适的任务断点并自主发起的原地压缩；可使用独立的总结提示词与末尾消息保留条数，不影响官方 OpenCode 默认的手动 `/compact` 与自动压缩。作为 One Person Teams 自带能力提供，默认关闭，在设置页配置。英文显示 `Proactive compaction`。
_Avoid_: 上下文水位软提醒、软提醒、软压缩、Context nudge、自动压缩、强压缩、handoff、交接

**水位线**:
触发主动压缩提醒的上下文占用门槛，由用户在设置页自定义（按窗口百分比或固定词元数），低于官方 OpenCode 的自动压缩上限。
_Avoid_: 硬阈值、压缩上限、警戒线

### 使用

**托管服务**:
官方 OpenCode 在本机后台常驻的那一个进程，用户的 CLI 与自有 Web UI 都连它，而不是各自单起一个。
_Avoid_: 后台服务、daemon、service 模式

**本机单人使用**:
自有 Web UI 与官方 OpenCode 的 Server 运行在同一台机器上、只服务一个人这一使用形态。
_Avoid_: 本地部署、单机模式、自托管
