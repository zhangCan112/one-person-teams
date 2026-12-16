import { lazy, onCleanup, Show, Suspense } from "solid-js"
import { Icon } from "@opt-harness/ui/icon"
import {
  Command,
  ComposerPill,
  createKeyed,
  Style,
  type Plugin,
  type SessionRef,
} from "@opencode/plugin/gui"
import { BuiltinPanel, onIdle, type BuiltinPanelTab } from "@opencode/plugin/gui/builtin"
import type definition from "./index"
import { agreedPointCount, annotationCount, answeredChoiceCount, decodePendingReviews, decodeReview } from "./codec"
import { draftOf, pruneDrafts, reviewTitle } from "./drafts"
import styles from "./styles.css?inline"

const setup: Plugin.Setup<typeof definition> = (ctx) => {
  const ReviewPanel = lazy(() => import("./panel"))
  onCleanup(onIdle(() => void ReviewPanel.preload()))

  ctx.add(Style, styles)

  // Tab objects per session and form, reused so strip updates and session switches never rebuild a trigger.
  const tabs = new Map<string, Map<string, BuiltinPanelTab>>()
  // Forms this window already auto-opened, so closing a review tab does not make it pop back open.
  const opened = new Map<string, Set<string>>()

  const pending = (session: Pick<SessionRef, "id" | "server">) =>
    decodePendingReviews(session.server.data.session.form.list(session.id), session.id)

  const findReview = (session: Pick<SessionRef, "id" | "server">, formID: string) =>
    pending(session).find((review) => review.formID === formID)

  const tabFor = (session: SessionRef, formID: string): BuiltinPanelTab => {
    let cache = tabs.get(session.key)
    if (!cache) {
      cache = new Map()
      tabs.set(session.key, cache)
    }
    const existing = cache.get(formID)
    if (existing) return existing

    const created: BuiltinPanelTab = {
      id: formID,
      get title() {
        return reviewTitle(findReview(session, formID), ctx.t("tab.title"))
      },
      get hidden() {
        return session.server.data.session.form.list(session.id) === undefined
      },
      label: () => (
        <span class="pp-tab-label">
          <Icon name={ctx.icons.pinpoint} size="small" />
          <span class="pp-tab-title">{created.title}</span>
        </span>
      ),
    }
    cache.set(formID, created)
    return created
  }

  const openReview = (session: SessionRef, formID: string) => {
    ctx.layout.open(`${ctx.id}:${formID}`, session, { tab: "select", background: true })
  }

  const openedFor = (sessionKey: string) => {
    let set = opened.get(sessionKey)
    if (!set) {
      set = new Set()
      opened.set(sessionKey, set)
    }
    return set
  }

  // Load pending forms when a session mounts, reconnect, or gets a new location.
  createKeyed(
    () => {
      const session = ctx.sessions.current()
      if (!session) return undefined
      return `${session.key}\n${session.server.id}\n${session.server.connected ? "on" : "off"}`
    },
    (key) => {
      if (!key) return
      const session = ctx.sessions.current()
      if (!session) return
      const server = session.server
      void server.data.session.form.sync(session.id).catch(() => undefined)
      // The shared data layer records form.created only when the event carries a location, while forms created by the
      // pinpoint server plugin arrive without one. Listen to the raw event and pull the form list ourselves in that
      // case, so the review still appears while the tool call is waiting.
      onCleanup(
        server.data.on("form.created", (event) => {
          const form = event.data.form
          if (event.location || form.sessionID !== session.id || !decodeReview(form)) return
          server.data.session.form.invalidate(session.id)
          void server.data.session.form.sync(session.id).catch(() => undefined)
        }),
      )
    },
    { equals: Object.is },
  )

  // On the routed session: auto-open new Pinpoint forms, notify once, and prune drafts of resolved reviews.
  createKeyed(
    () => {
      if (!ctx.layout.ready()) return undefined
      const session = ctx.sessions.current()
      if (!session) return undefined
      const forms = session.server.data.session.form.list(session.id)
      if (forms === undefined) return undefined
      const reviews = decodePendingReviews(forms, session.id)
      return `${session.key}\n${session.server.id}\n${reviews.map((review) => review.formID).join(",")}`
    },
    () => {
      const session = ctx.sessions.current()
      if (!session) return
      const forms = session.server.data.session.form.list(session.id)
      if (forms === undefined) return
      const reviews = decodePendingReviews(forms, session.id)
      const keep = new Set(reviews.map((review) => review.formID))

      ctx.stores.drafts(session).update((value) => {
        pruneDrafts(value, keep)
      })

      const stored = new Set(ctx.layout.stored(session))
      const seen = openedFor(session.key)
      for (const review of reviews) {
        if (seen.has(review.formID)) continue
        seen.add(review.formID)
        if (stored.has(review.formID)) continue
        openReview(session, review.formID)
        void ctx.attention.notify({
          title: ctx.t("notify.title"),
          message: reviewTitle(review, ctx.t("tab.title")),
          session: { server: session.server.id, id: session.id },
          id: `${ctx.id}:${review.formID}`,
        })
      }
    },
    { equals: Object.is },
  )

  // Drop tab objects and auto-open markers of sessions whose shell tab closed.
  createKeyed(
    () => [...ctx.sessions.list().map((session) => session.key), ctx.sessions.current()?.key].join("\u0000"),
    () => {
      const keep = new Set(
        [...ctx.sessions.list().map((session) => session.key), ctx.sessions.current()?.key].filter(
          (key): key is string => key !== undefined,
        ),
      )
      tabs.forEach((_, key) => {
        if (!keep.has(key)) tabs.delete(key)
      })
      opened.forEach((_, key) => {
        if (!keep.has(key)) opened.delete(key)
      })
    },
  )

  ctx.add(BuiltinPanel, {
    id: "review",
    region: "side",
    width: 560,
    transient: true,
    closeSideOnLastTab: true,
    mobile: { title: ctx.t("panel.mobile.title"), order: 35, kind: "menu", icon: ctx.icons.pinpoint },
    list: (input) => {
      const forms = input.session.server.data.session.form.list(input.session.id)
      // A restored tab waits hidden until the session's forms load, so a transient panel does not drop it early.
      if (forms === undefined) return input.open.map((id) => tabFor(input.session, id))
      const keep = new Set(pending(input.session).map((review) => review.formID))
      return input.open.flatMap((id) => (keep.has(id) ? [tabFor(input.session, id)] : []))
    },
    render: (props) => {
      const review = () => findReview(props.session, props.tab.id)
      return (
        <Show when={review()}>
          {(current) => (
            <Suspense fallback={<div class="pp-panel-fallback" />}>
              <ReviewPanel session={props.session} review={current()} />
            </Suspense>
          )}
        </Show>
      )
    },
    closed: () => ({ icon: ctx.icons.pinpoint }),
  })

  ctx.add(ComposerPill, {
    id: "review",
    order: 4,
    show: (input) => {
      const reviews = pending(input.session)
      if (reviews.length === 0) return undefined
      const latest = reviews[reviews.length - 1]!
      const latestDraft = draftOf(ctx.stores.drafts(input.session).value, latest.formID)
      const notes = annotationCount(latest, latestDraft)
      const answers = answeredChoiceCount(latest, latestDraft)
      const agreed = agreedPointCount(latest, latestDraft)
      const base = {
        label:
          notes > 0
            ? ctx.plural("pill.notes", notes)
            : answers > 0
              ? ctx.plural("pill.answers", answers)
              : agreed > 0
                ? ctx.plural("pill.agreed", agreed)
                : ctx.plural("pill.pending", reviews.length),
        icon: ctx.icons.pinpoint,
        tone: "warning" as const,
        title: reviewTitle(latest, ctx.t("tab.title")),
      }
      if (reviews.length === 1) {
        return { ...base, run: () => openReview(input.session, latest.formID) }
      }
      return {
        ...base,
        rows: reviews.map((review) => {
          const draft = draftOf(ctx.stores.drafts(input.session).value, review.formID)
          const count = annotationCount(review, draft)
          const selected = answeredChoiceCount(review, draft)
          const agreed = agreedPointCount(review, draft)
          const detail =
            count > 0
              ? ctx.plural("footer.notes", count)
              : selected > 0
                ? ctx.plural("footer.answers", selected)
                : agreed > 0
                  ? ctx.plural("footer.agreed", agreed)
                  : undefined
          return {
            id: review.formID,
            label: reviewTitle(review, ctx.t("tab.title")),
            icon: ctx.icons.pinpoint,
            tone: "warning" as const,
            ...(detail ? { detail } : {}),
            run: () => openReview(input.session, review.formID),
          }
        }),
      }
    },
  })

  ctx.add(
    Command,
    (): Command => ({
      id: "open",
      title: ctx.t("command.open"),
      description: ctx.t("command.description"),
      section: "session",
      enabled: (() => {
        const session = ctx.sessions.current()
        return !!session && pending(session).length > 0
      })(),
      run: () => {
        const session = ctx.sessions.current()
        if (!session) return
        const latest = pending(session).at(-1)
        if (latest) openReview(session, latest.formID)
      },
    }),
  )
}

export default setup
