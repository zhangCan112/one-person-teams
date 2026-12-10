# 兼容审计清单

找的是"**本机 server 已经发的新形状，我们的 UI 还不认识**"的缺口。这类发现与搬运无关，是先修项。逐条对照，每条给出"查了什么、结论、证据（文件 / 端点 / 实测）"。

## 1. 版本对齐

- `opencode --version` ↔ 根 `package.json` catalog 的 `@opencode/*` 版本 ↔ `apps/app/package.json` 的 `version`。
- 三者不一致时，`scripts/host.ts` 的 `noteVersion` 会在启动时警告。对齐属于例行适配：升 catalog 版本号与各工作区包 `version`，`@opencode/plugin` 保持 `workspace:*`（改回 `catalog:` 会让 `gui/*` 子路径解析失败，v2.4.6 踩过）。
- 升级后跑根目录 `bun run typecheck`，npm 包删掉的字段（如 `google_ai_plan`）靠它兜底。

## 2. 错误类型与召回

- 对照两版协议里 `SessionError` 的 `type` 取值与 `retryAfterMs` 有无，列出**我们 UI 错误处理路径不认识的新错误类型**。
- 查三处消费点：`apps/session-ui/src/timeline/projection.ts` 与 `timeline-next/errors.ts` 的 `usageLimit()`、错误召回逻辑（step.failed 后把提示词放回输入框的类型清单）、`apps/app` 的用量超限弹窗。
- 例：v2.4.6 加了 `provider.go-access`（我们搬了召回），v2.5.1 加了 `provider.quota`（我们补了展示）。

## 3. 严格解码器与枚举字面量

- 服务器新写入的状态值，遇到我们 UI 里的严格解码会**静默丢弃**：`apps/session-ui/src/message/current-tool-state.ts` 的 `decodeExecuteCall` 只认 `Schema.Literals(["running","completed","error"])`，`Schema.decodeUnknownOption` 解码失败返回 `Option.none`，`executeToolCalls` 的 `flatMap(Option.toArray)` 直接把行丢掉。
- 对照两版服务端写入的状态枚举（如 Code Mode 子调用的 `status` 是否新增了 `"interrupted"`），把新增值补进解码器、折叠逻辑、facts 语义与 CSS。
- 验证手段：新旧两种形状各做一份 lab 快照（旧形状要继续渲染），回归测试断言不丢行。

## 4. 事件形状

- 对 `packages/protocol` 的事件定义文件做逐字节比较；变了就列出受影响的消费点。
- 新增事件类型在**旧版 npm client** 里查有没有（`apps/app/node_modules/@opencode/client/dist/...` 的类型清单）——已有类型说明事件通道现成，缺的只是消费端。

## 5. flag 与实验能力

- 列出 `Config.experimental` flags 的增删与默认值语义（`flag.ts`：`optInOnly` 成员默认关；普通 flag local/dev 默认开、release 默认关）。评审里标注哪些能力要先在**全局配置**里显式开启（那需要用户明确要求）。

## 6. 插件 SDK 与宿主契约

- `apps/plugin` 是我们自己的拷贝（npm 包缺 `gui/*` 子路径），升级相关 npm 包后对它的 `.d.ts` 做一次形状检查。

## 7. 本机实测

- 有 UI 侧结论的，能实测就实测（起我们自己的 UI 托管进程 + agent-browser，鉴权用 `opencode pair` 的一次性配对链接；服务端 `/api/info` 未鉴权是 401，正常）。不许重启官方托管服务。
- 实测造不出来的场景如实写"未验证 + 原因"，用测试与快照兜底的写明兜底证据。
