import { createMemo, createSignal, For, Show, type JSX } from "solid-js"
import { Icon } from "@opt-harness/ui/icon"
import { useI18n } from "@opt-harness/ui/context/i18n"
import { createLatest, usePlugin, type MountedSession } from "@opencode/plugin/gui"
import type {
  SessionContextUsageBucketID,
  SessionContextUsageBucketItem,
  SessionContextUsageInfo,
  SessionContextUsageItemRef,
  SessionContextUsageRawPart,
} from "@opencode/client/promise"
import type definition from "./index"
import { createTrajectoryFormatter } from "./format"
import {
  bucketLabelKey,
  cacheView,
  composition,
  rawPartsFor,
  stepRows,
  stepTotals,
  windowView,
  type StepRow,
} from "./context"
import { loadedMessages } from "./tracker"

/** 每个桶只带最靠前的这些项；展开后够看清大头，又不把默认请求撑大。 */
const TOP_ITEMS = 12
/** 堆叠条和圆点用的颜色，按桶固定，不随排序变。 */
const BUCKET_SWATCH: Record<SessionContextUsageBucketID, string> = {
  baseline: "bg-zinc-400",
  agents_global: "bg-sky-500",
  agents_local: "bg-cyan-500",
  skills: "bg-violet-500",
  mcp: "bg-fuchsia-500",
  cm_catalog: "bg-purple-500",
  notices: "bg-amber-500",
  chat: "bg-indigo-500",
  files: "bg-emerald-500",
  codemode: "bg-teal-500",
  agents: "bg-blue-500",
  shell: "bg-orange-500",
  media: "bg-pink-500",
  reasoning: "bg-rose-500",
  compaction: "bg-slate-500",
}

function Swatch(props: { id: SessionContextUsageBucketID }) {
  return <span class={`h-2 w-2 shrink-0 rounded-sm ${BUCKET_SWATCH[props.id]}`} />
}

function Stat(props: { label: string; value: JSX.Element }) {
  return (
    <div class="flex min-w-0 flex-col gap-0.5">
      <div class="truncate text-11-regular text-text-weak">{props.label}</div>
      <div class="truncate text-12-medium text-text-strong tabular-nums">{props.value}</div>
    </div>
  )
}

function Section(props: { title: string; aside?: JSX.Element; children: JSX.Element }) {
  return (
    <section class="flex flex-col gap-2">
      <div class="flex items-baseline justify-between gap-2">
        <h3 class="text-12-medium text-text-strong">{props.title}</h3>
        {props.aside}
      </div>
      {props.children}
    </section>
  )
}

/**
 * 上下文占用：服务端 v2.4.6 的实验端点给出的窗口、桶、缓存、媒体和每步增量。
 * 只读展示，不改会话；打开时读一次，之后新消息或手动刷新再读。
 */
