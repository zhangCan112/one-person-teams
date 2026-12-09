import type { SessionMessageUser } from "@opencode/client/promise"
import { Show, createEffect, createMemo, createSignal, on, onCleanup, type Accessor } from "solid-js"
import { MessageNav } from "@opt-harness/session-ui/message-nav"

/**
 * The turn rail beside the timeline: one tick per prompt, click to jump to the turn, hover for the list. The
 * highlighted tick follows the turn at the top of the viewport as the reader scrolls.
 */
export function SessionMessageNav(props: {
  messages: Accessor<SessionMessageUser[]>
  scroller: Accessor<HTMLDivElement | undefined>
  onSelect: (message: SessionMessageUser) => void
}) {
  const [currentID, setCurrentID] = createSignal<string>()
  const tickIDs = createMemo(() => new Set(props.messages().map((message) => message.id)))
  const current = createMemo(() => {
    const id = currentID()

    return props.messages().find((message) => message.id === id)
  })

  // Reads the viewport like the timeline's own prompt-in-view walk: the last turn starting above the read line is
  // the current one. Mounted rows only, reads only, at most one walk per frame while the reader scrolls.
  let frame: number | undefined

  const read = () => {
    frame = undefined
    const root = props.scroller()
    const box = root?.getBoundingClientRect()

    if (!root || !box) return
    const line = box.top + 100
    let found: string | undefined

    for (const element of root.querySelectorAll<HTMLElement>("[data-message-id]")) {
      const id = element.dataset.messageId

      if (!id) continue
      if (element.getBoundingClientRect().top > line) break
      if (tickIDs().has(id)) found = id
    }

    setCurrentID(found)
  }

  const schedule = () => {
    if (frame !== undefined) return
    frame = requestAnimationFrame(read)
  }

  createEffect(() => {
    const root = props.scroller()

    if (!root) return
    read()
    root.addEventListener("scroll", schedule, { passive: true })
    onCleanup(() => root.removeEventListener("scroll", schedule))
  })
  createEffect(on(props.messages, schedule))
  onCleanup(() => {
    if (frame !== undefined) cancelAnimationFrame(frame)
  })

  return (
    <Show when={props.messages().length > 0}>
      <div data-slot="session-message-nav" class="pointer-events-none absolute inset-y-0 end-2 z-40 flex items-center">
        <MessageNav
          class="pointer-events-auto max-h-full"
          messages={props.messages()}
          current={current()}
          size="compact"
          onMessageSelect={props.onSelect}
          getLabel={(message) => message.text}
        />
      </div>
    </Show>
  )
}
