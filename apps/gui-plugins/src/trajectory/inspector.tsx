import { createMemo, createSignal, For, onCleanup, Show, type JSX } from "solid-js"
import { checksum } from "@opencode/util/encode"
import type { SessionMessageAssistant } from "@opencode/client/promise"
import { Icon } from "@opt-harness/ui/icon"
import { Button } from "@opt-harness/ui/button"
import { useI18n } from "@opt-harness/ui/context/i18n"
import { File } from "@opt-harness/session-ui/file"
import { createKeyed, usePlugin, type MountedSession } from "@opencode/plugin/gui"
import type definition from "./index"
import { createTrajectoryFormatter } from "./format"
import { headSummary, type RequestHead, type TrackedRequest, type Row } from "./rows"
import { tracker } from "./tracker"
import { stepUsage, summarizeUsage, usageRows, type StepUsage } from "./usage"

type StepRow = Extract<Row, { kind: "step" }>
type ToolRow = Extract<Row, { kind: "tool" }>
type ToolPart = Extract<SessionMessageAssistant["content"][number], { type: "tool" }>

const isStep = (row: Row): row is StepRow => row.kind === "step"
const isToolRow = (row: Row): row is ToolRow => row.kind === "tool"
const isTool = (part: SessionMessageAssistant["content"][number]): part is ToolPart => part.type === "tool"

/** 一段原文的只读显示，和「上下文」里的原始消息同一个组件。字符串原样显示，其余按 JSON 排版。 */
export function JsonBlock(props: { value: unknown; name: string }) {
  const file = createMemo(() => {
    const contents = typeof props.value === "string" ? props.value : JSON.stringify(props.value, null, 2)
    return { name: props.name, contents, cacheKey: checksum(contents) }
  })
  return <File mode="text" file={file()} overflow="wrap" class="select-text" />
}

function Field(props: { label: string; value: JSX.Element }) {
  return (
    <div class="flex items-start justify-between gap-3 py-1">
      <div class="shrink-0 text-12-regular text-text-weak">{props.label}</div>
      <div class="min-w-0 text-right text-12-regular text-text-strong break-words select-text">{props.value}</div>
    </div>
  )
}

function Section(props: { title: string; children: JSX.Element }) {
  return (
    <div class="flex flex-col gap-1">
      <div class="text-12-medium text-text-strong">{props.title}</div>
      {props.children}
    </div>
  )
}

type HeadLoad = { readonly hash: string; readonly head: RequestHead | undefined; readonly failed: boolean }

/**
 * 按哈希读一份请求头部。读过的记在组件里，同一个哈希不读第二次；换了哈希，旧哈希迟到的结果被丢掉。
 */
function useHead(session: () => MountedSession, hash: () => string) {
  const [loaded, setLoaded] = createSignal<HeadLoad>()
  const cache = new Map<string, RequestHead | undefined>()

  createKeyed(hash, (current) => {
    if (cache.has(current)) {
      setLoaded({ hash: current, head: cache.get(current), failed: false })
      return
    }

    const controller = new AbortController()
    let live = true
    void tracker(session())
      .head(current, controller.signal)
      .then(
        (head) => {
          if (!live) return
          cache.set(current, head)
          setLoaded({ hash: current, head, failed: false })
        },
        (error: unknown) => {
          if (live) setLoaded({ hash: current, head: undefined, failed: true })
          console.error("[trajectory] head", error)
        },
      )
    onCleanup(() => {
      live = false
      controller.abort()
    })
  })

  return () => {
    const value = loaded()
    return value && value.hash === hash() ? value : undefined
  }
}

