import { createMemo, createSignal, For, Match, Show, Switch, type JSX } from "solid-js"
import { checksum } from "@opencode/util/encode"
import type { SessionMessageAssistant, SessionMessageInfo } from "@opencode/client/promise"
import { Icon } from "@opt-harness/ui/icon"
import { Button } from "@opt-harness/ui/button"
import { useI18n } from "@opt-harness/ui/context/i18n"
import { Markdown } from "@opt-harness/session-ui/markdown"
import { File } from "@opt-harness/session-ui/file"
import { usePlugin, type ModelPriceRef, type MountedSession } from "@opencode/plugin/gui"
import type definition from "./index"
import { createTrajectoryFormatter } from "./format"
import { compactionKindKey, stepKind, type CompactionTrigger, type Row } from "./rows"
import { toolDefinition, type PromptInfo } from "./prompt"
import { MIN_GENERATION_MS, stepUsage, summarizeUsage, usageRows, type PriceLookup, type StepUsage } from "./usage"
import type { RowSection } from "./machine"

type StepRow = Extract<Row, { kind: "step" }>
/** 工具行和子调用行：字段相同，子调用行多带它所在的子会话。 */
type ToolRow = Extract<Row, { kind: "tool" | "subtool" }>
type TurnRow = Extract<Row, { kind: "turn" }>
type ContextRow = Extract<Row, { kind: "context" }>
type SystemRow = Extract<Row, { kind: "system" }>
type EventRow = Extract<Row, { kind: "event" }>
/** 消息行：概述里有「预览」这类正文页签的行。 */
type MessageRow = TurnRow | StepRow | ContextRow
type ToolPart = Extract<SessionMessageAssistant["content"][number], { type: "tool" }>
type Tokens = NonNullable<SessionMessageAssistant["tokens"]>

/** 一次选中：一行，或一步的那次请求。`summary` 行不会被选中。 */
type Selection =
  | { readonly kind: "message"; readonly row: MessageRow }
  | { readonly kind: "system"; readonly row: SystemRow }
  | { readonly kind: "tool"; readonly row: ToolRow }
  | { readonly kind: "compaction"; readonly row: EventRow }
  | { readonly kind: "event"; readonly row: EventRow }
  | { readonly kind: "request"; readonly row: StepRow }

export type InspectorProps = {
  session: () => MountedSession
  /** 选中的行；选中的是请求时，是那个步骤行。 */
  row: Row | undefined
  /** 选中行所属的轮次分区。 */
  section: RowSection | undefined
  /** 看的是这条记录，还是这一步的那次请求。 */
  view: "record" | "request"
  /** 官方接口给的当前提示词；还没读到或读失败时是 undefined。 */
  prompt: PromptInfo | undefined
  promptFailed: boolean
  /** 概述里的跳转链接：跳到某一行。 */
  onSelectRow: (id: string) => void
  onClose: () => void
  onOpenContext: (messageID: string) => void
  /** 把手上的 pointerdown：拖动改宽度的逻辑在外层，监听挂在把手元素上。 */
  onResizeStart?: (event: PointerEvent & { currentTarget: HTMLElement }) => void
  /** 把手上的双击：恢复默认宽度。 */
  onResizeReset?: () => void
}

type Translate = (key: string, params?: Record<string, string | number | boolean>) => string

function selectionOf(row: Row | undefined, view: InspectorProps["view"]): Selection | undefined {
  if (!row) return undefined
  if (view === "request") return row.kind === "step" ? { kind: "request", row } : undefined
  if (row.kind === "turn" || row.kind === "step" || row.kind === "context") return { kind: "message", row }
  if (row.kind === "system") return { kind: "system", row }
  if (row.kind === "tool" || row.kind === "subtool") return { kind: "tool", row }
  return row.kind === "event" ? (row.label === "compaction" ? { kind: "compaction", row } : { kind: "event", row }) : undefined
}

/** 选中项的稳定键：记录用行 id，请求用那个步骤行的 id。行对象在流式更新里会重建，键不会。 */
function selectionKey(props: InspectorProps): string {
  const selection = selectionOf(props.row, props.view)
  if (!selection) return ""
  return selection.kind === "request" ? `request/${selection.row.id}` : `row/${selection.row.id}`
}

// --- 种类标签 ---

const KIND_USER = {
  color: "var(--text-interactive-base)",
  background: "color-mix(in srgb, var(--text-interactive-base) 12%, transparent)",
} as const
const KIND_ASSISTANT = {
  color: "var(--icon-info-active)",
  background: "color-mix(in srgb, var(--icon-info-active) 14%, transparent)",
} as const
const KIND_TOOL = {
  color: "var(--icon-warning-active)",
  background: "color-mix(in srgb, var(--icon-warning-active) 16%, transparent)",
} as const
const KIND_CONTEXT = {
  color: "color-mix(in srgb, var(--icon-success-active) 68%, var(--text-base))",
  background: "color-mix(in srgb, var(--icon-success-active) 14%, transparent)",
} as const
/** 子调用：同一种警示色往弱文字色里掺，和账本里更淡的琥珀一致。 */
const KIND_SUBCALL = {
  color: "color-mix(in srgb, var(--icon-warning-active) 62%, var(--text-weak))",
  background: "color-mix(in srgb, var(--icon-warning-active) 9%, transparent)",
} as const
const KIND_REPLY = {
  color: "var(--trj-reply)",
  background: "color-mix(in srgb, var(--trj-reply) 12%, transparent)",
} as const
const KIND_NEUTRAL = { color: "var(--text-base)", background: "var(--background-weak)" } as const

/** 行的种类标签：文案和颜色都按行的种类来，和账本里的完全一样。 */
function kindOf(row: Row): { labelKey: string; color: string; background: string } {
  switch (row.kind) {
    case "turn":
      return { labelKey: "kind.user", ...KIND_USER }
    case "step":
      // 和账本里的写法对齐：只调了工具的是「工具」，有思考的是「思考」，只有正文的是「回复」。
      if (stepKind(row) === "tool") return { labelKey: "kind.tool", ...KIND_TOOL }
      return row.reasoning ? { labelKey: "kind.thinking", ...KIND_ASSISTANT } : { labelKey: "kind.reply", ...KIND_REPLY }
    case "tool":
      return { labelKey: "kind.tool", ...KIND_TOOL }
    case "subtool":
      return { labelKey: "kind.subtool", ...KIND_SUBCALL }
    case "context":
      return { labelKey: "kind.context", ...KIND_CONTEXT }
    case "system":
      return { labelKey: "kind.system", ...KIND_NEUTRAL }
    case "event":
      return row.label === "compaction"
        ? { labelKey: compactionKindKey(row.compaction), ...KIND_NEUTRAL }
        : { labelKey: "kind.event", ...KIND_NEUTRAL }
    default:
      return { labelKey: "kind.event", ...KIND_NEUTRAL }
  }
}

// --- 页签 ---

type TabID =
  | "summary"
  | "preview"
  | "raw"
  | "source"
  | "payload"
  | "result"
  | "schema"
  | "timing"
  | "options"
  | "usage"
  | "rawOutput"
  | "systemPrompt"
  | "tools"

type TabDef = { readonly id: TabID; readonly labelKey: string }

const TABS: Record<TabID, TabDef> = {
  summary: { id: "summary", labelKey: "tab.summary" },
  preview: { id: "preview", labelKey: "tab.preview" },
  raw: { id: "raw", labelKey: "tab.raw" },
  source: { id: "source", labelKey: "tab.source" },
  payload: { id: "payload", labelKey: "tab.payload" },
  result: { id: "result", labelKey: "tab.result" },
  schema: { id: "schema", labelKey: "tab.schema" },
  timing: { id: "timing", labelKey: "tab.timing" },
  options: { id: "options", labelKey: "tab.options" },
  usage: { id: "usage", labelKey: "tab.usage" },
  rawOutput: { id: "rawOutput", labelKey: "tab.rawOutput" },
  systemPrompt: { id: "systemPrompt", labelKey: "tab.systemPrompt" },
  tools: { id: "tools", labelKey: "tab.tools" },
}

