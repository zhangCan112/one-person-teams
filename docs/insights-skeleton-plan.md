# 交接文档：洞察页骨架屏改版（大块灰面 + 每卡错峰微光）

> 交接日期：2026-12-10。
> 本文写给一个**没有上下文**的新会话：按它执行即可，不需要读本仓库之外的任何材料。
> 执行前先读 `apps/app/AGENTS.md`（会自动加载）与本文件的「现状」，再动手。

## 一句话目标

把洞察页（`/insights`，代码在 `apps/app/src/insights/`）现有的「细条占位 + 透明度脉动」骨架屏，改成**页面级的大块骨架**：每张卡以一整块圆角灰面站在真实版位上，一道中性微光从左向右扫过，**逐块错峰**（stagger），核心数据到达后**整页一次性**替换成真内容，版式零位移。

## 已拍板的两个决定（不要改）

1. **扫光每卡错峰（stagger）**：所有灰块共用同一条 keyframes、同一时长、同一缓动，但**相位逐块错开**（负 `animation-delay`）；首帧不得出现「全体同相一起起步」的整齐一瞬。
2. **数据到了整页一起换**：核心数据（`controller.stats`）一到，骨架整棵树替换为真内容；不做「哪张卡先到先换」的渐进式替换。

## 现状（上一轮已实现，本次在它上面重做质感）

- `apps/app/src/insights/route.tsx`：
  - `InsightsScreen` 里内容区已经由 `<Show when={!controller.stats.loading()} fallback={<InsightsSkeleton />}>` 门控——**这个门控保持原样，它就是「整页一起换」**。换范围不进骨架（`controller.ts` 的 `placeholderData` + `readPolicy`，勿动）；换服务器会进骨架（预期行为）。
  - `InsightsSkeleton`：KPI 行 6 格 + `.ins-grid` 9 张 `SkelCard` + 会话区（工具栏两条 + 6 张会话卡，各 3 条细条）。
  - `SkelCard`：带 `rows`（细横条行）与 `block`（图表占位块）两个分支——**本次要拆掉行级细条**。
- `apps/app/src/insights/insights.css`：`.ins-skeleton`（外层 flex 列）、`.ins-skel`（灰底 + `ins-skel-pulse` 透明度脉动 keyframes）、尺寸变体（`-label/-num/-title/-dot/-bar/-count/-row/-head/-field/-s1/-s2/-s3`）、`.ins-skel-chart`、`prefers-reduced-motion` 静态规则。**脉动 keyframes 本次废弃**。
- 该页无单元测试（仓库惯例：界面行为人工验收）；`data.test.ts` 与本次无关但改动后要照常跑一遍。

## 规格逐条（设计师术语 → 具体决定）

1. **骨架屏（Skeleton Screen）**：先给内容的形状，再给内容。占位树与真页共用同一套布局类（`ins-kpi` / `ins-grid` / `ins-card` / `ins-sessions` / `ins-session`）。
2. **灰盒（Greyboxing）**：占位只画几何不画细节。灰面颜色沿用 `--v2-border-border-base`（只用 `--v2-*` 中性令牌，深浅色自动跟随；禁止引入彩色——本页配色纪律是「颜色只留给数据」）。
3. **区块级占位（Block-level Skeleton）**：这是「大块」的正式说法。**卡即灰面**：KPI 卡、栅格里的每张卡、会话卡，元素本身直接套 `ins-skel` 修饰类变成一整块圆角灰面；卡内**不再画**行级细条、圆点、数值条（`SkelCard` 的 `rows`/`block` 分支和对应变体类删除）。会话区保留工具栏两条短占位（`-head` / `-field`）。
4. **占位保真度（Placeholder Fidelity）**：骨架元素与真元素同名同类，`border-radius`（卡 10px）、内边距、栅格间隙完全一致；高度用 `min-height` 对齐真卡的典型高度。
5. **版式稳定（CLS ≈ 0）**：骨架换真数据瞬间，页面任何元素不许移动。第 4 条的 `min-height` 数值是关键，见「改动清单」第 3 步。
6. **微光扫掠（Shimmer / Sheen）**：用户说的「闪烁」。每块灰面上叠一层 `::after` 高光带，从左向右掠过并循环；**各块相位错开**（错峰）。
7. **脉冲呼吸（Pulse）**：现状用的透明度呼吸，**本次废弃**，只留扫掠。
8. **感知性能（Perceived Performance）**：目的本身。页面实测 ~170ms 不慢，但 spinner + 空白闪一下显得慢；骨架让页面「先到达」。
9. **App Shell 常驻**：页头（标题、服务器下拉、范围段选）在门控 `Show` 之外，加载期间可交互——现状已满足，勿动。
10. **缓动与节奏（Easing & Cadence）**：一遍约 **1.4s**、`ease-in-out`、`infinite`；相位按块序号错开。高光只动 `transform`（合成器路径），`pointer-events: none`。

