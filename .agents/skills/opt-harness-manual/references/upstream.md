# 官方 OpenCode 参考

## 事实来源

- **初始快照**：官方 OpenCode 标签 `v2.4.5`，提交 `891bb1ba27226896e237752663fa4d9e5067ed1d`，2026-12-07 拷入本仓库。目录到官方目录的映射由 [THIRD_PARTY_NOTICES.md](../../../../THIRD_PARTY_NOTICES.md) 维护，不在这里重复。
- **当前官方代码**：<https://github.com/anomalyco/opencode>，分支 `dev` 或最新标签均可。拼 URL 的规则：
  - 快照原文：`https://github.com/anomalyco/opencode/blob/891bb1ba27226896e237752663fa4d9e5067ed1d/packages/app/src/<路径>`
  - 当前代码：`https://github.com/anomalyco/opencode/blob/dev/packages/app/src/<路径>`
  - 纯文本：`https://raw.githubusercontent.com/anomalyco/opencode/dev/packages/app/src/<路径>`
- **依赖版本**：`@opencode/client`、`protocol`、`schema`、`plugin` 等固定在根 `package.json` 的 `catalog`（当前 2.4.6）。本机实际运行的托管服务版本以 `opencode --version` 和 `/api/info` 为准；不一致时界面会提示。
- **版本差异记录**：`docs/upstream-2.4.6-review.md` 是上一轮 2.4.5 → 2.4.6 的检查记录，升级时按同样方法再做一份。
- **升级依赖后在哪验证**：在升级之后启动的开发服务器或新构建的产物上。升级前就开着的开发服务器进程继续提供它内存里旧的依赖预构建：新接口在类型里存在，运行时却报 `… is not a function`。类型检查通过说明不了这一层。

## 看官方怎么实现

1. 先在条目「代码地图」找到本地文件，再按 THIRD_PARTY_NOTICES 的映射换成官方目录。
2. 先看初始快照提交里的同路径文件：那是本地代码的起点，差异最小。再看 `dev`：功能可能已修过或重做。
3. 公开 HTTP API 的差异看 `@opencode/protocol` 的 schema 和托管服务 `/openapi.json`，不看官方 UI 的内部状态。

## 搬运检查单

硬分叉规则见 [ADR 0001](../../../../docs/adr/0001-hard-fork-web-ui-public-api-only.md)：只借用思路和数据契约，不合并代码。

1. 读目标功能条目和 ADR 0001；确认它属于界面层，而不是要改官方 Server。
2. 在初始快照和 `dev` 找到来源文件；确认它依赖的公开 API 在当前 `@opencode/client` 版本里存在。
3. 按本仓库的目录、状态机和 i18n 约定重做；不整文件拷贝，不引入官方内部模块。
4. 同一次改动里更新条目「官方对应」：来源提交或 PR、官方路径、本仓库差异。版本级差异写进 `docs/upstream-<版本>-review.md`。
5. 跑 `bun run typecheck` 与该包测试；界面改动按仓库命令验证。

完成：条目「官方对应」能让人找到官方原文和本仓库的差异；没有改动官方 OpenCode 的任何代码；公开 API 的使用与新版本客户端类型一致。

## 官方现状与本地行为冲突时

- 产品行为以本机托管服务的实际版本为准（`/api/info`）。
- 代码写法以本仓库约定为准，不以官方 `dev` 为准。
- 官方 `dev` 只能回答「这个功能后来怎么演化」，不能当作本地已实现。