/** 每种选中各有哪些页签，按顺序。 */
function tabList(selection: Selection): readonly TabDef[] {
  switch (selection.kind) {
    case "message": {
      const tabs = [TABS.summary, TABS.preview, TABS.raw]
      return selection.row.kind === "context" ? [...tabs, TABS.source] : tabs
    }
    case "system":
      return [TABS.summary, TABS.systemPrompt, TABS.tools]
    case "tool":
      return [TABS.summary, TABS.payload, TABS.result, TABS.schema, TABS.timing]
    case "request":
      return [TABS.summary, TABS.options, TABS.usage, TABS.timing]
    case "compaction":
      return [TABS.summary, TABS.rawOutput]
    case "event":
      return [TABS.summary]
  }
}

// --- 状态、计时、用量的纯换算 ---

type Status = "running" | "failed" | "completed"

/** 一条消息的状态：工具没跑完或助手消息没写完成时间就是运行中，有错误就是失败。 */
function statusOf(message: SessionMessageInfo | undefined): Status {
  if (!message) return "completed"
  if (message.type === "assistant") {
    if (message.error) return "failed"
    return message.time.completed !== undefined ? "completed" : "running"
  }
  if (message.type === "compaction") {
    return message.status === "failed" ? "failed" : message.status === "running" ? "running" : "completed"
  }
  if (message.type === "idle") return message.error ? "failed" : "completed"
  return "completed"
}

type AssistantTiming = {
  readonly duration: number | undefined
  readonly firstToken: number | undefined
  readonly replied: number | undefined
  readonly tokens: Tokens | undefined
}

/** 助手消息上的计时数：总时长、首 token 延迟、生成长度都从消息时间上算，和行上的数一致。 */
function timingOf(message: SessionMessageInfo | undefined): AssistantTiming | undefined {
  if (message?.type !== "assistant") return undefined
  const time = message.time
  return {
    duration:
      time.completed !== undefined || time.streamed !== undefined
        ? (time.completed ?? time.streamed!) - time.created
        : undefined,
    firstToken: time.firstToken !== undefined ? time.firstToken - time.created : undefined,
    replied: time.streamed !== undefined ? time.streamed - time.created : undefined,
    tokens: message.tokens,
  }
}

function stepTiming(row: StepRow, message: SessionMessageInfo | undefined): AssistantTiming {
  return { duration: row.duration, firstToken: row.firstToken, replied: row.replied, tokens: tokensOf(message) }
}

function tokensOf(message: SessionMessageInfo | undefined): Tokens | undefined {
  return message?.type === "assistant" ? message.tokens : undefined
}

/** 时长的统一写法：不到一秒给整数毫秒，否则给一位小数的秒。 */
function durationText(t: Translate, ms: number | undefined): string {
  if (ms === undefined) return t("timing.notAvailable")
  if (ms < 1_000) return t("unit.milliseconds", { value: Math.round(ms) })
  return t("unit.seconds", { value: (ms / 1_000).toFixed(1) })
}

/** 吞吐量：输出词元（含推理）除以生成秒数；没词元写明，生成太短（`MIN_GENERATION_MS`）也写明。 */
function throughputText(t: Translate, tokens: Tokens | undefined, generation: number | undefined): string {
  if (!tokens) return t("usage.notReported")
  if (generation === undefined || generation < MIN_GENERATION_MS) return t("timing.durationTooShort")
  return t("unit.tokensPerSecond", {
    value: ((tokens.output + tokens.reasoning) / (generation / 1_000)).toFixed(1),
  })
}

type UsageRow = { readonly label: string; readonly value: string; readonly indent?: boolean }

/**
 * 一次请求的用量清单：输入合计加缩进的缓存三项，输出合计加缩进的推理和内容；为 0 的缩进项不列。
 * 官方消息里 `output` 和 `reasoning` 是两个分开的数（DSH 的输出含推理），所以合计是两者相加、内容就是 `output`。
 */
function tokenUsageRows(tokens: Tokens, t: Translate): UsageRow[] {
  const rows: UsageRow[] = []
  const input = tokens.input + tokens.cache.read + tokens.cache.write
  rows.push({ label: t("usage.input"), value: t("unit.tokens", { value: input }) })
  if (tokens.cache.read !== 0) rows.push({ indent: true, label: t("usage.cached"), value: t("unit.tokens", { value: tokens.cache.read }) })
  if (tokens.cache.write !== 0) rows.push({ indent: true, label: t("usage.cacheCreated"), value: t("unit.tokens", { value: tokens.cache.write }) })
  if (tokens.input !== 0) rows.push({ indent: true, label: t("usage.other"), value: t("unit.tokens", { value: tokens.input }) })
  rows.push({ label: t("usage.output"), value: t("unit.tokens", { value: tokens.output + tokens.reasoning }) })
  if (tokens.reasoning !== 0) rows.push({ indent: true, label: t("usage.reasoning"), value: t("unit.tokens", { value: tokens.reasoning }) })
  if (tokens.output !== 0) rows.push({ indent: true, label: t("usage.content"), value: t("unit.tokens", { value: tokens.output }) })
  return rows
}

// --- 行、消息的小工具 ---

function messageRowOf(row: Row | undefined): MessageRow | undefined {
  return row && (row.kind === "turn" || row.kind === "step" || row.kind === "context") ? row : undefined
}
function stepRowOf(row: Row | undefined): StepRow | undefined {
  return row?.kind === "step" ? row : undefined
}
function toolRowOf(row: Row | undefined): ToolRow | undefined {
  return row?.kind === "tool" || row?.kind === "subtool" ? row : undefined
}
function contextRowOf(row: Row | undefined): ContextRow | undefined {
  return row?.kind === "context" ? row : undefined
}
function systemRowOf(row: Row | undefined): SystemRow | undefined {
  return row?.kind === "system" ? row : undefined
}
function compactionTriggerOf(row: Row | undefined): CompactionTrigger | undefined {
  return row?.kind === "event" && row.label === "compaction" ? row.compaction : undefined
}
function assistantOf(message: SessionMessageInfo | undefined): SessionMessageAssistant | undefined {
  return message?.type === "assistant" ? message : undefined
}

function toolPartOf(message: SessionMessageInfo | undefined, toolID: string): ToolPart | undefined {
  if (message?.type !== "assistant") return undefined
  return message.content.find((part): part is ToolPart => part.type === "tool" && part.id === toolID)
}

/** 内容片段里某一种片段的文字，拼成一段。 */
function contentText(content: readonly { type: string; text?: string }[] | undefined, type: string): string {
  return (content ?? [])
    .filter((part) => part.type === type && part.text)
    .map((part) => part.text ?? "")
    .join("\n")
}

/** 消息自己的 `text` 字段（用户、合成、系统消息都有）；别的形状给空。 */
function messageTextOf(message: SessionMessageInfo | undefined): string {
  const text = message && "text" in message ? message.text : undefined
  return typeof text === "string" ? text : ""
}

/** 位置一栏：轮次加步骤；轮次之外只有「轮次之间」。 */
function rowLocation(row: Row, section: RowSection | undefined, t: Translate): string {
  const turn = section?.turn ?? null
  if (turn === null) return t("row.gutter.between")
  const base = t("turn.title", { index: turn })
  return row.kind === "step" ? `${base} · ${t("group.step", { step: row.step })}` : base
}

/** 模型和变体写在一格：有变体时是 `glm-5.4 · low`，变体原样显示。 */
function modelLabel(model: { readonly id: string; readonly variant?: string | undefined } | undefined): string {
  if (!model) return ""
  return model.variant ? `${model.id} · ${model.variant}` : model.id
}

// --- 复用的积木 ---

