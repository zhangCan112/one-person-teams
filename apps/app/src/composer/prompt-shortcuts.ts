import { matchKeybind, parseKeybind, type Keybind } from "@/shell/commands/command"
import { IS_MAC } from "@/shell/commands/keymap"

/** The composer's configurable send and newline actions, in resolution priority order. */
export type PromptShortcutAction = "first" | "inPlace" | "alternate" | "submit" | "newline"

export type PromptSubmitOptions = {
  alternate?: boolean
  first?: boolean
  inPlace?: boolean
}

export type PromptShortcutBindings = Readonly<Record<PromptShortcutAction, string>>

type PromptShortcutDefinition = {
  readonly id: string
  readonly keybind: string
}

// The ids double as Settings › Shortcuts command ids, so overrides live in the existing `settings.keybinds` map.
export const PROMPT_SHORTCUTS: Readonly<Record<PromptShortcutAction, PromptShortcutDefinition>> = Object.freeze({
  first: { id: "prompt.submit.first", keybind: "alt+enter" },
  inPlace: { id: "prompt.submit.inPlace", keybind: IS_MAC ? "ctrl+enter" : "alt+shift+enter" },
  alternate: { id: "prompt.submit.alternate", keybind: "mod+enter" },
  submit: { id: "prompt.submit", keybind: "enter" },
  newline: { id: "prompt.newline", keybind: IS_MAC ? "shift+enter, alt+shift+enter" : "shift+enter" },
})

export const PROMPT_SHORTCUT_ORDER: readonly PromptShortcutAction[] = Object.freeze([
  "first",
  "inPlace",
  "alternate",
  "submit",
  "newline",
])

export const DEFAULT_PROMPT_SHORTCUT_BINDINGS: PromptShortcutBindings = Object.freeze({
  first: PROMPT_SHORTCUTS.first.keybind,
  inPlace: PROMPT_SHORTCUTS.inPlace.keybind,
  alternate: PROMPT_SHORTCUTS.alternate.keybind,
  submit: PROMPT_SHORTCUTS.submit.keybind,
  newline: PROMPT_SHORTCUTS.newline.keybind,
})

const PROMPT_SHORTCUT_IDS = new Set(PROMPT_SHORTCUT_ORDER.map((action) => PROMPT_SHORTCUTS[action].id))

/** Whether `id` is one of the composer's prompt shortcut commands. */
export function isPromptShortcutId(id: string) {
  return PROMPT_SHORTCUT_IDS.has(id)
}

/** The effective keybind of every prompt action: the user's override, else its default. */
export function promptShortcutBindings(overrides: Readonly<Record<string, string | undefined>>): PromptShortcutBindings {
  return {
    first: overrides[PROMPT_SHORTCUTS.first.id] ?? DEFAULT_PROMPT_SHORTCUT_BINDINGS.first,
    inPlace: overrides[PROMPT_SHORTCUTS.inPlace.id] ?? DEFAULT_PROMPT_SHORTCUT_BINDINGS.inPlace,
    alternate: overrides[PROMPT_SHORTCUTS.alternate.id] ?? DEFAULT_PROMPT_SHORTCUT_BINDINGS.alternate,
    submit: overrides[PROMPT_SHORTCUTS.submit.id] ?? DEFAULT_PROMPT_SHORTCUT_BINDINGS.submit,
    newline: overrides[PROMPT_SHORTCUTS.newline.id] ?? DEFAULT_PROMPT_SHORTCUT_BINDINGS.newline,
  }
}

/**
 * Whether a prompt shortcut's first stroke can be bound without stealing typing: a modifier, Enter, or a function
 * key. Shift alone does not count; Shift+Enter still does because Enter is allowed.
 */
function allowedPromptKeybind(keybind: Keybind) {
  if (!keybind.key) return false

  return (
    keybind.ctrl ||
    keybind.meta ||
    keybind.alt ||
    keybind.key === "enter" ||
    keybind.key === "return" ||
    /^f([1-9]|1[0-9]|2[0-4])$/.test(keybind.key)
  )
}

/** Whether a recorded single stroke is safe to assign to a prompt shortcut. */
export function isValidPromptShortcut(keybind: string) {
  const bindings = parseKeybind(keybind)

  return bindings.length === 1 && allowedPromptKeybind(bindings[0]!)
}

function matchesPromptKeybind(config: string, event: KeyboardEvent) {
  if (!config || config === "none") return false

  for (const combo of config.split(",")) {
    const parsed = parseKeybind(combo.trim())

    if (parsed.length !== 1 || !allowedPromptKeybind(parsed[0]!)) continue

    if (matchKeybind(parsed, event)) return true
  }

  return false
}

/** The first prompt action whose effective keybind matches `event`. */
export function matchPromptShortcut(event: KeyboardEvent, bindings: PromptShortcutBindings) {
  return PROMPT_SHORTCUT_ORDER.find((action) => matchesPromptKeybind(bindings[action], event))
}

/** The `submit()` options that carry a submit action's delivery and scroll behaviour. */
export function promptSubmitOptions(action: Exclude<PromptShortcutAction, "newline">): PromptSubmitOptions {
  if (action === "first") return { first: true }

  if (action === "inPlace") return { inPlace: true }

  if (action === "alternate") return { alternate: true }

  return {}
}

export type PromptKeyIntent =
  | { readonly type: "pass" }
  | { readonly type: "ignore" }
  | { readonly type: "newline" }
  | { readonly type: "submit"; readonly options: PromptSubmitOptions }

const PASS: PromptKeyIntent = Object.freeze({ type: "pass" })

const IGNORE: PromptKeyIntent = Object.freeze({ type: "ignore" })

const NEWLINE: PromptKeyIntent = Object.freeze({ type: "newline" })

const SUBMIT_DEFAULT: PromptKeyIntent = Object.freeze({ type: "submit", options: Object.freeze({}) })

/**
 * What a key in the composer editor should do after the suggestion, history and queue-edit handlers declined it.
 * Touch Return always inserts a line unless Mod is held, and IME keys stay with the IME. Desktop keys resolve the
 * configured prompt shortcuts; an unmatched plain Return is swallowed, while Shift+Return keeps its native newline.
 */
export function promptKeyIntent(
  event: KeyboardEvent,
  context: { readonly keybinds: PromptShortcutBindings; readonly touch: boolean },
): PromptKeyIntent {
  if (event.isComposing || event.keyCode === 229) return PASS

  if (context.touch && event.key === "Enter") {
    if (!event.metaKey && !event.ctrlKey) return PASS

    return event.repeat ? IGNORE : SUBMIT_DEFAULT
  }

  // Nothing else can be bound without a modifier, Enter, or a function key; skip parsing on ordinary typing.
  if (
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey &&
    event.key !== "Enter" &&
    event.key !== "Return" &&
    !/^F([1-9]|1[0-9]|2[0-4])$/i.test(event.key)
  )
    return PASS

  const action = matchPromptShortcut(event, context.keybinds)

  if (action === "newline") return NEWLINE

  if (action) {
    if (event.repeat) return IGNORE

    const options = promptSubmitOptions(action)

    return { type: "submit", options }
  }

  if (event.key === "Enter") return event.shiftKey ? PASS : IGNORE

  return PASS
}
