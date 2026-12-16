// 侧栏的跨会话交接计划视图：草稿只读预览、目标模式/模型选择与派发到新会话；已派发时留下入口。
import { createMemo, createSignal, For, Show } from "solid-js"
import { createLatest, usePlugin, type MountedSession } from "@opencode/plugin/gui"
import type { AgentOption, DraftOptions, ModelOption, ModelRef, TransferDraft } from "./transfer"
import type { StagesController } from "./types"

const modelKeyOf = (model: Pick<ModelRef, "providerID" | "id"> | undefined) =>
  model ? `${model.providerID}\n${model.id}` : undefined

function findAgent(options: DraftOptions | undefined, picked: string | undefined): AgentOption | undefined {
  const agents = options?.agents ?? []

  return agents.find((agent) => agent.id === picked) ?? agents.find((agent) => agent.id === "build") ?? agents[0]
}

function findModel(
  options: DraftOptions | undefined,
  agent: AgentOption | undefined,
  picked: string | undefined,
): ModelOption | undefined {
  if (!options) return undefined

  const selected = options.models.find((model) => modelKeyOf(model) === picked)

  if (selected) return selected

  if (agent?.model) {
    const own = options.models.find(
      (model) => model.id === agent.model?.id && model.providerID === agent.model?.providerID,
    )

    if (own) return own
  }

  if (options.defaultModel) {
    const fallback = options.models.find(
      (model) => model.id === options.defaultModel?.id && model.providerID === options.defaultModel?.providerID,
    )

    if (fallback) return fallback
  }

  return options.models[0]
}

