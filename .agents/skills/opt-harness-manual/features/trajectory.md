# 轨迹页签

本仓库自研的会话观察器：按步骤列出每一次实际发给模型的请求、系统提示词变化、工具调用与结果、注入的上下文和自动唤醒，点开可看右侧检查器。它不是官方 Web UI 的功能，没有可搬运的官方实现。

## 入口

- 会话顶部页签条（对话 | Trajectory）：`apps/gui-plugins/src/trajectory/renderer.tsx` 注册 `region: "main"` 的页面页签
- 页签主体：`apps/gui-plugins/src/trajectory/tab.tsx`
- 宽屏检查器可拖宽，宽度存在插件存储的 `inspector` 键（`plugin.trajectory` 命名空间）

## 代码地图

- `apps/gui-plugins/src/trajectory/index.ts` — 插件定义、检查器宽度存储、i18n
- `apps/gui-plugins/src/trajectory/renderer.tsx` — 页签、菜单项、懒加载
- `apps/gui-plugins/src/trajectory/tab.tsx` — 页签外壳、滚动位置、虚拟列表
- `apps/gui-plugins/src/trajectory/machine.ts` — 页签生命周期、加载、搜索、折叠
- `apps/gui-plugins/src/trajectory/records.ts`、`tracker.ts` — 从 session-tracker 插件存储读取请求记录
- `apps/gui-plugins/src/trajectory/rows.ts` — 把记录与消息合成行
- `apps/gui-plugins/src/trajectory/layout.ts` — 行布局、系统提示/工具/上下文行
- `apps/gui-plugins/src/trajectory/format.ts`、`usage.ts` — 数值与上下文用量显示
- `apps/gui-plugins/src/trajectory/search.ts`、`inspector.tsx` — 搜索与右侧检查器
- `plugins/session-tracker/` — 数据来源：记录请求头部、内容哈希和索引

## 数据

- 消息正文来自托管服务已保存的会话消息（公开 API）；请求头部来自自定义插件 `session-tracker` 的存储，经官方插件 SDK 写入
- `session-tracker` 只记官方不保存的部分：系统提示词全文、工具定义、请求选项；消息只记条数、哈希、字节数
- 数据形状的完整分析在 `docs/trajectory-data-shapes.md`；视图设计与取舍在 `docs/trajectory-view-analysis.md`。条目不复述，改数据前先读这两份。
- 本页不修改会话，也不改请求；记录失败只写日志

## 状态机

- `apps/gui-plugins/src/trajectory/machine.ts` — 加载、搜索、折叠、选中
- 虚拟列表在 `tab.tsx`，等滚动容器进入文档后再启用
- 搜索状态与高亮在 `search.ts`

## 规则

- 官方 SDK 的 `ctx.session.hook("context")` 是唯一数据入口；不要读官方内部文件或数据库。
- 注入内容（嵌套 `AGENTS.md`、后台任务、子代理、技能正文、自动唤醒）都是已保存的会话消息，从消息读，不要另建快照；提交历史里明确删过“消息快照”。
- 自动唤醒（automation）不新开一轮；行结构以 `docs/trajectory-data-shapes.md` 的 B5 为准。
- 行渲染遵守 `apps/app/AGENTS.md` 的「Timeline stability」：虚拟列表、焦点、滚动写入和 `:has()` 规则同样适用。
- 文案有简体和繁体（`i18n/zh.ts`、`zht.ts`），新增文案两份都要补。

## 官方对应

- 无官方对应。设计参考 DSH 轨迹页与官方插件 SDK 的 context hook；第一个可用版本提交是 `9f9cf2b`。
- 数据来源的官方部分：官方 OpenCode 的会话消息与公开插件 API；界面实现全部自研。

## 测试

- `apps/gui-plugins/src/trajectory/*.test.ts` — 行、布局、格式、搜索、机器、用量
- `plugins/session-tracker/*.test.ts` — 记录、去重、存储账本
