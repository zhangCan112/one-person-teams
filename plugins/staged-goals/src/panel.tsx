// 侧栏「设置阶段目标」页签：无队列时录入总目标发起侧通道规划；有队列时展示全文与评审理由，并支持编辑待开始阶段。
import { createMemo, createSignal, For, Match, onCleanup, Show, Switch } from "solid-js"
import { usePlugin, type MountedSession } from "@opencode/plugin/gui"
import { MAX_OBJECTIVE, MAX_OVERALL, MAX_STAGES, type Queue } from "./stages"
import { createDraftEditor } from "./draft"
import { guardActivation } from "./keyboard"
import { TransferDraftView } from "./transfer-panel"
import type { StagesController } from "./types"
import { executeQueueAction, queueActions, queueErrorText, queueView, type StageView } from "./view"

export function StagesPanel(props: { readonly session: MountedSession; readonly controller: StagesController }) {
  return (
    <div data-component="staged-goals-panel" onKeyDown={guardActivation} onKeyUp={guardActivation}>
      <div data-slot="scroll" data-scrollable>
        {/* 切换会话时按键重建子树，自动重置未保存的草稿与编辑态。 */}
        <Show when={props.session.key} keyed>
          {(_key) => <SessionBody session={props.session} controller={props.controller} />}
        </Show>
      </div>
    </div>
  )
}

function SessionBody(props: { readonly session: MountedSession; readonly controller: StagesController }) {
  const ctx = usePlugin()
  const view = () => props.controller.view(props.session)
  const readyView = () => {
    const current = view()

    return current.status === "ready" ? current : undefined
  }

  return (
    <div data-slot="inner">
      <Switch>
        <Match when={view().status === "loading"}>
          <div data-slot="center">
            <ctx.ui.Loader size="large" />
          </div>
        </Match>
        <Match when={view().status === "failed"}>
          <div data-slot="center">
            <ctx.ui.Icon name="circle-exclamation" size="large" />
            <h2 data-slot="center-title">{ctx.t("unavailable.title")}</h2>
            <p data-slot="center-body">{ctx.t("unavailable.body")}</p>
            <ctx.ui.Button size="small" onClick={() => props.controller.refresh(props.session)}>
              {ctx.t("action.reload")}
            </ctx.ui.Button>
          </div>
        </Match>
        <Match when={readyView()}>
          {(ready) => (
            <Show
              when={props.controller.draft(props.session)}
              keyed
              fallback={
                <Show
                  when={ready().queue}
                  fallback={<CreateForm session={props.session} controller={props.controller} />}
                >
                  {(current) => <QueueView session={props.session} queue={current()} controller={props.controller} />}
                </Show>
              }
            >
              {(draft) => (
                <TransferDraftView session={props.session} draft={draft} controller={props.controller} />
              )}
            </Show>
          )}
        </Match>
      </Switch>
    </div>
  )
}

function CreateForm(props: { readonly session: MountedSession; readonly controller: StagesController }) {
  const ctx = usePlugin()
  const [text, setText] = createSignal("")

  const trimmed = () => text().trim()
  const length = () => trimmed().length
  const tooLong = () => length() > MAX_OVERALL
  const busy = () => props.controller.busy(props.session)
  const canSubmit = () => length() > 0 && !tooLong() && !busy()
  const shortcut = () => (ctx.desktop?.os === "macos" ? "⌘↵" : "Ctrl+Enter")

  const submit = async () => {
    if (!canSubmit()) return

    const ok = await props.controller.run(props.session, { type: "plan", objective: trimmed() })

    if (ok && !ctx.signal.aborted) setText("")
  }

  return (
    <>
      <div data-slot="intro">
        <h2 data-slot="heading">{ctx.t("empty.heading")}</h2>
        <p data-slot="body">{ctx.t("empty.body")}</p>
      </div>

      <form
        data-slot="form"
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
      >
        <div data-slot="field-label">
          <label for="staged-goals-overall-input">{ctx.t("empty.label")}</label>
          <span data-slot="counter" data-invalid={tooLong() ? "true" : undefined}>
            {ctx.t("empty.count", { used: length(), max: MAX_OVERALL })}
          </span>
        </div>

        <textarea
          id="staged-goals-overall-input"
          dir="auto"
          data-slot="textarea"
          data-invalid={tooLong() ? "true" : undefined}
          placeholder={ctx.t("empty.placeholder")}
          value={text()}
          disabled={busy()}
          onInput={(event) => setText(event.currentTarget.value)}
          onKeyDown={(event) => {
            if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
              event.preventDefault()
              void submit()
            }
          }}
        />

        <div data-slot="form-footer">
          <p data-slot="hint">{ctx.t("empty.hint", { shortcut: shortcut() })}</p>
          <ctx.ui.Button
            type="submit"
            variant="contrast"
            size="small"
            disabled={!canSubmit()}
            busy={props.controller.activeAction(props.session) === "plan"}
          >
            {props.controller.activeAction(props.session) === "plan"
              ? ctx.t("action.planning")
              : ctx.t("action.plan")}
          </ctx.ui.Button>
        </div>
      </form>

      <div data-slot="transfer-entry">
        <div data-slot="intro">
          <h2 data-slot="heading">{ctx.t("transfer.heading")}</h2>
          <p data-slot="body">{ctx.t("transfer.body")}</p>
        </div>

        <div data-slot="form-footer">
          <p data-slot="hint">{ctx.t("transfer.hint")}</p>
          <ctx.ui.Button
            variant="neutral"
            size="small"
            disabled={busy()}
            busy={props.controller.activeAction(props.session) === "requestDraft"}
            onClick={() => void props.controller.run(props.session, { type: "requestDraft" })}
          >
            {ctx.t("transfer.draft")}
          </ctx.ui.Button>
        </div>
      </div>
    </>
  )
}

