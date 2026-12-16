/** One panel's stored tabs this list still includes after a transient cleanup. */
export type TransientPanelListing = {
  /** The panel's plugin id. */
  readonly panel: string
  /** Stored keys of this panel the panel still lists, in strip order. */
  readonly keys: readonly string[]
  /** Stored keys of this panel the panel stopped listing and the cleanup removes. */
  readonly dropped: readonly string[]
}

/** One panel as the host registers it, for the transient cleanup plan. */
export type TransientPanelProvider = {
  /** The panel's plugin id. */
  readonly panel: string
  /** Stored keys this panel stops listing leave the strip. */
  readonly transient: boolean
  /** The panel's last stored tab leaving also closes its session's open side region. */
  readonly closeSideOnLastTab?: boolean
}

export type TransientCleanupPlan = {
  /** The stored strip after unlisted keys of transient panels leave. Other stored tabs stay. */
  readonly stored: readonly string[]
  /** The opt-in panels' remaining and dropped stored keys. */
  readonly side: readonly TransientPanelListing[]
}

/** Computes which stored keys leave a session's strip and which opt-in panels lost a listed tab. */
export function planTransientCleanup(input: {
  readonly stored: readonly string[]
  readonly listed: ReadonlySet<string>
  readonly panels: readonly TransientPanelProvider[]
}): TransientCleanupPlan {
  const transient = input.panels.flatMap((panel) => (panel.transient ? [`${panel.panel}:`] : []))
  const stored = input.stored.filter(
    (key) => input.listed.has(key) || !transient.some((prefix) => key.startsWith(prefix)),
  )
  const side = input.panels
    .filter((panel) => panel.transient && panel.closeSideOnLastTab)
    .map((panel) => {
      const prefix = `${panel.panel}:`

      return {
        panel: panel.panel,
        keys: stored.filter((key) => key.startsWith(prefix)),
        dropped: input.stored.filter((key) => key.startsWith(prefix) && !input.listed.has(key)),
      }
    })

  return { stored, side }
}

/** The opted-in panels whose tabs the host tracks, read each time they change. */
export type TransientSideSnapshot = {
  /** The routed session's key. */
  readonly session: string
  readonly panels: readonly TransientPanelListing[]
  /** The stored strip before the dropped keys leave, used to choose the next tab. */
  readonly order: readonly string[]
  /** The stored tab selected before the cleanup. */
  readonly selected: string | undefined
  /** The side region is open on screen after the layout loaded. */
  readonly sideOpen: boolean
  /** A New tab view in the side pane keeps the side region open. */
  readonly sidePaneHasNewTab: boolean
  /** Another stored tab remains in the strip after the dropped keys leave. */
  readonly otherStored: boolean
}

/** Each opted-in panel's stored tabs that the host last saw listed. */
export type TransientSideState = {
  readonly session: string
  readonly listed: readonly {
    readonly panel: string
    readonly keys: readonly string[]
  }[]
}

export type TransientSideEvent = { readonly type: "sync"; readonly snapshot: TransientSideSnapshot }

/** Closing the side region after an opted-in panel's last stored tab leaves, or selecting the next tab it still lists. */
export type TransientSideEffect =
  | { readonly type: "close" }
  | { readonly type: "select"; readonly key: string }

export type TransientSideTransition = {
  readonly state: TransientSideState
  readonly effects: readonly TransientSideEffect[]
}

export function createTransientSideState(): TransientSideState {
  return { session: "", listed: [] }
}

export function transitionTransientSide(
  state: TransientSideState,
  event: TransientSideEvent,
): TransientSideTransition {
  const snapshot = event.snapshot
  const listed = snapshot.panels.map(({ panel, keys }) => ({ panel, keys }))

  // Another session starts with none, and a stale stored key cleaned on mount was never listed to end a form.
  if (snapshot.session !== state.session)
    return { state: { session: snapshot.session, listed }, effects: [] }

  if (sameListed(state.listed, listed)) return { state, effects: [] }

  let close = false
  let select: string | undefined

  for (const panel of snapshot.panels) {
    if (panel.dropped.length === 0) continue
    const previous = state.listed.find((item) => item.panel === panel.panel)?.keys ?? []
    const dropped = panel.dropped.filter((key) => previous.includes(key))

    if (dropped.length === 0) continue

    if (panel.keys.length > 0) {
      const selected = snapshot.selected

      if (!selected || !panel.keys.includes(selected) || snapshot.sidePaneHasNewTab)
        select ??= nextStoredTab(snapshot.order, panel.keys, dropped)
    } else if (snapshot.sideOpen && !snapshot.sidePaneHasNewTab && snapshot.otherStored) close = true
  }

  const effects: TransientSideEffect[] = close
    ? [{ type: "close" }]
    : select
      ? [{ type: "select", key: select }]
      : []

  return { state: { session: snapshot.session, listed }, effects }
}

function sameListed(
  a: TransientSideState["listed"],
  b: TransientSideState["listed"],
): boolean {
  return (
    a.length === b.length &&
    a.every(
      (item, index) =>
        item.panel === b[index]!.panel &&
        item.keys.length === b[index]!.keys.length &&
        item.keys.every((key, keyIndex) => key === b[index]!.keys[keyIndex]),
    )
  )
}

/** The remaining tab of the panel next after the dropped one, else its previous one. */
function nextStoredTab(order: readonly string[], keys: readonly string[], dropped: readonly string[]) {
  const remaining = new Set(keys)
  const removed = new Set(dropped)
  const firstDropped = order.findIndex((key) => removed.has(key))

  if (firstDropped !== -1) {
    for (let index = firstDropped + 1; index < order.length; index++)
      if (remaining.has(order[index]!) && !removed.has(order[index]!)) return order[index]!

    for (let index = firstDropped - 1; index >= 0; index--)
      if (remaining.has(order[index]!) && !removed.has(order[index]!)) return order[index]!
  }

  return keys[0]!
}
