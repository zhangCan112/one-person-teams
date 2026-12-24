# 搬运阶段指引

进这一步的前提：评审文档已产出、用户点名了要搬的候选。硬分叉策略与红线见 ADR 0001 与 SKILL.md；搬运以"语义对齐上游 + 遵守我们自己的规范"为准。

## 流程

1. **开 worktree**：用 `tools.opencode.worktree_create` 建（命名如 `upstream-<版本>-features`），随即 `git switch -c <同名分支>`——新建的 worktree 可能是 detached HEAD，不建分支提交会悬空。必要时用 `tools.opencode.session.move` 把会话切过去，子代理会继承工作目录。worktree 里先 `bun install`，再 `bun run --cwd plugins/staged-goals build` 生成被 git 忽略的 `dist/gui-experimental.cjs`（`apps/app/src/runtime/plugin/bundled-guis.ts` 用 `?raw` 导入它；缺它时根构建只报 `vite-plugin-pwa` 的 closeBundle 错，掩盖真因）。
2. **分波派子代理**：先判断各子代理的修改范围是否冲突。不冲突的可并行；有冲突但仍需并行的，给每个子代理一个基于当前分支 check out 的独立 worktree，干完后由子代理把结果合并回主 worktree 并清理自己的 worktree。每个子代理的提示自足——worktree 路径、要搬的语义、我们这边相关文件的现状、当前托管服务版本（现场 `opencode --version` 取值，不引用评审文档里的旧版本）、验证要求、汇报格式，以及按 method-three-way 准备的上游取证信息。共享文件（如各包的 `en.ts`）一波只让一个子代理改，且只许 `edit` 定点插入，其余键由主会话汇总后插入。
3. **逐波落账**：每波完成 → 主会话核对工作区状态（只暂存该波的文件）→ 单特性提交（仓库风格：小写前缀，如 `home: search sessions across the server by title`）。共享 `en.ts` 的键随其所属特性一起提交。子代理遇到自己写范围外的 typecheck/test 失败只汇报不追修（可能是同波其他子代理的半成品）；每波结束由主会话亲自重跑全量检查，拆出来的单个提交不必各自单独测，但最终提交必须由主会话自己跑过 typecheck/test/build/lint。
4. **依赖升级单独一批**：catalog 版本号、各拷贝工作区包 `version`、`bun install` 更新 lockfile。`package.json` 用脚本改后要 `bunx prettier --write` 校一遍（JSON round-trip 会把内联数组改行）。
5. **全量验证**：根目录 `bun run typecheck`、`bun run test`、`bun run build`。注意用**仓库 runner** 跑测试（`bun run --cwd apps/app test:unit`），直接 `bun test` 会出现 runner 没有的假失败。
6. **合并回主仓库**：主仓库若有用户未提交的改动，确认与搬运文件无交集后正常 merge（会分叉就 merge commit）；merge 后在主仓库 `bun install` + `typecheck` 复核。然后删 worktree（目录残留多半是后台 shell 的工作目录句柄，删到只剩空壳就停手，告诉用户重启后手动 `rmdir`）。

## 写代码的规范入口

- `apps/app/AGENTS.md`、`apps/session-ui/AGENTS.md`、`apps/ui/AGENTS.md`：状态机、时间线稳定性、Suspense、字体、加载指示器、本地化等规则的唯一来源，动手前读。
- 界面行为怎么定位：用 `opt-harness-manual` 的功能条目，不从全仓搜索开始。
- 验收：UI 行为按 `compat-checklist.md` 第 7 节自测，或请用户过；重 build 后正在跑的托管实例自动供新版，不用重启。

## 落账

- 评审文档追加"落地状态"一节：搬了什么（PR 号）、没搬什么、验证结果。
