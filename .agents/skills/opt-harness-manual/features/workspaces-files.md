# 工作区、worktree 与文件

工作区是会话所在目录及其 worktree 的集合。这里覆盖 worktree 清单/创建/切换、文件树与文件预览、artifact 查看、代码审查面板和变更 diff。

## 入口

- 新建会话里的分支/worktree 选择：`apps/app/src/new-session/workspace/controller.ts`
- 会话侧栏 › Files：内置 GUI 插件 `apps/gui-plugins/src/file/`
- 会话侧栏 › Review：内置 GUI 插件 `apps/gui-plugins/src/review/`
- 会话详情里的“移动到 worktree”：`apps/gui-plugins/src/details/`
- 设置 › 工作区/项目：`apps/app/src/settings/workspaces/`

## 代码地图

工作区与文件数据：

- `apps/app/src/workspaces/inventory.ts` — worktree 清单与缓存键
- `apps/app/src/workspaces/create.ts`、`paths.ts`、`path-key.ts`、`location.tsx` — 工作区创建、路径规范化、位置
- `apps/app/src/workspaces/files/model.tsx`、`tree-store.ts`、`tree-machine.ts` — 文件树数据与状态
- `apps/app/src/workspaces/files/content-machine.ts`、`content-cache.ts`、`artifact.ts` — 文件内容、缓存、artifact
- `apps/app/src/workspaces/files/watcher.ts` — 文件变化监听
- `apps/app/src/workspaces/selection/` — 多文件选择与批量操作

内置插件：

- `apps/gui-plugins/src/file/index.ts`、`apps/gui-plugins/src/file/renderer.tsx`、`apps/gui-plugins/src/file/pierre-tree.tsx`、`apps/gui-plugins/src/file/tree-model.ts`、`apps/gui-plugins/src/file/view.tsx`、`apps/gui-plugins/src/file/artifact.ts`、`apps/gui-plugins/src/file/artifact-view.tsx`、`apps/gui-plugins/src/file/artifact-view-machine.ts`、`apps/gui-plugins/src/file/artifact-toolbar.tsx` — 文件面板与预览（全宽开关偏好存在 `file/index.ts` 的 `view` 全局 Store）
- `apps/gui-plugins/src/review/index.ts`、`apps/gui-plugins/src/review/renderer.tsx`、`apps/gui-plugins/src/review/panel.tsx`、`apps/gui-plugins/src/review/parts.tsx`、`apps/gui-plugins/src/review/kinds.ts`、`apps/gui-plugins/src/review/folder-machine.ts` — 审查面板与 diff
- `apps/gui-plugins/src/details/` — 会话详情、位置与移动到 worktree

## 数据

- worktree 与项目目录来自公开 HTTP API；`workspaces/inventory.ts` 是唯一清单来源，首页、新建会话和设置页共用
- 文件内容通过公开 API 读取，缓存按路径 + 版本；`watcher.ts` 订阅变化，不要在组件里自己轮询
- artifact（本地文件预览）走 `workspaces/files/artifact.ts` 和 `file` 插件的 artifact 逻辑；本仓库没有实验性 Artifact API 的界面
- review 的变更来自 Git/分支/turn 三种模式（见 `review/kinds.ts`），数据由插件自己的 contract 提供

## 状态机

- `apps/app/src/workspaces/files/tree-machine.ts`、`content-machine.ts`、`watcher.ts` — 树加载、内容加载、监听
- `apps/app/src/workspaces/selection/tree-machine.ts`、`queue-machine.ts`、`combobox-machine.ts` — 选择与批量队列
- `apps/app/src/workspaces/location-machine.ts` — 位置切换
- `apps/app/src/workspaces/create.ts` 的创建流程
- `apps/gui-plugins/src/file/` 的 `artifact-view-machine.ts`、`arrival-guard-machine.ts`
- `apps/gui-plugins/src/review/` 的 `machine.ts`、`detail-machine.ts`、`folder-machine.ts`、`init-git-machine.ts`

## 规则

- 读 `apps/gui-plugins/AGENTS.md`：内置插件通过 `ctx` 贡献面板，宿主不识别插件 id；文件面板的存储键有自己的命名空间。
- 文件与 worktree 路径必须用 `path-key.ts` / `paths.ts` 规范化，Windows 大小写和分隔符不能靠字符串比较。
- 文件树与 diff 渲染在大列表上：按 `apps/app/AGENTS.md` 的「Scrolling」「Timeline stability」，不要给行加昂贵 memo 或 `:has()` 选择器。
- 面板的 `Panel.focus` 只在用户意图时切 tab；恢复布局时不要触发副作用。

## 官方对应

- 官方 `packages/app/src/workspaces/`、`packages/gui-plugins/src/file/`、`packages/gui-plugins/src/review/`、`packages/gui-plugins/src/details/`（初始快照 v2.4.5）
- 2.6.4 的 CSV/TSV 解析修正（#72622：CR-only 换行与带引号单列空行）、2.6.5 的渲染 Markdown/HTML 预览全宽切换（#72826）、2.6.7 的 `.htm` 内联预览（#72714）：按自有 Solid 层重做，CSS 默认宽度统一为 768px；`.htm` 映射由 `@opencode/util` 2.6.7 的 `artifactKind` 提供，只补回归测试
- 桌面端专属入口的差异统一见 [plugins](plugins.md)：本仓库没有 Electron 主进程，原生菜单/嵌入不可用

## 测试

- `apps/app/src/workspaces/**/*.test.ts` — 清单、路径、文件树、内容缓存
- `apps/gui-plugins/src/file/**/*.test.ts`、`review/**/*.test.ts` — 面板机器与查询
- `apps/app/test-browser/file-tree-store.test.ts` — 文件树存储
