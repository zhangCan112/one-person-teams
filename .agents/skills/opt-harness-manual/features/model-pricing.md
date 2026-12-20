# 模型价格与参考成本

为官方 OpenCode 目录里没有单价的模型（如套餐内模型）配置参考单价（美元 / 百万 Token，推理 Token 按输出价计），并用一套统一口径在 影分身工作台、轨迹、上下文和洞察页折算参考成本，让不同模型的真实消耗可以横向比较。架构决策见 `docs/adr/0006-model-pricing-and-reference-cost.md`。

## 入口

- 设置 › 模型价格（路由 `/settings?tab=pricing`）：`apps/app/src/settings/pricing/pricing.tsx`，挂在 `apps/app/src/settings/shell.tsx` 的「模型」页下方，图标与标签定义在 `apps/app/src/settings/pages.ts`，路由在 `apps/app/src/settings/route.ts`，搜索索引在 `apps/app/src/settings/search-catalog.ts`。
- 统一计算规则与 SDK 只读接口：`apps/plugin/src/gui/pricing.ts`（经 `@opencode/plugin/gui` 导出 `Pricing`、`ModelPrice`、`resolveCost`、`calculateReferenceCost`、`extractOfficialPrice`），上下文属性 `ctx.pricing` 在 `apps/plugin/src/gui/context.ts`，窗口宿主实现在 `apps/app/src/runtime/plugin/host-apis.tsx`。

## 代码地图

- `apps/plugin/src/gui/pricing.ts` — 共享类型、价目键（`modelPriceKey`）、官方单价提取（`extractOfficialPrice`）、折算公式（`calculateReferenceCost`，推理按输出价）与四态成本判定（`resolveCost`：`actual` / `reference` / `plan` / `none`）
- `apps/app/src/settings/pricing/model.ts` — 纯逻辑：输入解析与校验（`parsePriceInput`）、数值格式（`formatUnitPrice`）、存储清理/归一化（`cleanStoredPrice` / `normalizeStoredPrice`）、官方目录单价映射与生效参考价解析（`officialPriceMap` / `resolveActiveReferencePrice` / `activeReferencePrices`）、行状态分类（`classifyModelPricingRow`）
- `apps/app/src/settings/pricing/pricing.tsx`、`apps/app/src/settings/pricing/pricing.css` — 「模型价格」设置页：按供应商分组展示已接入模型、搜索与筛选（全部 / 待配置与已配）、官方价只读预填、已停用参考价提示与清除、目录外已保存条目兜底区
- `apps/app/src/settings/model.tsx` — 在 `settings.v3` 中持久化 `modelPricing` 并提供 `settings.modelPricing` 读写方法
- `apps/app/src/runtime/plugin/host-apis.tsx` — 窗口宿主提供 `ctx.pricing.get` / `ctx.pricing.all`，结合服务器模型目录以官方目录单价优先（覆盖旧用户参考价，并为 `opencode-go` 等目录有价但服务端记零的套餐模型兜底参考折算）
- 消费方：`apps/gui-plugins/src/shadow-clone/workbench-model.ts`（影分身工作台成员/汇总的实际、参考、套餐内成本）、`apps/gui-plugins/src/trajectory/`（每步精确折算与用量表费用列）、`apps/gui-plugins/src/context/cost.ts` 与 `indicator.tsx`（会话头费用指示器）、`apps/app/src/insights/`（预估费用总览、模型排行、会话卡片与按费用排序、每日用量柱）

## 数据

- 应用级存储：`settings.v3` 下的 `modelPricing`（键为 `${providerID}/${modelID}`，值为 `{ input?, output?, cacheRead?, cacheWrite? }`，单位美元 / 百万 Token），不写入 `opencode.jsonc`。经 `persisted({ key: "settings.v3", sync: true })` 在同浏览器页签间实时同步；跨设备/浏览器各自独立。
- 官方单价来源：官方公开模型目录（`data.location.model.list` / `useModels().list()` 的 `cost` 字段）。任一单价大于 0 即视为已有官方价，设置页只读预填，且运行时以目录单价取代同模型的已存用户参考价；对于目录有价但官方服务端按套餐记 0 的模型（如 `opencode-go`），运行时直接沿用目录单价按 Token 折算为参考成本，避免出现「实际为 0 且参考也为 0」的双零漏算。
- 成本四态顺序（`resolveCost`）：1. 官方成本 > 0 → `actual`（标「实际」）；2. 无用量（总 Token 为 0）→ `none`（不显示）；3. 官方成本为 0 且有生效参考价（目录官方单价或已配用户参考价）→ `reference`（标「参考」）；4. 官方成本为 0、无生效参考价但有用量 → `plan`（仅 影分身工作台显「套餐内」，其余页面保持现状）。
- 精度边界：轨迹页按每步 `message.model` 算，洞察页按模型排行与预估费用总览按统计接口分模型 `tokens` 算，均精确；影分身工作台、上下文指示器与洞察页会话卡片按会话 `tokens` 与当前 `model` 算，中途换过模型的会话为近似。

## 规则

- 官方价永远优先：目录已有官方价的模型不可设参考价；曾填过参考价的模型在官方目录补齐单价后自动停用，界面标明并提供清除按钮。
- 推理 Token 统一按输出单价计算；币种统一为美元，不做人民币换算，不接入智谱 5 小时窗口额度。
- 内置插件只能经 `ctx.pricing` 只读读取价目表，不得直接读取 `settings.v3` 或导入 `@opt-harness/app`。
- 设置搜索目录 `apps/app/src/settings/search-catalog.ts` 里顶层页面条目不填 `description`、关键词不写 `models`，避免污染搜 `models` 时的顶层命中测试。

## 官方对应

- 无官方对应。One Person Teams 自研能力，全部依托自有 Web UI 本地设置存储与官方公开 HTTP API，不改动官方 OpenCode（见 `docs/adr/0001-hard-fork-web-ui-public-api-only.md` 与 `docs/adr/0006-model-pricing-and-reference-cost.md`）。

## 测试

- `apps/plugin/test/gui-pricing.test.ts` — 价目键、正价判定、官方目录价格提取、推理按输出价折算与四态规则
- `apps/app/src/settings/pricing/model.test.ts` — 输入解析、格式、存储清理、官方价自动停用与行分类
- `apps/app/src/settings/model.test.ts` — `settings.v3` 中 `modelPricing` 解码、损坏字段恢复与往返编码
- `apps/gui-plugins/src/shadow-clone/workbench-model.test.ts`、`apps/gui-plugins/src/trajectory/usage.test.ts`、`apps/gui-plugins/src/context/cost.test.ts`、`apps/app/src/insights/data.test.ts` — 四个消费面的成本折算与防重复计费测试
