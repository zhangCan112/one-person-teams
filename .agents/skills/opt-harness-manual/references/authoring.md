# 写条目的方法

## 条目模板

复制到 `features/<kebab-case>.md`，保留标题；「状态机」没有内容就删掉，其余固定节每节至少写一条。

```markdown
# 功能名

一句话：用户看到什么、能做什么。需要时补一句边界。

## 入口

- 路由或设置页：`路径`
- 页签、面板、命令、快捷键：`路径` 或命令 id
- 装配位置：`路径`

## 代码地图

- `路径` — 它拥有什么
- `路径` — 它拥有什么

## 数据

- 公开 HTTP API：客户端方法或 `/api/...`；标出 experimental
- 事件：订阅哪个事件、在哪里转成状态
- 本地持久化：键名或模块
- 服务端数据：哪个 query/store 持有

## 状态机

- `路径` — 管哪个生命周期

## 规则

- 改动前必读 `AGENTS.md` 的「…」节
- 只写代码里看不出来、又容易踩的约束

## 官方对应

- 官方 `packages/app/src/...`（初始快照 / v2.4.6 / dev）；本仓库差异：…

## 测试

- `路径` — 护住哪个契约
```

## 追踪法

按顺序读，不做全仓 grep。每一步都留下条目要用的路径。

1. **路由**：在 `apps/app/src/shell/routes/routes.tsx` 找 URL，记下组件和 lazy 加载的模块。
2. **屏幕**：从 `route.tsx` 进 `screen.tsx` / `view.tsx`，分清数据装配和纯视图。状态在哪个 `machine.ts`，副作用在哪个 controller/driver。
3. **数据**：找 `useGlobal()`、`useServer()`、`useData()`、`useQuery` 的调用点，再进 `apps/app/src/runtime/server`。公开 HTTP API 的方法来自 `@opencode/client`（类型在 `apps/app/src/runtime/server/types.ts` 与 `api.ts`）；事件流在 `client.tsx`；跨页缓存和乐观更新在 `data.ts`、`sync.tsx`、`global-sync/`。接口是否是 experimental，看客户端类型注释或托管服务的 `/openapi.json`。
4. **持久化**：`apps/app/src/runtime/persistence` 是唯一入口；条目写键名和迁移约束，不写存储实现。
5. **状态机**：列 `*-machine.ts` 及其 `transition` 负责的生命周期；不要把纯选择器当状态机。
6. **测试**：同目录 `*.test.ts` 是单元契约；`apps/app/test-browser/` 是浏览器契约。条目只写护住该功能的主测试，不抄测试清单。
7. **官方对应**：按 `upstream.md` 拼官方 URL。只写来源文件和差异，不贴官方代码。

## 常见改动的落点

| 任务 | 先读 | 通常要改 |
| --- | --- | --- |
| 加一个设置页 | [settings](../features/settings.md) | `apps/app/src/settings/pages.ts`、页面组件、设置搜索索引、`apps/app/src/runtime/i18n/en.ts` |
| 加一个内置 GUI 插件 | [plugins](../features/plugins.md) | `apps/gui-plugins/src/<id>/`、`apps/gui-plugins/src/main.ts`、`apps/gui-plugins/src/renderer.ts`、插件 `i18n/` |
| 加一个自定义插件 | [plugins](../features/plugins.md)、ADR 0003 | `plugins/<id>/`、`package.json` 工作区、根 `typecheck`/`test` 脚本；放全局的在插件目录带同步脚本（如 `plugins/glm-quota-wakeup/scripts/sync-global.ts`），只对本仓库生效的在根目录 `opencode.jsonc` 的 `plugins` 里引用（如 `./plugins/session-tracker`） |
| 加一个命令或快捷键 | [shell](../features/shell.md) | `apps/app/src/shell/commands/`、命令面板搜索、快捷键迁移 |
| 改时间线一行 | [timeline](../features/timeline.md) | `apps/session-ui/src/timeline/` 或 `timeline-next/`；先读三份 `AGENTS.md` 的 Timeline stability |
| 接一个新的公开 API | [runtime](../features/runtime.md) | `apps/app/src/runtime/server/`；确认客户端版本与 experimental 标记 |
| 搬运官方功能 | [upstream](upstream.md) | 目标功能条目、ADR 0001、`docs/upstream-<版本>-review.md` |

## 深度与边界

- 条目是地图，不是教程：能让下一个 agent 在五分钟内找对文件、知道数据从哪来、避开已知坑即可。
- 行为细节会变，结构不会。优先写所有权、数据契约、状态机和不变量；把逐行行为留给代码和测试。
- 不确定的事实不写。能从代码确认的才写；需要运行时验证的，先验证再写。
- 同一个含义只出现一次：跨区事实写在 `references/` 或已有 `docs/`，条目链接过去。
- 条目六十行左右。超过时先删复述，再把深度分析移到 `docs/`。

## 覆盖面清单

巡检时逐项核对：

- `apps/app/src/shell/routes/routes.tsx`：每条路由都有条目或明确标为内部实现。
- `apps/app/src/settings/pages.ts`：每个设置页都落到 `settings` 条目或对应功能条目。
- `apps/gui-plugins/src/main.ts`：每个内置插件都落到 `plugins` 条目的清单，自定义程度高的另有条目（`trajectory`、`context-panel`）。
- `plugins/`：每个自定义插件都在 `plugins` 条目里有一节。
- 跨区能力：数据层、本地化、组件库、托管进程各有一条。

## 校验

```sh
bun .agents/skills/opt-harness-manual/scripts/check.ts
```

它检查三件事：条目里引用的仓库路径是否存在（支持 `*` 通配）、`features/` 与 `references/index.md` 是否一一对应、每个条目是否保留必需的标题。失败时按输出修路径、补索引或补标题，不删引用蒙混过去。