/** 一段原文的只读显示，和「上下文」里的原始消息同一个组件。字符串原样显示，其余按 JSON 排版。 */
export function JsonBlock(props: { value: unknown; name: string }) {
  const file = createMemo(() => {
    const contents = typeof props.value === "string" ? props.value : JSON.stringify(props.value, null, 2)
    return { name: props.name, contents, cacheKey: checksum(contents) }
  })
  return <File mode="text" file={file()} overflow="wrap" class="select-text" />
}

/** 淡色说明文字：运行中、无内容、不可用这类一句话。 */
function NoteText(props: { children: JSX.Element }) {
  return <p class="select-text px-3.5 py-2 text-[13px] text-[var(--text-weak)]">{props.children}</p>
}

/** 链接样式的按钮：概述小节和「结果」的跳转入口。 */
function LinkButton(props: { children: JSX.Element; onClick: () => void }) {
  return (
    <button
      type="button"
      class="inline-flex cursor-pointer items-center border-0 bg-transparent p-0 text-[13px] text-[var(--text-base)] hover:text-[var(--text-strong)]"
      onClick={() => props.onClick()}
    >
      {props.children}
    </button>
  )
}

/** 两列清单：标签在左，值在右对齐、可选中文本。 */
function DetailList(props: { children: JSX.Element }) {
  return <dl class="m-0 flex flex-col py-2 text-[13px]">{props.children}</dl>
}

function DetailRow(props: { label: string; value: JSX.Element; indent?: boolean; danger?: boolean; weak?: boolean }) {
  return (
    <div class="grid min-h-[22px] grid-cols-[94px_minmax(0,1fr)] items-center px-3.5 py-1">
      <dt class={`min-w-0 text-[var(--text-weak)] ${props.indent ? "pl-3" : ""}`}>{props.label}</dt>
      <dd
        class={`m-0 min-w-0 truncate text-right select-text ${
          props.danger
            ? "text-[var(--icon-critical-base)]"
            : props.weak
              ? "text-[var(--text-weak)]"
              : "text-[var(--text-strong)]"
        }`}
      >
        {props.value}
      </dd>
    </div>
  )
}

/** 概述里的小节：标题是页签名，右边一个同名链接跳过去，内容限高可滚动。 */
function Section(props: { label: string; onOpen?: () => void; children: JSX.Element; contentClass?: string }) {
  return (
    <section class="flex min-h-6 flex-col overflow-hidden">
      <div class="flex h-6 flex-none items-end justify-between pb-[3px] pl-3.5 pr-3.5">
        <h3 class="m-0 text-[13px] leading-4 font-bold text-[var(--text-weak)] select-none">{props.label}</h3>
        <Show when={props.onOpen}>{(onOpen) => <LinkButton onClick={onOpen}>{props.label}</LinkButton>}</Show>
      </div>
      <div class={`min-h-0 overflow-y-auto ${props.contentClass ?? "max-h-80"}`} data-scrollable>
        {props.children}
      </div>
    </section>
  )
}

/** 种类标签：和账本里的完全一样的小彩签。 */
function KindTag(props: { labelKey: string; color: string; background: string }) {
  const ctx = usePlugin<typeof definition>()
  return (
    <span
      class="inline-flex h-[19px] flex-none items-center rounded-[2px] px-[5px] text-[10px] leading-4 font-[650] tracking-[0.035em]"
      style={{ color: props.color, background: props.background }}
    >
      {ctx.t(props.labelKey)}
    </span>
  )
}

/** 页签条：横向可滚但不显示滚动条，激活页签有强调色下划线。 */
function TabBar(props: { tabs: readonly TabDef[]; active: TabID; onSelect: (id: TabID) => void }) {
  const ctx = usePlugin<typeof definition>()
  return (
    <div
      role="tablist"
      class="flex h-[34px] w-full min-w-0 max-w-full flex-none items-stretch gap-px overflow-x-auto overflow-y-hidden border-b-[0.5px] border-[var(--border-weak-base)] px-2 whitespace-nowrap [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
    >
      <For each={props.tabs}>
        {(tab) => (
          <button
            type="button"
            role="tab"
            aria-selected={props.active === tab.id}
            class="relative flex-none cursor-pointer border-0 bg-transparent px-[9px] text-[13px] hover:bg-[var(--background-weak)] hover:text-[var(--text-strong)]"
            classList={{
              "text-[var(--text-interactive-base)]": props.active === tab.id,
              "text-[var(--text-weak)]": props.active !== tab.id,
            }}
            onClick={() => props.onSelect(tab.id)}
          >
            {ctx.t(tab.labelKey)}
            <Show when={props.active === tab.id}>
              <span
                aria-hidden="true"
                class="absolute inset-x-[9px] bottom-0 h-[2px] rounded-t-[1px] bg-[var(--text-interactive-base)]"
              />
            </Show>
          </button>
        )}
      </For>
    </div>
  )
}

/** 头的左半边：请求是圆点加「请求 #N」和位置，记录是种类标签加位置；系统行写「系统提示词」。 */
function HeaderTitle(props: { selection: Selection | undefined; section: RowSection | undefined }) {
  const ctx = usePlugin<typeof definition>()
  return (
    <Switch>
      <Match when={props.selection?.kind === "request" ? props.selection : undefined} keyed>
        {(selection) => (
          <>
            <span aria-hidden="true" class="h-[5px] w-[5px] flex-none rounded-full bg-[var(--text-base)]" />
            <span class="flex-none font-mono text-xs leading-4 font-medium">
              {ctx.t("request.label", { request: selection.row.requestNumber })}
            </span>
            <span class="min-w-0 truncate font-mono text-[11px] leading-4 text-[var(--text-weak)]">
              {rowLocation(selection.row, props.section, ctx.t)}
            </span>
          </>
        )}
      </Match>
      <Match when={props.selection} keyed>
        {(selection) => (
          <>
            <KindTag {...kindOf(selection.row)} />
            <span class="min-w-0 truncate font-mono text-[11px] leading-4 text-[var(--text-weak)]">
              {selection.kind === "system" ? ctx.t("row.system.first") : rowLocation(selection.row, props.section, ctx.t)}
            </span>
          </>
        )}
      </Match>
    </Switch>
  )
}

/** 开始时间：点一下在本地时间和 Unix 时间戳之间切换。 */
function StartedAt(props: { timestamp: number }) {
  const ctx = usePlugin<typeof definition>()
  const i18n = useI18n()
  const fmt = createMemo(() => createTrajectoryFormatter(i18n.locale()))
  const [unix, setUnix] = createSignal(false)
  return (
    <button
      type="button"
      class="cursor-pointer border-0 bg-transparent p-0 text-inherit select-text"
      style={{ font: "inherit" }}
      title={unix() ? ctx.t("timing.showLocalTime") : ctx.t("timing.showUnixTimestamp")}
      onClick={() => setUnix((current) => !current)}
    >
      {unix() ? (props.timestamp / 1_000).toFixed(3) : fmt().time(props.timestamp)}
    </button>
  )
}

/** 生成时长：回复结束减去首 token（等首 token 的时间不算生成）；两个时刻缺一个就没有。 */
function generationOf(timing: AssistantTiming): number | undefined {
  return timing.replied !== undefined && timing.firstToken !== undefined ? timing.replied - timing.firstToken : undefined
}

/** 助手（步骤、请求）的五行计时；没有对应消息时只剩开始时间。 */
function AssistantTimingRows(props: { created: number; timing: AssistantTiming | undefined }) {
  const ctx = usePlugin<typeof definition>()
  return (
    <DetailList>
      <DetailRow label={ctx.t("timing.started")} value={<StartedAt timestamp={props.created} />} />
      <Show when={props.timing} keyed>
        {(timing) => (
          <>
            <DetailRow label={ctx.t("timing.totalDuration")} value={durationText(ctx.t, timing.duration)} />
            <DetailRow label={ctx.t("timing.ttft")} value={durationText(ctx.t, timing.firstToken)} />
            <DetailRow label={ctx.t("timing.generation")} value={durationText(ctx.t, generationOf(timing))} />
            <DetailRow label={ctx.t("timing.throughput")} value={throughputText(ctx.t, timing.tokens, generationOf(timing))} />
          </>
        )}
      </Show>
    </DetailList>
  )
}

