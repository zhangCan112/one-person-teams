# openapi 结构化对比法

服务端 API 面的全部结论都从两份 `packages/protocol/openapi.json` 的机器对比来，不从 release notes 推断。

- 钻取单个 schema（读缓存或拉取）：`bun .agents/skills/upstream-review/scripts/openapi-diff.ts --schema <标签> <schema 名>`。临时脚本与中间产物都放 `%TEMP%\opencode\`，不进仓库。
- 脚本输出末尾列出了它看不见的变化，结论里要如实交代。
- **顺手确认**：每次都拿**旧标签**的 openapi 查一遍 release notes 说"新增"的参数、事件、类型——旧版本服务器就有的，是纯 UI 活。
