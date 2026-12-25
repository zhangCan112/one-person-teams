# 功能索引

先在这里找落点，再读条目。条目是地图级：给出入口、代码所有权、数据契约、状态机、坑和测试；深挖时按条目里的路径读代码。

## 页面与流程

| 功能 | 条目 | 主要入口 | 主要代码 |
| --- | --- | --- | --- |
| 首页：项目与会话列表 | [home](features/home.md) | 路由 `/` | `apps/app/src/home` |
| 新建会话（草稿） | [new-session](features/new-session.md) | 路由 `/new-session` | `apps/app/src/new-session` |
| 会话页骨架与会话操作 | [session](features/session.md) | 路由 `/server/:serverKey/session/:id` | `apps/app/src/session` |
| 会话时间线 | [timeline](features/timeline.md) | 会话主区域 | `apps/app/src/session/timeline`、`apps/session-ui` |
| 输入区（编辑器、附件、@提及、队列） | [composer](features/composer.md) | 会话页底部、草稿页 | `apps/app/src/composer`、`apps/app/src/session/composer` |
| 提问、权限与审批浮层 | [requests](features/requests.md) | 会话页输入区上方 | `apps/app/src/session/requests` |
| 设置窗口 | [settings](features/settings.md) | 路由 `/settings` | `apps/app/src/settings` |
| 模型价格与参考成本 | [model-pricing](features/model-pricing.md) | 设置 › 模型价格（`/settings?tab=pricing`） | `apps/app/src/settings/pricing`、`apps/plugin/src/gui/pricing.ts` |
| 存储清理（按天数删除旧会话） | [storage-cleanup](features/storage-cleanup.md) | 设置 › 存储清理（`/settings?tab=storage`） | `apps/app/src/settings/storage`、`plugins/token-meter`、`plugins/staged-goals`、`plugins/glm-quota-wakeup` |
| 供应商连接与模型选择 | [providers-models](features/providers-models.md) | 模型选择器、设置 › 供应商/模型 | `apps/app/src/providers` |
| 自动化任务 | [automations](features/automations.md) | 路由 `/automations` | `apps/app/src/automations` |
| 洞察页（上下文洞察） | [insights](features/insights.md) | 路由 `/insights`、左侧栏顶部行 | `apps/app/src/insights` |
| 工作区、worktree 与文件 | [workspaces-files](features/workspaces-files.md) | 新建会话选择器、文件/审查面板 | `apps/app/src/workspaces`、`apps/gui-plugins/src/file` |
| 服务器连接与切换 | [servers](features/servers.md) | 连接页、设置 › 服务器、服务器切换器 | `apps/app/src/servers`、`apps/app/src/runtime/server` |
| 用量与额度 | [usage](features/usage.md) | 模型选择器、命令 `usage.view` | `apps/app/src/usage` |
| 语音助手 | [voice](features/voice.md) | 语音命令与悬浮层 | `apps/app/src/voice` |
| 外壳：标签页、侧栏、命令面板、通知 | [shell](features/shell.md) | 全应用 | `apps/app/src/shell` |

## 插件与内置面板

