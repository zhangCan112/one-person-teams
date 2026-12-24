# 兼容审计清单

逐条对照，每条给出"查了什么、结论、证据（文件 / 端点 / 实测）"。

## 1. 版本对齐

- 用 Step 1 的输出记录本机 server、catalog、各拷贝工作区包与拷贝基线；不一致属于例行适配，升级步骤见 `porting.md` 的依赖升级条。

## 2. 错误类型与召回

- 对照两版协议里 `SessionError` 的 `type` 取值与 `retryAfterMs` 有无，列出**我们 UI 错误处理路径不认识的新错误类型**。
- 查三处消费点：`apps/session-ui/src/timeline/projection.ts` 与 `apps/session-ui/src/timeline-next/errors.ts` 的 `usageLimit()`、错误召回逻辑（step.failed 后把提示词放回输入框的类型清单）、`apps/app` 的用量超限弹窗。

## 3. 严格解码器与枚举字面量

- 严格解码器（`apps/session-ui/src/message/current-tool-state.ts`）遇到未知状态会静默丢行：对照两版服务端写入的状态枚举（如 Code Mode 子调用的 `status` 是否新增了 `"interrupted"`），把新增值补进解码器、折叠逻辑、facts 语义与 CSS。
- 验证：新旧两种形状各做一份 lab 快照（旧形状要继续渲染），回归测试断言不丢行。

## 4. 事件形状

- 脚本提示的事件定义文件若变了，列出受影响的消费点。
- 新增事件类型先在**旧版 npm client** 的类型清单里查有没有：已有类型说明事件通道现成，缺的只是消费端。

## 5. flag 与实验能力

- 列出 `Config.experimental` flags 的增删与默认值语义（`flag.ts`：`optInOnly` 成员默认关；普通 flag local/dev 默认开、release 默认关）。评审里标注哪些能力要先在**全局配置**里显式开启（那需要用户明确要求）。

## 6. 插件 SDK 与宿主契约

- `apps/plugin` 是我们自己的拷贝（npm 包缺 `gui/*` 子路径），升级相关 npm 包后对它的 `.d.ts` 做一次形状检查。

## 7. 本机实测

- 有 UI 侧结论的，能实测就实测：起我们自己的 UI 托管进程 + agent-browser，鉴权用 `opencode pair` 的一次性配对链接；`/api/info` 未鉴权是 401，正常。
- 造不出来的场景如实写"未验证 + 原因"，用测试与快照兜底的写明兜底证据。
