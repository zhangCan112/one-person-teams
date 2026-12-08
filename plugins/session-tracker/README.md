# session-tracker

记下每次发给大模型的请求的**头部**和**消息快照**，供轨迹页回答"每一步上下文里到底有什么"。

## 为什么需要它

官方 OpenCode 保存会话消息，但不保存拼装后发给模型的请求。官方公开插件 SDK 的 `ctx.session.hook("context", …)` 在每次请求发出前给出请求的全部结构化内容，本插件用它补上托管服务没有的那部分：

| 部分 | 记不记 | 为什么 |
| --- | --- | --- |
| 系统提示词（按来源分开的全文）、工具定义、请求选项 | 记，按内容哈希去重 | 托管服务不存；相邻两次请求之间通常不变 |
| 每次请求的小记录 | 条数、内容哈希、字节数 | 不到 1 KiB，一次全给界面 |
| 消息快照（全文，含注入的内容） | 每个会话留一份，压缩后另存 | `<system-reminder>` 这类注入内容不是会话消息，托管服务没有 |

消息快照的规则：消息接着这个会话某一份快照（条数不少于它、前几条原样在开头）就覆盖那一份；都不接着就另存一份，旧的原样留着。起标题这类小请求插在主请求中间时各走各的那份，不互相打断；条数和已有的一份相同的，覆盖那一份，不会一次一份地攒。这样一个会话通常只有两三份，每份的大小就是那一刻请求里消息的大小（原型实测约 850 KiB）。没有任何记录引用的快照会删掉。

本插件只读不改：不修改任何请求，不改会话。记录出错时只写日志，不影响请求本身。

## 装法

插件拷贝在全局插件目录 `~/.config/opencode/plugins/session-tracker`，官方 OpenCode 会自动发现，对所有项目的会话生效。仓库里改完代码后重新拷一次：

```sh
bun run --cwd plugins/session-tracker scripts/sync-global.ts
```

托管服务监听插件目录，拷过去约 1 秒内自动加载。要关掉就在全局配置的 `plugins` 里加 `-session-tracker`。

## 选项

```jsonc
{
  "plugins": [
    {
      "package": "~/.config/opencode/plugins/session-tracker",
      "options": {
        "keepPerSession": 1000 // 每个会话最多保留多少条请求记录，默认 1000，范围 1 到 10000
      }
    }
  ]
}
```

## 记录的形状

存储里四类键：

| 键 | 值 |
| --- | --- |
| `request/<会话 id>/<序号>` | `{ seq, sessionID, agent, model, created, head, messages: { count, hash, bytes }, snapshot }` |
| `head/<内容哈希>` | `{ hash, system, tools, options, bytes, refs, firstSeen }`，所有会话共用 |
| `messages/<会话 id>/<序号>` | `{ count, hash, messages }`，序号是这份快照第一次写入时的流水号 |
| `seq` | 全局流水号 |

- `head` 是 sha256，算的是头部内容稳定序列化（对象键按字典序）后的文本。内容相同就是同一个哈希。
- `head/` 值里的 `refs` 是引用计数：记一条请求加一，删一条请求减一，减到 0 删掉头部。所以每次写入只碰这个会话自己的记录。
- 消息的 `hash` 同样是消息数组稳定序列化后的 sha256。快照的 `hash` 是它自己那 `count` 条的哈希。
- 记录的 `snapshot` 指向它所属的快照。那一步发出的消息就是快照里靠后的几条：从同会话上一条记录的 `messages.count` 起，到这条记录的 `messages.count` 止。
- 早于本功能的记录没有 `snapshot` 字段。

## 怎么读记录

插件通过官方公开接口对外提供三个方法，`rpcID` 是 `session-tracker`：

| 方法 | 入参 | 返回 |
| --- | --- | --- |
| `list` | `{ "sessionID": "…" }` | 这个会话的全部请求记录，按写入先后排 |
| `head` | `{ "hash": "<sha256>" }` | 一份头部的全文；没有这份返回 `undefined` |
| `messages` | `{ "sessionID": "…", "seq": <记录的 snapshot> }` | 一份消息快照的全文；没有这份返回 `undefined` |

对应官方客户端的调用是 `client.rpc.call({ rpcID: "session-tracker", method, input })`。

## 怎么对到某一步

`context` 钩子不带请求的用途，也不带消息 id。能用的只有时间和顺序：一条请求记录的 `created` 落在上一个工具结束之后、这一步的助手消息 `time.created` 之前。压缩、起标题的请求也会各记一条，界面按"找不到后面紧跟的助手消息"把它们归为其他请求。

## 限制

- 只记录插件装好之后发出的请求，历史会话补不回来。
- 拼不出逐字节精确的请求体：消息从会话的存法转成厂商格式那一步没有记。
- 写入中途失败（例如磁盘满）可能让引用计数差一：多出一份没人用的头部（无害），或一份还在用的头部被提前删掉（界面对这一步显示"头部缺失"）。
- 记录只在插件存储里，不进会话，导出会话时不会带上。

## 开发

```sh
bun run --cwd plugins/session-tracker test
bun run --cwd plugins/session-tracker typecheck
```

模块划分：

| 文件 | 职责 |
| --- | --- |
| `capture.ts` | 钩子事件 → 头部、小记录和消息正文；稳定序列化和哈希；判断消息是不是上一次的延续 |
| `ledger.ts` | 存储键的格式、保留策略、引用计数规则 |
| `recorder.ts` | 记录的唯一入口：分配序号、写入排队、头部去重和引用计数、消息快照的覆盖与另存、写后裁剪、列表和读取 |
| `rpc.ts` | 对外三个方法的定义 |
| `index.ts` | 接线：钩子 → `Recorder`，RPC → `Recorder` |

## 已验证的事实（2026-12-08，本机 v2.4.5）

- 插件拷到全局插件目录后，托管服务约 1 秒内自动加载，不用重启。
- **`ctx.rpc.register` 加 `client.rpc.call` 这条路是通的。** HTTP 是 `POST /api/rpc/<rpcID>/<method>`，请求体 `{ input }`，返回外面多一层 `output`：`list` 返回 `{"output": [...]}`，界面要按 `.output` 取。
- **实测大小**：一条请求记录 343 字节（消息 155 条时）；一份头部 50,005 字节，含 11 个工具。一个会话 12 次请求头部全相同，只存了一份，引用数 12。
- **消息条数每步加 2**（助手消息加工具结果）：132、134、136……155。
- `context` 钩子的事件没有 `kind` 字段。
- 系统提示词在 `system[].metadata.experimental.instructions`，按来源分开，实测六个键：`core/instructions`（`AGENTS.md`，格式 `Instructions from: <路径>\n<全文>`，只含仓库根的那份）、`core/codemode`、`core/skill-guidance`、`core/mcp-guidance`、`core/date`、`core/environment`。子目录的 `AGENTS.md` 以消息形式进入上下文。
- 一条完整 `context` 事件约 854 KiB：消息约 94%，系统提示词 37.5 KiB，工具定义 11.3 KiB。连续两次请求之间头部不变。
- 插件存储落在官方数据库 `opencode.db` 的 `kv` 表，键形如 `plugin:<插件名的 UTF-16BE 十六进制>:<键>`。