| 功能 | 条目 | 主要入口 | 主要代码 |
| --- | --- | --- | --- |
| 插件体系（宿主、SDK、内置与自定义插件） | [plugins](features/plugins.md) | 会话侧栏、设置 › 扩展 | `apps/app/src/runtime/plugin`、`apps/plugin`、`apps/gui-plugins`、`plugins` |
| 轨迹页签 | [trajectory](features/trajectory.md) | 会话顶部页面条 › 轨迹（对话旁） | `apps/gui-plugins/src/trajectory` |
| 决策复盘（Decision review） | [decision-review](features/decision-review.md) | 轨迹页签 › 过程｜决策复盘；工具 `read_decision_review` | `apps/gui-plugins/src/trajectory`、`plugins/decision-review` |
| 模式：极简模式、创造模式 | [modes](features/modes.md) | Agent 选择器 | `plugins/harness-modes`、`scripts/bundled-plugins.ts` |
| 技能轨迹（skill-trail 插件） | [skill-trail](features/skill-trail.md) | 洞察页技能排行的取数 | `plugins/skill-trail` |
| 词元去向（token-meter 插件） | [token-meter](features/token-meter.md) | 洞察页「词元去向」卡 | `plugins/token-meter` |
| 主动压缩（proactive-compaction） | [proactive-compaction](features/proactive-compaction.md) | 设置 › 主动压缩（`/settings?tab=proactive-compaction`）、工具 `compact_context` | `plugins/proactive-compaction`、`apps/app/src/settings/proactive-compaction` |
| 目标：`/goal`、目标胶囊、模型自设目标、自动恢复 | [goal](features/goal.md) | 输入框上方胶囊、命令 `/goal`、工具 `create_goal`、自动恢复 `plugins/goal-tool/resume.ts` | `apps/gui-plugins/src/goal`、`plugins/goal-tool` |
| 阶段目标：`/stages`、阶段胶囊、侧栏页签 | [staged-goals](features/staged-goals.md) | 输入框上方阶段胶囊、侧栏「设置阶段目标」页签、命令 `/stages` | `plugins/staged-goals`、`scripts/bundled-plugins.ts` |
| 上下文页签与上下文占用 | [context-panel](features/context-panel.md) | 会话侧栏 › Context | `apps/gui-plugins/src/context` |
| 影分身模式（Shadow clone mode）与影分身工作台 | [shadow-clone](features/shadow-clone.md) | 输入框底部控制行 › 影分身模式开关；会话顶部页面条 › 影分身（仅影分身会话） | `apps/gui-plugins/src/shadow-clone`、`plugins/shadow-clone` |
| Pinpoint 逐点评审 | [pinpoint](features/pinpoint.md) | 工具 `pinpoint`、会话侧栏 Pinpoint 页签、输入框上方胶囊、命令 `pinpoint.open` | `apps/gui-plugins/src/pinpoint`、`plugins/pinpoint-tool` |

## 跨区能力

| 能力 | 条目 | 主要代码 |
| --- | --- | --- |
| 数据层：公开 HTTP API、事件流、缓存、持久化 | [runtime](features/runtime.md) | `apps/app/src/runtime/server`、`apps/app/src/runtime/persistence` |
| 多语言与文案 | [localization](features/localization.md) | `apps/app/src/runtime/i18n`、各包 `i18n/` |
| 组件库、主题、字体、动效 | [ui-kit](features/ui-kit.md) | `apps/ui` |
| UI 托管进程、开发服务器、构建 | [hosting](features/hosting.md) | `scripts` |

## 别名

按用户可能说的词找条目；一个词命中多个时，用路由或界面位置确认。

