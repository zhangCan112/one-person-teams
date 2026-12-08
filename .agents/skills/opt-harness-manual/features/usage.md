# 用量与额度

显示当前供应商的额度与用量：模型选择器头部的 Go 用量条、`/usage` 命令打开的详情对话框，以及超额/未订阅的提示与操作。

## 入口

- 模型选择器头部：`apps/app/src/providers/models/picker-header.tsx` 使用 `GoMeter`
- 命令 `usage.view`：`apps/app/src/composer/commands.tsx` 动态载入 `usage/dialog.tsx`
- 模型选择对话框：`apps/app/src/providers/models/select-dialog.tsx` 使用 `DialogUsage`

## 代码地图

- `apps/app/src/usage/model.tsx` — 取用量数据并组装视图模型
- `apps/app/src/usage/limits.ts` — 把服务端限额投影成行、提示与操作
- `apps/app/src/usage/format.ts` — 数字、货币、重置时间的显示
- `apps/app/src/usage/dialog.tsx` — 用量对话框
- `apps/app/src/usage/go-meter.tsx` — Go 用量条与双窗口
- `apps/app/src/usage/machine.ts` — 对话框打开、加载、错误状态

## 数据

- 用量来自公开 HTTP API 的限额接口，类型是 `UsageLimitsInfo`（`@opencode/client/promise`）；按 `LocationRef` 取当前目录的数据
- 不在前端计算额度：服务端给什么就显示什么；看不到的窗口不渲染
- 数据只读，没有本地持久化；对话框每次打开重新取

## 状态机

- `apps/app/src/usage/machine.ts` — 对话框的打开、加载、失败、关闭
- `apps/app/src/providers/models/paint-machine.ts` — 选择器渲染期间用量条的占位

## 规则

- 读 `apps/app/AGENTS.md` 的「Loading Indicators」：额度加载用 `Loader`，不要用表示 AI 正在工作的 `Spinner`。
- 未订阅/超额提示必须能回到可执行的下一步（登录、查看订阅、改模型），不能只有一句错误。
- 本仓库移除了官方桌面端的 Go 升级面板与旧的限额对话框；现有实现以公开 API 返回为准，不要恢复桌面端文案。
- 新增文案走 i18n；金额与时间格式统一走 `format.ts`。

## 官方对应

- 官方 `packages/app/src/usage/`（初始快照 v2.4.5）
- 官方 2.4.6 在设置 › 供应商增加了 Go 用量行（#68413），本仓库未搬；见 `docs/upstream-2.4.6-review.md` 第四节第 5 项

## 测试

- `apps/app/src/usage/*.test.ts` — 限额投影、格式、对话框机器
- `apps/app/test-browser/model-picker-visibility.test.ts` — 选择器里的用量显示