function QueueView(props: {
  readonly session: MountedSession
  readonly queue: Queue
  readonly controller: StagesController
}) {
  const ctx = usePlugin()
  const [editing, setEditing] = createSignal(false)
  const draft = createDraftEditor()
  // 记录当前挂载的各行输入框，便于在进入编辑态或点「添加阶段」后把焦点准确移到目标输入框。
  const inputs = new Map<number, HTMLTextAreaElement>()

  const focusRow = (key: number | undefined) => {
    if (key === undefined) return
    queueMicrotask(() => {
      if (ctx.signal.aborted) return
      const element = inputs.get(key)

      if (element?.isConnected) element.focus()
    })
  }

  const model = createMemo(() => queueView(ctx, props.queue, props.controller.icons))
  const keptStages = createMemo(() => model().stages.filter((stage) => stage.status !== "pending"))
  const pendingStages = createMemo(() => model().stages.filter((stage) => stage.status === "pending"))
  const editable = createMemo(() => model().editable)
  const busy = () => props.controller.busy(props.session)
  const activeAction = () => props.controller.activeAction(props.session)
  const actions = createMemo(() => queueActions(props.queue, { busy: busy(), activeAction: activeAction() }))
  const isEditing = () => editing() && editable()

  const startEdit = () => {
    const firstKey = draft.load(pendingStages(), keptStages().length)
    setEditing(true)
    focusRow(firstKey)
  }

  const cancelEdit = () => {
    setEditing(false)
    draft.clear()
  }

  const addDraft = () => {
    focusRow(draft.add(keptStages().length))
  }

  const draftInvalid = createMemo(() => draft.invalid(keptStages().length))

  const saveEdit = async () => {
    if (draftInvalid() || busy()) return

    const ok = await props.controller.run(props.session, { type: "update", pending: draft.toPending() })

    if (ok && !ctx.signal.aborted) {
      setEditing(false)
      draft.clear()
    }
  }

  return (
    <>
      <div data-slot="summary">
        <div data-slot="summary-top">
          <span data-slot="status-pill" data-status={model().status}>
            <ctx.ui.Icon name={model().icon} size="small" />
            <span>{ctx.t(model().statusKey)}</span>
          </span>
          <Show when={model().progress}>
            {(count) => (
              <span dir="ltr" data-slot="summary-progress">
                {ctx.t("section.progress", { current: count().current, total: count().total })}
              </span>
            )}
          </Show>
        </div>

        <div data-slot="summary-actions">
          <For each={actions()}>
            {(action) => (
              <ctx.ui.Button
                size="small"
                variant={action.variant}
                disabled={action.disabled}
                busy={action.busy}
                onClick={() => void executeQueueAction(props.controller, props.session, action)}
              >
                {ctx.t(action.labelKey)}
              </ctx.ui.Button>
            )}
          </For>
        </div>
      </div>

      <Show when={props.queue.error}>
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

      <div data-slot="section">
        <h3 data-slot="section-title">{ctx.t("section.overall")}</h3>
        <p dir="auto" data-slot="overall-box">
          {props.queue.objective}
        </p>
      </div>

      <Show when={model().planning}>
        <div data-slot="planning-card">
          <ctx.ui.Loader size="small" />
          <span>{ctx.t("section.planningBody")}</span>
        </div>
      </Show>

      <Show when={model().stages.length > 0}>
        <div data-slot="section">
          <div data-slot="section-head">
            <h3 data-slot="section-title">{ctx.t("section.stages")}</h3>
            <Show when={editable() && !isEditing()}>
              <ctx.ui.Button size="small" variant="ghost" icon="edit" disabled={busy()} onClick={startEdit}>
                {ctx.t("action.editUpcoming")}
              </ctx.ui.Button>
            </Show>
          </div>

          <div data-slot="stage-list">
            <For each={keptStages()}>
              {(stage) => <StageCard stage={stage} icons={props.controller.icons} />}
            </For>

            <Show
              when={isEditing()}
              fallback={
                <For each={pendingStages()}>
                  {(stage) => <StageCard stage={stage} icons={props.controller.icons} />}
                </For>
              }
            >
              <div data-slot="editor">
                <For each={draft.items}>
                  {(item, index) => {
                    const size = () => item.text.trim().length
                    const empty = () => size() === 0
                    const over = () => size() > MAX_OBJECTIVE
                    const number = () => keptStages().length + index() + 1

                    return (
                      <div data-slot="editor-row">
                        <div data-slot="editor-row-head">
                          <span data-slot="stage-badge">{ctx.t("stage.index", { index: number() })}</span>
                          <div data-slot="editor-row-tools">
                            <ctx.ui.Tooltip value={ctx.t("action.moveUp")}>
                              <ctx.ui.IconButton
                                icon="arrow-up"
                                size="small"
                                label={ctx.t("action.moveUp")}
                                disabled={index() === 0 || busy()}
                                onClick={() => draft.move(index(), -1)}
                              />
                            </ctx.ui.Tooltip>
                            <ctx.ui.Tooltip value={ctx.t("action.moveDown")}>
                              <ctx.ui.IconButton
                                icon={props.controller.icons.arrowDown}
                                size="small"
                                label={ctx.t("action.moveDown")}
                                disabled={index() === draft.items.length - 1 || busy()}
                                onClick={() => draft.move(index(), 1)}
                              />
                            </ctx.ui.Tooltip>
                            <ctx.ui.Tooltip value={ctx.t("action.remove")}>
                              <ctx.ui.IconButton
                                icon="trash"
                                size="small"
                                label={ctx.t("action.remove")}
                                disabled={busy()}
                                onClick={() => draft.remove(item.key)}
                              />
                            </ctx.ui.Tooltip>
                          </div>
                        </div>

                        <textarea
                          ref={(element) => {
                            const key = item.key
                            inputs.set(key, element)
                            onCleanup(() => {
                              if (inputs.get(key) === element) inputs.delete(key)
                            })
                          }}
                          dir="auto"
                          data-slot="textarea"
                          data-compact="true"
                          data-invalid={empty() || over() ? "true" : undefined}
                          placeholder={ctx.t("editor.placeholder")}
                          value={item.text}
                          disabled={busy()}
                          onInput={(event) => draft.setText(item.key, event.currentTarget.value)}
                        />

                        <Show when={empty()}>
                          <p data-slot="editor-error">{ctx.t("editor.empty")}</p>
                        </Show>
                        <Show when={over()}>
                          <p data-slot="editor-error">
                            {ctx.t("editor.tooLong", { max: MAX_OBJECTIVE, used: size() })}
                          </p>
                        </Show>
                      </div>
                    )
                  }}
                </For>

                <Show when={keptStages().length + draft.items.length >= MAX_STAGES}>
                  <p data-slot="hint">{ctx.t("section.maxStages", { max: MAX_STAGES })}</p>
                </Show>

                <div data-slot="editor-footer">
                  <ctx.ui.Button
                    size="small"
                    variant="ghost"
                    icon="plus"
                    disabled={keptStages().length + draft.items.length >= MAX_STAGES || busy()}
                    onClick={addDraft}
                  >
                    {ctx.t("action.addStage")}
                  </ctx.ui.Button>

                  <div data-slot="editor-footer-right">
                    <ctx.ui.Button size="small" variant="ghost" disabled={busy()} onClick={cancelEdit}>
                      {ctx.t("action.cancel")}
                    </ctx.ui.Button>
                    <ctx.ui.Button
                      size="small"
                      variant="contrast"
                      disabled={draftInvalid() || busy()}
                      busy={activeAction() === "update"}
                      onClick={() => void saveEdit()}
                    >
                      {ctx.t("action.save")}
                    </ctx.ui.Button>
                  </div>
                </div>
              </div>
            </Show>
          </div>
        </div>
      </Show>
    </>
  )
}

