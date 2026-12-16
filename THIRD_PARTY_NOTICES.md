# 上游出处说明

本仓库里的 Web UI 代码来自官方 OpenCode（<https://github.com/anomalyco/opencode>），MIT 许可证。
拷贝之后本仓库的这份代码已经独立演进，不再与上游合并；下表是每一个拷贝来的目录的出处。

- 来源版本：标签 [`v2.4.5`](https://github.com/anomalyco/opencode/tree/v2.4.5)，提交 [`891bb1ba27226896e237752663fa4d9e5067ed1d`](https://github.com/anomalyco/opencode/commit/891bb1ba27226896e237752663fa4d9e5067ed1d)
- 拷贝日期：2026-12-07
- 拷贝方式：每个目录在各自的"pristine snapshot"提交里一字不改地进入本仓库，之后的改动都在后续提交里
- 查上游原文：下表的"上游"列链到拷贝时的那个提交。想看上游现在的样子，把地址里的提交号换成 `dev`（或别的分支名）；想定位单个文件，在目录后面接上文件路径

| 本仓库 | 上游 | 说明 |
| --- | --- | --- |
| `apps/app` | [`packages/app`](https://github.com/anomalyco/opencode/tree/891bb1ba27226896e237752663fa4d9e5067ed1d/packages/app) | Web UI 本体 |
| `apps/ui` | [`packages/ui`](https://github.com/anomalyco/opencode/tree/891bb1ba27226896e237752663fa4d9e5067ed1d/packages/ui) | 组件库与设计令牌 |
| `apps/session-ui` | [`packages/session-ui`](https://github.com/anomalyco/opencode/tree/891bb1ba27226896e237752663fa4d9e5067ed1d/packages/session-ui) | 会话时间线与消息渲染 |
| `apps/gui-plugins` | [`packages/gui-plugins`](https://github.com/anomalyco/opencode/tree/891bb1ba27226896e237752663fa4d9e5067ed1d/packages/gui-plugins) | 内置 GUI 插件 |
| `apps/plugin` | [`packages/plugin`](https://github.com/anomalyco/opencode/tree/891bb1ba27226896e237752663fa4d9e5067ed1d/packages/plugin) | 插件 SDK（含 GUI 插件宿主契约）。npm 上的同名包缺少 `gui/host`、`gui/builtin`、`gui/updater` 这几个子路径，所以拷贝。拷贝后 `src/gui/main.ts` 不再引用 Electron 的类型（按形状本地声明），`electron` 也不再是它的开发依赖 |
| `apps/patchmark` | [`packages/patchmark`](https://github.com/anomalyco/opencode/tree/891bb1ba27226896e237752663fa4d9e5067ed1d/packages/patchmark) | 流式 Markdown 补丁解析。npm 上没有发布，所以拷贝 |
| `patches/` 里的 7 个补丁 | [`patches/`](https://github.com/anomalyco/opencode/tree/891bb1ba27226896e237752663fa4d9e5067ed1d/patches) | 上游给 `solid-js`、`vite`、`@corvu/drawer`、`@dnd-kit/dom`、`@kobalte/core`、`@tanstack/virtual-core`、`@pierre/trees` 打的补丁 |

`apps/ghostty-web` 是浏览器终端模拟器 `ghostty-web` 的内部副本：取自 [`anomalyco/ghostty-web`](https://github.com/anomalyco/ghostty-web) 的提交 [`e91e38a9ceb13c566ddfa15185a9393849f712a9`](https://github.com/anomalyco/ghostty-web/commit/e91e38a9ceb13c566ddfa15185a9393849f712a9)（包版本 `0.3.0`，原项目为 [`coder/ghostty-web`](https://github.com/coder/ghostty-web)），MIT 许可证，2026-12-16 拷贝。只保留运行所需的 `dist/ghostty-web.js`、`dist/index.d.ts`、`dist/__vite-browser-external-2447137e.js`、`LICENSE`、`README.md`，详见 [apps/ghostty-web/UPSTREAM.md](apps/ghostty-web/UPSTREAM.md)。

`apps/app/icons/` 原先拷自 `packages/desktop/icons/{dev,beta,prod}/`，2026-12-07 起已全部换成本仓库自己的图标（见 `docs/brand/`），不再是上游内容。

其余 `@opencode/*` 依赖（`client`、`schema`、`protocol`、`util`、`ai`、`theme`）直接使用 npm 上官方发布的包，版本写在根 `package.json` 的 `catalog` 里。

## 许可证

上游许可证原文：

```
MIT License

Copyright (c) 2025 opencode

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## ghostty-web 许可证

`apps/ghostty-web` 的许可证原文：

```
MIT License

Copyright (c) 2025 Coder

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
