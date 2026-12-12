import { describe, expect, test } from "bun:test"
import { jsxScan, rules, transitionBodies } from "./lint-styles.ts"

const rule = (id: string) => rules.find((candidate) => candidate.id === id)!
const hits = (id: string, text: string) => rule(id).scan(text)
const accepts = (id: string, text: string) => expect(hits(id, text)).toEqual([])
const rejects = (id: string, text: string, count = 1) => expect(hits(id, text).length).toBe(count)

describe("font-family-literal", () => {
  test("flags a literal family in CSS, in a style object and in an arbitrary Tailwind class", () => {
    rejects("font-family-literal", `.a { font-family: "Inter", sans-serif; }`)
    rejects("font-family-literal", `style={{ fontFamily: "Menlo" }}`)
    rejects("font-family-literal", `<span class={state().open ? "p-2" : "font-[system-ui]"} />`)
  })
  test("accepts the user's fonts through variables, a variable's fallback and inheritance", () => {
    accepts(
      "font-family-literal",
      `.a { font-family: var(--font-family-sans); }\n.b { font-family: var(--v2-font-family-sans, "Inter", sans-serif); }\n.c { font-family: inherit; }`,
    )
  })
})

describe("font-face-location", () => {
  test("flags a font face declared outside apps/app/src/index.css", () => rejects("font-face-location", "@font-face {\n  font-family: x;\n}"))
  test("is switched off for apps/app/src/index.css", () => expect(rule("font-face-location").files("apps/app/src/index.css")).toBe(false))
})

describe("line-height-solid", () => {
  test("flags a solid or 13px line box in CSS and in Tailwind classes", () => {
    rejects("line-height-solid", `.a { line-height: 1; }`)
    rejects("line-height-solid", `<span class="text-[9px] leading-none">x</span>`)
    rejects("line-height-solid", `<span class="text-[13px] leading-[13px]">x</span>`)
    rejects("line-height-solid", `.a { line-height: 13px; }`)
  })
  test("accepts the shared metrics and ignores comments", () => {
    accepts("line-height-solid", `.a { line-height: 1.5; }\n.b { line-height: var(--line-height-compact); }\n/* leading-none would clip; keep the compact metric. */\n.c { @apply leading-4; }`)
  })
})

describe("scrollbar-native", () => {
  test("flags the properties that make Chromium drop the shared scrollbar", () => {
    rejects("scrollbar-native", `.a { scrollbar-width: thin; }`)
    rejects("scrollbar-native", `.a { scrollbar-width: auto; }`)
    rejects("scrollbar-native", `.a { scrollbar-color: red transparent; }`)
  })
  test("accepts hiding a bar and is switched off for the shared style", () => {
    accepts("scrollbar-native", `.a { scrollbar-width: none; }`)
    expect(rule("scrollbar-native").files("apps/ui/src/styles/scrollbar.css")).toBe(false)
  })
})

describe("has-style-attribute", () => {
  test("flags a selector on style inside :has()", () => rejects("has-style-attribute", `.a:has(> [style*="width"]) .b { color: red; }`))
  test("accepts a data attribute", () => accepts("has-style-attribute", ".a:has(> [data-open]) .b { color: red; }"))
})

