import { expect, test } from "bun:test"
import { createRoot } from "solid-js"
import { createStore } from "solid-js/store"
import { COMPOSE_BEGAN, FOCUS_LEFT } from "../src/composer/editor/composing-machine"
import { createComposerEditor } from "../src/composer/editor/interaction"
import type { ComposerPersistedState } from "../src/composer/types"

function setup() {
  return createRoot((dispose) => {
    const store = createStore<ComposerPersistedState>({ prompt: [], context: { items: [] } })

    const editor = createComposerEditor({
      store,
      commands: () => [],
      context: () => [],
      searchContextFiles: () => [],
      view: {
        submit: {
          stopping: () => false,
          onSubmit() {},
          onStop() {},
        },
      },
    })

    // flushFocus focuses a real element, as the component's setEditor does; a detached one is enough here.
    const element = document.createElement("div")
    document.body.append(element)
    editor.setEditor(element)

    return { editor, dispose }
  })
}

const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))

test("a draft focusing the editor does not start composing; an action returning focus does", async () => {
  const value = setup()

  try {
    // The draft loaded: the caret request is the same, but the touch bar waits for the user to start writing.
    value.editor.focusDraft()
    await frame()
    expect(value.editor.composing()).toBe(false)

    // Editing a queued prompt returns focus to the composer through the user's own action.
    value.editor.restoreFocus()
    await frame()
    expect(value.editor.composing()).toBe(true)
  } finally {
    value.dispose()
  }
})

test("a tap or a key begins composing, focus leaving the composer ends it", () => {
  const value = setup()

  try {
    expect(value.editor.composing()).toBe(false)

    // What the component dispatches for a tap into the editor and for a key in the composer.
    value.editor.dispatchComposing(COMPOSE_BEGAN)
    expect(value.editor.composing()).toBe(true)

    // The focusout to outside the composer and its dock, which folds the touch bar.
    value.editor.dispatchComposing(FOCUS_LEFT)
    expect(value.editor.composing()).toBe(false)

    // Focus leaving again while idle stays idle.
    value.editor.dispatchComposing(FOCUS_LEFT)
    expect(value.editor.composing()).toBe(false)
  } finally {
    value.dispose()
  }
})

test("a returned focus cancels a pending draft focus and wins with composing", async () => {
  const value = setup()

  try {
    value.editor.focusDraft()
    value.editor.restoreFocus()
    await frame()
    expect(value.editor.composing()).toBe(true)
  } finally {
    value.dispose()
  }
})
