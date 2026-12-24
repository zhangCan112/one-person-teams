import { describe, expect, test } from "bun:test"
import { IS_MAC } from "@/shell/commands/keymap"
import {
  DEFAULT_PROMPT_SHORTCUT_BINDINGS,
  PROMPT_SHORTCUTS,
  isPromptShortcutId,
  isValidPromptShortcut,
  matchPromptShortcut,
  promptKeyIntent,
  promptShortcutBindings,
} from "./prompt-shortcuts"

const modKeys = IS_MAC ? { metaKey: true } : { ctrlKey: true }

function key(key: string, init: KeyboardEventInit & { keyCode?: number } = {}) {
  const event = new KeyboardEvent("keydown", { key, cancelable: true, ...init })

  if (init.keyCode !== undefined) Object.defineProperty(event, "keyCode", { value: init.keyCode })

  return event
}

function inPlaceKey() {
  return IS_MAC ? key("Enter", { ctrlKey: true }) : key("Enter", { altKey: true, shiftKey: true })
}

describe("prompt shortcut resolution", () => {
  test("defaults keep Enter send, Mod+Enter alternate, Alt+Enter queue first, and Shift+Enter newline", () => {
    const bindings = promptShortcutBindings({})

    expect(matchPromptShortcut(key("Enter"), bindings)).toBe("submit")
    expect(matchPromptShortcut(key("Enter", { shiftKey: true }), bindings)).toBe("newline")
    expect(matchPromptShortcut(key("Enter", modKeys), bindings)).toBe("alternate")
    expect(matchPromptShortcut(key("Enter", { altKey: true }), bindings)).toBe("first")
    expect(matchPromptShortcut(inPlaceKey(), bindings)).toBe("inPlace")
  })

  test("rebinding Mod+Enter to send and Enter to newline resolves both, and unbinding disables an action", () => {
    const bindings = promptShortcutBindings({
      "prompt.submit": "mod+enter",
      "prompt.newline": "enter",
      "prompt.submit.alternate": "mod+shift+enter",
      "prompt.submit.inPlace": "none",
    })

    expect(matchPromptShortcut(key("Enter", modKeys), bindings)).toBe("submit")
    expect(matchPromptShortcut(key("Enter"), bindings)).toBe("newline")
    expect(matchPromptShortcut(key("Enter", { ...modKeys, shiftKey: true }), bindings)).toBe("alternate")
    expect(matchPromptShortcut(inPlaceKey(), bindings)).toBeUndefined()
    expect(matchPromptShortcut(key("Enter", { altKey: true }), bindings)).toBe("first")
  })

  test("prompt shortcuts ignore an invalid override that would steal plain typing", () => {
    const bindings = promptShortcutBindings({ "prompt.submit": "j" })

    expect(matchPromptShortcut(key("j"), bindings)).toBeUndefined()
    expect(matchPromptShortcut(key("Enter", { altKey: true }), bindings)).toBe("first")
  })

  test("identifies the five Settings › Shortcuts command ids", () => {
    for (const definition of Object.values(PROMPT_SHORTCUTS)) expect(isPromptShortcutId(definition.id)).toBe(true)
    expect(isPromptShortcutId("prompt.stop")).toBe(false)
    expect(Object.keys(DEFAULT_PROMPT_SHORTCUT_BINDINGS).toSorted()).toEqual([
      "alternate",
      "first",
      "inPlace",
      "newline",
      "submit",
    ])
  })

  test.each([
    { stroke: "enter", valid: true },
    { stroke: "shift+enter", valid: true },
    { stroke: "mod+enter", valid: true },
    { stroke: "alt+enter", valid: true },
    { stroke: "f5", valid: true },
    { stroke: "j", valid: false },
    { stroke: "shift+j", valid: false },
    { stroke: "mod+k mod+c", valid: false },
    { stroke: "none", valid: false },
  ])("prompt shortcut stroke $stroke valid=$valid", (row) => {
    expect(isValidPromptShortcut(row.stroke)).toBe(row.valid)
  })
})

describe("prompt key intent", () => {
  const desktop = { keybinds: DEFAULT_PROMPT_SHORTCUT_BINDINGS, touch: false }

  test("IME composition leaves Enter to the IME and plain typing passes through", () => {
    expect(promptKeyIntent(key("Enter", { isComposing: true }), desktop)).toEqual({ type: "pass" })
    expect(promptKeyIntent(key("Enter", { keyCode: 229 }), desktop)).toEqual({ type: "pass" })
    expect(promptKeyIntent(key("j"), desktop)).toEqual({ type: "pass" })
    expect(promptKeyIntent(key("j", { shiftKey: true }), desktop)).toEqual({ type: "pass" })
  })

  test("touch Return adds a line and touch Mod+Return sends by default, ignoring configured delivery", () => {
    const touch = {
      keybinds: promptShortcutBindings({ "prompt.submit": "mod+enter", "prompt.newline": "enter" }),
      touch: true,
    }

    expect(promptKeyIntent(key("Enter"), touch)).toEqual({ type: "pass" })
    expect(promptKeyIntent(key("Enter", { shiftKey: true }), touch)).toEqual({ type: "pass" })
    expect(promptKeyIntent(key("Enter", modKeys), touch)).toEqual({ type: "submit", options: {} })
    expect(promptKeyIntent(key("Enter", { ...modKeys, repeat: true }), touch)).toEqual({ type: "ignore" })
  })

  test("submit actions carry their submit() options and ignore key repeat", () => {
    expect(promptKeyIntent(key("Enter"), desktop)).toEqual({ type: "submit", options: {} })
    expect(promptKeyIntent(key("Enter", modKeys), desktop)).toEqual({
      type: "submit",
      options: { alternate: true },
    })
    expect(promptKeyIntent(key("Enter", { altKey: true }), desktop)).toEqual({
      type: "submit",
      options: { first: true },
    })
    expect(promptKeyIntent(inPlaceKey(), desktop)).toEqual({ type: "submit", options: { inPlace: true } })
    expect(promptKeyIntent(key("Enter", { repeat: true }), desktop)).toEqual({ type: "ignore" })
  })

  test("Shift+Enter inserts a newline, and an unused plain Enter is swallowed while Shift+Enter stays native", () => {
    const unbound = {
      keybinds: promptShortcutBindings({ "prompt.submit": "none", "prompt.newline": "none" }),
      touch: false,
    }

    expect(promptKeyIntent(key("Enter", { shiftKey: true }), desktop)).toEqual({ type: "newline" })
    expect(promptKeyIntent(key("Enter"), unbound)).toEqual({ type: "ignore" })
    expect(promptKeyIntent(key("Enter", { shiftKey: true }), unbound)).toEqual({ type: "pass" })
  })
})
