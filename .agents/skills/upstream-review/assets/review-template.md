# 上游 Web UI v<旧> → v<新> 适配检查与新功能清单

- 检查日期：<YYYY-MM-DD>
- 本机官方服务：`opencode v<版本>`（`opencode --version` 确认；未鉴权时 `/api/info` 返回 401，浏览器侧由 UI 托管进程观察）
- 上游范围：标签 [`v<旧>`](https://github.com/anomalyco/opencode/tree/v<旧>) → [`v<新>`](https://github.com/anomalyco/opencode/tree/v<新>)，中间是 <列出中间版本与各自身份>；更早的部分已在 [upstream-<上一份>.md](upstream-<上一份>.md) 评审，本篇不重复
- 本仓库策略不变：不合并上游代码，只按 [ADR 0001](adr/0001-hard-fork-web-ui-public-api-only.md) 重做有价值的部分
- 调研方法：<openapi 对比 / 三方树对照 / PR diff，注意写明本机 git 协议不通、用 codeload 与 patch-diff>

## 一、依赖与版本

<catalog 钉的 `@opencode/*` 版本 vs npm 已发布版本 vs 本机 server 版本；版本对齐状态；升级会顺带带来的修复>

## 二、服务端 API 差异（openapi v<旧> → v<新> 结构化比较）

方法与局限：<抄 `openapi-diff.ts` 输出末尾的局限>。operationId 与 schema 总数变化作校准点。

### 新增端点（<n> 个，标注 experimental 与 flag）

<每条：路径、operationId、请求/响应形状、权限语义、flag 与默认值>

### 新增 schema / 变更的 schema（顶层属性）

<逐条列出，含 flag 表（Config.experimental）的增删>

### 没有破坏性变更 / 有破坏性变更

<如实写；有则单列迁移注意>

### 顺手确认：一部分"上游新功能"的服务器能力我们早就有

<旧标签 openapi 里就存在的参数、事件、类型——这些是纯 UI 活>

## 三、升级 note（非 API 形状）

<配置语义变化、策略收紧等，写清对我们安装方式的影响>

## 四、先修：适配缺口

<兼容审计的发现，每条：缺口、证据、上游补丁位置（文件级）、我们的落点。没有就写"未发现">

## 五、上游 Web UI 新功能，按"值不值得搬"排序

### <N>. <功能名>（<PR 号>，<版本>）

<做了什么；涉及文件（标明在我们拷贝的哪层）；价值；成本（小/中/大 + 为什么）；与上游做法的差异点>

### <上一版本> 遗留（上次评审未做、仍然成立的）

<从上一份评审的"未搬运"清单接着算，已搬的不出现>

## 六、自研机会与仅服务端 note

<服务器能力现成但官方 UI 没做的自研项；flag 前提；仅服务端/TUI 的变更记录备查>

## 七、建议顺序

<1 先修缺口；2 零依赖纯 UI；3 依赖升级；4 大件立项；5 文档。每条一行理由>

## 八、验证状态

<哪些已完成、哪些未验证及原因。搬运完成后在此追加"落地状态"一节>
