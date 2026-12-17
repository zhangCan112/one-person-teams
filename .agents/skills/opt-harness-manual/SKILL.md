---
name: One Person Teams 功能手册
description: One Person Teams 功能手册 (feature manual) — map a user-visible feature to its routes, owning files, public HTTP API calls, event streams, state machines, stored state, tests, and official OpenCode counterpart, or update that map. Use when asked where or how a feature, screen, tab, panel, dialog, setting, or command is implemented (功能在哪、怎么实现的、页面/页签/面板/设置项), when adding, porting, or changing a feature, or when a change leaves the manual stale or missing an entry.
---

# One Person Teams 功能手册

`references/index.md` 是入口。每个用户可见功能有一张卡片（`features/*.md`），写清入口、代码地图、数据来源、状态机和测试。目标是让一次改动从正确的几个文件开始，而不是从全仓搜索开始。

手册是缓存，代码是事实。两者冲突时以代码为准，并在同一次改动里修正手册。

## 查功能

1. 在 `references/index.md` 按界面名、中文名、路由、代码目录或英文别名找到条目。
2. 读条目并据此回答；用到某条开发规则时，打开条目「规则」节指向的 `AGENTS.md` 原节。

完成：答案引用的每个仓库路径都真实存在；索引里找不到对应条目时，先按「补条目」写出来再回答。

## 改功能

1. 先读该功能的条目，再读条目「规则」节指向的 `AGENTS.md` 章节。
2. 按条目的「代码地图」「数据」「状态机」定位，不从全仓搜索开始。
3. 实现并测试。
4. 同一次改动里更新条目：入口、代码地图、数据、状态机、测试有变化的都改。新增路由、页签、面板、设置页或命令时同时更新索引；搬运官方 OpenCode 功能时在「官方对应」写清来源和差异（见 `references/upstream.md`）。

完成：校验脚本通过；条目「代码地图」列出这次新增的、承载该功能的每个文件；索引与 `features/` 一一对应。

## 补条目与巡检

1. 按 `references/authoring.md` 的追踪法读代码：路由 → 屏幕 → 数据 → 状态机 → 测试。不确定的事实不写，宁可少一行。
2. 按模板写 `features/<kebab-case>.md`，在 `references/index.md` 的条目表和别名表各登记一行。
3. 跑校验脚本，修到通过。

巡检时，下面每一处都要落到一个条目，或明确标为内部实现：

- `apps/app/src/shell/routes/routes.tsx` 里的每条路由
- `apps/app/src/settings/pages.ts` 里的每个设置页
- `apps/gui-plugins/src/main.ts` 里的每个内置插件
- `plugins/` 下的每个自定义插件
- 每个跨区共享能力：数据层、组件库、本地化、托管进程

完成：上述清单无遗漏；`features/` 与索引一一对应；校验脚本 0 退出。

## 写作规则

- 中文正文，术语按 `GLOSSARY.md`：官方 OpenCode、自有 Web UI、托管服务、公开 HTTP API、初始快照、自定义插件、界面代码包。代码标识符保留原文。
- 仓库路径写成行内代码，如 `apps/app/src/session/screen.tsx`；不写行号，行号会腐烂。官方 OpenCode 的路径写成 `官方 packages/app/src/...`，不以仓库路径的形式出现，校验脚本会跳过它。
- 只写能减少下一次查找时间的事实：入口、所有权、数据契约、状态机、坑。不贴代码；不复述 `AGENTS.md` 已有规则，改为指向章节。
- 一个含义只写一处：跨区事实放 `references/`，功能条目链接它。已有调研或评审文档（如 `docs/proactive-compaction-research.md`）只链接，不复制。
- 条目控制在六十行左右；更深的细节移到 `docs/`，条目留链接。
- 官方对应只在有价值时写：来源文件、改了什么、为什么不同。不合并官方代码，理由见 ADR 0001。

## 文件

- `references/index.md` — 功能索引与别名表，唯一入口
- `references/authoring.md` — 条目模板、代码追踪法、覆盖清单
- `references/upstream.md` — 官方 OpenCode 参考：初始快照、路径映射、看官方现状、搬运检查单
- `features/` — 一个功能一个条目
- `.agents/skills/opt-harness-manual/scripts/check.ts` — 校验引用路径与索引；运行 `bun .agents/skills/opt-harness-manual/scripts/check.ts`
