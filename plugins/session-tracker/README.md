# session-tracker

记下每次发给大模型的请求的**头部**，供轨迹页回答"每一步上下文里到底有什么"。

## 为什么需要它

官方 OpenCode 保存会话消息，但不保存拼装后发给模型的请求。官方公开插件 SDK 的 `ctx.session.hook("context", …)` 在每次请求发出前给出请求的全部结构化内容，本插件用它补上托管服务没有的那部分，**只记缺的**：

| 部分 | 记不记 | 为什么 |
| --- | --- | --- |
| 系统提示词（按来源分开的全文）、工具定义、请求选项 | 记，按内容哈希去重 | 托管服务不存；相邻两次请求之间通常不变 |
| 消息 | 只记条数、内容哈希、字节数 | 正文托管服务已经保存。v2.4.5 里进入消息列表的注入内容（下级 `AGENTS.md`、后台任务结果、技能正文、自动唤醒）都是已存的会话消息，界面直接从那里读；见 `docs/trajectory-data-shapes.md` |

每次请求的记录不到 1 KiB。

本插件只读不改：不修改任何请求，不改会话。记录出错时只写日志，不影响请求本身。

## 装法

**这个插件是 harness 自带的服务端插件，和「轨迹」页签是一体的。** 启动 harness（`bun dev` 或 `bun run host`）时，`scripts/bundled-plugins.ts` 会自动把它装到官方托管服务的全局插件目录 `~/.config/opencode/plugins/session-tracker`，并保持和仓库里的源码一致：对所有项目的会话生效，不用哪个项目单独配置，也不用谁记得去同步。源码没变时这一步什么都不做；变了才重新拷贝并在副本里装依赖；装不上只告警，不挡界面启动（这时轨迹页没有请求圆点）。

副本是 `scripts/sync-global.ts` 拷的：把 `catalog:` 和 `workspace:` 版本换成仓库目录里的固定版本，再在副本里 `bun install`。不要手动改副本。

为什么非得放全局目录：「轨迹」页签要的请求头部官方 OpenCode 不保存，只能由跑在托管服务里的插件记；而服务端插件只有项目配置和全局插件目录两种加载方式，要“任何项目都默认有”就只能走全局。要关掉就在全局配置的 `plugins` 里加 `-session-tracker`。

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

存储里三类键：

| 键 | 值 |
| --- | --- |
| `request/<会话 id>/<序号>` | `{ seq, sessionID, agent, model, created, head, messages: { count, hash, bytes } }` |
| `head/<内容哈希>` | `{ hash, system, tools, options, bytes, refs, firstSeen }`，所有会话共用 |
| `seq` | 全局流水号 |

- `head` 是 sha256，算的是头部内容稳定序列化（对象键按字典序）后的文本。内容相同就是同一个哈希。
- `head/` 值里的 `refs` 是引用计数：记一条请求加一，删一条请求减一，减到 0 删掉头部。所以每次写入只碰这个会话自己的记录。
- 消息的 `hash` 同样是消息数组稳定序列化后的 sha256。
- 2026-12-08 11:40 到 13:00 之间装过的版本还存过消息快照（`messages/<会话 id>/<序号>`），记录里带 `snapshot` 字段。那一版的快照数据不会再被写入，也没有代码读它；库里留下的 `messages/` 键可以手动删。

## 怎么读记录

插件通过官方公开接口对外提供两个方法，`rpcID` 是 `session-tracker`：

| 方法 | 入参 | 返回 |
| --- | --- | --- |
| `list` | `{ "sessionID": "…" }` | 这个会话的全部请求记录，按写入先后排 |
| `head` | `{ "hash": "<sha256>" }` | 一份头部的全文；没有这份返回 `undefined` |

对应官方客户端的调用是 `client.rpc.call({ rpcID: "session-tracker", method, input })`。

`list` 会顺着官方 `scan` 的 `next` 游标翻页读完整个前缀（官方 `scan` 每页最多 100 条），所以记录超过 100 条的会话也能全部返回。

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
| `capture.ts` | 钩子事件 → 头部和小记录；稳定序列化和哈希 |
| `ledger.ts` | 存储键的格式、保留策略、引用计数规则 |
| `recorder.ts` | 记录的唯一入口：分配序号、写入排队、头部去重和引用计数、写后裁剪、列表和读取 |
| `rpc.ts` | 对外两个方法的定义 |
| `index.ts` | 接线：钩子 → `Recorder`，RPC → `Recorder` |

## 已验证的事实（2026-12-08，本机 v2.4.5）

- 2026-12-09 起由 harness 启动脚本自动装进全局插件目录并保持最新（`scripts/bundled-plugins.ts`）。实测：源码变了之后的第一次启动重新拷贝并装好依赖，再启动一次直接判定已是最新；装的是修好翻页的版本后，轨迹页读到一个会话的全部 251 条记录（修之前只读得到 100 条）。
- **`ctx.rpc.register` 加 `client.rpc.call` 这条路是通的。** HTTP 是 `POST /api/rpc/<rpcID>/<method>`，请求体 `{ input }`，返回外面多一层 `output`：`list` 返回 `{"output": [...]}`，界面要按 `.output` 取。
- **实测大小**：一条请求记录 343 字节（消息 155 条时）；一份头部 50,005 字节，含 11 个工具。一个会话 12 次请求头部全相同，只存了一份，引用数 12。
- **消息条数每步加 2**（助手消息加工具结果）：132、134、136……155。
- `context` 钩子的事件没有 `kind` 字段。
- 系统提示词在 `system[].metadata.experimental.instructions`，按来源分开，实测六个键：`core/instructions`（`AGENTS.md`，格式 `Instructions from: <路径>\n<全文>`，只含仓库根的那份）、`core/codemode`、`core/skill-guidance`、`core/mcp-guidance`、`core/date`、`core/environment`。子目录的 `AGENTS.md` 以消息形式进入上下文。
- 一条完整 `context` 事件约 854 KiB：消息约 94%，系统提示词 37.5 KiB，工具定义 11.3 KiB。连续两次请求之间头部不变。
- 插件存储落在官方数据库 `opencode.db` 的 `kv` 表，键形如 `plugin:<插件名的 UTF-16BE 十六进制>:<键>`。
