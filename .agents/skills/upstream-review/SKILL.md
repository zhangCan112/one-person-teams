---
name: 上游更新评审
description: Use when 官方 OpenCode 发布新版本、需要评审这次上游更新对 One Person Teams 的影响、用户要求"跑上游评审 / 看看上游有什么新的 / 对比我们的版本到最新版更新了什么"、或升级本机 OpenCode 后要检查适配。不适合：搬运某个已经评审定下的功能（用评审文档与 opt-harness-manual）、与上游无关的普通开发、官方 OpenCode 自身的开发。
---

# 上游更新评审

给官方 OpenCode 一个版本区间，产出一份有固定格式的评审文档：范围、服务端 API 差异、适配缺口、值得搬的功能。策略见 [ADR 0001](../../../docs/adr/0001-hard-fork-web-ui-public-api-only.md) 与文末红线。

按序执行，**不准跳步**。**自检门**：能对照客观标准判对错，不过就在步内修。**人检门**：停下等用户决定，**不准替用户决定**。

## Step 1 —— 定范围

```sh
bun .agents/skills/upstream-review/scripts/upstream-scope.ts
```

脚本打印上次评审版本、拷贝基线、版本对齐状态、上游最新主线稳定版与评审区间；没有超出已评审范围的新版本时按它打印的自检门结论**停止**，不跑后面的步骤。用户点名版本时把版本作为参数传入（`upstream-scope.ts vX.Y.Z`）——只接受主线 `vX.Y.Z`。通过后把区间内每个 release 的 notes 原文抓下来，再进 Step 2。

## Step 2 —— 服务端 API 差异

跑 `bun .agents/skills/upstream-review/scripts/openapi-diff.ts <旧标签> <新标签>`。输出、钻取法与已知局限见 `references/method-openapi.md`。

## Step 3 —— 兼容审计

加载 `references/compat-checklist.md`，逐条对照 Step 2 的结果与本机依赖现状。找的是"服务器已经发了新形状、我们的 UI 还不认识"的**适配缺口**——与"要不要搬新功能"无关；产出的先修项在评审文档里单独成节、排在搬运候选之前。

## Step 4 —— 上游功能调研

加载 `references/method-three-way.md`，按它拿源码树与 PR diff，逐个查清候选功能的实现细节。**只调研我们拷贝的层**（`THIRD_PARTY_NOTICES.md` 映射表里的目录）；npm 依赖层的包不调研源码，升级后靠 typecheck 兜底。子代理并行规则见 method-three-way。

## Step 5 —— 产出评审文档

套 `assets/review-template.md` 写 `docs/upstream-<新版本>-review.md`。写之前先去重：读上一份评审的"落地状态"节，已搬过的不再作为候选。文档要落到具体文件与成本估计，禁止凭印象编字段；查不到的明说"未验证"。

> 人检门：评审文档交给用户后就**停下**，把决策权交给用户。用户说"搬"才进 Step 6；用户没说就不准开始任何搬运。

## Step 6 —— 搬运（仅当用户明确要求）

加载 `references/porting.md`，按它的流程在独立 worktree 里搬运用户点名的候选。评审与搬运**不在同一次对话里顺手做**，除非用户在同一次里明确说了。

## 红线

- 不重启、不替用户启停官方托管服务；不改官方 OpenCode 的安装目录。
- 不合并上游代码；搬运一律重做，`THIRD_PARTY_NOTICES.md` 只在重新整包拷贝时才改。
- 版本对齐属于例行适配：升级 catalog 与工作区版本号、跑全量检查，这类事不需要人检门。