export default function ContextView(props: { session: () => MountedSession }) {
  const ctx = usePlugin<typeof definition>()
  const [refresh, setRefresh] = createSignal(0)
  /** 哪个桶展开着；同时只展开一个，表不至于太长。 */
  const [expanded, setExpanded] = createSignal<SessionContextUsageBucketID>()
  /** 正在看哪一项的原文；一项一个组件，关掉就卸载、取消请求。 */
  const [text, setText] = createSignal<{ readonly key: string; readonly item: SessionContextUsageBucketItem }>()

  const client = () => props.session().server.client
  // 换会话、来了新消息、最后一步流完、或按下刷新时重读。`latest` 在重读期间保留上一次的数据，表不闪。
  // 只看最后一行的 id 不够：助手消息在开始时就有了 id，流完才更新 `streamed` / `completed`。
  const revision = () => {
    const last = loadedMessages(props.session()).at(-1)
    if (!last) return ""
    return last.type === "assistant" ? `${last.id}:${last.time.streamed ?? ""}:${last.time.completed ?? ""}` : last.id
  }
  const usage = createLatest(
    () => `${props.session().id ?? ""}\u0000${revision()}\u0000${refresh()}`,
    (_key, signal) => {
      const id = props.session().id
      if (!id) return Promise.resolve(undefined)
      return client().experimental.session.contextUsage({ sessionID: id, topItems: TOP_ITEMS }, { signal })
    },
  )
  /** 上一个会话的数据在切换后还留在 `latest` 里，只有同一个会话的才显示。 */
  const info = createMemo(() => {
    const value = usage.latest
    return value && value.sessionID === props.session().id ? value : undefined
  })

  const load = () => (
    <div role="status" class="flex flex-col items-center gap-2 px-3 py-10 text-center">
      <div class="text-12-regular text-text-weak">{ctx.t("context.loading")}</div>
    </div>
  )

  const failure = () => (
    <div role="status" class="flex flex-col items-center gap-3 px-3 py-10 text-center">
      <div class="text-12-regular text-text-weak">{ctx.t("context.failed")}</div>
      <button
        type="button"
        class="flex h-6 items-center gap-1 rounded-md border border-border-base px-2 text-11-medium hover:bg-background-weak"
        onClick={() => setRefresh((value) => value + 1)}
      >
        <Icon name="refresh" />
        {ctx.t("context.retry")}
      </button>
    </div>
  )

  return (
    <div class="flex min-h-0 flex-1 flex-col">
      <div class="flex h-7 shrink-0 items-center gap-2 border-b border-border-base px-3 text-11-regular text-text-weak">
        <Show when={info()} keyed>
          {(value) => <span>{ctx.t("context.through", { seq: value.throughSeq })}</span>}
        </Show>
        <Show when={info()}>
          {(value) => (
            <span class="min-w-0 truncate">
              · {ctx.t(value().prompt.source === "live" ? "context.prompt.live" : "context.prompt.estimated")}
            </span>
          )}
        </Show>
        <button
          type="button"
          aria-label={ctx.t("context.refresh")}
          title={ctx.t("context.refresh")}
          disabled={usage.loading}
          aria-busy={usage.loading}
          class="ml-auto flex h-5 items-center gap-1 rounded-sm px-1.5 hover:bg-background-weak hover:text-text-strong disabled:opacity-40 disabled:hover:bg-transparent"
          onClick={() => setRefresh((value) => value + 1)}
        >
          <Icon name="refresh" />
        </button>
      </div>
      <div class="min-h-0 flex-1 overflow-y-auto p-3" data-scrollable>
        <Show when={info()} fallback={usage.error ? failure() : load()}>
          {(value) => (
            <div class="flex flex-col gap-5">
              <Show when={usage.error}>
                <div class="flex items-center justify-between gap-2 rounded-md border border-border-base bg-background-weak px-3 py-1.5 text-11-regular text-text-weak">
                  <span>{ctx.t("context.failed")}</span>
                  <button
                    type="button"
                    class="flex h-5 items-center gap-1 rounded-sm px-1 hover:bg-background-strong hover:text-text-strong"
                    onClick={() => setRefresh((count) => count + 1)}
                  >
                    <Icon name="refresh" />
                    {ctx.t("context.retry")}
                  </button>
                </div>
              </Show>
              <WindowCard info={value()} />
              <div class="flex flex-wrap gap-3">
                <CacheCard info={value()} />
                <MediaCard info={value()} />
              </div>
              <CompositionCard
                info={value()}
                expanded={expanded}
                onExpand={(id) => setExpanded(expanded() === id ? undefined : id)}
                text={text}
                onText={(key, item) => setText(text()?.key === key ? undefined : { key, item })}
                session={props.session}
              />
              <StepsCard steps={stepRows(value().steps)} />
            </div>
          )}
        </Show>
      </div>
    </div>
  )
}