function RequestSection(props: { session: () => MountedSession; request: TrackedRequest }) {
  const ctx = usePlugin<typeof definition>()
  const head = useHead(props.session, () => props.request.head)
  const summary = createMemo(() => {
    const value = head()?.head
    return value ? headSummary(value) : undefined
  })

  return (
    <Section title={ctx.t("inspector.request")}>
      <Field
        label={ctx.t("inspector.request.messages")}
        value={`${props.request.messages.count} · ${props.request.messages.bytes.toLocaleString()} B`}
      />
      <Field
        label={ctx.t("inspector.request.head")}
        value={<span class="font-mono">{props.request.head.slice(0, 12)}</span>}
      />
      <Show
        when={summary()}
        fallback={
          <div class="text-12-regular text-text-weak">
            {ctx.t(head()?.failed ? "inspector.request.headMissing" : "tracker.loading")}
          </div>
        }
      >
        {(value) => (
          <>
            <Field
              label={ctx.t("inspector.request.headBytes")}
              value={`${head()?.head?.bytes.toLocaleString()} B`}
            />
            <Field label={ctx.t("inspector.request.tools")} value={value().tools} />
            <div class="py-1 text-12-regular text-text-weak">{ctx.t("inspector.request.sources")}</div>
            <For each={value().sources}>
              {(source) => (
                <div class="flex items-center justify-between gap-3 py-1 pl-2">
                  <div class="min-w-0 truncate font-mono text-12-regular text-text-base">{source.key || "—"}</div>
                  <div class="shrink-0 text-12-regular text-text-weak">{source.chars.toLocaleString()}</div>
                </div>
              )}
            </For>
            <Field
              label={ctx.t("inspector.request.options")}
              value={<span class="font-mono">{JSON.stringify(value().options)}</span>}
            />
          </>
        )}
      </Show>
    </Section>
  )
}

/** 系统提示词行：按来源列出全文。头部还没读到时显示读取中，读不到说明已不存在。 */
function SystemDetails(props: { session: () => MountedSession; hash: string }) {
  const ctx = usePlugin<typeof definition>()
  const head = useHead(props.session, () => props.hash)
  const sources = createMemo(() => {
    const value = head()?.head
    return value ? headSummary(value).sources : undefined
  })

  return (
    <Section title={ctx.t("inspector.system")}>
      <Show
        when={sources()}
        fallback={<div class="text-12-regular text-text-weak">{ctx.t(head()?.failed ? "inspector.request.headMissing" : "tracker.loading")}</div>}
      >
        {(value) => (
          <For each={value()}>
            {(source) => (
              <details class="rounded-md border border-border-base px-2 py-1">
                <summary class="flex cursor-pointer list-none items-center justify-between gap-2 text-12-regular select-none [&::-webkit-details-marker]:hidden">
                  <span class="min-w-0 truncate font-mono text-text-strong">{source.key || "—"}</span>
                  <span class="shrink-0 text-text-weak">{ctx.plural("inspector.source.chars", source.chars)}</span>
                </summary>
                <div class="mt-2 max-h-80 overflow-y-auto" data-scrollable>
                  <JsonBlock value={source.text} name={`${source.key.replaceAll("/", "-") || "prompt"}.md`} />
                </div>
              </details>
            )}
          </For>
        )}
      </Show>
    </Section>
  )
}

function StepOverview(props: { row: StepRow; message: SessionMessageAssistant }) {
  const ctx = usePlugin<typeof definition>()
  const i18n = useI18n()
  const fmt = createMemo(() => createTrajectoryFormatter(i18n.locale()))
  // 这一步的用量直接从消息上算，和表里的数一致。
  const usage = createMemo(() => stepUsage(props.message))
  return (
    <Section title={ctx.t("inspector.overview")}>
      <Field label={ctx.t("inspector.field.time")} value={fmt().time(props.row.created)} />
      <Field label={ctx.t("inspector.field.duration")} value={fmt().duration(props.row.duration)} />
      <Field label={ctx.t("inspector.field.firstToken")} value={fmt().duration(props.row.firstToken)} />
      <Field label={ctx.t("inspector.field.generation")} value={fmt().duration(usage().generation)} />
      <Field label={ctx.t("inspector.field.throughput")} value={fmt().perSecond(usage().throughput)} />
      <Field label={ctx.t("inspector.field.cacheHit")} value={fmt().rate(usage().cacheHit)} />
      <Field label={ctx.t("inspector.field.promptTokens")} value={fmt().tokensExact(usage().prompt)} />
      <Field label={ctx.t("inspector.field.tokens")} value={fmt().tokensExact(props.row.tokens)} />
      <Field label={ctx.t("inspector.field.cost")} value={fmt().cost(props.row.cost)} />
      <Field label={ctx.t("inspector.field.model")} value={props.message.model.id} />
      <Show when={props.row.error} keyed>
        {(error) => <Field label={ctx.t("inspector.field.error")} value={error} />}
      </Show>
    </Section>
  )
}