## 改动清单

只动三个文件：`route.tsx`、`insights.css`、功能手册 `insights.md`。**不碰** `controller.ts`、`data.ts`、任何插件。

### 1. `apps/app/src/insights/route.tsx`

- `InsightsSkeleton` 重写为「布局类 + 整卡灰面」：
  - KPI：6 × `<div class="ins-kpi ins-skel">`（无内部子元素）。
  - 栅格：沿用现有 9 张卡的槽位与跨列/`ins-card-fill`（`span2 fill`、`fill`、`fill`、4 张排行卡、`span2`、1 张），每张就是 `<div class="ins-card … ins-skel">`；`SkelCard` 组件简化成这一行（或直接内联），删掉 `rows`/`block` 分支与 `SKEL_SLOTS` 之外的多余常量。
  - 会话区：`<section class="ins-card ins-sessions">` 本身**不**整体变灰；工具栏保留 `-head` + `-field` 两条短占位，下方 `.ins-cards` 里 6 × `<div class="ins-session ins-skel">` 整卡灰面（删掉 s1/s2/s3 三条）。
  - **错峰**：骨架树按块序号（KPI 0–5 → 栅格 6–14 → 会话卡 15–20）在宿主上内联负延迟，如 `style={{ "animation-delay": `-${(index * 0.15) % 1.4}s` }}`（步长 0.1–0.2s、对周期 1.4s 取模）；负延迟保证首帧每块都已处于扫掠中段。CSS 侧由 `.ins-skel::after { animation-delay: inherit; }` 接住。
- 外层结构与无障碍保持：`<div class="ins-skeleton" role="status">`，内容区 `aria-hidden="true"`。

### 2. `apps/app/src/insights/insights.css`

- 删除：`@keyframes ins-skel-pulse`、`.ins-skel-chart` 及其 fill 规则、行级变体（`-label/-num/-dot/-bar/-count/-row/-s1/-s2/-s3`；`-title` 若不再用一并删）。
- 保留/调整：
  - `.ins-skel` 基类改为扫掠载体：`position: relative; overflow: hidden;`（去掉旧的 `animation`/脉动）。
  - 新增扫掠（草图，令牌名以仓库实际可用的 `--v2-*` 为准）：

    ```css
    .ins-skel::after {
      content: "";
      position: absolute;
      inset: 0;
      transform: translateX(-100%);
      background: linear-gradient(90deg, transparent, <高光>, transparent);
      animation: ins-skel-sweep 1.4s ease-in-out infinite;
      animation-delay: inherit; /* 错峰：宿主上的内联负延迟由伪元素继承 */
      pointer-events: none;
    }

    @keyframes ins-skel-sweep {
      to { transform: translateX(100%); }
    }

    @media (prefers-reduced-motion: reduce) {
      .ins-skel::after { animation: none; content: none; }
    }
    ```

  - 高光 `<高光>` 的取色规则：中性、无色相、**在浅色与深色主题下都要表现为「变亮」**（优先从主题令牌里找比灰面亮一档的中性色；若令牌做不到，允许一条带注释的字面 rgba 白，并说明为什么）。
  - 保留 `.ins-skel-head`（约 64×13px）与 `.ins-skel-field`（约 170×26px、radius 8px）给会话工具栏。