function WindowCard(props: { info: SessionContextUsageInfo }) {
  const ctx = usePlugin<typeof definition>()
  const i18n = useI18n()
  const fmt = createMemo(() => createTrajectoryFormatter(i18n.locale()))
  const view = createMemo(() => windowView(props.info))
  const used = createMemo(() => {
    const ratio = view().ratio
    return ratio === undefined ? undefined : Math.min(ratio, 1)
  })
  const overLimit = createMemo(() => {
    const ratio = view().ratio
    return ratio !== undefined && ratio > 1
  })
  const trigger = createMemo(() => {
    const ratio = view().triggerRatio
    return ratio !== undefined && ratio > 0 && ratio < 1 ? ratio : undefined
  })

  return (
    <section class="flex flex-col gap-2 rounded-md border border-border-base p-3">
      <div class="flex items-baseline justify-between gap-2">
        <h3 class="text-12-medium text-text-strong">{ctx.t("context.window.title")}</h3>
        <span class="min-w-0 truncate text-11-regular text-text-weak">
          <Show when={view().model}>
            {(model) => `${ctx.t("context.window.model")} · ${model().providerID}/${model().id}`}
          </Show>
        </span>
      </div>
      <div class="flex items-baseline gap-2">
        <span class="text-20-medium text-text-strong tabular-nums">{fmt().tokensExact(view().measured)}</span>
        <span class="text-12-regular text-text-weak">
          <Show when={view().limit > 0} fallback={ctx.t("context.window.noLimit")}>
            {ctx.t("context.window.ofLimit", { limit: fmt().tokensExact(view().limit) })}
          </Show>
        </span>
        <Show when={view().percent !== undefined}>
          <span class="ml-auto text-12-medium text-text-strong tabular-nums">{view().percent}%</span>
        </Show>
      </div>
      <Show when={used()} keyed>
        {(share) => (
          <div class="relative h-2.5 overflow-hidden rounded-full bg-background-strong">
            <div
              class={`h-full rounded-full ${overLimit() ? "bg-red-500" : "bg-text-strong"}`}
              style={{ width: `${share * 100}%` }}
            />
            <Show when={trigger()} keyed>
              {(position) => (
                <div class="absolute inset-y-0 w-px bg-text-strong/60" style={{ left: `${position * 100}%` }} />
              )}
            </Show>
          </div>
        )}
      </Show>
      <div class="grid grid-cols-2 gap-x-3 gap-y-2">
        <Stat label={ctx.t("context.window.estimated")} value={fmt().tokensExact(view().estimatedTotal)} />
        <Stat label={ctx.t("context.window.lastOutput")} value={fmt().tokensExact(view().lastOutput)} />
        <Stat label={ctx.t("context.window.lastReasoning")} value={fmt().tokensExact(view().lastReasoning)} />
        <Show when={view().trigger !== undefined}>
          <Stat
            label={ctx.t("context.window.trigger", { tokens: fmt().tokensExact(view().trigger) })}
            value={fmt().rate(view().triggerRatio)}
          />
        </Show>
        <Show when={view().reserve !== undefined}>
          <Stat label={ctx.t("context.window.reserve")} value={fmt().tokensExact(view().reserve)} />
        </Show>
        <Stat
          label={ctx.t("context.window.compactions")}
          value={
            view().compacted
              ? ctx.plural("context.window.compacted", view().compactionCount)
              : ctx.t("context.window.notCompacted")
          }
        />
      </div>
    </section>
  )
}

function CacheCard(props: { info: SessionContextUsageInfo }) {
  const ctx = usePlugin<typeof definition>()
  const i18n = useI18n()
  const fmt = createMemo(() => createTrajectoryFormatter(i18n.locale()))
  const cache = createMemo(() => cacheView(props.info.cache))

  return (
    <div class="flex min-w-[200px] flex-1 flex-col gap-2 rounded-md border border-border-base p-3">
      <h3 class="text-12-medium text-text-strong">{ctx.t("context.cache.title")}</h3>
      <div class="grid grid-cols-2 gap-x-3 gap-y-2">
        <Stat label={ctx.t("context.cache.hit")} value={fmt().rate(cache().hit)} />
        <Stat label={ctx.t("context.cache.misses")} value={fmt().tokensExact(cache().misses)} />
        <Stat label={ctx.t("context.cache.input")} value={fmt().tokensExact(cache().input)} />
        <Stat label={ctx.t("context.cache.read")} value={fmt().tokensExact(cache().read)} />
        <Stat label={ctx.t("context.cache.write")} value={fmt().tokensExact(cache().write)} />
      </div>
    </div>
  )
}

