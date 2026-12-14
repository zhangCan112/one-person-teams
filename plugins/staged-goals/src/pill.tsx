// 输入框上方「阶段目标」胶囊打开后的弹出层：紧凑呈现总目标、阶段清单、当前阶段续行轮数/评审意见和快捷操作。
import { For, Match, Show, Switch } from "solid-js"
import { usePlugin, type ComposerPillMenuProps } from "@opencode/plugin/gui"
import { currentStage, progress, type Queue } from "./stages"
import { guardActivation } from "./keyboard"
import type { StagesController } from "./types"
import { queueErrorText, queueStatusMeta, stageStatusIcon } from "./view"

export function StagesPopover(props: { readonly input: ComposerPillMenuProps; readonly controller: StagesController }) {
  const ctx = usePlugin()

  const queue = () => props.controller.queue(props.input.session)
  const busy = () => props.controller.busy(props.input.session)

  const act = (work: () => Promise<boolean>) => {
    props.input.close()
    void work()
  }

  const openSide = () => {
    props.input.close()
    props.controller.openPanel(props.input.session)
  }

  return (
    <Show when={queue()}>
      {(current) => {
        const meta = () => queueStatusMeta(current(), props.controller.icons)
        const step = () => progress(current())
        const hasCurrent = () => Boolean(currentStage(current()))
        const isDanger = () => current().status === "failed"

        return (
          <div data-component="staged-goals-popover" onKeyDown={guardActivation} onKeyUp={guardActivation}>
            <div data-slot="header">
              <div data-slot="header-meta">
                <span data-slot="status" data-status={current().status}>
                  {ctx.t(meta().statusKey)}
                </span>
                <Show when={step()}>
                  {(count) => (
                    <span dir="ltr" data-slot="progress">
                      {ctx.t("section.progress", { current: count().current, total: count().total })}
                    </span>
                  )}
                </Show>
              </div>
              <ctx.ui.Tooltip value={ctx.t("pill.openSide")}>
                <ctx.ui.IconButton
                  icon="sidebar"
                  size="small"
                  label={ctx.t("pill.openSide")}
                  onClick={openSide}
                />
              </ctx.ui.Tooltip>
            </div>

            <p dir="auto" data-slot="overall">
              {current().objective}
            </p>

            <Show when={current().error}>
              {(error) => (
                <div data-component="staged-goals-alert" data-tone={isDanger() ? "danger" : "warning"}>
                  <span>{queueErrorText(ctx, error())}</span>
                  <Show when={error().detail}>
                    {(detail) => (
                      <p dir="auto" data-slot="detail">
                        {detail()}
                      </p>
                    )}
                  </Show>
                </div>
              )}
            </Show>

            <Show when={current().status === "planning"}>
              <div data-slot="planning">
                <ctx.ui.Loader size="small" />
                <span>{ctx.t("section.planningBody")}</span>
              </div>
            </Show>

            <Show when={current().stages.length > 0}>
              <>
                <div data-slot="divider" aria-hidden="true" />
                <div data-slot="list" data-scrollable>
                  <For each={current().stages}>
                    {(stage) => {
                      const paused = () => stage.status === "active" && stage.live?.status === "paused"

                      return (
                        <div
                          data-slot="row"
                          data-stage-status={stage.status}
                          data-paused={paused() ? "true" : undefined}
                        >
                          <span data-slot="row-icon">
                            <ctx.ui.Icon name={stageStatusIcon(stage, props.controller.icons)} size="small" />
                          </span>
                          <div data-slot="row-body">
                            <p dir="auto" data-slot="row-text" data-scrollable={stage.status === "active" ? "" : undefined}>
                              {stage.objective}
                            </p>
                            <Show when={stage.status === "active"}>
                              <Show
                                when={stage.live}
                                fallback={
                                  <span data-slot="live-meta">{ctx.t("stage.waitingGoal")}</span>
                                }
                              >
                                {(live) => (
                                  <>
                                    <div data-slot="live-meta">
                                      <span dir="ltr">
                                        {ctx.t("stage.rounds", { used: live().rounds, max: live().maxRounds })}
                                      </span>
                                      <Show when={live().status === "paused"}>
                                        <span data-slot="live-paused">{ctx.t("stage.paused")}</span>
                                      </Show>
                                    </div>
                                    <Show when={live().reason}>
                                      {(reason) => (
                                        <p dir="auto" data-slot="live-reason">
                                          {reason()}
                                        </p>
                                      )}
                                    </Show>
                                  </>
                                )}
                              </Show>
                            </Show>
                          </div>
                        </div>
                      )
                    }}
                  </For>
                </div>
              </>
            </Show>

            <div data-slot="divider" aria-hidden="true" />
            <PopoverActions
              queue={current()}
              busy={busy()}
              hasCurrent={hasCurrent()}
              onSkip={() => act(() => props.controller.run(props.input.session, { type: "skip" }))}
              onStop={() => act(() => props.controller.run(props.input.session, { type: "stop" }))}
              onResume={() => act(() => props.controller.run(props.input.session, { type: "resume" }))}
              onRetry={() => act(() => props.controller.run(props.input.session, { type: "retry" }))}
              onDiscard={(confirmFirst) => act(() => props.controller.discard(props.input.session, confirmFirst))}
            />
          </div>
        )
      }}
    </Show>
  )
}