describe("jsx-literal-copy", () => {
  test("flags text children and copy attributes with a letter in them", () => {
    rejects("jsx-literal-copy", `export const A = () => <span>Save changes</span>`)
    rejects("jsx-literal-copy", `export const A = (p) => <p>Hello {p.name()} world</p>`, 2)
    rejects("jsx-literal-copy", `export const A = () => <button title="Close" aria-label="Close dialog" />`, 2)
    rejects("jsx-literal-copy", `export const A = () => <input placeholder="Search…" />`)
    rejects("jsx-literal-copy", `export const A = () => <T><K>opencode pair</K></T>`)
  })
  test("accepts translated copy, expressions, punctuation, entities and non-copy attributes", () => {
    accepts(
      "jsx-literal-copy",
      `export const A = (p) => (
  <button
    class="p-2"
    data-slot="save"
    disabled={!p.valid()}
    title={p.language.t("common.save")}
    placeholder={p.language.t("common.search")}
    onClick={() => p.save()}
  >
    {p.language.t("common.save")}
    {"opencode pair"}
    (&quot;{p.query()}&quot;) … · →
  </button>
)`,
    )
    accepts("jsx-literal-copy", `export const A = () => <img alt="" src={x} aria-hidden="true" />`)
  })
  test("is not confused by generics, comparisons, comments in tags and type arguments", () => {
    const text = `const pick = <T extends string>(value: T) => value
const other = <T,>(value: T) => value
export function A<T extends { key: string }>(props: { items: T[]; max: number }) {
  const shown = props.items.length < props.max ? props.items : props.items.slice(0, props.max)
  const first = identity<T | null>(props.items[0] ?? null)
  return (
    <>
      <Select<string | null>
        // The machine returns focus to the composer.
        value={first}
        onChange={(value) => pick<string>(value ?? "")}
      >
        <Icon name="chevron-down" />
        <List
          as="ul"
          each={shown}
        >
          {(item) => (
            <li>
              <bdi>{item.key}</bdi>
            </li>
          )}
        </List>
      </Select>
    </>
  )
}
`
    expect(jsxScan(text).stoppedAt).toBe(text.length)
    accepts("jsx-literal-copy", text)
  })
  test("reports where it stopped instead of passing a file it could not read", () => {
    expect(jsxScan(`export const A = () => <div>{unclosed`).stoppedAt).toBeLessThan(35)
    expect(() => hits("jsx-literal-copy", `export const A = () => <div>{unclosed`)).toThrow("JSX scanner stopped")
  })
  test("skips labs", () => {
    expect(rule("jsx-literal-copy").files("apps/app/src/composer/editor/editor.lab.tsx")).toBe(false)
    expect(rule("jsx-literal-copy").files("apps/app/src/lab/browser.tsx")).toBe(false)
  })
})

describe("glossary-term", () => {
  test("flags a name GLOSSARY.md says to avoid, and only in the copy of the i18n catalogs", () => {
    rejects("glossary-term", `export const zh = { "a.b": "任务目标已保存", "c.d": "保存" }`)
    rejects("glossary-term", `export const zh = { "a.b": "OPT Harness 的显示语言" }`)
    rejects("glossary-term", `export const zh = { "a.b": "OPT-Harness 的显示语言" }`)
    rejects("glossary-term", `export const zh = { "a.b": "OPT HARNESS" }`)
    accepts("glossary-term", `export const zh = { "a.b": "One Person Teams 的显示语言" }`)
    accepts("glossary-term", `export const zh = { "a.b": "目标已保存", "c.d": " judge my vow ", "e.f": "settings.timeline.preset.everything" }`)
    expect(rule("glossary-term").files("apps/app/src/home/machine.ts")).toBe(false)
  })
})

describe("transition-impure", () => {
  test("flags I/O, timers, clocks, randomness and signals inside transition", () => {
    rejects("transition-impure", `export function transition(state: S, event: E) {\n  if (event.type === "a") {\n    await save(event)\n  }\n}`)
    for (const impure of ["setTimeout(() => 1, 0)", "setInterval(() => 1, 1)", "Date.now()", "performance.now()", "Math.random()", "createSignal(0)", "setStore(x, 1)", "fetch('/x')", "new Promise(() => {})"]) {
      rejects("transition-impure", `export function transition(state: S, event: E) {\n  return { state, effect: ${impure} }\n}`)
    }
  })
  test("accepts a pure transition, a comment that says await, and a driver with timers next to it", () => {
    accepts(
      "transition-impure",
      `export function transition<T extends { id: string }>(
  state: State<T>,
  event: Event<T>,
): { state: State<T>; effects: Effect[] } {
  // Expired negatives await a fresh check.
  if (event.type === "check") return { state: { ...state, status: "checking", attempt: state.attempt + 1 }, effects: [{ type: "check", id: event.id }] }
  if (event.type === "done" && event.attempt !== state.attempt) return { state, effects: [] }
  return { state, effects: [{ type: "timer.clear", attempt: state.attempt }] }
}

export function createDriver() {
  const timer = setTimeout(() => dispatch({ type: "check" }), 100)
  const clock = Date.now()
  onCleanup(() => clearTimeout(timer))
  void clock
}

export const transitionArrow = (state: S, event: E): S => (event.type === "reset" ? { ...state, value: 0 } : state)
`,
    )
    expect(transitionBodies(`export function transitionA(state: S, event: E): S { return state }\nexport const transitionB = (state: S, event: E): S => state\nexport function transitionC<T>(state: S<T>, event: E): { state: S<T> } { return { state } }\nexport function helper(state: S) { return state }`).map((fn) => fn.name)).toEqual(["transitionA", "transitionB", "transitionC"])
  })
})