function StageCard(props: {
  readonly stage: StageView
  readonly icons: StagesController["icons"]
}) {
  const ctx = usePlugin()

  return (
    <div
      data-slot="stage-card"
      data-stage-status={props.stage.status}
      data-paused={props.stage.paused ? "true" : undefined}
    >
      <div data-slot="stage-head">
        <span data-slot="stage-badge">
          <ctx.ui.Icon name={props.stage.icon} size="small" />
          <span>
            {ctx.t("stage.index", { index: props.stage.index })}
            {" · "}
            {ctx.t(props.stage.statusKey)}
          </span>
        </span>

        <Show when={props.stage.active}>
          <Show
            when={props.stage.rounds}
            fallback={<span data-slot="stage-rounds">{ctx.t("stage.waitingGoal")}</span>}
          >
            {(rounds) => (
              <span dir="ltr" data-slot="stage-rounds">
                {ctx.t("stage.rounds", { used: rounds().used, max: rounds().max })}
              </span>
            )}
          </Show>
        </Show>
      </div>

      <p dir="auto" data-slot="stage-objective">
        {props.stage.objective}
      </p>

      <Show when={props.stage.reasonText}>
        {(text) => (
          <p dir="auto" data-slot="stage-reason">
            {text()}
          </p>
        )}
      </Show>
    </div>
  )
}