/** 工具的计时：三个时刻加执行时长。 */
function ToolTimingRows(props: { row: ToolRow }) {
  const ctx = usePlugin<typeof definition>()
  const i18n = useI18n()
  const fmt = createMemo(() => createTrajectoryFormatter(i18n.locale()))
  return (
    <DetailList>
      <DetailRow label={ctx.t("timing.created")} value={fmt().time(props.row.created)} />
      <DetailRow
        label={ctx.t("timing.ran")}
        value={props.row.ran !== undefined ? fmt().time(props.row.ran) : ctx.t("timing.notAvailable")}
      />
      <DetailRow
        label={ctx.t("timing.completed")}
        value={props.row.completed !== undefined ? fmt().time(props.row.completed) : ctx.t("timing.notAvailable")}
      />
      <DetailRow label={ctx.t("timing.duration")} value={durationText(ctx.t, props.row.duration)} />
    </DetailList>
  )
}

/** 助手消息的 Token 行：合计一行，推理和内容缩进在下面；没报告用量就写明。 */
function TokenRows(props: { message: SessionMessageInfo | undefined }) {
  const ctx = usePlugin<typeof definition>()
  return (
    <Show
      when={tokensOf(props.message)}
      keyed
      fallback={<DetailRow label={ctx.t("usage.tokens")} value={ctx.t("usage.notReported")} weak />}
    >
      {(tokens) => (
        <>
          {/* 官方消息的 `output` 不含推理：合计是两者相加，内容就是 `output`。 */}
          <DetailRow
            label={ctx.t("usage.tokens")}
            value={ctx.t("unit.tokens", { value: tokens.output + tokens.reasoning })}
          />
          <Show when={tokens.reasoning > 0}>
            <DetailRow indent label={ctx.t("usage.reasoning")} value={ctx.t("unit.tokens", { value: tokens.reasoning })} />
          </Show>
          <Show when={tokens.output > 0}>
            <DetailRow indent label={ctx.t("usage.content")} value={ctx.t("unit.tokens", { value: tokens.output })} />
          </Show>
        </>
      )}
    </Show>
  )
}

/** 一段 Markdown 正文；空文字不画。 */
function MarkdownText(props: { text: string }) {
  return (
    <Show when={props.text} keyed>
      {(text) => <Markdown text={text} cacheKey={checksum(text)} class="px-3.5 py-2 text-[13px]" />}
    </Show>
  )
}

/** 步骤的预览：先思考（有才列，右边标思考耗时），再正文。 */
function StepPreview(props: { message: SessionMessageAssistant | undefined; thinkingDuration?: number | undefined }) {
  const ctx = usePlugin<typeof definition>()
  const thinking = () => contentText(props.message?.content, "reasoning")
  const body = () => contentText(props.message?.content, "text")
  return (
    <div class="flex flex-col">
      <Show when={thinking()} keyed>
        {(text) => (
          <div class="flex flex-col">
            <div class="flex items-center gap-2 px-3.5 pt-2">
              <span class="text-[13px] font-bold text-[var(--text-strong)]">{ctx.t("record.thinking")}</span>
              <Show when={props.thinkingDuration} keyed>
                {(ms) => (
                  <span class="ml-auto shrink-0 rounded-[4px] bg-[var(--background-weak)] px-1.5 py-0.5 text-[10.5px] leading-[14px] font-medium text-[var(--text-weak)] tabular-nums">
                    {ctx.t("record.thinkingTime", {
                      duration: ctx.t("unit.seconds", { value: (ms / 1_000).toFixed(1) }),
                    })}
                  </span>
                )}
              </Show>
            </div>
            <MarkdownText text={text} />
          </div>
        )}
      </Show>
      <Show when={body()} keyed>
        {(text) => (
          <div class="flex flex-col">
            <Show when={thinking()}>
              <div class="px-3.5 pt-2 text-[13px] font-bold text-[var(--text-strong)]">{ctx.t("record.reply")}</div>
            </Show>
            <MarkdownText text={text} />
          </div>
        )}
      </Show>
    </div>
  )
}

/** 消息行的预览：用户和上下文是 Markdown，步骤先思考后正文。 */
function PreviewContent(props: { row: MessageRow; message: SessionMessageInfo | undefined }) {
  return (
    <Switch>
      <Match when={props.row?.kind === "step"}>
        <StepPreview
          message={assistantOf(props.message)}
          thinkingDuration={props.row.kind === "step" ? props.row.reasoningDuration : undefined}
        />
      </Match>
      <Match when={props.row.kind === "turn" || props.row.kind === "context"}>
        <MarkdownText text={messageTextOf(props.message)} />
      </Match>
    </Switch>
  )
}

// --- 原始内容 ---

type RawBlock = { readonly type: string; readonly value: unknown; readonly name: string }

/** 消息的内容逐块列出来：文字和思考给原文，工具给 state，用户消息的附件和技能也给块。 */
function rawBlocks(message: SessionMessageInfo | undefined): RawBlock[] {
  if (!message) return []
  const blocks: RawBlock[] = []
  if (message.type === "assistant") {
    for (const part of message.content) {
      if (part.type === "tool") blocks.push({ type: part.type, value: part.state, name: `${part.name}.json` })
      else blocks.push({ type: part.type, value: part.text, name: `${part.type}.txt` })
    }
    return blocks
  }
  if (message.type === "user") {
    if (message.text) blocks.push({ type: "text", value: message.text, name: "text.txt" })
    for (const file of message.files ?? []) {
      blocks.push({
        type: "file",
        value: { name: file.name, mime: file.mime, description: file.description },
        name: `${file.name ?? "file"}.json`,
      })
    }
    for (const skill of message.skills ?? []) {
      blocks.push({
        type: "skill",
        value: { name: skill.name, chars: (skill.text ?? "").length },
        name: `${skill.name}.json`,
      })
    }
  }
  return blocks
}

function RawBody(props: { message: SessionMessageInfo | undefined }) {
  const ctx = usePlugin<typeof definition>()
  const blocks = createMemo(() => rawBlocks(props.message))
  return (
    <div class="flex flex-col gap-2 px-2 pt-2 pb-3">
      <Show when={blocks().length > 0} fallback={<NoteText>{ctx.t("record.noContent")}</NoteText>}>
        <For each={blocks()}>
          {(block, index) => (
            <div>
              <div class="px-1.5 pb-1 text-[13px] font-bold text-[var(--text-weak)]">
                {ctx.t("record.block", { index: index() + 1, type: block.type })}
              </div>
              <JsonBlock value={block.value} name={block.name} />
            </div>
          )}
        </For>
      </Show>
    </div>
  )
}

// --- 来源 ---

function ContextSourceBody(props: {
  row: ContextRow
  message: SessionMessageInfo | undefined
  session: () => MountedSession
  onOpenContext: (messageID: string) => void
}) {
  const ctx = usePlugin<typeof definition>()
  const kind = createMemo(() => ctx.t(`row.context.${props.row.source}`))
  return (
    <div class="flex flex-col pb-3">
      <DetailList>
        <DetailRow
          label={ctx.t("details.source")}
          value={props.row.detail ? `${kind()} · ${props.row.detail}` : kind()}
        />
      </DetailList>
      <Section label={ctx.t("inspector.raw")}>
        <JsonBlock
          value={props.message}
          name={props.message ? `${props.message.type}-${props.message.id}.json` : "message.json"}
        />
      </Section>
      <div class="px-3.5 pt-1">
        <Button variant="outline" size="small" onClick={() => props.onOpenContext(props.row.messageID)}>
          {ctx.t("inspector.openContext")}
          <Icon name="arrow-right" />
        </Button>
      </div>
    </div>
  )
}

