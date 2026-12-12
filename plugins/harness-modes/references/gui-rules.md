# 带界面的插件：规则与限制

写给第三方插件作者的精简版。字段的确切含义以用户插件目录下 `node_modules/@opencode/plugin` 里 `.d.ts` 的注释为准；这里只写注释里看不出来、但做错了就跑不起来的事。起点模板在 `templates/page-plugin/`。

## 目录和构建

- `package.json` 里要有 `name`，并把 `./gui-experimental` 指到编译产物：`"exports": { "./gui-experimental": "./dist/gui-experimental.cjs" }`。
- 源码入口默认是 `src/gui.tsx`，默认导出 `Plugin.define({ i18n, setup })`，`Plugin` 从 `@opencode/plugin/gui` 导入。
- 用官方的构建插件编译，`vite.config.ts` 只有这几行：

  ```ts
  import { defineConfig } from "vite"
  import { gui } from "@opencode/plugin/gui/vite"

  export default defineConfig({ plugins: [gui()] })
  ```

- 产物必须是**一个**预先编译好的 CommonJS 文件。不能把 `./gui-experimental` 指向 `.ts`、`.tsx` 或 ES 模块；界面不会替你编译。
- 改了源码要重新 `npm run build`。托管服务发现产物变化后会自动重新加载，不用重启。
- 依赖里放 `@opencode/plugin`（版本和用户装的 OPT Harness 一致），开发依赖放 `vite`、`vite-plugin-solid`、`solid-js`、`typescript`。

## 只能用界面提供的模块

产物里只能 `require` 下面这些，构建插件会把它们留作外部依赖；其余依赖会被打进包里：

- `@opencode/plugin/gui`、`@opencode/plugin/gui/main`、`@opencode/plugin/gui/file`、`@opencode/plugin/gui/review`、`@opencode/plugin/gui/browser`
- `@opencode/plugin/rpc`、`@opencode/schema/rpc`
- `@opencode/client`、`@opencode/client/effect`、`@opencode/client/solid`
- `solid-js`、`solid-js/web`、`solid-js/store`
- `effect`

引用 `effect`、`solid-js`、`@opencode` 下的其他子路径会让构建失败。不要引用 `@opencode/plugin/gui/host`、`gui/builtin`、`gui/updater`，那三个只给 OPT Harness 自己的内置插件用。

## 能注册什么

全部通过 `ctx.add(注册表, 条目)`：面板 `Panel`（`region: "side"` 是侧栏页签，`region: "main"` 是顶部页签条里的整页页面）、命令 `Command`、菜单项 `MenuItem`、设置页 `SettingsPage`、标题栏项 `TitlebarItem`、输入框上方的胶囊 `ComposerPill`、代码块渲染 `CodeBlock` 与其操作 `CodeBlockAction`、界面槽位 `Slot`、样式 `Style`、主题 `Theme`、文件查看器 `FileViewer`、服务连接 `Server`、链接处理 `LinkHandler`。

- 插件之间共享能力用 `Contract`：提供方 `ctx.provide`，使用方 `ctx.use(token)`。
- 插件的 id 不能和内置插件的相同、互相包含前缀，也不能落在 `opencode` 下。内置插件的 id：`context`、`btw`、`debug`、`terminal`、`file`、`review`、`details`、`updater`、`microsoft-office`、`sources`、`goal`、`trajectory`、`agent-team`。

## 写法上的硬规则

- **`setup` 必须是同步的。** 异步工作放到组件里，用 `createKeyed`、`createLatest` 这类 SDK 提供的辅助函数；`await` 之后先检查 `ctx.signal` 是否已中止。
- **不在模块顶层放状态。** 状态放在 `setup` 里或组件里。
- **自己开的东西自己收。** 计时器、事件监听、订阅要在 `setup` 返回的清理函数里，或 Solid 的 `onCleanup` 里关掉。通过 `ctx` 注册的东西会随插件自动撤掉。
- **只用 `ctx.ui.*` 里的组件和 `ctx.icons` 里的图标。** 不能引用 OPT Harness 的内部包。样式写成 CSS 文件，用 `?inline` 导入，再 `ctx.add(Style, css)` 交上去。
- **不要直接调 `crypto.randomUUID()`。** 界面可能通过普通 HTTP 在局域网里打开，那时这个函数不存在。用 `solid-js` 的 `createUniqueId()`。
- **`ctx.use(token)` 可能还没就绪。** 它有“加载中”和“不可用”两种状态，每个用到它的用户操作都要处理这两种情况：给出不可用的提示，不能静默什么都不做，也不能一直转圈。
- **持久化要声明存储。** 用 `Store.global`、`Store.session` 声明，在 `Plugin.define` 的 `stores` 里登记，再通过 `ctx.storage.store` 读写；不要直接写 `localStorage`。

## 多语言

- 文案放在 `Plugin.define` 的 `i18n` 里，**每种语言都要内联在包里**，不能写成动态 `import()`。必须有 `en`，其他语言缺的键回落到英文。
- 用 `ctx.t("key")` 取文案，带数量的用 `ctx.plural`。不要在代码里写死给用户看的英文。
- 标题这类会被宿主缓存的东西，写成函数或 getter（`get title() { return ctx.t("…") }`），否则切换语言后不会更新。

## 在 OPT Harness 的 Web 界面里做不到的事

Web 界面没有桌面端的主进程，下面这些在这里不可用，设计时避开：

- 插件的 `main` 那一部分不运行，所有主进程调用（`ctx.main` 相关的调用）都会直接失败。需要常驻或系统能力的逻辑放到服务端那一部分。
- 原生嵌入视图和原生菜单栏不提供。
- 界面里的插件开关只关界面。要停用整个插件，在配置文件的 `plugins` 里加 `-<插件 id>`。

## 面板的几个要点

- 侧栏页签：`list` 返回当前要列出的页签。想让页签一直显示，给页签设 `pinned: true`。
- 整页页面：不管用户有没有存过都要在 `list` 里列出，设 `closable: false`，并且它旁边不会有别的页签。
- `list` 里返回同一个页签时复用同一个对象；每次返回新对象会让标签重新渲染。
- `render` 收到的 `tab` 和 `session` 是响应式的 getter，用的时候读 `props.tab`、`props.session`，不要解构。
- `render` 抛错时那块区域什么都不显示，并记录错误。

## 验证

1. 在插件目录跑 `npm run typecheck` 和 `npm run build`。
2. 请用户打开“设置 › 扩展 › 插件”，看插件在不在、有没有报错。
3. 请用户进任意一个会话，看页签或页面有没有出现。
