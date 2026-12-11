# 新建会话（草稿）

在真正创建会话之前，先选项目、工作区和位置，写好第一条提示词，处理草稿期 MCP 登录，发送后把草稿提升为会话。

## 入口

- 路由 `/new-session`：`apps/app/src/shell/routes/routes.tsx`，组件在 `apps/app/src/new-session/route.tsx`
- 页面：`apps/app/src/new-session/screen.tsx`（`NewSessionPage`）
- 列表入口：首页与侧栏的新建按钮都走 `shell/tabs/tabs.tsx` 的草稿标签

## 代码地图

- `apps/app/src/new-session/screen.tsx` — 装配项目、工作区、位置、MCP 与输入区
- `apps/app/src/new-session/machine.ts` — 草稿生命周期与提交阶段
- `apps/app/src/new-session/composer-adapter.ts` — 把通用输入区接到草稿；发送时提升为会话
- `apps/app/src/new-session/project/selector.tsx` — 项目选择
- `apps/app/src/new-session/workspace/controller.ts` — 分支与 worktree 选择
- `apps/app/src/new-session/location/dialog.tsx` — 位置（目录）选择
- `apps/app/src/new-session/mcp.ts` — 草稿阶段的 MCP 登录提示
- `apps/app/src/new-session/commands.tsx` — 草稿页命令
- `apps/app/src/new-session/view.tsx` — 纯视图

## 数据

- 项目、分支、worktree 和目录都来自公开 HTTP API；worktree 清单与 `apps/app/src/workspaces/inventory.ts` 共用
- 草稿内容存在标签页状态里，输入区持久化见 `apps/app/src/composer/persistence.tsx`
- 提交时先准备目录与 MCP，再创建会话并把草稿标签替换成会话标签；状态在 `machine.ts` 的提交阶段

## 状态机

- `apps/app/src/new-session/machine.ts` — 草稿阶段、提交中的步骤与失败返回
- `apps/app/src/new-session/workspace/branch-machine.ts` — 分支加载与选择
- `apps/app/src/new-session/workspace/checkout-machine.ts` — checkout 的进度与错误
- `apps/app/src/new-session/location/machine.ts` — 目录选择对话框
- `apps/app/src/new-session/project/selector.tsx` 内的选择状态

## 规则

- 读 `apps/app/AGENTS.md` 的「Suspense」；`new-session/workspace/controller.ts` 的 `worktreesLoaded` 是正确写法，别在 worktree 未加载时读 `latest`。
- 草稿不是会话：它没有路由里的 server/session id，需要 server 数据时用草稿标签记录的目标 server。
- 发送后由标签页系统把草稿提升成会话；不要在页面里另建会话再跳转，否则标签与历史会分叉。

## 官方对应

- 官方 `packages/app/src/new-session/`（初始快照 v2.4.5）；本仓库加了静态品牌页与版本不一致提示，并调整了移动端安全区。

## 测试

- `apps/app/src/new-session/**/*.test.ts`、`apps/app/src/new-session/**/*.test.tsx` — 机器、项目/分支/位置选择
- `apps/app/test-browser/draft-history-cache.test.ts`、`composer-*.test.tsx` — 草稿与输入区协作