function MediaCard(props: { info: SessionContextUsageInfo }) {
  const ctx = usePlugin<typeof definition>()
  const i18n = useI18n()
  const fmt = createMemo(() => createTrajectoryFormatter(i18n.locale()))

  return (
    <div class="flex min-w-[200px] flex-1 flex-col gap-2 rounded-md border border-border-base p-3">
      <h3 class="text-12-medium text-text-strong">{ctx.t("context.media.title")}</h3>
      <div class="grid grid-cols-2 gap-x-3 gap-y-2">
        <Stat label={ctx.t("context.media.bytes")} value={fmt().bytes(props.info.media.bytes)} />
        <Stat label={ctx.t("context.media.attachments")} value={fmt().tokensExact(props.info.media.count)} />
      </div>
      <Show when={props.info.media.dims?.length}>
        <div class="flex flex-wrap gap-1">
          <For each={props.info.media.dims ?? []}>
            {(dim) => (
              <span class="rounded-sm bg-background-weak px-1 text-11-regular text-text-weak">
                {dim.width}×{dim.height} · {dim.mime}
              </span>
            )}
          </For>
        </div>
      </Show>
    </div>
  )
}

function CompositionCard(props: {
  info: SessionContextUsageInfo
  expanded: () => SessionContextUsageBucketID | undefined
  onExpand: (id: SessionContextUsageBucketID) => void
  text: () => { readonly key: string; readonly item: SessionContextUsageBucketItem } | undefined
  onText: (key: string, item: SessionContextUsageBucketItem) => void
  session: () => MountedSession
}) {
  const ctx = usePlugin<typeof definition>()
  const i18n = useI18n()
  const fmt = createMemo(() => createTrajectoryFormatter(i18n.locale()))
  const view = createMemo(() => composition(props.info))

  return (
    <Section
      title={ctx.t("context.composition.title")}
      aside={<span class="text-11-regular text-text-weak">{fmt().tokensExact(view().total)}</span>}
    >
      <Show
        when={view().rows.length > 0}
        fallback={<div class="text-12-regular text-text-weak">{ctx.t("context.composition.empty")}</div>}
      >
        <div class="flex h-2.5 overflow-hidden rounded-full bg-background-strong">
          <For each={view().rows}>
            {(row) => (
              <div
                class={BUCKET_SWATCH[row.id]}
                style={{ width: `${(row.share ?? 0) * 100}%` }}
                title={`${ctx.t(bucketLabelKey(row.id))} · ${fmt().tokensExact(row.tokens)}`}
              />
            )}
          </For>
          <Show when={view().unmeasured > 0}>
            <div
              class="bg-text-weak/20"
              style={{ width: `${(view().unmeasured / view().total) * 100}%` }}
              title={`${ctx.t("context.composition.unmeasured")} · ${fmt().tokensExact(view().unmeasured)}`}
            />
          </Show>
        </div>
        <div class="flex flex-col">
          <div class="flex items-center gap-2 border-b border-border-base py-1 text-11-regular text-text-weak">
            <span class="w-4" />
            <span class="min-w-0 flex-1">{ctx.t("context.composition.source")}</span>
            <span class="w-16 text-right">{ctx.t("context.composition.tokens")}</span>
            <span class="w-12 text-right">{ctx.t("context.composition.share")}</span>
            <span class="w-8 text-right">{ctx.t("context.composition.count")}</span>
          </div>
          <For each={view().rows}>
            {(row) => {
              const open = () => props.expanded() === row.id
              return (
                <div class="border-b border-border-base last:border-b-0">
                  <button
                    type="button"
                    aria-expanded={open()}
                    disabled={row.items.length === 0}
                    class="flex w-full items-center gap-2 py-1.5 text-left text-12-regular hover:bg-background-weak disabled:hover:bg-transparent"
                    onClick={() => props.onExpand(row.id)}
                  >
                    <span class="flex w-4 justify-center text-text-weak">
                      <Show when={row.items.length > 0}>
                        <Icon name={open() ? "chevron-down" : "chevron-right"} />
                      </Show>
                    </span>
                    <Swatch id={row.id} />
                    <span class="min-w-0 flex-1 truncate text-text-base">{ctx.t(bucketLabelKey(row.id))}</span>
                    <span class="w-16 text-right text-text-strong tabular-nums">{fmt().tokens(row.tokens)}</span>
                    <span class="w-12 text-right text-text-weak tabular-nums">{fmt().rate(row.share)}</span>
                    <span class="w-8 text-right text-text-weak tabular-nums">{row.count}</span>
                  </button>
                  <Show when={open()}>
                    <div class="flex flex-col gap-0.5 pb-2 pl-6">
                      <Show
                        when={row.items.length > 0}
                        fallback={<div class="py-1 text-11-regular text-text-weak">—</div>}
                      >
                        <For each={row.items}>
                          {(item) => {
                            const key = `${row.id}/${item.id}`
                            return (
                              <div class="flex flex-col">
                                <div class="flex items-center gap-2 py-0.5 text-11-regular">
                                  <span class="min-w-0 flex-1 truncate text-text-base">{item.label}</span>
                                  <span class="shrink-0 text-text-weak tabular-nums">{fmt().tokens(item.tokens)}</span>
                                  <span class="w-16 shrink-0 text-right text-text-weak tabular-nums">
                                    {ctx.plural("context.item.chars", item.chars)}
                                  </span>
                                  <button
                                    type="button"
                                    class="flex h-5 shrink-0 items-center gap-1 rounded-sm px-1 text-11-regular text-text-weak hover:bg-background-weak hover:text-text-strong"
                                    onClick={() => props.onText(key, item)}
                                  >
                                    {ctx.t(
                                      props.text()?.key === key ? "context.item.hideText" : "context.item.showText",
                                    )}
                                  </button>
                                </div>
                                <Show when={props.text()?.key === key && props.text()?.item.id === item.id}>
                                  <RawText session={props.session} item={item} />
                                </Show>
                              </div>
                            )
                          }}
                        </For>
                      </Show>
                    </div>
                  </Show>
                </div>
              )
            }}
          </For>
          <Show when={view().unmeasured > 0}>
            <div class="flex items-center gap-2 py-1.5 text-12-regular text-text-weak">
              <span class="w-4" />
              <span class="h-2 w-2 shrink-0 rounded-sm bg-text-weak/20" />
              <span class="min-w-0 flex-1">{ctx.t("context.composition.unmeasured")}</span>
              <span class="w-16 text-right tabular-nums">{fmt().tokens(view().unmeasured)}</span>
              <span class="w-12" />
              <span class="w-8" />
            </div>
          </Show>
        </div>
      </Show>
    </Section>
  )
}

