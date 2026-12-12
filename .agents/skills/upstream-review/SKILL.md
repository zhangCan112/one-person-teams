---
name: 上游更新评审
description: Use when 官方 OpenCode 发布新版本、需要评审这次上游更新对 One Person Teams 的影响、用户要求"跑上游评审 / 看看上游有什么新的 / 对比我们的版本到最新版更新了什么"、或升级本机 OpenCode 后要检查适配。不适合：搬运某个已经评审定下的功能（用评审文档与 opt-harness-manual）、与上游无关的普通开发、官方 OpenCode 自身的开发。
---

# 上游更新评审

你在跑一条**上游跟踪流水线**：给官方 OpenCode 一个版本区间，产出一份有固定格式的评审文档，回答四个问题——范围是什么、服务端能力变了什么、我们有没有适配缺口、有什么值得搬。策略与红线见 [ADR 0001](../../../docs/adr/0001-hard-fork-web-ui-public-api-only.md)：**硬分叉，不合并上游，只重做**。

按序执行，**不准跳步**。门分两种：

- **自检门**：能对照客观标准判对错的步骤，自查过了才进下一步，不过就在步内修。
- **人检门**：需要用户决策的步骤，停下等用户，**不准替用户决定**。

## Step 1 —— 定范围

1. 读 `docs/` 里最新的 `upstream-*-review.md`（**按文件名里的版本号最高为准**，与修改时间交叉核对），从它的"上游范围"一节取出**上次评审到的版本**。
2. 读 `THIRD_PARTY_NOTICES.md` 的"来源版本"行，确认拷贝基线（当前是 `v2.4.5`）。
3. 跑 `opencode --version` 拿本机官方服务版本；读根 `package.json` 的 catalog 与 `apps/app/package.json` 的 `version`。**版本对齐状态 = 这三者互比**；拷贝基线单独记录，不参与对齐。
4. 从上游取**最新主线稳定版**：先抓 releases 页（`https://github.com/anomalyco/opencode/releases`），页面抓不到就用语义等同的 `https://api.github.com/repos/anomalyco/opencode/releases/latest`。**只比主线 `vX.Y.Z` 序列**——`cli-rs-*` 这类另一条产品线的预发布不进门比较。用户点名了版本就用用户的。本机 server 版本只用于版本对齐报告，**不能当作"上游没有更新"的证据**。

> 自检门：若**上游最新版本** ≤ 上次评审到的版本，明确告知"上游没有超出已评审范围的新版本"并**停止**，不硬跑后面的步骤。若本机 server 版本反而低于上次评审版本，照常继续（评审可以领先于服务器），但在版本对齐状态里标注这个异常。通过了就确定评审区间为 `上次评审版本 → 上游最新版本`，把区间内每个 release 的 notes 原文抓下来再进 Step 2。

## Step 2 —— 服务端 API 差异

对区间的两个端点标签跑结构化对比：

```sh
bun .agents/skills/upstream-review/scripts/openapi-diff.ts <旧标签> <新标签>
```

输出与方法、局限性见 `references/method-openapi.md`。需要钻取某个 schema 细节时，按该文件里的钻取法做。

## Step 3 —— 兼容审计

加载 `references/compat-checklist.md`，逐条对照 Step 2 的结果与本机依赖现状。这一步找的是"服务器已经发了新形状、我们的 UI 还不认识"的**适配缺口**——它们与"要不要搬新功能"无关，产出的先修项在评审文档里单独成节、排在搬运候选之前。

## Step 4 —— 上游功能调研

加载 `references/method-three-way.md`，用它规定的方式拿源码树和 PR diff，逐个查清候选功能的实现细节。**只调研我们拷贝的层**（`THIRD_PARTY_NOTICES.md` 的映射表：`packages/app|ui|session-ui|gui-plugins|plugin|patchmark`）；npm 依赖层的包不调研源码，升级后靠 typecheck 兜底。可以派子代理并行，注意文件归属不重叠与共享文件（如 `en.ts`）的写法约束（见 `references/porting.md` 的同一节）。

## Step 5 —— 产出评审文档

套 `assets/review-template.md` 写 `docs/upstream-<新版本>-review.md`。写之前先**去重**：把上一份评审的"落地状态"节读完，已搬过的不再作为候选出现。文档要落到我们仓库的具体文件与成本估计，禁止凭印象编字段；查不到的明说"未验证"。

> 人检门：评审文档交给用户后就**停下**，把决策权交给用户。用户说"搬"才进 Step 6；用户没说就不准开始任何搬运。

## Step 6 —— 搬运（仅当用户明确要求）

加载 `references/porting.md`，按它的流程在独立 worktree 里搬运用户点名的候选。评审与搬运**不在同一次对话里顺手做**，除非用户在同一次里明确说了。

## 红线

- 不重启、不替用户启停官方托管服务；不改官方 OpenCode 的安装目录。
- 不合并上游代码；搬运一律重做，`THIRD_PARTY_NOTICES.md` 只在重新整包拷贝时才改。
- 版本对齐属于例行适配：升级 catalog 与工作区版本号、跑全量检查，这类事不需要人检门。
