# ghostty-web 上游说明

`apps/ghostty-web` 是浏览器终端模拟器 `ghostty-web` 的内部副本，只保留运行所需的预编译 ESM 产物，不包含上游源码与测试。

- 上游 fork：<https://github.com/anomalyco/ghostty-web>
- 原上游项目：<https://github.com/coder/ghostty-web>
- 采用提交：[`e91e38a9ceb13c566ddfa15185a9393849f712a9`](https://github.com/anomalyco/ghostty-web/commit/e91e38a9ceb13c566ddfa15185a9393849f712a9)
- 包版本：`0.3.0`
- 许可证：MIT（Copyright (c) 2025 Coder），原文见 [LICENSE](LICENSE)
- 拷贝日期：2026-12-16

## 包含的文件

| 文件 | SHA-256 |
| --- | --- |
| `dist/ghostty-web.js` | `d75cf582ccd16986ddd2ab2b7af1069c0b0b25382238d16f19a2e30fe0d7305e` |
| `dist/index.d.ts` | `01f5e18dcd43879a95d92c0cad582edd7c6dbb87eae6813e9446bb48f4457181` |
| `dist/__vite-browser-external-2447137e.js` | `f8c456031e5001c0cda4837cd9ee3a33d79beeba120ec633ec9d990632fb2aa6` |
| `LICENSE` | `5eccd0eeca906db6d661b64dd05e1d4a4b2e49d37d43bbcfd2c8cce4d7832920` |
| `README.md` | `5e043aed7a92be39d3815f51c4c7a580c6cfbb7ff8ae53e3f505587723e0520f` |

`dist/ghostty-web.js` 已将 Ghostty VT 的 WebAssembly 以 data URI 内嵌，运行时不单独加载 `ghostty-vt.wasm`，也没有其他运行时依赖。`dist/__vite-browser-external-2447137e.js` 是该构建产物中 `fs/promises` 的外部占位（浏览器端不会实际读写文件），只是为了保持上游产物原样可解析。上游包中的 `ghostty-vt.wasm`、`dist/ghostty-web.umd.cjs`、`lib/`、`patches/`、`scripts/` 没有拷贝：重新编译 WASM 需要 Ghostty 源码（上游 git 子模块）、Zig 0.15.2+ 以及上游补丁，不在本仓库的构建流程内。

## 使用位置

`apps/gui-plugins/src/terminal/` 通过 workspace 包名 `@opt-harness/ghostty-web` 动态加载（见 `model.ts`），并在 `terminal.tsx`、`quote.tsx`、`hover-label.ts` 中引用类型；仓库其他位置不直接使用它。

## 升级步骤

1. 从新的上游提交获取 `dist/ghostty-web.js`、`dist/index.d.ts`、`LICENSE`、`README.md`。
2. 覆盖本目录同名文件，并更新本文件的提交号、版本、日期和 SHA-256。
3. 确认新版本的 `Ghostty.load`、`Terminal`、`FitAddon` 等 API 及行为仍与 `apps/gui-plugins/src/terminal/` 兼容。
4. 如许可证有变化，同步更新 `THIRD_PARTY_NOTICES.md`。
5. 运行 `bun install` 更新 `bun.lock`，再运行 `bun run typecheck`、`bun run test`、`bun run lint`、`bun run build`。

请保持本目录的预编译产物与上游原样一致；如果确实需要内部修改，应在本文件记录修改内容和原因。