function textOf(part: SessionContextUsageRawPart) {
  return part.text ?? ""
}

/** 一项的原文：展开这一项时才请求，请求带回完整的原始顺序，再按 ref 挑出对应段。 */
function RawText(props: { session: () => MountedSession; item: SessionContextUsageBucketItem }) {
  const ctx = usePlugin<typeof definition>()
  const ref: SessionContextUsageItemRef | undefined = props.item.ref
  const raw = createLatest(
    () => props.item.id,
    (_key, signal) => {
      const id = props.session().id
      if (!id) return Promise.resolve(undefined)
      return props
        .session()
        .server.client.experimental.session.contextRaw({ sessionID: id, includePrompt: true }, { signal })
    },
  )
  const parts = createMemo(() => {
    const value = raw.latest
    if (!value) return []
    return rawPartsFor(value.parts, ref, props.item.label).filter((part) => textOf(part).length > 0)
  })

  return (
    <Show
      when={!raw.loading && !raw.error}
      fallback={
        <div class="py-1 text-11-regular text-text-weak">
          {ctx.t(raw.error ? "context.item.text.failed" : "context.item.text.loading")}
        </div>
      }
    >
      <Show
        when={parts().length > 0}
        fallback={<div class="py-1 text-11-regular text-text-weak">{ctx.t("context.item.text.empty")}</div>}
      >
        <For each={parts()}>
          {(part) => (
            <pre class="my-1 max-h-60 overflow-auto rounded-sm bg-background-weak p-2 font-mono text-11-regular whitespace-pre-wrap text-text-base select-text">
              {textOf(part)}
            </pre>
          )}
        </For>
      </Show>
    </Show>
  )
}