function ToolDetails(props: { row: ToolRow; tool: ToolPart }) {
  const ctx = usePlugin<typeof definition>()
  const i18n = useI18n()
  const fmt = createMemo(() => createTrajectoryFormatter(i18n.locale()))
  /** 跑完或出错的工具才有输入和输出可看。 */
  const done = createMemo(() => {
    const state = props.tool.state
    return state.status === "completed" || state.status === "error" ? state : undefined
  })

  return (
    <>
      <Section title={ctx.t("inspector.overview")}>
        <Field label={ctx.t("inspector.field.tool")} value={props.row.name} />
        <Field label={ctx.t("inspector.field.status")} value={props.row.status} />
        <Field label={ctx.t("inspector.field.duration")} value={fmt().duration(props.row.duration)} />
      </Section>
      <Show when={done()} keyed>
        {(state) => (
          <>
            <Section title={ctx.t("inspector.input")}>
              <JsonBlock value={state.input} name="input.json" />
            </Section>
            <Show when={state.status === "completed" && state} keyed>
              {(completed) => (
                <Section title={ctx.t("inspector.output")}>
                  <JsonBlock value={completed.content} name="output.json" />
                </Section>
              )}
            </Show>
            <Show when={state.status === "error" && state} keyed>
              {(failed) => (
                <Section title={ctx.t("inspector.field.error")}>
                  <JsonBlock value={failed.error} name="error.json" />
                </Section>
              )}
            </Show>
          </>
        )}
      </Show>
    </>
  )
}

/** 每步用量表：已加载的每个步骤一行，最上面一行是合计。 */
function UsageTable(props: { rows: readonly StepUsage[] }) {
  const ctx = usePlugin<typeof definition>()
  const i18n = useI18n()
  const fmt = createMemo(() => createTrajectoryFormatter(i18n.locale()))
  const total = createMemo(() => summarizeUsage(props.rows))
  const cell = "px-1 py-0.5 text-right tabular-nums"

  return (
    <Section title={ctx.t("usage.title")}>
      <div class="text-12-regular text-text-weak">{ctx.plural("usage.steps", props.rows.length)}</div>
      <div class="overflow-x-auto" data-scrollable>
        <table class="w-full text-12-regular">
          <thead>
            <tr class="text-text-weak">
              <th class="px-1 py-0.5 text-left font-normal">{ctx.t("usage.column.time")}</th>
              <th class={`${cell} font-normal`}>{ctx.t("inspector.field.firstToken")}</th>
              <th class={`${cell} font-normal`}>{ctx.t("inspector.field.generation")}</th>
              <th class={`${cell} font-normal`}>{ctx.t("inspector.field.throughput")}</th>
              <th class={`${cell} font-normal`}>{ctx.t("inspector.field.cacheHit")}</th>
              <th class={`${cell} font-normal`}>{ctx.t("usage.column.output")}</th>
            </tr>
          </thead>
          <tbody>
            <tr class="border-y border-border-base text-text-strong">
              <td class="px-1 py-0.5">{ctx.t("usage.total")}</td>
              <td class={cell}>{fmt().duration(total().firstToken)}</td>
              <td class={cell}>{fmt().duration(total().generation)}</td>
              <td class={cell}>{fmt().perSecond(total().throughput)}</td>
              <td class={cell}>{fmt().rate(total().cacheHit)}</td>
              <td class={cell}>{fmt().tokensExact(total().output)}</td>
            </tr>
            <For each={props.rows}>
              {(row) => (
                <tr class="text-text-base">
                  <td class="px-1 py-0.5 font-mono text-text-weak">{fmt().time(row.created)}</td>
                  <td class={cell}>{fmt().duration(row.firstToken)}</td>
                  <td class={cell}>{fmt().duration(row.generation)}</td>
                  <td class={cell}>{fmt().perSecond(row.throughput)}</td>
                  <td class={cell}>{fmt().rate(row.cacheHit)}</td>
                  <td class={cell}>{fmt().tokensExact(row.output)}</td>
                </tr>
              )}
            </For>
          </tbody>
        </table>
      </div>
    </Section>
  )
}

