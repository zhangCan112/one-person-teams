// 侧栏「阶段目标」页签：无队列时录入总目标发起侧通道规划；有队列时展示全文与评审理由，并支持编辑待开始阶段。
import { createMemo, createSignal, For, Match, Show, Switch } from "solid-js"
import { usePlugin, type MountedSession } from "@opencode/plugin/gui"
import { currentStage, MAX_OBJECTIVE, MAX_OVERALL, MAX_STAGES, progress, type Queue, type Stage } from "./stages"
import type { StagesController } from "./types"
import { queueErrorText, queueStatusMeta, stageReasonText, stageStatusIcon, stageStatusKey } from "./view"

type DraftStage = {
  readonly key: number
  readonly id?: string
  readonly text: string
}

export function StagesPanel(props: { readonly session: MountedSession; readonly controller: StagesController }) {
  return (
    <div data-component="staged-goals-panel">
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
              when={ready().queue}
              fallback={<CreateForm session={props.session} controller={props.controller} />}
            >
              {(current) => <QueueView session={props.session} queue={current()} controller={props.controller} />}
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
  const [draft, setDraft] = createSignal<readonly DraftStage[]>([])
  let nextDraftKey = 0

  const meta = createMemo(() => queueStatusMeta(props.queue, props.controller.icons))
  const step = createMemo(() => progress(props.queue))
  const hasCurrent = createMemo(() => Boolean(currentStage(props.queue)))
  const keptStages = createMemo(() => props.queue.stages.filter((stage) => stage.status !== "pending"))
  const pendingStages = createMemo(() => props.queue.stages.filter((stage) => stage.status === "pending"))
  const editable = createMemo(() => props.queue.status === "running" || props.queue.status === "stopped")
  const busy = () => props.controller.busy(props.session)
  const activeAction = () => props.controller.activeAction(props.session)
  const isEditing = () => editing() && editable()

  const startEdit = () => {
    const existing: DraftStage[] = pendingStages().map((stage) => ({
      key: ++nextDraftKey,
      id: stage.id,
      text: stage.objective,
    }))

    // 当前没有待开始阶段且未达上限时，默认起一条空输入，省一次点击。
    if (existing.length === 0 && keptStages().length < MAX_STAGES) {
      existing.push({ key: ++nextDraftKey, text: "" })
    }

    setDraft(existing)
    setEditing(true)
  }

  const cancelEdit = () => {
    setEditing(false)
    setDraft([])
  }

  const addDraft = () => {
    if (keptStages().length + draft().length >= MAX_STAGES) return
    setDraft((items) => [...items, { key: ++nextDraftKey, text: "" }])
  }

  const updateDraft = (key: number, value: string) => {
    setDraft((items) => items.map((item) => (item.key === key ? { ...item, text: value } : item)))
  }

  const moveDraft = (index: number, delta: -1 | 1) => {
    setDraft((items) => {
      const target = index + delta

      if (target < 0 || target >= items.length) return items

      const copy = [...items]
      const current = copy[index]
      const swapped = copy[target]

      if (!current || !swapped) return items

      copy[index] = swapped
      copy[target] = current
      return copy
    })
  }

  const removeDraft = (key: number) => {
    setDraft((items) => items.filter((item) => item.key !== key))
  }

  const draftInvalid = createMemo(() => {
    if (keptStages().length + draft().length > MAX_STAGES) return true

    return draft().some((item) => {
      const size = item.text.trim().length

      return size === 0 || size > MAX_OBJECTIVE
    })
  })

  const saveEdit = async () => {
    if (draftInvalid() || busy()) return

    const pending = draft().map((item) => ({ id: item.id, objective: item.text.trim() }))
    const ok = await props.controller.run(props.session, { type: "update", pending })

    if (ok && !ctx.signal.aborted) {
      setEditing(false)
      setDraft([])
    }
  }

  return (
    <>
      <div data-slot="summary">
        <div data-slot="summary-top">
          <span data-slot="status-pill" data-status={props.queue.status}>
            <ctx.ui.Icon name={meta().icon} size="small" />
            <span>{ctx.t(meta().statusKey)}</span>
          </span>
          <Show when={step()}>
            {(count) => (
              <span dir="ltr" data-slot="summary-progress">
                {ctx.t("section.progress", { current: count().current, total: count().total })}
              </span>
            )}
          </Show>
        </div>

        <div data-slot="summary-actions">
          <Switch>
            <Match when={props.queue.status === "planning"}>
              <ctx.ui.Button
                size="small"
                variant="danger"
                disabled={busy()}
                busy={activeAction() === "discard"}
                onClick={() => void props.controller.discard(props.session, true)}
              >
                {ctx.t("action.cancelPlanning")}
              </ctx.ui.Button>
            </Match>
            <Match when={props.queue.status === "running"}>
              <>
                <Show when={hasCurrent()}>
                  <ctx.ui.Button
                    size="small"
                    disabled={busy()}
                    busy={activeAction() === "skip"}
                    onClick={() => void props.controller.run(props.session, { type: "skip" })}
                  >
                    {ctx.t("action.skip")}
                  </ctx.ui.Button>
                </Show>
                <ctx.ui.Button
                  size="small"
                  disabled={busy()}
                  busy={activeAction() === "stop"}
                  onClick={() => void props.controller.run(props.session, { type: "stop" })}
                >
                  {ctx.t("action.stop")}
                </ctx.ui.Button>
                <ctx.ui.Button
                  size="small"
                  variant="danger"
                  disabled={busy()}
                  busy={activeAction() === "discard"}
                  onClick={() => void props.controller.discard(props.session, true)}
                >
                  {ctx.t("action.discard")}
                </ctx.ui.Button>
              </>
            </Match>
            <Match when={props.queue.status === "stopped"}>
              <>
                <ctx.ui.Button
                  size="small"
                  variant="contrast"
                  disabled={busy()}
                  busy={activeAction() === "resume"}
                  onClick={() => void props.controller.run(props.session, { type: "resume" })}
                >
                  {ctx.t("action.resume")}
                </ctx.ui.Button>
                <Show when={hasCurrent()}>
                  <ctx.ui.Button
                    size="small"
                    disabled={busy()}
                    busy={activeAction() === "skip"}
                    onClick={() => void props.controller.run(props.session, { type: "skip" })}
                  >
                    {ctx.t("action.skip")}
                  </ctx.ui.Button>
                </Show>
                <ctx.ui.Button
                  size="small"
                  variant="danger"
                  disabled={busy()}
                  busy={activeAction() === "discard"}
                  onClick={() => void props.controller.discard(props.session, true)}
                >
                  {ctx.t("action.discard")}
                </ctx.ui.Button>
              </>
            </Match>
            <Match when={props.queue.status === "failed"}>
              <>
                <ctx.ui.Button
                  size="small"
                  variant="contrast"
                  disabled={busy()}
                  busy={activeAction() === "retry"}
                  onClick={() => void props.controller.run(props.session, { type: "retry" })}
                >
                  {ctx.t("action.retry")}
                </ctx.ui.Button>
                <ctx.ui.Button
                  size="small"
                  variant="danger"
                  disabled={busy()}
                  busy={activeAction() === "discard"}
                  onClick={() => void props.controller.discard(props.session, false)}
                >
                  {ctx.t("action.discard")}
                </ctx.ui.Button>
              </>
            </Match>
            <Match when={props.queue.status === "done"}>
              <ctx.ui.Button
                size="small"
                disabled={busy()}
                busy={activeAction() === "discard"}
                onClick={() => void props.controller.discard(props.session, false)}
              >
                {ctx.t("action.dismiss")}
              </ctx.ui.Button>
            </Match>
          </Switch>
        </div>
      </div>

      <Show when={props.queue.error}>
        {(error) => (
          <div data-component="staged-goals-alert" data-tone={props.queue.status === "failed" ? "danger" : "warning"}>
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

      <Show when={props.queue.status === "planning"}>
        <div data-slot="planning-card">
          <ctx.ui.Loader size="small" />
          <span>{ctx.t("section.planningBody")}</span>
        </div>
      </Show>

      <Show when={props.queue.stages.length > 0}>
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
              {(stage, index) => (
                <StageCard stage={stage} index={index() + 1} icons={props.controller.icons} />
              )}
            </For>

            <Show
              when={isEditing()}
              fallback={
                <For each={pendingStages()}>
                  {(stage, index) => (
                    <StageCard
                      stage={stage}
                      index={keptStages().length + index() + 1}
                      icons={props.controller.icons}
                    />
                  )}
                </For>
              }
            >
              <div data-slot="editor">
                <For each={draft()}>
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
                                onClick={() => moveDraft(index(), -1)}
                              />
                            </ctx.ui.Tooltip>
                            <ctx.ui.Tooltip value={ctx.t("action.moveDown")}>
                              <ctx.ui.IconButton
                                icon={props.controller.icons.arrowDown}
                                size="small"
                                label={ctx.t("action.moveDown")}
                                disabled={index() === draft().length - 1 || busy()}
                                onClick={() => moveDraft(index(), 1)}
                              />
                            </ctx.ui.Tooltip>
                            <ctx.ui.Tooltip value={ctx.t("action.remove")}>
                              <ctx.ui.IconButton
                                icon="trash"
                                size="small"
                                label={ctx.t("action.remove")}
                                disabled={busy()}
                                onClick={() => removeDraft(item.key)}
                              />
                            </ctx.ui.Tooltip>
                          </div>
                        </div>

                        <textarea
                          dir="auto"
                          data-slot="textarea"
                          data-compact="true"
                          data-invalid={empty() || over() ? "true" : undefined}
                          placeholder={ctx.t("editor.placeholder")}
                          value={item.text}
                          disabled={busy()}
                          onInput={(event) => updateDraft(item.key, event.currentTarget.value)}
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

                <Show when={keptStages().length + draft().length >= MAX_STAGES}>
                  <p data-slot="hint">{ctx.t("section.maxStages", { max: MAX_STAGES })}</p>
                </Show>

                <div data-slot="editor-footer">
                  <ctx.ui.Button
                    size="small"
                    variant="ghost"
                    icon="plus"
                    disabled={keptStages().length + draft().length >= MAX_STAGES || busy()}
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
  readonly stage: Stage
  readonly index: number
  readonly icons: StagesController["icons"]
}) {
  const ctx = usePlugin()
  const paused = () => props.stage.status === "active" && props.stage.live?.status === "paused"
  const reason = () =>
    props.stage.status === "active" ? props.stage.live?.reason : stageReasonText(ctx, props.stage)

  return (
    <div
      data-slot="stage-card"
      data-stage-status={props.stage.status}
      data-paused={paused() ? "true" : undefined}
    >
      <div data-slot="stage-head">
        <span data-slot="stage-badge">
          <ctx.ui.Icon name={stageStatusIcon(props.stage, props.icons)} size="small" />
          <span>
            {ctx.t("stage.index", { index: props.index })}
            {" · "}
            {ctx.t(stageStatusKey(props.stage))}
          </span>
        </span>

        <Show when={props.stage.status === "active"}>
          <Show
            when={props.stage.live}
            fallback={<span data-slot="stage-rounds">{ctx.t("stage.waitingGoal")}</span>}
          >
            {(live) => (
              <span dir="ltr" data-slot="stage-rounds">
                {ctx.t("stage.rounds", { used: live().rounds, max: live().maxRounds })}
              </span>
            )}
          </Show>
        </Show>
      </div>

      <p dir="auto" data-slot="stage-objective">
        {props.stage.objective}
      </p>

      <Show when={reason()}>
        {(text) => (
          <p dir="auto" data-slot="stage-reason">
            {text()}
          </p>
        )}
      </Show>
    </div>
  )
}