function StepsCard(props: { steps: readonly StepRow[] }) {
  const ctx = usePlugin<typeof definition>()
  const i18n = useI18n()
  const fmt = createMemo(() => createTrajectoryFormatter(i18n.locale()))
  const totals = createMemo(() => stepTotals(props.steps))
  const cell = "px-1 py-0.5 text-right tabular-nums"
  const head = "px-1 py-0.5 text-right font-normal"

  return (
    <Section
      title={ctx.t("context.steps.title")}
      aside={
        <span class="text-11-regular text-text-weak">{ctx.plural("context.steps.count", props.steps.length)}</span>
      }
    >
      <Show
        when={props.steps.length > 0}
        fallback={<div class="text-12-regular text-text-weak">{ctx.t("context.steps.empty")}</div>}
      >
        <div class="overflow-x-auto" data-scrollable>
          <table class="w-full text-11-regular">
            <thead>
              <tr class="text-text-weak">
                <th class={`${head} text-left`}>{ctx.t("context.steps.number")}</th>
                <th class={`${head} text-left`}>{ctx.t("context.steps.label")}</th>
                <th class={head}>{ctx.t("context.steps.prompt")}</th>
                <th class={head}>{ctx.t("context.steps.input")}</th>
                <th class={head}>{ctx.t("context.steps.output")}</th>
                <th class={head}>{ctx.t("context.steps.reasoning")}</th>
                <th class={head}>{ctx.t("context.steps.cacheRead")}</th>
                <th class={head}>{ctx.t("context.steps.cacheWrite")}</th>
                <th class={head}>{ctx.t("context.steps.delta")}</th>
                <th class={`${head} text-left`}>{ctx.t("context.steps.primary")}</th>
              </tr>
            </thead>
            <tbody>
              <tr class="border-y border-border-base text-text-strong">
                <td class="px-1 py-0.5 text-left">{ctx.t("context.steps.total")}</td>
                <td class="px-1 py-0.5" />
                <td class={cell}>{fmt().tokens(totals().prompt)}</td>
                <td class={cell}>{fmt().tokens(totals().input)}</td>
                <td class={cell}>{fmt().tokens(totals().output)}</td>
                <td class={cell}>{fmt().tokens(totals().reasoning)}</td>
                <td class={cell}>{fmt().tokens(totals().cacheRead)}</td>
                <td class={cell}>{fmt().tokens(totals().cacheWrite)}</td>
                <td class={cell}>{fmt().tokens(totals().delta)}</td>
                <td />
              </tr>
              <For each={props.steps}>
                {(step) => (
                  <tr class="text-text-base">
                    <td class="px-1 py-0.5 text-left text-text-weak tabular-nums">{step.seq}</td>
                    <td class="max-w-[180px] truncate px-1 py-0.5 text-left" title={step.label}>
                      {step.label}
                    </td>
                    <td class={cell}>{fmt().tokens(step.prompt)}</td>
                    <td class={cell}>{fmt().tokens(step.input)}</td>
                    <td class={cell}>{fmt().tokens(step.output)}</td>
                    <td class={cell}>{fmt().tokens(step.reasoning)}</td>
                    <td class={cell}>{fmt().tokens(step.cacheRead)}</td>
                    <td class={cell}>{fmt().tokens(step.cacheWrite)}</td>
                    <td class={cell} classList={{ "text-emerald-600": step.delta < 0 }}>
                      {fmt().tokens(step.delta)}
                    </td>
                    <td class="px-1 py-0.5 text-left">
                      <Show when={step.primary} keyed>
                        {(id) => (
                          <span class="flex items-center gap-1">
                            <Swatch id={id} />
                            <span class="truncate text-text-weak">{ctx.t(bucketLabelKey(id))}</span>
                          </span>
                        )}
                      </Show>
                    </td>
                  </tr>
                )}
              </For>
            </tbody>
          </table>
        </div>
      </Show>
    </Section>
  )
}