function SourceBody(props: {
  row: Row | undefined
  message: SessionMessageInfo | undefined
  session: () => MountedSession
  onOpenContext: (messageID: string) => void
}) {
  return (
    <Show when={contextRowOf(props.row)} keyed>
      {(row) => <ContextSourceBody row={row} message={props.message} session={props.session} onOpenContext={props.onOpenContext} />}
    </Show>
  )
}

// --- 工具的参数、结果、Schema ---

function PayloadList(props: { row: ToolRow; message: SessionMessageInfo | undefined }) {
  const ctx = usePlugin<typeof definition>()
  const part = createMemo(() => toolPartOf(props.message, props.row.toolID))
  const input = createMemo(() => {
    const state = part()?.state
    return state && state.status !== "streaming" && state.status !== "running" ? state.input : undefined
  })
  return (
    <Switch>
      <Match when={input()} keyed>
        {(value) => <JsonBlock value={value} name={`${props.row.name}.input.json`} />}
      </Match>
      <Match when={!part()}>
        <NoteText>{ctx.t("record.noContent")}</NoteText>
      </Match>
      <Match when={true}>
        <NoteText>{ctx.t("status.running")}</NoteText>
      </Match>
    </Switch>
  )
}

function ResultList(props: { row: ToolRow; message: SessionMessageInfo | undefined }) {
  const ctx = usePlugin<typeof definition>()
  const content = createMemo(() => {
    const state = toolPartOf(props.message, props.row.toolID)?.state
    return state?.status === "completed" ? state.content : undefined
  })
  const failure = createMemo(() => {
    const state = toolPartOf(props.message, props.row.toolID)?.state
    return state?.status === "error" ? state.error.message : undefined
  })
  return (
    <Switch>
      <Match when={content()} keyed>
        {(value) => <JsonBlock value={value} name="output.json" />}
      </Match>
      <Match when={failure()} keyed>
        {(text) => (
          <p class="select-text px-3.5 py-2 text-[13px] break-words whitespace-pre-wrap text-[var(--icon-critical-base)]">
            {text}
          </p>
        )}
      </Match>
      <Match when={true}>
        <NoteText>{ctx.t("status.running")}</NoteText>
      </Match>
    </Switch>
  )
}

/** 工具行的 Schema 页签：描述加参数定义，全部来自官方接口给的当前提示词。 */
function SchemaBody(props: { row: ToolRow; prompt: PromptInfo | undefined; promptFailed: boolean }) {
  const ctx = usePlugin<typeof definition>()
  return (
    <div class="pb-3">
      <Show
        when={props.prompt}
        keyed
        fallback={<NoteText>{ctx.t(props.promptFailed ? "prompt.failed" : "prompt.loading")}</NoteText>}
      >
        {(value) => (
          <Show
            when={toolDefinition(value, props.row.name)}
            keyed
            fallback={<NoteText>{ctx.t("record.schemaUnavailable")}</NoteText>}
          >
            {(tool) => (
              <div class="flex flex-col gap-2 pt-2">
                <Show when={tool.description}>
                  <p class="select-text px-1.5 text-[13px] break-words whitespace-pre-wrap text-[var(--text-base)]">
                    {tool.description}
                  </p>
                </Show>
                <Show when={tool.schema !== undefined} fallback={<NoteText>{ctx.t("record.schemaUnavailable")}</NoteText>}>
                  <JsonBlock value={tool.schema} name={`${props.row.name}.schema.json`} />
                </Show>
              </div>
            )}
          </Show>
        )}
      </Show>
    </div>
  )
}

// --- 请求的选项、用量 ---

/** 请求的「选项」页签：窗口、来源和当前模型，全部来自官方接口给的当前提示词。 */
function OptionsContent(props: { prompt: PromptInfo | undefined; promptFailed: boolean }) {
  const ctx = usePlugin<typeof definition>()
  const i18n = useI18n()
  const fmt = createMemo(() => createTrajectoryFormatter(i18n.locale()))
  return (
    <Show
      when={props.prompt}
      keyed
      fallback={<NoteText>{ctx.t(props.promptFailed ? "prompt.failed" : "prompt.loading")}</NoteText>}
    >
      {(value) => (
        <DetailList>
          <DetailRow label={ctx.t("details.model")} value={modelLabel(value.model)} />
          <DetailRow
            label={ctx.t("options.source")}
            value={ctx.t(value.source === "live" ? "options.source.live" : "options.source.estimated")}
          />
          <DetailRow
            label={ctx.t("options.window")}
            value={value.window.limit ? fmt().tokensExact(value.window.limit) : ctx.t("options.window.unknown")}
          />
          <DetailRow label={ctx.t("options.measured")} value={fmt().tokensExact(value.window.measured)} />
          <Show when={value.window.compactionTrigger !== undefined}>
            <DetailRow label={ctx.t("options.compactionTrigger")} value={fmt().tokensExact(value.window.compactionTrigger)} />
          </Show>
          <Show when={value.window.reserve !== undefined}>
            <DetailRow label={ctx.t("options.reserve")} value={fmt().tokensExact(value.window.reserve)} />
          </Show>
        </DetailList>
      )}
    </Show>
  )
}

/** 「本次请求」一组的清单：这条助手消息上报的词元，以及有实际或参考价时的单步费用。 */
function RequestUsageContent(props: { message: SessionMessageAssistant | undefined; priceOf: PriceLookup }) {
  const ctx = usePlugin<typeof definition>()
  const i18n = useI18n()
  const fmt = createMemo(() => createTrajectoryFormatter(i18n.locale()))
  const step = createMemo(() => (props.message ? stepUsage(props.message, props.priceOf) : undefined))
  const costText = createMemo(() => {
    const value = step()
    if (!value) return undefined
    if (value.costKind === "actual") return fmt().cost(value.cost)
    if (value.costKind === "reference") return ctx.t("usage.cost.reference", { amount: fmt().cost(value.cost) })
    return undefined
  })
  return (
    <Show when={props.message?.tokens} keyed fallback={<NoteText>{ctx.t("usage.notReported")}</NoteText>}>
      {(tokens) => (
        <DetailList>
          <For each={tokenUsageRows(tokens, ctx.t)}>
            {(row) => <DetailRow label={row.label} value={row.value} indent={row.indent} />}
          </For>
          <Show when={costText()} keyed>
            {(text) => <DetailRow label={ctx.t("usage.cost")} value={text} />}
          </Show>
        </DetailList>
      )}
    </Show>
  )
}

/** 「会话累计」一组的清单：只算到这次请求为止的已加载步骤合计。 */
function CumulativeUsageContent(props: { rows: readonly StepUsage[] }) {
  const ctx = usePlugin<typeof definition>()
  const i18n = useI18n()
  const fmt = createMemo(() => createTrajectoryFormatter(i18n.locale()))
  const summary = createMemo(() => (props.rows.length > 0 ? summarizeUsage(props.rows) : undefined))
  const prompt = createMemo(() => props.rows.reduce((sum, row) => sum + row.prompt, 0))
  const costText = createMemo(() => {
    const value = summary()
    if (!value) return undefined
    const total = value.actualCost + value.referenceCost
    if (value.hasReference) return ctx.t("usage.cost.reference", { amount: fmt().cost(total) })
    if (value.actualCost > 0) return fmt().cost(value.actualCost)
    return undefined
  })
  return (
    <Show when={summary()} keyed fallback={<NoteText>{ctx.t("usage.notReported")}</NoteText>}>
      {(value) => (
        <DetailList>
          <DetailRow label={ctx.t("usage.input")} value={ctx.t("unit.tokens", { value: prompt() })} />
          <DetailRow label={ctx.t("usage.output")} value={ctx.t("unit.tokens", { value: value.output })} />
          <Show when={costText()} keyed>
            {(text) => <DetailRow label={ctx.t("usage.cost")} value={text} />}
          </Show>
        </DetailList>
      )}
    </Show>
  )
}

function GroupHeading(props: { label: string }) {
  return (
    <h4 class="m-0 px-3.5 pt-2 pb-1 text-[13px] leading-4 font-bold text-[var(--text-weak)] select-none">{props.label}</h4>
  )
}

