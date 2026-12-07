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

### 版本

**OPT Harness**:
自有 Web UI 的名字。界面里显示 `OPT Harness`，包名用 `opt-harness`，我们自己写的工作区包用 `@opt-harness/*`。例外是插件 SDK `@opencode/plugin`，它保留官方的名字，第三方插件按这个名字写。
_Avoid_: OpenCode（指本应用时）、OPT-harness（界面里）、one-person-teams

**初版**:
自有 Web UI 的第一个可用版本，外观与功能与初始快照来源的那个官方版本保持一致，不含任何自定义功能。
_Avoid_: MVP、v0、beta

### 使用

**托管服务**:
官方 OpenCode 在本机后台常驻的那一个进程，用户的 CLI 与自有 Web UI 都连它，而不是各自单起一个。
_Avoid_: 后台服务、daemon、service 模式

**本机单人使用**:
自有 Web UI 与官方 OpenCode 的 Server 运行在同一台机器上、只服务一个人这一使用形态。
_Avoid_: 本地部署、单机模式、自托管
