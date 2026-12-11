# 搬运阶段指引

进这一步的前提：评审文档已产出、用户点名了要搬的候选。硬分叉策略见 ADR 0001——**重做，不合并**；搬运以"语义对齐上游 + 遵守我们自己的规范"为准。

## 流程

1. **开 worktree**：用 `tools.opencode.worktree_create` 建（命名如 `upstream-<版本>-features`），随即 `git switch -c <同名分支>`——新建的 worktree 可能是 detached HEAD，不建分支提交会悬空（踩过）。必要时用 `tools.opencode.session.move` 把会话切过去，子代理会继承工作目录。worktree 里先 `bun install`。
2. **分波派子代理**：文件归属不重叠的可并行（这次的分波：session-ui 兼容修补 ∥ app 侧特性）；每个子代理的提示自足——worktree 路径、三棵树路径、PR 号、要搬的语义、我们这边相关文件的现状、验证要求、汇报格式。
3. **逐波落账**：每波完成 → 主会话核对工作区状态（只暂存该波的文件）→ 单特性提交（仓库风格：小写前缀，如 `home: search sessions across the server by title`）。共享 `en.ts` 的键随其所属特性一起提交。
4. **依赖升级单独一批**：catalog 版本号、六个工作区包 `version`（`app/ui/session-ui/gui-plugins/plugin/patchmark`）、`bun install` 更新 lockfile。`package.json` 用脚本改后要 `bunx prettier --write` 校一遍（JSON round-trip 会把内联数组改行）。
5. **全量验证**：根目录 `bun run typecheck`、`bun run test`、`bun run build`。注意用**仓库 runner** 跑测试（`bun run --cwd apps/app test:unit`），直接 `bun test` 会出现 runner 没有的假失败。
6. **合并回主仓库**：主仓库若有用户未提交的改动，确认与搬运文件无交集后正常 merge（会分叉就 merge commit）；merge 后在主仓库 `bun install` + `typecheck` 复核。然后删 worktree（目录残留多半是后台 shell 的工作目录句柄，删到只剩空壳就停手，告诉用户重启后手动 `rmdir`）。

## 写代码的规范入口

- `apps/app/AGENTS.md`、`apps/session-ui/AGENTS.md`、`apps/ui/AGENTS.md`：状态机、时间线稳定性、Suspense、字体、加载指示器等规则的唯一来源，动手前读。
- 本地化：**只加英文源键**（`apps/app/src/runtime/i18n/en.ts`、`apps/ui/src/i18n/en.ts`），其他语言文件不动走英文回退；共享的 `en.ts` 只许 `edit` 定点插入。
- 界面行为怎么定位：用 `opt-harness-manual` 的功能条目，不从全仓搜索开始。
- 验收：我看不到界面，UI 行为要请用户过或用 agent-browser 自测（起自己的托管进程，`opencode pair` 拿配对链接；托管进程按请求读 `dist`，重 build 后正在跑的实例自动供新版，不用重启）。

## 落账

- 评审文档追加"落地状态"一节：搬了什么（PR 号）、没搬什么、验证结果。
- `THIRD_PARTY_NOTICES.md` 不动（它只在重新整包拷贝上游时改）。