function UsageBody(props: { row: StepRow; message: SessionMessageInfo | undefined; session: () => MountedSession }) {
  const ctx = usePlugin<typeof definition>()
  const priceOf: PriceLookup = (model: ModelPriceRef) =>
    ctx.pricing.get(model, { server: props.session().server.id, directory: props.session().directory })
  const messages = createMemo(() => {
    const id = props.session().id
    return id ? props.session().server.data.session.message.list(id) : []
  })
  const allRows = createMemo(() => usageRows(messages(), priceOf))
  // 累计到这一步为止（含它）：这一步就是那次请求，它的助手消息创建之前的每一步都算进来。
  const cumulative = createMemo(() => {
    const upto = props.row.created
    return allRows().filter((row) => row.created <= upto)
  })
  return (
    <div class="flex flex-col pb-3">
      <GroupHeading label={ctx.t("usage.thisRequest")} />
      <RequestUsageContent message={assistantOf(props.message)} priceOf={priceOf} />
      <div class="pt-1">
        <GroupHeading label={ctx.t("usage.sessionCumulative")} />
        <CumulativeUsageContent rows={cumulative()} />
      </div>
      <div class="px-2 pt-1 pb-2">
        <UsageTable rows={allRows()} />
      </div>
    </div>
  )
}

// --- 原始输出（压缩） ---

function RawOutputBody(props: { message: SessionMessageInfo | undefined }) {
  const ctx = usePlugin<typeof definition>()
  const summary = createMemo(() => {
    const message = props.message
    return message?.type === "compaction" && message.status !== "failed" && message.summary ? message.summary : undefined
  })
  const failure = createMemo(() => {
    const message = props.message
    return message?.type === "compaction" && message.status === "failed" ? message.error.message : undefined
  })
  return (
    <div class="pb-3">
      <Show
        when={summary()}
        keyed
        fallback={
          <Show
            when={failure()}
            keyed
            fallback={<NoteText>{ctx.t("status.running")}</NoteText>}
          >
            {(text) => (
              <p class="select-text px-3.5 py-2 text-[13px] break-words whitespace-pre-wrap text-[var(--icon-critical-base)]">
                {text}
              </p>
            )}
          </Show>
        }
      >
        {(text) => <MarkdownText text={text} />}
      </Show>
    </div>
  )
}

// --- 概述 ---

/** 请求的概述：这条助手消息上的状态、模型、错误和重试，加选项、用量、计时三个小节。 */
function RequestSummary(props: {
  row: StepRow
  message: SessionMessageInfo | undefined
  session: () => MountedSession
  prompt: PromptInfo | undefined
  promptFailed: boolean
  onOpenTab: (id: TabID) => void
  onSelectRow: (id: string) => void
}) {
  const ctx = usePlugin<typeof definition>()
  const status = createMemo(() => statusOf(props.message))
  const timing = createMemo(() => timingOf(props.message))
  const assistant = createMemo(() => assistantOf(props.message))
  const error = createMemo(() => assistant()?.error?.message)
  const retry = createMemo(() => assistant()?.retry)
  const priceOf: PriceLookup = (model: ModelPriceRef) =>
    ctx.pricing.get(model, { server: props.session().server.id, directory: props.session().directory })
  return (
    <div class="flex flex-col pb-3">
      <DetailList>
        <DetailRow
          label={ctx.t("details.status")}
          value={ctx.t(`status.${status()}`)}
          danger={status() === "failed"}
        />
        <DetailRow label={ctx.t("details.provider")} value={assistant()?.model?.providerID ?? ""} />
        <DetailRow label={ctx.t("details.model")} value={modelLabel(assistant()?.model)} />
        <Show when={error()} keyed>
          {(text) => <DetailRow label={ctx.t("details.error")} value={text} danger />}
        </Show>
        <Show when={retry()} keyed>
          {(value) => (
            <DetailRow label={ctx.t("details.retry")} value={ctx.t("request.attempt", { attempt: value.attempt })} />
          )}
        </Show>
        <DetailRow
          label={ctx.t("details.result")}
          value={<LinkButton onClick={() => props.onSelectRow(props.row.id)}>{ctx.t("details.assistantMessage")}</LinkButton>}
        />
      </DetailList>
      <div class="flex flex-col gap-0.5">
        <Section label={ctx.t("tab.options")} onOpen={() => props.onOpenTab("options")}>
          <OptionsContent prompt={props.prompt} promptFailed={props.promptFailed} />
        </Section>
        <Section label={ctx.t("tab.usage")} onOpen={() => props.onOpenTab("usage")}>
          <RequestUsageContent message={assistant()} priceOf={priceOf} />
        </Section>
        <Section label={ctx.t("tab.timing")} onOpen={() => props.onOpenTab("timing")}>
          <AssistantTimingRows created={props.row.created} timing={timing()} />
        </Section>
      </div>
    </div>
  )
}

function RowSummary(props: {
  row: Row
  message: SessionMessageInfo | undefined
  prompt: PromptInfo | undefined
  promptFailed: boolean
  onOpenTab: (id: TabID) => void
}) {
  const ctx = usePlugin<typeof definition>()
  return (
    <div class="flex flex-col pb-3">
      <DetailList>
        <DetailRow
          label={ctx.t("details.status")}
          value={ctx.t(`status.${statusOf(props.message)}`)}
          danger={statusOf(props.message) === "failed"}
        />
        <Show when={compactionTriggerOf(props.row)} keyed>
          {(trigger) => (
            <DetailRow label={ctx.t("details.compactionTrigger")} value={ctx.t(`compaction.trigger.${trigger}`)} />
          )}
        </Show>
        <Show when={stepRowOf(props.row)}>
          <TokenRows message={props.message} />
        </Show>
      </DetailList>
      <div class="flex flex-col gap-0.5">
        <Show when={messageRowOf(props.row)} keyed>
          {(row) => (
            <Section label={ctx.t("tab.preview")} onOpen={() => props.onOpenTab("preview")}>
              <PreviewContent row={row} message={props.message} />
            </Section>
          )}
        </Show>
        <Show when={stepRowOf(props.row)} keyed>
          {(row) => (
            <Section label={ctx.t("tab.timing")} onOpen={() => props.onOpenTab("timing")}>
              <AssistantTimingRows created={row.created} timing={stepTiming(row, props.message)} />
            </Section>
          )}
        </Show>
        <Show when={toolRowOf(props.row)} keyed>
          {(row) => (
            <>
              <Section label={ctx.t("tab.payload")} onOpen={() => props.onOpenTab("payload")} contentClass="max-h-40">
                <PayloadList row={row} message={props.message} />
              </Section>
              <Section label={ctx.t("tab.result")} onOpen={() => props.onOpenTab("result")}>
                <ResultList row={row} message={props.message} />
              </Section>
              <Section label={ctx.t("tab.schema")} onOpen={() => props.onOpenTab("schema")}>
                <SchemaBody row={row} prompt={props.prompt} promptFailed={props.promptFailed} />
              </Section>
              <Section label={ctx.t("tab.timing")} onOpen={() => props.onOpenTab("timing")}>
                <ToolTimingRows row={row} />
              </Section>
            </>
          )}
        </Show>
      </div>
    </div>
  )
}

function SummaryBody(props: {
  row: Row | undefined
  view: InspectorProps["view"]
  message: SessionMessageInfo | undefined
  session: () => MountedSession
  prompt: PromptInfo | undefined
  promptFailed: boolean
  onOpenTab: (id: TabID) => void
  onSelectRow: (id: string) => void
}) {
  return (
    <Switch>
      <Match when={props.view === "request" ? stepRowOf(props.row) : undefined} keyed>
        {(row) => (
          <RequestSummary
            row={row}
            message={props.message}
            session={props.session}
            prompt={props.prompt}
            promptFailed={props.promptFailed}
            onOpenTab={props.onOpenTab}
            onSelectRow={props.onSelectRow}
          />
        )}
      </Match>
      <Match when={systemRowOf(props.row)}>
        <SystemSummary
          prompt={props.prompt}
          promptFailed={props.promptFailed}
          onOpenTab={props.onOpenTab}
        />
      </Match>
      <Match when={props.row} keyed>
        {(row) => (
          <RowSummary
            row={row}
            message={props.message}
            prompt={props.prompt}
            promptFailed={props.promptFailed}
            onOpenTab={props.onOpenTab}
          />
        )}
      </Match>
    </Switch>
  )
}

