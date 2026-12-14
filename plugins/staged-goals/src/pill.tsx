// 输入框上方「阶段目标」胶囊打开后的弹出层：紧凑呈现总目标、阶段清单、当前阶段续行轮数/评审意见和快捷操作。
import { For, Show } from "solid-js"
import { usePlugin, type ComposerPillMenuProps } from "@opencode/plugin/gui"
import { guardActivation } from "./keyboard"
import type { StagesController } from "./types"
import { executeQueueAction, queueActions, queueErrorText, queueView, type QueueAction } from "./view"

export function StagesPopover(props: { readonly input: ComposerPillMenuProps; readonly controller: StagesController }) {
  const ctx = usePlugin()

  const queue = () => props.controller.queue(props.input.session)
  const busy = () => props.controller.busy(props.input.session)
  const activeAction = () => props.controller.activeAction(props.input.session)

  const act = (action: QueueAction) => {
    props.input.close()
    void executeQueueAction(props.controller, props.input.session, action)
  }

  const openSide = () => {
    props.input.close()
    props.controller.openPanel(props.input.session)
  }

  return (
    <Show when={queue()}>
      {(current) => {
        const model = () => queueView(ctx, current(), props.controller.icons)
        const actions = () => queueActions(current(), { busy: busy(), activeAction: activeAction() })

        return (
          <div data-component="staged-goals-popover" onKeyDown={guardActivation} onKeyUp={guardActivation}>
            <div data-slot="header">
              <div data-slot="header-meta">
                <span data-slot="status" data-status={model().status}>
                  {ctx.t(model().statusKey)}
                </span>
                <Show when={model().progress}>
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
                <div data-component="staged-goals-alert" data-tone={model().alertTone}>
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

            <Show when={model().planning}>
              <div data-slot="planning">
                <ctx.ui.Loader size="small" />
                <span>{ctx.t("section.planningBody")}</span>
              </div>
            </Show>

            <Show when={model().stages.length > 0}>
              <>
                <div data-slot="divider" aria-hidden="true" />
                <div data-slot="list" data-scrollable>
                  <For each={model().stages}>
                    {(stage) => (
                      <div
                        data-slot="row"
                        data-stage-status={stage.status}
                        data-paused={stage.paused ? "true" : undefined}
                      >
                        <span data-slot="row-icon">
                          <ctx.ui.Icon name={stage.icon} size="small" />
                        </span>
                        <div data-slot="row-body">
                          <p dir="auto" data-slot="row-text" data-scrollable={stage.active ? "" : undefined}>
                            {stage.objective}
                          </p>
                          <Show when={stage.active}>
                            <Show
                              when={stage.rounds}
                              fallback={<span data-slot="live-meta">{ctx.t("stage.waitingGoal")}</span>}
                            >
                              {(rounds) => (
                                <>
                                  <div data-slot="live-meta">
                                    <span dir="ltr">
                                      {ctx.t("stage.rounds", { used: rounds().used, max: rounds().max })}
                                    </span>
                                    <Show when={stage.paused}>
                                      <span data-slot="live-paused">{ctx.t(stage.statusKey)}</span>
                                    </Show>
                                  </div>
                                  <Show when={stage.reasonText}>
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
                    )}
                  </For>
                </div>
              </>
            </Show>

            <div data-slot="divider" aria-hidden="true" />
            <PopoverActions actions={actions()} onAction={act} />
          </div>
        )
      }}
    </Show>
  )
}

function PopoverActions(props: {
  readonly actions: readonly QueueAction[]
  readonly onAction: (action: QueueAction) => void
}) {
  const ctx = usePlugin()

  return (
    <div data-slot="actions">
      <For each={props.actions}>
        {(action) => (
          <ctx.ui.Button
            size="small"
            variant={action.variant}
            disabled={action.disabled}
            onClick={() => props.onAction(action)}
          >
            {ctx.t(action.labelKey)}
          </ctx.ui.Button>
        )}
      </For>
    </div>
  )
}