function PopoverActions(props: {
  readonly queue: Queue
  readonly busy: boolean
  readonly hasCurrent: boolean
  readonly onSkip: () => void
  readonly onStop: () => void
  readonly onResume: () => void
  readonly onRetry: () => void
  readonly onDiscard: (confirmFirst: boolean) => void
}) {
  const ctx = usePlugin()

  return (
    <div data-slot="actions">
      <Switch>
        <Match when={props.queue.status === "planning"}>
          <ctx.ui.Button size="small" variant="danger" disabled={props.busy} onClick={() => props.onDiscard(true)}>
            {ctx.t("action.cancelPlanning")}
          </ctx.ui.Button>
        </Match>
        <Match when={props.queue.status === "running"}>
          <>
            <Show when={props.hasCurrent}>
              <ctx.ui.Button size="small" disabled={props.busy} onClick={props.onSkip}>
                {ctx.t("action.skip")}
              </ctx.ui.Button>
            </Show>
            <ctx.ui.Button size="small" disabled={props.busy} onClick={props.onStop}>
              {ctx.t("action.stop")}
            </ctx.ui.Button>
            <ctx.ui.Button size="small" variant="danger" disabled={props.busy} onClick={() => props.onDiscard(true)}>
              {ctx.t("action.discard")}
            </ctx.ui.Button>
          </>
        </Match>
        <Match when={props.queue.status === "stopped"}>
          <>
            <ctx.ui.Button size="small" variant="contrast" disabled={props.busy} onClick={props.onResume}>
              {ctx.t("action.resume")}
            </ctx.ui.Button>
            <Show when={props.hasCurrent}>
              <ctx.ui.Button size="small" disabled={props.busy} onClick={props.onSkip}>
                {ctx.t("action.skip")}
              </ctx.ui.Button>
            </Show>
            <ctx.ui.Button size="small" variant="danger" disabled={props.busy} onClick={() => props.onDiscard(true)}>
              {ctx.t("action.discard")}
            </ctx.ui.Button>
          </>
        </Match>
        <Match when={props.queue.status === "failed"}>
          <>
            <ctx.ui.Button size="small" variant="contrast" disabled={props.busy} onClick={props.onRetry}>
              {ctx.t("action.retry")}
            </ctx.ui.Button>
            <ctx.ui.Button size="small" variant="danger" disabled={props.busy} onClick={() => props.onDiscard(false)}>
              {ctx.t("action.discard")}
            </ctx.ui.Button>
          </>
        </Match>
        <Match when={props.queue.status === "done"}>
          <ctx.ui.Button size="small" disabled={props.busy} onClick={() => props.onDiscard(false)}>
            {ctx.t("action.dismiss")}
          </ctx.ui.Button>
        </Match>
      </Switch>
    </div>
  )
}