// --- 各页签的组装 ---

function TabBody(props: {
  row: Row | undefined
  view: InspectorProps["view"]
  message: SessionMessageInfo | undefined
  session: () => MountedSession
  prompt: PromptInfo | undefined
  promptFailed: boolean
  tab: TabID
  onOpenTab: (id: TabID) => void
  onSelectRow: (id: string) => void
  onOpenContext: (messageID: string) => void
}) {
  return (
    <Switch>
      <Match when={props.tab === "summary"}>
        <SummaryBody
          row={props.row}
          view={props.view}
          message={props.message}
          session={props.session}
          prompt={props.prompt}
          promptFailed={props.promptFailed}
          onOpenTab={props.onOpenTab}
          onSelectRow={props.onSelectRow}
        />
      </Match>
      <Match when={props.tab === "preview"}>
        <Show when={messageRowOf(props.row)} keyed>
          {(row) => (
            <div class="pb-3">
              <PreviewContent row={row} message={props.message} />
            </div>
          )}
        </Show>
      </Match>
      <Match when={props.tab === "raw"}>
        <RawBody message={props.message} />
      </Match>
      <Match when={props.tab === "source"}>
        <SourceBody row={props.row} message={props.message} session={props.session} onOpenContext={props.onOpenContext} />
      </Match>
      <Match when={props.tab === "payload"}>
        <Show when={toolRowOf(props.row)} keyed>
          {(row) => (
            <div class="pb-3">
              <PayloadList row={row} message={props.message} />
            </div>
          )}
        </Show>
      </Match>
      <Match when={props.tab === "result"}>
        <Show when={toolRowOf(props.row)} keyed>
          {(row) => (
            <div class="pb-3">
              <ResultList row={row} message={props.message} />
            </div>
          )}
        </Show>
      </Match>
      <Match when={props.tab === "schema"}>
        <Show when={toolRowOf(props.row)} keyed>
          {(row) => (
            <SchemaBody row={row} prompt={props.prompt} promptFailed={props.promptFailed} />
          )}
        </Show>
      </Match>
      <Match when={props.tab === "timing"}>
        <div class="pb-3">
          <Switch>
            <Match when={toolRowOf(props.row)} keyed>
              {(row) => <ToolTimingRows row={row} />}
            </Match>
            <Match when={stepRowOf(props.row)} keyed>
              {(row) => <AssistantTimingRows created={row.created} timing={stepTiming(row, props.message)} />}
            </Match>
          </Switch>
        </div>
      </Match>
      <Match when={props.tab === "options"}>
        <div class="pb-3">
          <OptionsContent prompt={props.prompt} promptFailed={props.promptFailed} />
        </div>
      </Match>
      <Match when={props.tab === "usage"}>
        <Show when={stepRowOf(props.row)} keyed>
          {(row) => <UsageBody row={row} message={props.message} session={props.session} />}
        </Show>
      </Match>
      <Match when={props.tab === "systemPrompt"}>
        <SystemPromptBody prompt={props.prompt} promptFailed={props.promptFailed} />
      </Match>
      <Match when={props.tab === "tools"}>
        <ToolsBody prompt={props.prompt} promptFailed={props.promptFailed} />
      </Match>
      <Match when={props.tab === "rawOutput"}>
        <RawOutputBody message={props.message} />
      </Match>
    </Switch>
  )
}

/**
 * 系统提示词行的概述：先说明这是服务端按当前配置生成的，再列当前模型、来源，和每段来源一行
 * （左边键，右边字数；有名字再写一行）。
 */
function SystemSummary(props: {
  prompt: PromptInfo | undefined
  promptFailed: boolean
  onOpenTab: (id: TabID) => void
}) {
  const ctx = usePlugin<typeof definition>()
  return (
    <div class="flex flex-col pb-3">
      <Show
        when={props.prompt}
        keyed
        fallback={<NoteText>{ctx.t(props.promptFailed ? "prompt.failed" : "prompt.loading")}</NoteText>}
      >
        {(value) => (
          <>
            <NoteText>{ctx.t("system.current")}</NoteText>
            <DetailList>
              <DetailRow label={ctx.t("details.model")} value={modelLabel(value.model)} />
              <DetailRow
                label={ctx.t("options.source")}
                value={ctx.t(value.source === "live" ? "options.source.live" : "options.source.estimated")}
              />
            </DetailList>
            <Section label={ctx.t("inspector.system")} onOpen={() => props.onOpenTab("systemPrompt")}>
              <For each={value.system}>
                {(source) => (
                  <div class="flex min-h-[22px] items-center justify-between gap-2 px-3.5 py-1">
                    <div class="min-w-0">
                      <div class="truncate font-mono text-[13px] text-[var(--text-strong)] select-text">{source.source}</div>
                      <Show when={source.label !== source.source}>
                        <div class="truncate text-[13px] text-[var(--text-weak)]">{source.label}</div>
                      </Show>
                    </div>
                    <span class="shrink-0 text-[13px] text-[var(--text-weak)]">
                      {ctx.plural("inspector.source.chars", source.chars)}
                    </span>
                  </div>
                )}
              </For>
            </Section>
          </>
        )}
      </Show>
    </div>
  )
}

/** 系统提示词页签：每段一个折叠块，展开是全文。 */
function SystemPromptBody(props: { prompt: PromptInfo | undefined; promptFailed: boolean }) {
  const ctx = usePlugin<typeof definition>()
  return (
    <div class="flex flex-col gap-2 px-2 pt-2 pb-3">
      <Show
        when={props.prompt}
        keyed
        fallback={<NoteText>{ctx.t(props.promptFailed ? "prompt.failed" : "prompt.loading")}</NoteText>}
      >
        {(value) => (
          <Show when={value.system.length > 0} fallback={<NoteText>{ctx.t("system.empty")}</NoteText>}>
            <For each={value.system}>
              {(source) => (
                <details class="rounded-md border border-border-base px-2 py-1">
                  <summary class="flex cursor-pointer list-none items-center justify-between gap-2 text-12-regular select-none [&::-webkit-details-marker]:hidden">
                    <span class="min-w-0 truncate font-mono text-text-strong">
                      {source.label}
                      <Show when={source.source !== source.label}>
                        <span class="text-text-weak">{" · "}{source.source}</span>
                      </Show>
                    </span>
                    <span class="shrink-0 text-text-weak">{ctx.plural("inspector.source.chars", source.chars)}</span>
                  </summary>
                  <div class="mt-2 max-h-80 overflow-y-auto" data-scrollable>
                    <Show when={source.text !== undefined} fallback={<NoteText>{ctx.t("record.noContent")}</NoteText>}>
                      <JsonBlock value={source.text} name={`${source.source.replaceAll("/", "-") || "prompt"}.md`} />
                    </Show>
                  </div>
                </details>
              )}
            </For>
          </Show>
        )}
      </Show>
    </div>
  )
}

