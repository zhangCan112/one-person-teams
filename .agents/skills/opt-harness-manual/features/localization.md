# 多语言与文案

界面所有可见文案走 i18n：应用、组件库、会话渲染和每个 GUI 插件各有自己的文案目录，共用同一套语言上下文和复数 API。

## 入口

- 语言上下文：`apps/app/src/runtime/i18n/language.tsx`（`LanguageProvider`、`useLanguage`、`UiI18nBridge`）
- 英文源文案：`apps/app/src/runtime/i18n/en.ts`
- 组件库文案：`apps/ui/src/i18n/`，上下文在 `apps/ui/src/context/i18n.tsx`
- 会话渲染文案：通过 `@opt-harness/ui/context/i18n` 的 `useI18n` 使用应用提供的键
- 插件文案：各插件 `i18n/en.ts`，定义时用 `builtinCatalog(...)`

## 代码地图

- `apps/app/src/runtime/i18n/language.tsx` — 语言选择、`t`、`plural`、原生语言同步、首次打开时的默认语言（`detectDefaultLocale`：浏览器是简体中文进 `zh`，其余一律 `en`）
- `apps/app/src/runtime/i18n/en.ts` — 应用英文键的源文件；其他 locale 按需补
- `apps/app/src/runtime/i18n/<locale>.ts` — 各语言翻译；缺失键回退英文
- `apps/ui/src/context/i18n.tsx`、`apps/ui/src/i18n/` — 组件库的共享词汇与复数解析
- `apps/gui-plugins/src/<plugin>/i18n/` — 插件的 `en.ts` 与其他语言
- `apps/app/src/settings/appearance/` — 语言设置入口
- `apps/app/src/runtime/i18n/desktop-native.ts` — 原生语言同步的兼容层

## 数据

- 当前语言是本地持久化偏好，经 `settings/model.tsx` 写入；启动时由 `LanguageProvider` 读取
- 翻译是静态模块，按语言动态导入；没有服务端请求
- 插件语言目录随插件代码包加载；内置插件按 `builtinCatalog` 懒加载其他语言
- 没有保存过语言偏好时，首次打开按浏览器语言定默认值：简体中文（`zh`、`zh-CN`、`zh-Hans` 等）进 `zh`，其余语言一律进 `en`；已保存的偏好优先，设置里仍可手动选任一语言包（`apps/app/src/runtime/i18n/desktop-native.ts` 的 `DESKTOP_NATIVE_LOCALES`）
- 维护范围是中英文两份：`apps/app/src/runtime/i18n/`、`apps/ui/src/i18n/` 和 13 个内置 GUI 插件的 `zh.ts` 与各自的 `en.ts` 键集一致、占位符一致（2026-12-12 补齐）。其他语言包保留，但新功能只加英文键，这些语言在运行时回退英文

## 规则

改文案或加键前读 `apps/app/AGENTS.md` 的「Localization」，以及 `apps/ui/AGENTS.md`、`apps/session-ui/AGENTS.md` 的同名节。要点：

- 生产代码不硬编码用户可见英文；英文只作为源文案加进 `en.ts`，非英文先留空走回退。
- 数量相关文案只通过 `language.plural(baseKey, count, params)`；组件层不判断 locale、不选择 `.one`/`.other`。
- 不改已有英文文案和键来“方便翻译”；英文是设计过的源文案。
- 完整短语，不拼接句子片段；占位符只放名称、路径、数量这类不可约值。
- 翻译要按目标语言的开发者习惯核对术语，不靠模型记忆硬译；参考 CLDR、平台术语表和两个以上语料。
- 插件标签要读 `ctx.t` 的函数形式或在 getter 里读，否则切换语言不会更新。

## 官方对应

- 官方 `packages/app/src/runtime/i18n/`、`packages/ui/src/i18n/`、各插件的 `i18n/`（初始快照 v2.4.5）
- 本仓库的品牌名 `One Person Teams` 写在 `apps/app/src/app-name.ts`，不随语言翻译；第三方插件仍用 `@opencode/plugin`

## 测试

- `apps/app/src/runtime/i18n/language.test.ts` — 语言、回退、复数、默认语言探测
- `apps/ui/src/context/i18n.test.ts` — 组件库复数与模板
- `apps/session-ui/src/timeline/group-labels.test.ts` — 会话分组文案
