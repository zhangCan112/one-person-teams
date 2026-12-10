# 三方对照与上游取证法

目标：把"某个候选功能在上游的真实改动面"隔离出来，落到文件级。所有结论要注明来源（PR 号 + 文件路径），查不到的写"未验证"。

## 本机的网络现实（先读，别浪费时间）

- 到 github.com 的 **git 协议不通**，clone 会失败（已实测两次）。
- 可用通道：`codeload.github.com`（整树 tarball）、`patch-diff.githubusercontent.com`（PR diff）、GitHub releases 网页。
- `api.github.com` 容易触发限流，能不用就不用。

## 拉源码树

```sh
Invoke-WebRequest -Uri "https://codeload.github.com/anomalyco/opencode/tar.gz/refs/tags/<标签>" -OutFile "$env:TEMP\opencode\<标签>.tar.gz"
tar -xzf "$env:TEMP\opencode\<标签>.tar.gz" -C "$env:TEMP\opencode"
Rename-Item "$env:TEMP\opencode\opencode-<版本号>" "src-<标签>"
```

一次评审通常拉三棵树，放 `%TEMP%\opencode\src-*`：

1. **基线树** = 我们的拷贝基线（看 `THIRD_PARTY_NOTICES.md`"来源版本"，当前 `v2.4.5`）；
2. **落点树** = 候选功能落地时的版本（从 release notes 的 PR 号所在 release 推）；
3. **现状树** = 区间终点标签。

`基线树 → 落点树` 相减 = 该 release 的全部改动；`落点树 → 现状树` 相减 = 后续演变。两边对照，防止按中间态移植。

## 逐功能调研

对每个候选功能回答四件事：

1. 做了什么（用户可见行为 / 数据形状）；
2. 改了上游哪些文件——**只标我们拷贝的层**（`packages/app`、`packages/ui`、`packages/session-ui`、`packages/gui-plugins`、`packages/plugin`、`packages/patchmark`），只在服务端/TUI 的明说"Web UI 无涉及"；
3. 依赖哪些端点 / 字段 / flag（标注是否 experimental、flag 的默认值——`flag.ts` 里 `optInOnly` 集合的成员任何构建都默认关）;
4. 有无破坏性变更或迁移注意。

release notes 只是摘要，**结论一律回到 PR diff 或源码树**。并行调研时派子代理，每个子代理的提示要自足（仓库路径、三棵树路径、PR 号、要回答的问题、汇报格式），并且文件归属不重叠；共享文件（各包的 `en.ts`）只许 `edit` 定点插入、禁止整文件重写。

## 已知坑

- release notes 没提的功能照样可能存在：v2.5.1 的环境密钥 Web UI（`app/src/secrets/`、`settings/secrets/`）整块没进 notes，靠源码树发现。
- 有的 PR 上游没做任何我们拷贝层的改动（如 #68503 全在 schema/core/client），评审时要如实写"上游无 UI 改动，Web UI 侧的可做面是 X"，不要脑补出上游不存在的 UI。
- 上游为绕开自身限制做的取舍要记录原因（如 MCP Apps 查看器桌面限定，注释写明 web CSP 会拦 srcdoc 内联脚本）——这决定我们浏览器端自研时要自己解决什么。
