# 上下文页签与上下文占用

会话侧栏的 Context 页签：显示当前上下文的 token/成本/消息统计、按窗口/桶/缓存/媒体拆分的占用、每一步的增量，并可导出会话。2.4.6 起使用服务端的 experimental 上下文接口，替换了旧的上下文页面。

## 入口

- 会话侧栏 › Context：`apps/gui-plugins/src/context/renderer.tsx` 注册默认页签
- 会话头部指示器：同一文件注册 `session.header` 槽位，显示 `SessionContextUsage`
- 页签主体：`apps/gui-plugins/src/context/tab.tsx`

## 代码地图

- `apps/gui-plugins/src/context/index.ts` — 插件定义与 i18n
- `apps/gui-plugins/src/context/renderer.tsx` — 页签、头部槽位、懒加载
- `apps/gui-plugins/src/context/tab.tsx` — 页签布局与数据读取
- `apps/gui-plugins/src/context/usage.ts`、`usage-view.tsx` — 上下文占用视图（窗口、桶、缓存、媒体、每步增量）与导出格式菜单（JSON / Markdown）
- `apps/gui-plugins/src/context/catalog.ts`、`catalog-machine.ts` — 可展开条目与原始内容目录
- `apps/gui-plugins/src/context/indicator.tsx`、`cost.ts` — 头部/页签上的占用指示，经 `ctx.pricing` 计算会话（或根会话家族）的实际与参考费用（见 [model-pricing](model-pricing.md)）
- `apps/gui-plugins/src/context/machine.ts` — 导出与页签生命周期
- `apps/gui-plugins/src/context/export.ts` — 导出会话数据；Markdown 序列化在 `usage-view.tsx` 内保留一份紧凑实现（插件不能引用 `apps/app` 的模块）
- `apps/gui-plugins/src/context/format.ts` — token、字节、货币格式

## 数据

- `GET /api/experimental/session/:sessionID/context/usage` — 按步骤和分类的占用统计
- `GET /api/experimental/session/:sessionID/context/raw` — 实际 wire 顺序的系统提示、工具定义和当前 epoch 消息索引
- 两个接口都是 experimental；客户端版本升级时最可能变。见 `docs/upstream-2.4.6-review.md`
- 会话导出读取公开会话接口，类型在 `export.ts`；支持 JSON 与 Markdown 两种格式；不把消息副本存进插件存储

## 状态机

- `apps/gui-plugins/src/context/machine.ts` — 导出流程：按会话 key 记录进行中的导出，切换会话后丢弃迟到结果
- `apps/gui-plugins/src/context/catalog-machine.ts` — 展开/收起与原始内容加载

## 规则

- 页签在会话切换时保持挂载；任何异步结果都要带 `session.key`，key 不匹配就丢弃，否则会把 A 会话的占用显示到 B。`machine.ts` 的导出状态就是范例。
- 读 `apps/app/AGENTS.md` 的「Suspense」：首屏不因重新取数而清空；用 `createLatest` 或带 `loading` 的 store。
- 头部槽位是时间线唯一的插件表面；不要把工作加到每一行（见 `apps/gui-plugins/AGENTS.md` 的 Performance）。
- experimental 接口不可用时给出可见的不可用状态，不静默显示旧数据。

## 官方对应

- 官方 `packages/gui-plugins/src/context/`（初始快照 v2.4.5）提供 Context 页签与导出。
- 上下文占用视图是本仓库自研：2.4.6 只提供了两个 experimental 端点，没有官方 Web UI。实现记录见 `docs/upstream-2.4.6-review.md` 第 10 项与第六节。
- 2.6.7 的会话导出 Markdown（#74448）同步到 Context 面板导出按钮的 JSON / Markdown 格式菜单，见 [session](session.md)。

## 测试

- `apps/gui-plugins/src/context/*.test.ts` — 导出、目录、占用投影、机器
- 组件行为通过 `apps/gui-plugins` 的宿主测试与 `apps/app/test-browser/` 覆盖