export function TransferDraftView(props: {
  readonly session: MountedSession
  readonly draft: TransferDraft
  readonly controller: StagesController
}) {
  const ctx = usePlugin()
  const [pickedAgent, setPickedAgent] = createSignal<string | undefined>()
  const [pickedModel, setPickedModel] = createSignal<string | undefined>()
  const [pickedVariant, setPickedVariant] = createSignal<string | undefined>()
  const [retry, setRetry] = createSignal(0)

  const options = createLatest(
    () => {
      const session = props.session

      if (props.draft.dispatched) return undefined

      return session.server.connected ? `${session.server.id}\n${session.directory}\n${session.id}\n${retry()}` : undefined
    },
    (_key, signal) => props.controller.options(props.session, signal),
  )

  const busy = () => props.controller.busy(props.session)
  const activeAction = () => props.controller.activeAction(props.session)
  const selectedAgent = createMemo(() => findAgent(options.latest, pickedAgent()))
  const selectedModel = createMemo(() => findModel(options.latest, selectedAgent(), pickedModel()))
  const selectedVariant = () => {
    const model = selectedModel()

    if (!model) return undefined

    const picked = pickedVariant()

    if (picked !== undefined) return picked === "" ? undefined : picked

    const agent = selectedAgent()

    if (!agent?.model || agent.model.id !== model.id || agent.model.providerID !== model.providerID)
      return undefined

    return agent.model.variant && model.variants.includes(agent.model.variant) ? agent.model.variant : undefined
  }

  const pickAgent = (id: string) => {
    setPickedAgent(id)
    setPickedModel(undefined)
    setPickedVariant(undefined)
  }

  const pickModel = (key: string) => {
    setPickedModel(key)
    setPickedVariant(undefined)
  }

  const draftAgain = () => {
    if (busy()) return

    void props.controller.run(props.session, { type: "requestDraft" })
  }

  const dispatch = () => {
    const agent = selectedAgent()
    const model = selectedModel()

    if (!agent || !model || busy()) return

    const variant = selectedVariant()

    void props.controller.run(props.session, {
      type: "dispatch",
      agent: agent.id,
      model: {
        id: model.id,
        providerID: model.providerID,
        ...(variant ? { variant } : {}),
      },
    })
  }

  return (
    <div data-slot="transfer">
      <div data-slot="summary">
        <div data-slot="summary-top">
          <span data-slot="status-pill" data-status={props.draft.dispatched ? "done" : "draft"}>
            <ctx.ui.Icon name={props.draft.dispatched ? props.controller.icons.done : props.controller.icons.running} size="small" />
            <span>{ctx.t(props.draft.dispatched ? "transfer.dispatched" : "transfer.draftTitle")}</span>
          </span>
        </div>

        <div data-slot="summary-actions">
          <Show when={props.draft.dispatched}>
            {(dispatched) => (
              <ctx.ui.Button
                size="small"
                variant="contrast"
                onClick={() => props.controller.openSession(props.session, dispatched().sessionID)}
              >
                {ctx.t("transfer.openSession")}
              </ctx.ui.Button>
            )}
          </Show>
          <ctx.ui.Button
            size="small"
            variant="ghost"
            disabled={busy()}
            busy={activeAction() === "requestDraft"}
            onClick={draftAgain}
          >
            {ctx.t("transfer.draftAgain")}
          </ctx.ui.Button>
        </div>
      </div>

      <div data-slot="section">
        <h3 data-slot="section-title">{ctx.t("section.overall")}</h3>
        <p dir="auto" data-slot="overall-box">
          {props.draft.objective}
        </p>
      </div>

      <div data-slot="section">
        <h3 data-slot="section-title">{ctx.t("transfer.brief")}</h3>
        <div dir="auto" data-slot="transfer-brief">
          {props.draft.brief}
        </div>
      </div>

      <div data-slot="section">
        <h3 data-slot="section-title">{ctx.t("section.stages")}</h3>
        <div data-slot="stage-list">
          <For each={props.draft.stages}>
            {(stage, index) => (
              <div data-slot="stage-card" data-stage-status="pending">
                <div data-slot="stage-head">
                  <span data-slot="stage-badge">
                    <ctx.ui.Icon name="clock" size="small" />
                    <span>{ctx.t("transfer.stage", { index: index() })}</span>
                  </span>
                </div>
                <p dir="auto" data-slot="stage-objective">
                  {stage.objective}
                </p>
              </div>
            )}
          </For>
        </div>
      </div>

      <Show when={!props.draft.dispatched}>
        <div data-slot="transfer-dispatch">
          <h3 data-slot="section-title">{ctx.t("transfer.dispatch")}</h3>

          <Show when={options.error}>
            <div data-component="staged-goals-alert" data-tone="danger">
              <span>{ctx.t("transfer.optionsFailed")}</span>
              <ctx.ui.Button size="small" onClick={() => setRetry((value) => value + 1)}>
                {ctx.t("action.reload")}
              </ctx.ui.Button>
            </div>
          </Show>

          <Show when={!options.latest && options.loading && !options.error}>
            <div data-slot="planning-card">
              <ctx.ui.Loader size="small" />
              <span>{ctx.t("transfer.optionsLoading")}</span>
            </div>
          </Show>

          <Show when={options.latest}>
            {(latest) => (
              <>
                <div data-slot="transfer-fields">
                  <label data-slot="transfer-field">
                    <span data-slot="field-label">{ctx.t("transfer.mode")}</span>
                    <select
                      dir="auto"
                      data-slot="select"
                      value={selectedAgent()?.id ?? ""}
                      disabled={busy() || latest().agents.length === 0}
                      onChange={(event) => pickAgent(event.currentTarget.value)}
                    >
                      <For each={latest().agents}>{(agent) => <option value={agent.id}>{agent.name}</option>}</For>
                    </select>
                  </label>

                  <label data-slot="transfer-field">
                    <span data-slot="field-label">{ctx.t("transfer.model")}</span>
                    <select
                      dir="auto"
                      data-slot="select"
                      value={modelKeyOf(selectedModel()) ?? ""}
                      disabled={busy() || latest().models.length === 0}
                      onChange={(event) => pickModel(event.currentTarget.value)}
                    >
                      <For each={latest().models}>
                        {(model) => (
                          <option value={modelKeyOf(model)}>
                            {model.providerName ? `${model.providerName} · ${model.name}` : model.name}
                          </option>
                        )}
                      </For>
                    </select>
                  </label>

                  <Show when={(selectedModel()?.variants.length ?? 0) > 0}>
                    <label data-slot="transfer-field">
                      <span data-slot="field-label">{ctx.t("transfer.variant")}</span>
                      <select
                        dir="auto"
                        data-slot="select"
                        value={selectedVariant() ?? ""}
                        disabled={busy()}
                        onChange={(event) => setPickedVariant(event.currentTarget.value)}
                      >
                        <option value="">{ctx.t("transfer.variantDefault")}</option>
                        <For each={selectedModel()?.variants ?? []}>{(variant) => <option value={variant}>{variant}</option>}</For>
                      </select>
                    </label>
                  </Show>
                </div>

                <div data-slot="form-footer">
                  <p data-slot="hint">{ctx.t("transfer.dispatchHint")}</p>
                  <ctx.ui.Button
                    size="small"
                    variant="contrast"
                    disabled={!selectedAgent() || !selectedModel() || busy()}
                    busy={activeAction() === "dispatch"}
                    onClick={dispatch}
                  >
                    {ctx.t("transfer.runNewSession")}
                  </ctx.ui.Button>
                </div>
              </>
            )}
          </Show>
        </div>
      </Show>
    </div>
  )
}
