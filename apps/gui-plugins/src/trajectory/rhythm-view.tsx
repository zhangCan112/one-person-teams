import { createMemo, createSignal, For, Show, type JSX } from "solid-js"
import { useI18n } from "@opt-harness/ui/context/i18n"
import { createKeyed, usePlugin } from "@opencode/plugin/gui"
import type definition from "./index"
import { createTrajectoryFormatter } from "./format"
import { buildRhythm, stepShares, type TurnStep } from "./rhythm"
import type { Row } from "./rows"

type Tip = { readonly x: number; readonly y: number; readonly turn: number; readonly step: TurnStep }

/**
 * 上层会话节奏带：每轮一条步骤缩略图。
 * - 每步一格，格宽 = 这一步生成的 token（推理 + 输出）：每步先拿 4px 保底，其余按 token 比例分配；
 * - 格内：紫色是思考（推理），橙色是工具调用（带工具步骤的可见输出，至少 15%），
 *   青绿色是纯回复步骤的可见输出（至少 20%）；
 * - 点格子打开这一步，点橙色区跳到这一步的第一条行动；悬停看 token、思考耗时和工具名。
 * 轮数多时节奏带最高只露五行，其余在带内滚动；选中行所在的轮次滚进可视范围。
 */
export function Rhythm(props: {
  rows: readonly Row[]
  /** 选中行所在的轮次号；没有选中就是 null。 */
  activeTurn: number | null
  onGoToTurn: (turnID: string) => void
  /** 点了一步的格子：下层滚到该步顶部并选中。 */
  onSelectStep: (stepID: string) => void
  /** 点了橙色工具区：下层滚到这一步的第一条行动行并选中。 */
  onSelectAction: (actionID: string) => void
}): JSX.Element {
  const ctx = usePlugin<typeof definition>()
  const i18n = useI18n()
  const fmt = createMemo(() => createTrajectoryFormatter(i18n.locale()))
  const turns = createMemo(() => buildRhythm(props.rows))
  const [tip, setTip] = createSignal<Tip>()
  let band: HTMLElement | undefined

  /** 选中行所在的轮次换到节奏带外面时，把那一行滚回带内看得见的位置。 */
  const showActive = (turn: number | null) => {
    if (turn === null || !band) return
    const row = band.querySelector<HTMLElement>(`[data-turn="${turn}"]`)
    if (!row) return
    const box = band.getBoundingClientRect()
    const rect = row.getBoundingClientRect()
    if (rect.top < box.top) band.scrollTop -= box.top - rect.top
    else if (rect.bottom > box.bottom) band.scrollTop += rect.bottom - box.bottom
  }
  createKeyed(() => props.activeTurn, showActive)

  /** 悬停提示定位在指针旁边，靠近窗口右边或底边时翻到另一侧。 */
  const showTip = (event: MouseEvent, turn: number, step: TurnStep) => {
    const x = event.clientX + 14 + 370 > window.innerWidth ? event.clientX - 370 : event.clientX + 14
    const y = event.clientY + 14 + 170 > window.innerHeight ? event.clientY - 170 : event.clientY + 14
    setTip({ x: Math.max(8, x), y: Math.max(8, y), turn, step })
  }
  const moveTip = (event: MouseEvent, turn: number, step: TurnStep) => {
    if (tip()) showTip(event, turn, step)
  }
  const secondsText = (ms: number) => ctx.t("unit.seconds", { value: (ms / 1_000).toFixed(1) })
  const toolMeta = (turn: ReturnType<typeof buildRhythm>[number]) =>
    turn.toolCounts
      .slice(0, 4)
      .map((item) => `${item.name} ${item.count}`)
      .join(" · ") + (turn.toolCounts.length > 4 ? " · …" : "")
  const toolTitle = (turn: ReturnType<typeof buildRhythm>[number]) =>
    turn.toolCounts.map((item) => `${item.name} ×${item.count}`).join(" · ")

  return (
    <Show when={turns().length > 0}>
      <section ref={(element) => (band = element)} class="trj-rhythm" aria-label={ctx.t("rhythm.aria")}>
        <For each={turns()}>
          {(turn) => (
            <div
              class="trj-rhythm-row"
              data-turn={turn.turn}
              aria-current={props.activeTurn === turn.turn ? "true" : undefined}
            >
              <button
                type="button"
                class="trj-rhythm-turn-btn"
                aria-label={ctx.t("rhythm.goToTurn", { index: turn.turn })}
                onClick={() => props.onGoToTurn(turn.turnID)}
              >
                {ctx.t("turn.title", { index: turn.turn })}
              </button>
              <div class="trj-rhythm-ribbon">
                <For each={turn.steps}>
                  {(step) => {
                    const shares = stepShares(step)
                    return (
                      <button
                        type="button"
                        class="trj-rhythm-step"
                        data-error={step.error ? "" : undefined}
                        aria-label={ctx.t("rhythm.stepAria", { turn: turn.turn, step: step.step })}
                        style={{ "flex-grow": String(step.generatedTokens) }}
                        onClick={() => props.onSelectStep(step.id)}
                        onMouseEnter={(event) => showTip(event, turn.turn, step)}
                        onMouseMove={(event) => moveTip(event, turn.turn, step)}
                        onMouseLeave={() => setTip(undefined)}
                        onBlur={() => setTip(undefined)}
                      >
                        <span class="trj-rhythm-think" />
                        <Show when={shares.act > 0}>
                          <span
                            class="trj-rhythm-act"
                            style={{ width: `${shares.act * 100}%` }}
                            onClick={(event) => {
                              event.stopPropagation()
                              if (step.actionID) props.onSelectAction(step.actionID)
                            }}
                          />
                        </Show>
                        <Show when={shares.reply > 0}>
                          <span class="trj-rhythm-reply" style={{ width: `${shares.reply * 100}%` }} />
                        </Show>
                      </button>
                    )
                  }}
                </For>
                <Show when={turn.steps.length === 0}>
                  <span class="trj-rhythm-empty">{ctx.t("rhythm.empty")}</span>
                </Show>
              </div>
              <div
                class="trj-rhythm-meta"
                title={turn.toolCounts.length > 0 ? toolTitle(turn) : undefined}
              >
                <span class="trj-rhythm-meta-line">
                  {ctx.plural("toolbar.stat.steps", turn.steps.length)}
                  {" · "}
                  {ctx.plural("toolbar.stat.actions", turn.actionCount)}
                  {" · "}
                  {ctx.t("unit.tokens", { value: fmt().tokens(turn.generatedTokens) })}
                </span>
                <span class="trj-rhythm-meta-tools">
                  {turn.toolCounts.length > 0 ? toolMeta(turn) : ctx.t("rhythm.noTools")}
                </span>
              </div>
            </div>
          )}
        </For>
        <Show when={tip()} keyed>
          {(current) => (
            <div class="trj-rhythm-tip" role="tooltip" style={{ left: `${current.x}px`, top: `${current.y}px` }}>
              <div class="trj-rhythm-tip-title">
                {ctx.t("rhythm.tip.stepTitle", { turn: current.turn, step: current.step.step })}
                <Show
                  when={current.step.tools.length > 0}
                  fallback={<span class="trj-rhythm-tip-badge">{ctx.t("kind.reply")}</span>}
                >
                  <span class="trj-rhythm-tip-badge">
                    {ctx.plural("toolbar.stat.actions", current.step.tools.length)}
                  </span>
                </Show>
                <Show when={current.step.error}>
                  <span class="trj-rhythm-tip-badge trj-rhythm-tip-badge-error">{ctx.t("status.failed")}</span>
                </Show>
              </div>
              <div class="trj-rhythm-tip-row">
                {current.step.reasoningDuration !== undefined
                  ? ctx.t("rhythm.tip.thinkingDuration", {
                      tokens: fmt().tokensExact(current.step.reasoningTokens),
                      duration: secondsText(current.step.reasoningDuration),
                    })
                  : ctx.t("rhythm.tip.thinking", { tokens: fmt().tokensExact(current.step.reasoningTokens) })}
              </div>
              <div class="trj-rhythm-tip-row">
                {current.step.tools.length > 0
                  ? ctx.t("rhythm.tip.toolOutput", { tokens: fmt().tokensExact(current.step.outputTokens) })
                  : ctx.t("rhythm.tip.replyOutput", { tokens: fmt().tokensExact(current.step.outputTokens) })}
              </div>
              <div class="trj-rhythm-tip-row">
                {ctx.t("rhythm.tip.total", { tokens: fmt().tokensExact(current.step.generatedTokens) })}
              </div>
              <Show when={current.step.tools.length > 0}>
                <div class="trj-rhythm-tip-row trj-rhythm-tip-tools">
                  {ctx.t("rhythm.tip.tools", { names: current.step.tools.join(" · ") })}
                </div>
              </Show>
              <div class="trj-rhythm-tip-hint">
                {ctx.t("rhythm.tip.hintStep")}
                {current.step.tools.length > 0
                  ? ` · ${ctx.t("rhythm.tip.hintAction")}`
                  : current.step.hasReply
                    ? ` · ${ctx.t("rhythm.tip.hintReply")}`
                    : ""}
              </div>
            </div>
          )}
        </Show>
      </section>
    </Show>
  )
}

export default Rhythm
