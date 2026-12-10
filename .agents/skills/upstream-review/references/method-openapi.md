# openapi 结构化对比法

服务端 API 面的全部结论都从两份 `packages/protocol/openapi.json` 的机器对比来，不从 release notes 推断。

## 取文件

对区间两端各拉一份（已验证可用）：

```
https://raw.githubusercontent.com/anomalyco/opencode/<标签>/packages/protocol/openapi.json
```

存到 `%TEMP%\opencode\openapi-<标签>.json` 备查。对比脚本**优先读这个缓存**，拉过一次之后重跑不受网络抖动影响；bun 的 fetch 连续失败时用 PowerShell 手动拉（注意 `-UseBasicParsing`）：

```powershell
Invoke-WebRequest -UseBasicParsing -Uri "https://raw.githubusercontent.com/anomalyco/opencode/<标签>/packages/protocol/openapi.json" -OutFile "$env:TEMP\opencode\openapi-<标签>.json"
```

顺带从 GitHub releases 页把区间内每个 release 的 notes 原文抓下来。

## 对比脚本

```sh
bun .agents/skills/upstream-review/scripts/openapi-diff.ts <旧标签> <新标签>
```

脚本输出六块：新增路径、删除路径、既有路径的方法集合变化、新增 schema、删除 schema、既有 schema 的顶层属性变化。读数时的校准点：operationId 与 schema 的总数会印出来，上次（v2.4.6 → v2.5.1）是 207→212 与 598→612。

## 已知局限（结论里要交代）

- 顶层属性对比**看不见枚举值变化和深层嵌套**。v2.4.6 → v2.5.1 里 `Config.InfoEncoded.experimental` 的 flags 增删（`+mcp_apps`、`−google_ai_plan` 等）就是靠源码树对照补出来的，脚本没报。
- 事件 payload 的形状变化同样看不见。要看事件有没有变，直接对 `packages/protocol` 里的事件定义文件做逐字节比较（v2.4.6 与 v2.5.1 的 `session-event.ts` 就是这么确认"逐字节相同"的）。

## 钻取法

脚本报了某个 schema 变了之后，写一个临时 bun 脚本打印该 schema 的完整 JSON 来看细节：

```ts
const res = await fetch("https://raw.githubusercontent.com/anomalyco/opencode/<标签>/packages/protocol/openapi.json")
const doc: any = await res.json()
console.log(JSON.stringify(doc.components.schemas["<schema 名>"], null, 1))
```

临时脚本与中间产物都放 `%TEMP%\opencode\`，不进仓库。

## 顺手确认（每次都做，很省）

`GET /api/session` 的查询参数、事件类型清单、以及我们关心的 `AutomationTarget` 之类的形状，在**旧标签**的 openapi 里也查一遍——上游 release notes 说"新增"的东西，服务器能力经常旧版本就有，那它就是纯 UI 活（v2.5.1 评审里 `search` 参数、`session.model.selected` 事件、`AutomationTarget.model` 三个都是这么省下来的）。
