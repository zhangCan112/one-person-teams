# 上游 Web UI v2.4.5 → v2.4.6 适配检查与新功能清单

- 检查日期：2026-12-08
- 本机官方服务：`opencode v2.4.6`（`http://127.0.0.1:28894`）
- 上游范围：标签 [`v2.4.5`](https://github.com/anomalyco/opencode/tree/v2.4.5) → [`v2.4.6`](https://github.com/anomalyco/opencode/tree/v2.4.6)，共 186 个提交
- 本仓库策略不变：不合并上游代码，只按 [ADR 0001](adr/0001-hard-fork-web-ui-public-api-only.md) 重做有价值的部分

## 一、依赖与版本

根 `package.json` 的 catalog 从 `2.4.5` 升到 `2.4.6`：

`@opencode/ai`、`@opencode/client`、`@opencode/plugin`、`@opencode/protocol`、`@opencode/schema`、`@opencode/theme`、`@opencode/util`。

同时：

- 工作区包版本统一改为 `2.4.6`；`apps/app` 的版本就是启动时和 `/api/info` 对比的那个版本。
- `@opencode/plugin` 是本仓库自己的拷贝（npm 包缺少 `gui/*` 子路径）。原先用 `catalog:` 依靠“版本号恰好相同”解析到 workspace；生产包和 catalog 都升到 2.4.6 后 Bun 改选了 npm 包，导致 `gui/builtin` 等子路径解析失败。现在改成 `workspace:*`，解析不再依赖版本号是否一致。

## 二、服务端 API 差异（`@opencode/protocol`）

对 `v2.4.5` 与 `v2.4.6` 的 `openapi.json` 做结构化比较：

### 新增端点

- `GET /api/experimental/session/:sessionID/context/usage`：按步骤和分类统计上下文占用（系统提示、工具、消息、缓存、媒体、压缩等）。
- `GET /api/experimental/session/:sessionID/context/raw`：按实际 wire 顺序返回系统提示、工具定义和当前 epoch 消息的轻量索引。

两个都是 `experimental`，没有对应 Web UI；2.4.6 只为 TUI 和其它客户端提供了数据。

### 删除的 schema

- `Model.Speed`，以及 `Model.Info.experimental.speed`。服务端移除了 `experimental.model_speeds` flag，模型不再有“同一模型的 fast/flex 速度档位”。这是本次唯一的破坏性变更。

### 变更的 schema

- `Artifact.Capability` 增加 `spa`、`kv`、`blob`、`cron`。
- 新增 `Artifact.Visibility`；`Artifact.Info.visibility`、`Artifact.Provider.audiences/defaultAudience`、`Artifact.Content.omitted/source`。本仓库目前只用文件 artifact，不调用实验性 artifacts API，因此不影响。
- `Automation.Target` 的 subagent 目标可以带 `model`；`Automation.Info` 新增 `running`。
- `Config.InfoEncoded` 新增 `rich_media`、`codemode_repl`、`machine_relays`，删除 `model_speeds`。
- `Model.Info` 删掉 `experimental`。
- `Machine.Invite.reach` 的 iroh 项可以带自定义 relay 列表。

### 行为变化

- `session.step.failed` 新增错误类型 `provider.go-access`：Go 订阅到期/暂停/结束时，服务端会拒绝请求。Web UI 原本只处理 `provider.free-limit` 和 `provider.go-limit`。

## 三、本次已做的适配

1. 升级 catalog 和工作区版本到 2.4.6，`@opencode/plugin` 改为 `workspace:*`。
2. 移除模型速度（model speed）功能，因为服务端已经删除：
   - 删除 `apps/app/src/providers/models/speed.ts` 及其测试；
   - 简化 `models.tsx`、`selection.tsx`、`composer/selection.ts`、`model-label.ts`、`composer/model.ts`、`composer/commands.tsx`、编辑器里的速度选择；
   - 删除持久化字段 `speed`、服务端模型镜像里的 `speed`、会话时间线的“切换速度”提示、相关 i18n 和测试。
3. `session.step.failed` 的召回逻辑加入 `provider.go-access`，Go 权限被拒时同样把刚发送的提示词放回输入框。
4. 版本提示恢复一致：启动后 `/api/info` 返回的 `2.4.6` 与 `apps/app/package.json` 相同。

### 验证结果

- `bun run typecheck`：通过（app / ui / session-ui / gui-plugins / plugin / patchmark / 两个自定义插件）
- `bun run --cwd apps/app test:unit`：3109 pass，0 fail
- `bun run --cwd apps/app test:browser`：361 pass，0 fail
- `bun run --cwd apps/ui test`：696 pass，0 fail
- `bun run --cwd apps/session-ui test`：756 pass，3 skip，0 fail
- `bun run --cwd apps/gui-plugins test`：785 pass，0 fail
- `bun run --cwd apps/plugin test`：38 pass，0 fail
- `bun run --cwd apps/patchmark test`：23 pass，0 fail
- `bun run --cwd plugins/glm-quota-wakeup test`：36 pass，0 fail
- `bun run --cwd plugins/session-tracker test`：28 pass，0 fail
- `bun run build`：通过（PWA 产物正常生成）

## 四、上游 Web UI 新功能，按“值不值得搬”排序

### 强烈建议

#### 1. @mention 已附加的提示词附件（#68157）

2.4.6 里附件可以像文件一样被 `@` 提及：Alt+点击附件缩略图，或粘贴图片时，会在正文里插入 `@文件名` 胶囊；`@` 下拉里也会列出当前草稿的附件。发送时把 mention 范围写进 `PromptAttachmentReference.mentions`，回显历史消息时还原成胶囊，编辑队列里的消息时也能保留。

- 涉及：`composer/prompt-parts.ts`、`prompt.ts`、`request.ts`、`schema.ts`、`editor/dom.ts`、`editor/actions.ts`、`editor/editor.tsx`、`comment-note.ts`、`session-ui` 的 `message-file.ts` / `message-content.tsx`、队列机器。
- 价值：高。现在附件只能整体附加，不能在正文里指代“这张图/这个文件的哪一处”，多附件时模型容易对不上。
- 成本：大（跨草稿 schema、序列化、编辑器 DOM、历史还原、队列编辑），但边界清楚，适合作为一个完整特性重做。

#### 2. 自动化“运行中”状态（#68521）

服务端新增 `AutomationInfo.running`。上游据此在列表和详情里显示 `Loader`、把状态写成 Running、运行期间以 1 秒间隔轮询，并在点击 Run now 后立刻显示为运行中。

- 涉及：`automations/model.ts`、`source.ts`、`view.tsx`，新增 i18n 键。
- 价值：高。这是唯一一个“新服务端字段 + 小改动就能用上”的功能。
- 成本：小。

#### 3. 子代理活动胶囊显示模型/供应商图标（#68460）

活动胶囊里每个子代理行显示供应商 logo；悬停（或键盘选中）显示“模型名 + effort”提示；脚本/终端与子代理之间加分隔线。

- 涉及：`session/composer/region.tsx`、`activity-chips.tsx`、`activity-chips.css`，以及新增 `providers/provider-icon.ts`（把小图标解析逻辑从 `provider-group.tsx` 抽出来）。
- 价值：中高。多子代理并行时，能一眼看出谁在用哪个模型。
- 成本：中（每个子代理的模型要按会话 memo，避免父/子任一更新时整表重算）。

#### 4. 图片预览左右方向键翻看同一条回复里的图片（#68452）

`ImagePreview` 新增 `onStep`；打开预览时收集同一 turn 内所有助手行的可预览图片，左右键按页面顺序切换，缩放时方向键仍留给平移。

- 涉及：`apps/ui/src/components/image-preview.tsx`、`apps/session-ui/src/components/image-preview.tsx`、`tools/tool-result-images.tsx`。
- 价值：中高。生成多图时不用反复关闭再点。
- 成本：小到中，纯前端，风险低。

#### 5. 设置里的 Go 用量 + 设置弹窗快捷键（#68413、#67970）

- 在 Settings → Providers 的 `opencode-go` 行复用现有 `GoMeter`；
- 设置“弹出独立窗口”从侧栏按钮改成命令 `Mod+Shift+,`，同时移除按钮。

- 涉及：新增 `settings/providers/go-usage.tsx`，`settings/providers/providers.tsx`、`settings/command.tsx`、`settings/navigation.tsx`、`shell/commands/keymap.ts`。
- 价值：中。Go 用量入口更顺手；快捷键对桌面端有吸引力。
- 成本：小。

### 视情况搬运

#### 6. 新版导航的列表选项与行布局（#68891、#68927、#68241）

- 用右上角“视图”菜单（sliders 图标）替换原来的筛选菜单，原地设置：分组方式、行详情、显示数量、显示子代理/归档/运行中置底；
- 行布局增加第三行、`worktree` 项、Custom 布局；
- 子代理最多显示 3 个（需要你/正在运行/被选中的除外），多余的出现 View all；
- 分组颜色竖轨、折叠空分组等视觉 polish。

- 价值：中高，但只对启用“新版导航”的用户有意义。
- 成本：大（`view.ts` 纯函数、`list.tsx`、`row.tsx`、`sidebar.tsx`、`layout-editor.tsx`、`view-menu.tsx`、大量测试）。建议单独排期，不要和这次升级混在一起。

#### 7. 新问题卡片可折叠 + 切换问题的高度弹簧（#68559）

点击问题头部折叠/展开；切换 tab 时卡片从旧高度弹到新高度，折叠时只留头部。

- 涉及：`session/requests/session-question-dock-classic.tsx`、`question-answer-composer.css`。
- 价值：中。问题多、选项长时很有用。
- 成本：中（动画与焦点、减少动态效果都要处理）。

#### 8. 自定义主题启动背景不闪（#68561）

preload 脚本读取 `opencode-theme-bg-light/dark` 缓存，在 bundle 执行前就画出主题背景色，而不是先闪一下默认的黑/白。

- 涉及：`public/oc-theme-preload.js`、`ui/src/theme/context.tsx`、`theme-preload.test.ts`。
- 价值：中。自定义主题用户能明显感知。
- 成本：很小。

#### 9. 列表滚动时不再弹出 tooltip

指针不动、列表从下面滚过时，行会依次收到 `pointerenter`，Kobalte 的 skip-delay 会让一串 tooltip 连续弹开。上游记录了指针最后位置，只有指针真的移动进入触发器才打开。

- 涉及：`apps/ui/src/overlays/tooltip/tooltip.tsx`。
- 价值：中。会话列表、模型列表都能受益。
- 成本：小，但属于通用组件，需回归 tooltip 行为。

#### 10. 会话上下文占用面板（服务端已有，UI 自己做）

2.4.6 新增的 `context/usage` 和 `context/raw` 没有官方 Web UI。本仓库已经有“轨迹”页签，做一个上下文占用视图（按 bucket 的条形图 + 每个 step 的增量 + 原始 wire 顺序）很契合。

- 价值：高（对本仓库的产品方向），但这是“自研功能”，不是搬运。
- 成本：中到大。先做 usage 的只读面板，raw 作为检查器。

#### 11. 侧栏面板的“+”菜单与空面板（#68593）

“+”在有多个启动项时直接开菜单而不是先开 New tab；右键“+”打开上下文菜单；空面板展示启动项卡片。和本仓库的 tab/插件体系绑定较深。

- 价值：中低。
- 成本：中。

### 顺手修复（不新增界面）

- `fix(app): preserve special characters and clean up timers for machine files`（#68381）：Windows 机器路径的大小写/分隔符判断；票据过期定时器在缓存淘汰、重置、请求中止时清理，并用服务端 `Date` 头校正时钟偏差。
- `fix(sdk): filter RPC event subscriptions by type upstream`（#68027）：客户端 RPC 订阅现在把事件类型带到上游，避免无关事件塞满队列。升级 client 包已经自动获得。
- `fix(desktop): keep a custom theme's background through startup`（#68561）：见上。
- 键位：`Mod+Shift+,` 在 US 布局会输入 `<`，上游补了物理键映射。

### 只建议了解，不建议现在做

- 实验性 artifacts：`spa/kv/blob/cron` 能力、`visibility`、独立存储表、S3/Cloudflare/Vercel provider。本仓库没有 artifacts UI。
- `machine_relays` / iroh relay 配置、机器控制优先级：属于服务端/多机能力，Web UI 暂无入口。
- `rich_media`（TUI 内联视频/画中画）、`codemode_repl`、models.dev 数据内置、音视频输入：都是服务端/TUI 能力，Web UI 没有对应界面。
- Lab 的 saved args、playground 页面：开发工具，不影响产品。

## 五、建议顺序

1. 本次升级先保持“只适配”：模型速度移除、`provider.go-access`、版本对齐（已完成）。
2. 下一批做小改动高收益：自动化运行中、图片预览方向键、自定义主题启动背景、tooltip 修复、Go 用量/设置快捷键。
3. 然后评估两个中等特性：子代理模型图标、@mention 附件。
4. 上下文占用面板单独立项（自研，依赖新增的两个 experimental 端点）。
5. 新版导航的视图菜单/第三行/Custom 布局单独排期，等新版导航确定继续走再做。

## 六、落地状态（2026-12-08，worktree `upstream-246-features`）

已从上面的候选里搬运并合入：

- 自动化“运行中”状态（#68521）
- 图片预览左右方向键翻图（#68452）
- 自定义主题启动背景（#68561）
- 列表滚动时不再连续弹 tooltip 的修复
- @mention 已附加的提示词附件（#68157），含发送、回显和队列编辑中的 mention 保留
- 子代理活动胶囊的供应商 logo、模型名和 effort 提示（#68460）
- 新问题卡片折叠与切换问题的高度弹簧（#68559）

同时补上了仓库缺失的 Prettier 配置（`semi: false`、`printWidth: 120`），与上游保持一致。

验证：`bun run typecheck`、app unit/browser、ui、session-ui、gui-plugins、plugin、patchmark 和两个自定义插件测试全部通过，`bun run build` 通过。未搬运：新版导航的视图菜单/Custom 行布局、Go 用量设置项。上下文占用面板直接替换了右上角“上下文”入口的旧页面（窗口、桶、缓存、媒体、每步增量，按项展开原文），并保留会话导出；不再在「轨迹」页签内另设视图。