/** 工具页签：每个工具一个折叠块，展开是描述和参数定义。 */
function ToolsBody(props: { prompt: PromptInfo | undefined; promptFailed: boolean }) {
  const ctx = usePlugin<typeof definition>()
  return (
    <div class="flex flex-col gap-2 px-2 pt-2 pb-3">
      <Show
        when={props.prompt}
        keyed
        fallback={<NoteText>{ctx.t(props.promptFailed ? "prompt.failed" : "prompt.loading")}</NoteText>}
      >
        {(value) => (
          <Show when={value.tools.length > 0} fallback={<NoteText>{ctx.t("tools.empty")}</NoteText>}>
            <For each={value.tools}>
              {(tool) => (
                <details class="rounded-md border border-border-base px-2 py-1">
                  <summary class="flex cursor-pointer list-none items-center justify-between gap-2 text-12-regular select-none [&::-webkit-details-marker]:hidden">
                    <span class="min-w-0 truncate font-mono text-text-strong">{tool.name}</span>
                    <span class="shrink-0 text-text-weak">{ctx.plural("inspector.source.chars", tool.chars)}</span>
                  </summary>
                  <div class="mt-2 flex flex-col gap-2">
                    <Show when={tool.description}>
                      <p class="select-text px-0.5 text-[13px] break-words whitespace-pre-wrap text-[var(--text-base)]">
                        {tool.description}
                      </p>
                    </Show>
                    <Show when={tool.schema !== undefined} fallback={<NoteText>{ctx.t("record.schemaUnavailable")}</NoteText>}>
                      <JsonBlock value={tool.schema} name={`${tool.name}.schema.json`} />
                    </Show>
                  </div>
                </details>
              )}
            </For>
          </Show>
        )}
      </Show>
    </div>
  )
}

/** 每步用量表：已加载的每个步骤一行，最上面一行是合计。 */
function UsageTable(props: { rows: readonly StepUsage[] }) {
  const ctx = usePlugin<typeof definition>()
  const i18n = useI18n()
  const fmt = createMemo(() => createTrajectoryFormatter(i18n.locale()))
  const total = createMemo(() => summarizeUsage(props.rows))
  const showCost = createMemo(() =>
    props.rows.some((row) => row.costKind === "actual" || row.costKind === "reference"),
  )
  const formatStepCost = (row: StepUsage): string => {
    if (row.costKind === "actual") return fmt().cost(row.cost)
    if (row.costKind === "reference") return ctx.t("usage.cost.reference", { amount: fmt().cost(row.cost) })
    return "—"
  }
  const formatTotalCost = (): string => {
    const value = total()
    const sum = value.actualCost + value.referenceCost
    if (value.hasReference) return ctx.t("usage.cost.reference", { amount: fmt().cost(sum) })
    if (value.actualCost > 0) return fmt().cost(value.actualCost)
    return "—"
  }
  const cell = "whitespace-nowrap px-1 py-0.5 text-right tabular-nums"

  return (
    <Section label={ctx.t("usage.title")}>
      <div class="text-12-regular text-text-weak">{ctx.plural("usage.steps", props.rows.length)}</div>
      {/* 窄的检查器里整张表横向滚动，表头和数值都不折行。 */}
      <div class="overflow-x-auto" data-scrollable>
        <table class="text-12-regular">
          <thead>
            <tr class="text-text-weak">
              <th class="px-1 py-0.5 text-left font-normal whitespace-nowrap">{ctx.t("usage.column.time")}</th>
              <th class={`${cell} font-normal`}>{ctx.t("inspector.field.firstToken")}</th>
              <th class={`${cell} font-normal`}>{ctx.t("inspector.field.generation")}</th>
              <th class={`${cell} font-normal`}>{ctx.t("inspector.field.throughput")}</th>
              <th class={`${cell} font-normal`}>{ctx.t("inspector.field.cacheHit")}</th>
              <th class={`${cell} font-normal`}>{ctx.t("usage.column.output")}</th>
              <Show when={showCost()}>
                <th class={`${cell} font-normal`}>{ctx.t("usage.column.cost")}</th>
              </Show>
            </tr>
          </thead>
          <tbody>
            <tr class="border-y border-border-base text-text-strong">
              <td class="px-1 py-0.5 whitespace-nowrap">{ctx.t("usage.total")}</td>
              <td class={cell}>{fmt().duration(total().firstToken)}</td>
              <td class={cell}>{fmt().duration(total().generation)}</td>
              <td class={cell}>{fmt().perSecond(total().throughput)}</td>
              <td class={cell}>{fmt().rate(total().cacheHit)}</td>
              <td class={cell}>{fmt().tokensExact(total().output)}</td>
              <Show when={showCost()}>
                <td class={cell}>{formatTotalCost()}</td>
              </Show>
            </tr>
            <For each={props.rows}>
              {(row) => (
                <tr class="text-text-base">
                  <td class="px-1 py-0.5 font-mono text-text-weak whitespace-nowrap">{fmt().time(row.created)}</td>
                  <td class={cell}>{fmt().duration(row.firstToken)}</td>
                  <td class={cell}>{fmt().duration(row.generation)}</td>
                  <td class={cell}>{fmt().perSecond(row.throughput)}</td>
                  <td class={cell}>{fmt().rate(row.cacheHit)}</td>
                  <td class={cell}>{fmt().tokensExact(row.output)}</td>
                  <Show when={showCost()}>
                    <td class={cell}>{formatStepCost(row)}</td>
                  </Show>
                </tr>
              )}
            </For>
          </tbody>
        </table>
      </div>
    </Section>
  )
}

/** 一次选中（一行或一步的请求）对应的一个检查器实例；页签状态在这里，换选中就整个重建。 */
function SelectedInspector(props: InspectorProps & { readonly selectionKey: string }) {
  const ctx = usePlugin<typeof definition>()
  const [active, setActive] = createSignal<TabID>("summary")
  const data = () => props.session().server.data
  const selection = createMemo(() => selectionOf(props.row, props.view))
  const tabs = createMemo(() => {
    const value = selection()
    return value ? tabList(value) : []
  })
  const message = createMemo<SessionMessageInfo | undefined>(() => {
    const row = props.row
    if (!row || !("messageID" in row)) return undefined
    // 子调用行的消息在它的子会话里，不在当前会话里。
    const sessionID = "sessionID" in row ? row.sessionID : props.session().id
    return sessionID ? data().session.message.get(sessionID, row.messageID) : undefined
  })
  const openTab = (id: TabID) => setActive(id)

  return (
    <div class="relative flex min-h-0 flex-none flex-col border-l-[0.5px] border-[var(--border-weak-base)] bg-[var(--background-base)]">
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={ctx.t("details.resize")}
        class="absolute inset-y-0 -left-1 z-[6] w-2 cursor-col-resize border-0 bg-transparent p-0 touch-none select-none"
        onPointerDown={(event) => props.onResizeStart?.(event)}
        onDblClick={() => props.onResizeReset?.()}
      />
      <div class="flex h-[42px] flex-none items-center justify-between border-b-[0.5px] border-[var(--border-weak-base)] pr-2 pl-3">
        <HeaderTitle selection={selection()} section={props.section} />
        <button
          type="button"
          aria-label={ctx.t("inspector.close")}
          class="inline-flex h-7 w-7 flex-none cursor-pointer items-center justify-center border-0 bg-transparent p-0 text-[var(--text-base)] hover:bg-[var(--background-weak)] hover:text-[var(--text-strong)]"
          onClick={() => props.onClose()}
        >
          <span aria-hidden="true" class="text-[18px] leading-[18px]">
            ×
          </span>
        </button>
      </div>
      <TabBar tabs={tabs()} active={active()} onSelect={openTab} />
      <div class="min-h-0 flex-1 overflow-x-hidden overflow-y-auto" data-scrollable>
        <TabBody
          row={props.row}
          view={props.view}
          message={message()}
          session={props.session}
          prompt={props.prompt}
          promptFailed={props.promptFailed}
          tab={active()}
          onOpenTab={openTab}
          onSelectRow={props.onSelectRow}
          onOpenContext={props.onOpenContext}
        />
      </div>
    </div>
  )
}

/** 轨迹页右侧的检查器：页签式的详情面板，看选中的记录或请求；没选中时什么都不画。 */
export default function Inspector(props: InspectorProps): JSX.Element {
  return (
    <Show when={selectionKey(props)} keyed>
      {(key) => <SelectedInspector selectionKey={key} {...props} />}
    </Show>
  )
}