/** 右侧的检查器：一行选中后在这里看概述、输入输出、原始 JSON 和这次请求发了什么；没选中时列每步用量。 */
export default function Inspector(props: {
  session: () => MountedSession
  row: Row | undefined
  recordsMissing: boolean
  onOpenContext: (messageID: string) => void
  onClose: () => void
}) {
  const ctx = usePlugin<typeof definition>()
  const i18n = useI18n()
  const fmt = createMemo(() => createTrajectoryFormatter(i18n.locale()))
  const data = () => props.session().server.data

  const message = createMemo(() => {
    const row = props.row
    const id = props.session().id
    if (!row || !("messageID" in row) || !row.messageID || !id) return undefined
    return data().session.message.get(id, row.messageID)
  })
  const assistant = createMemo(() => {
    const value = message()
    return value?.type === "assistant" ? value : undefined
  })
  const tool = createMemo(() => {
    const row = props.row
    const value = assistant()
    if (!row || row.kind !== "tool" || !value) return undefined
    return value.content.flatMap((part) => (isTool(part) && part.id === row.toolID ? [part] : []))[0]
  })
  const request = createMemo(() => {
    const row = props.row
    return row && "request" in row ? row.request : undefined
  })
  /** 带上类型收窄的视图，JSX 里不再回头判断行的种类。 */
  const stepView = createMemo(() => {
    const row = props.row
    const value = assistant()
    return row && isStep(row) && value ? { row, message: value } : undefined
  })
  const toolView = createMemo(() => {
    const row = props.row
    const value = tool()
    return row && isToolRow(row) && value ? { row, tool: value } : undefined
  })

  return (
    <div class="flex h-full min-w-0 flex-col border-l border-border-base bg-background-base">
      <div class="flex h-8 shrink-0 items-center justify-between gap-2 border-b border-border-base px-3">
        <div class="min-w-0 truncate text-12-medium text-text-strong">
          {props.row ? ("text" in props.row ? props.row.text || props.row.id : props.row.id) : ctx.t("inspector.empty")}
        </div>
        <Show when={props.row}>
          <button
            type="button"
            class="shrink-0 text-text-weak hover:text-text-strong"
            aria-label={ctx.t("inspector.close")}
            onClick={props.onClose}
          >
            <Icon name="close" />
          </button>
        </Show>
      </div>

      <Show when={!props.row}>
        <div class="min-h-0 flex-1 overflow-y-auto p-3" data-scrollable>
          <UsageTable rows={usageRows(data().session.message.list(props.session().id ?? ""))} />
        </div>
      </Show>

      <Show when={props.row} keyed>
        {(row) => (
          <div class="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3" data-scrollable>
            <Show when={stepView()} keyed>
              {(value) => <StepOverview row={value.row} message={value.message} />}
            </Show>
            <Show when={toolView()} keyed>
              {(value) => <ToolDetails row={value.row} tool={value.tool} />}
            </Show>
            <Show when={row.kind === "event" || row.kind === "system" ? row : undefined} keyed>
              {(value) => (
                <Section title={ctx.t("inspector.overview")}>
                  <Field label={ctx.t("inspector.field.time")} value={fmt().time(value.created)} />
                </Section>
              )}
            </Show>
            <Show when={props.row?.kind === "system" ? props.row : undefined} keyed>
              {(row) => <SystemDetails session={props.session} hash={row.hash} />}
            </Show>
            <Show when={request()} keyed>
              {(value) => <RequestSection session={props.session} request={value} />}
            </Show>
            <Show when={!request() && row.kind === "step"}>
              <div class="text-12-regular text-text-weak">
                {ctx.t(props.recordsMissing ? "tracker.missing" : "tracker.empty")}
              </div>
            </Show>
            <Show when={message()} keyed>
              {(value) => (
                <>
                  <Section title={ctx.t("inspector.raw")}>
                    <JsonBlock value={value} name={`${value.type}-${value.id}.json`} />
                  </Section>
                  <div>
                    <Button variant="outline" size="small" onClick={() => props.onOpenContext(value.id)}>
                      {ctx.t("inspector.openContext")}
                      <Icon name="arrow-right" />
                    </Button>
                  </div>
                </>
              )}
            </Show>
          </div>
        )}
      </Show>
    </div>
  )
}