### 3. 各类骨架卡的 `min-height`（CLS ≈ 0 的关键）

按真卡典型高度回填，**先在真页面量一次再写死**（参考量法：加载完成后 DevTools 量各卡 offsetHeight）：

| 骨架元素 | 建议起点（量完再调） |
| --- | --- |
| `.ins-kpi.ins-skel` | ≈ 96px |
| fill 卡（每日/热力/词元，`ins-card-fill`） | ≈ 200px（对齐 `.ins-bars` 的 170px + 卡头） |
| 排行卡（工具/项目/模型/技能，10 行） | ≈ 220px |
| 异常会话卡（span2） | ≈ 160px |
| 会话卡 `.ins-session.ins-skel` | ≈ 76px |

规则：这些 `min-height` 只加在骨架态（`ins-skel` 修饰链），不许影响真卡。

### 4. 功能手册 `.agents/skills/opt-harness-manual/features/insights.md`

「状态机」一节的骨架屏条目：把「缓慢明度脉动」改为「每卡错峰的微光扫掠（1.4s ease-in-out，负 animation-delay 错相）」；补一句「卡即灰面、行级细条已废弃；min-height 对齐真卡典型高度以保证零位移」。手册以仓库现状为准，改完代码必须同步。

## 验收标准

- [ ] 进页面第一帧：KPI 一排大灰块、9 张卡整块灰面、会话区一排卡形灰块；页头可交互。
- [ ] 微光从左向右扫过所有灰块，一遍约 1.4s；**各块相位错开（先后可见），时长与缓动一致，首帧无「全体同相」瞬间**；无彩色；深浅两主题下都是「变亮」的扫掠。
- [ ] 核心数据到达：骨架整树一次性替换为真内容，**无任何元素位移**（肉眼 + DevTools Performance 里无意外 layout shift）。
- [ ] 换时间范围、重读（`refetchOnMount`）不进骨架；换服务器进骨架。
- [ ] `prefers-reduced-motion: reduce`：静态灰面，无动画。
- [ ] 失败态不变：错误条 + 重试按钮照旧。
- [ ] 代码里无新文案（骨架无文字，不需要 i18n 键）；无行级细条残留（grep `ins-skel-bar|ins-skel-dot|ins-skel-count|ins-skel-s1` 应为空）。

## 验证

```bash
bun run --cwd apps/app typecheck:tsc     # 必须干净
bun test src/insights/data.test.ts       # 在 apps/app 下跑，17 例应全过
```

人工验收在真实页面做（仓库惯例：界面行为无单测）：刷新进 `/insights` 看首帧与替换瞬间；切深/浅主题；DevTools Rendering 面板开 `prefers-reduced-motion` 模拟；换服务器（若配了多台）看骨架重现。

## 边界与注意

- 本改动纯前端 `apps/app`，**不涉及**插件与托管服务；按 `apps/app/AGENTS.md`，绝不重启应用或服务进程。
- 仓库未对 `apps/app` 强制 prettier（未触碰的文件也过不了 check）：新代码跟随文件既有风格（无分号、2 空格、120 列内），**不要整文件重排**。
- 动画只允许 `transform` / `opacity`（合成器路径），禁止动 `background-position` 触发的重绘方案。
- 页面加载实测 ~170ms，骨架可能一闪而过。默认**不做**最小驻留（min-hold）计时器；若人工验收觉得晃眼，再向用户提出加 ≥300ms 驻留，不要擅自加。
- 2026-12-10 追记：应用户要求，最小驻留与渐入渐出已落地——`apps/app/src/insights/machine.ts` 的驻留状态机（淡入 140ms、驻留 ≥300ms、渐出 180ms，渐出结束才整树替换），驱动在 `route.tsx` 的 `createSkeletonHold`。「数据到了整页一起换」不变：真内容仍是一次提交替换，只是推迟到渐出结束；重读与换范围仍不进骨架。
- SolidJS 细节：静态槽位数组放模块顶层常量；`<For>` 的 each 引用常量，避免每渲染重建数组。
