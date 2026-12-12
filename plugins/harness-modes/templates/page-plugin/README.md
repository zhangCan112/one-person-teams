# 带页面的插件：起点模板

一个已经验证过的最小插件：注册一个固定在侧栏的页签和一个顶部页签条里的整页页面，各显示一行文字。它在 One Person Teams 的窗口里实测出现过（2026-12-09）。

## 用法

1. 把整个目录复制到要放的位置：当前项目的 `.opencode/plugins/<你的插件名>/`，或全局的 `~/.config/opencode/plugins/<你的插件名>/`。
2. 改 `package.json` 的 `name`。它是插件的 id，不能和内置插件的 id 相同。
3. 在目录里 `npm install`，然后改 `src/gui.tsx`。
4. `npm run typecheck`，再 `npm run build`。`dist/gui-experimental.cjs` 是宿主实际加载的文件，改了源码必须重新构建。
5. 请用户在“设置 › 扩展 › 插件”里确认插件没有报错，再进一个会话看页签。

`@opencode/plugin` 的版本要和用户装的 One Person Teams 一致。

## 文件

| 文件                        | 作用                                  |
| --------------------------- | ------------------------------------- |
| `src/gui.tsx`               | 界面入口源码：两个 `Panel` 贡献和文案 |
| `vite.config.ts`            | 构建配置，只用官方的 `gui()`          |
| `dist/gui-experimental.cjs` | 构建产物，宿主加载的就是它            |
| `tsconfig.json`             | 给 `npm run typecheck` 用             |

规则和能注册的其他东西见上一级的 `references/gui-rules.md`。
