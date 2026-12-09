# glm-quota-wakeup

智谱 GLM Coding Plan 的额度（5 小时窗口 / 每周窗口）耗尽后，会话会以 429 中断，最长要等 5 小时才能恢复。这个插件在会话因此中断后，按错误里的重置时间建一条 Automations 任务，到点往该会话发一条消息让它从中断处继续工作。

## 行为

- **以最终失败为准。** OpenCode 自带的重试结束、会话以失败收尾之后才判断；中间的重试不处理，重试期间额度恢复了就不会留下多余的任务。
- **只看错误文本。** 业务码 1308/1310/1316/1317/1318/1319，或"限额将在 … 重置"、"will reset at"这样的措辞，才算额度耗尽。并发限流（1302）、模型繁忙（1305）、套餐到期（1309）、欠费（1113）等其他 429 不处理。不判断 provider。
- **唤醒时刻 = 重置时间 + 2 分钟。** 重置时间从错误文本里取：不带时区按北京时间，带时区按显式时区。错误里没带重置时间时，刚唤醒 30 分钟内按 15 分钟短重试（最多 3 次），否则按 5 小时兜底。
- **一个会话一条任务。** 同一额度窗口（重置时间相差不到 5 分钟）已有任务就保留；每周额度的任务不会被 5 小时窗口的任务改期；窗口滚动了才删旧建新。
- **正常收尾后取消。** 会话正常结束或被打断，删掉尚未触发的任务。用户在自动化任务页面暂停过的任务，插件不再改动。刚因额度失败过的会话除外：OpenCode 会在失败后紧接着补发一条收尾事件（succeeded / interrupted），失败后的 30 秒内不算恢复，唤醒任务保留。
- **重启不丢。** 任务存在托管服务里，错过到点后会补跑一次；插件每次都先查已有任务再决定，所以重启、改代码重载都不需要额外接管。
- **子 Agent 的会话不安排。**

唤醒后如果额度还没恢复，会话会再次以同样的错误失败，插件按新的重置时间再安排一次。

任务在自有 Web UI 的自动化任务页面里可见，名字以 `[额度唤醒]` 开头。

## 安装

插件拷贝在全局插件目录 `~/.config/opencode/plugins/glm-quota-wakeup`，官方 OpenCode 会自动发现，对所有项目的会话生效。仓库里改完代码后重新拷一次：

```
bun run --cwd plugins/glm-quota-wakeup scripts/sync-global.ts
```

脚本会覆盖目标目录（`node_modules` 除外），把 `catalog:` 版本换成固定版本，再在那里装依赖。全局那份是副本，不要直接改。

## 选项

要调选项时，在全局配置 `~/.config/opencode/opencode.jsonc` 里按路径登记并写 `options`，都不写也能工作：

```jsonc
"plugins": [{ "package": "~/.config/opencode/plugins/glm-quota-wakeup", "options": { "fastFail": true } }]
```

| 选项 | 默认 | 说明 |
| --- | --- | --- |
| `wakeBufferSeconds` | 120 | 重置之后再等多久唤醒，0 到 3600 |
| `fastFail` | false | 开启后，额度类错误不再走 OpenCode 自带的重试，直接以失败收尾 |
| `wakePrompt` | 内置文案 | 唤醒消息模板，可用 `{window}`（5 小时 / 每周）和 `{time}`（重置时间） |

## 开发

```
bun run --cwd plugins/glm-quota-wakeup test
bun run --cwd plugins/glm-quota-wakeup typecheck
```

`failure.ts`、`plan.ts` 是纯函数：前者从错误文本里判断是否额度耗尽并取重置时间，后者决定沿用已有任务还是按某个时间新建。`wakeup.ts` 管 Automations 任务的增删查，`index.ts` 把事件接起来。

插件文件改动后，托管服务通常会自动重载；没生效时用 `opencode service restart`。

插件的 `console` 输出不进托管服务的日志，所以它自己写日志：`%TEMP%\opencode\glm-quota-wakeup.log`，安排、保留、删除任务都有记录。