| 别名 | 条目 |
| --- | --- |
| 首页、Home、项目列表、会话列表、归档、删除会话 | [home](features/home.md) |
| 新建会话、草稿、draft、New session、worktree 选择 | [new-session](features/new-session.md) |
| 会话、session、会话头部、分叉、fork、回退、revert、handoff、复制会话 | [session](features/session.md) |
| 时间线、timeline、消息渲染、工具调用、分组、折叠、消息搜索、图片预览、压缩摘要 | [timeline](features/timeline.md) |
| 输入框、composer、提示词、编辑器、附件、上传、@提及、mention、斜杠命令、队列、todo、活动胶囊、占位文字、placeholder | [composer](features/composer.md) |
| 提问、问题卡片、权限、permission、审批、plan、自动批准、elicitation、websearch 授权 | [requests](features/requests.md) |
| 设置、Settings、偏好、外观、主题设置、快捷键、keybind、通知、扩展、实验性、关于 | [settings](features/settings.md) |
| 模型价格、价目表、参考价、参考成本、pricing、model pricing、单价、成本口径、实际、参考 | [model-pricing](features/model-pricing.md) |
| 存储清理、清理旧会话、按天删除会话、storage cleanup、purge sessions、磁盘占用、storage 额外数据 | [storage-cleanup](features/storage-cleanup.md) |
| 供应商、provider、模型、model、模型选择器、登录、API key、OAuth、模型变体、effort | [providers-models](features/providers-models.md) |
| 自动化、automation、定时任务、Run now、cron | [automations](features/automations.md) |
| 洞察、上下文洞察、统计、用量统计、技能统计、insights、看板、编辑看板、单卡配置、布局风格、恢复默认 | [insights](features/insights.md) |
| 工作区、workspace、worktree、分支、文件树、文件预览、artifact、代码审查、Review | [workspaces-files](features/workspaces-files.md) |
| 服务器、server、配对、pairing、二维码、连接、切换服务器、健康检查 | [servers](features/servers.md) |
| 用量、额度、limits、Go、Go meter、订阅、余额 | [usage](features/usage.md) |
| 语音、voice、通话、麦克风、语音助手 | [voice](features/voice.md) |
| 标签页、tab、侧栏、sidebar、命令面板、Command palette、快捷键提示、通知、toast、移动端抽屉、深链 | [shell](features/shell.md) |
| 插件、plugin、GUI 插件、内置插件、插件开关、插件桥接、terminal、文件面板、会话详情、/btw、sources、debug、Office、updater | [plugins](features/plugins.md) |
| 目标、goal、/goal、续行、goal round、自动继续、评审、轮数、create_goal、goal-tool、自动恢复、目标恢复 | [goal](features/goal.md) |
| 阶段目标、staged-goals、/stages、阶段胶囊、总目标、阶段清单、跨会话交接计划、交接简报、派发、draft_staged_goals | [staged-goals](features/staged-goals.md) |
| 轨迹、trajectory、请求、请求圆点、系统提示词、工具定义、step、筛选、过滤、搜索、分面、facet、kind:、skill:、tool:、候选、快捷芯片 | [trajectory](features/trajectory.md) |
| 决策复盘、決策復盤、Decision review、show-me-your-work、reflect、决策记录、复盘报告、需要留意、决策复盘最终报告、讨论改进、read_decision_review、decision-review | [decision-review](features/decision-review.md) |
| 模式、极简模式、创造模式、内置模式、Agent preset、对照基线、harness-modes | [modes](features/modes.md) |
| 技能轨迹、skill-trail、技能统计、技能排行 | [skill-trail](features/skill-trail.md) |
| 词元去向、token-meter、词元统计、按用途归因、token 去向 | [token-meter](features/token-meter.md) |
| 主动压缩、Proactive compaction、proactive-compaction、水位线、compact_context、压缩提示词、保留末尾消息 | [proactive-compaction](features/proactive-compaction.md) |
| 上下文、Context、上下文占用、token 统计、context usage、导出会话 | [context-panel](features/context-panel.md) |
| Pinpoint、pinpoint、pinpoint-tool、逐点评审、批注、评审面板、审批方案 | [pinpoint](features/pinpoint.md) |
| 影分身模式、Shadow clone mode、shadow-clone、shadow-clone:policy、提示词变更弹层、影分身工作台、看板、会话树、拓扑、Fork 子会话、子代理、subagent、Token 占比、套餐内 | [shadow-clone](features/shadow-clone.md) |
| 数据层、API 客户端、事件流、event stream、同步、缓存、持久化、localStorage、schema | [runtime](features/runtime.md) |
| 多语言、i18n、翻译、语言、locale、文案 | [localization](features/localization.md) |
| 组件库、design tokens、主题、theme、字体、font、Spinner、Loader、滚动条、动效、Lab | [ui-kit](features/ui-kit.md) |
| 托管进程、host、dev server、构建、局域网、二维码、端口、转发 | [hosting](features/hosting.md) |
| 官方对应、官方版本、初始快照、搬运官方功能 | [upstream](upstream.md) |
