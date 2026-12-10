/**
 * Whether the user has started writing at the composer: they tapped into the editor, pressed a key in it, or an
 * action of theirs returned focus to it (editing a queued prompt, closing a picker). A session or draft opening
 * focuses the editor without a keyboard and does not count. The composer's touch bar shows while this state is
 * writing and folds when focus leaves the composer, so reading a reply with the keyboard down gets the screen back.
 * A turn being stopping joins that bar's selector, not this state: it is not a phase of writing.
 */
export type ComposingState = { readonly status: "idle" } | { readonly status: "writing" }

export type ComposingEvent =
  /** The user began writing: a tap into the editor, a key in the composer, or their action returning focus to it. */
  | { readonly type: "compose.began" }
  /** Focus left the composer and the touch bar's dock, which ends writing and folds the touch bar. */
  | { readonly type: "focus.left" }

const IDLE: ComposingState = Object.freeze({ status: "idle" })

const WRITING: ComposingState = Object.freeze({ status: "writing" })

export const INITIAL_COMPOSING_STATE: ComposingState = IDLE

export const COMPOSE_BEGAN: ComposingEvent = Object.freeze({ type: "compose.began" })

export const FOCUS_LEFT: ComposingEvent = Object.freeze({ type: "focus.left" })

export function transitionComposing(state: ComposingState, event: ComposingEvent): ComposingState {
  if (event.type === "compose.began") return WRITING

  return state === WRITING ? IDLE : state
}
