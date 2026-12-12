// Convention lint for what oxlint's AST rules cannot see: CSS text, JSX copy and the body of a pure
// `transition`. Zero dependencies. `bun run lint` runs it after oxlint.
//
//   bun scripts/lint-styles.ts                     fail on new violations and on stale baseline entries
//   bun scripts/lint-styles.ts --update-baseline rewrite scripts/lint-baseline.json from the current tree
//
// A violation that predates the rule lives in the baseline as (file, hash of the offending text). Fixing
// one removes its entry; the next run then fails until the entry is gone, so the list only shrinks.
import { createHash } from "node:crypto"
import { readFileSync, writeFileSync } from "node:fs"
import { join, relative } from "node:path"

const root = join(import.meta.dir, "..")
const baselinePath = join(root, "scripts/lint-baseline.json")
const PACKAGES = ["apps/app/src", "apps/ui/src", "apps/session-ui/src", "apps/gui-plugins/src"]
const FONT_SOURCE = "apps/app/src/index.css"
const SCROLLBAR_SOURCE = "apps/ui/src/styles/scrollbar.css"

type Hit = { line: number; key: string }
type Rule = { id: string; message: string; files: (file: string) => boolean; scan: (text: string) => Hit[] }

const hash = (text: string) => createHash("sha1").update(text).digest("hex").slice(0, 12)
const toPos = (text: string, index: number) => text.slice(0, index).split("\n").length
const isTest = (file: string) => /\.test\.tsx?$|\.spec\.tsx?$|\.fixture\.tsx?$|\/test[-/]/.test(file)
const lineIsCode = (line: string) => !/^\s*(\/\/|\/\*|\*)/.test(line)
const hasExt =
  (...exts: string[]) =>
  (file: string) =>
    new RegExp(`\\.(${exts.join("|")})$`).test(file)
const except =
  (...files: string[]) =>
  (file: string) =>
    !files.includes(file)

/** Every line that matches, as long as it is not a comment. The whole trimmed line is the key. */
const lines =
  (pattern: RegExp): Rule["scan"] =>
  (text) =>
    text.split("\n").flatMap((line, index) => (pattern.test(line) && lineIsCode(line) ? [{ line: index + 1, key: hash(line.trim()) }] : []))

const FAMILY_NAME = /\b(Inter|OpenMono|Menlo|Consolas|Monaco|"Courier New"|system-ui|ui-monospace|ui-sans-serif)\b/i
// GLOSSARY.md lists a name and the words not to use for it. Only terms that are never right in copy are listed
// here: "judge", "preset" or "客户端" also occur in another sense, and those take a reader. The old product
// name (`OPT Harness` / `OPT-Harness` / `OPT HARNESS`) is retired: copy says `One Person Teams`.
const AVOIDED_TERM = /OPT[- ]?[Hh]arness|OPT HARNESS|one-person-teams|\bBFF\b|自托管|单机模式|本地部署|\bdaemon\b|Agent 预设|任务目标|续跑|反向代理|插件前端/
const IMPURE =
  /\bawait\b|\bsetTimeout\b|\bsetInterval\b|\brequestAnimationFrame\b|\bqueueMicrotask\b|\bDate\.now\b|\bperformance\.now\b|\bfetch\s*\(|\bcreateSignal\b|\bcreateStore\b|\bcreateMemo\b|\bcreateEffect\b|\bsetStore\b|\bMath\.random\b|new Promise\b/g

const rules: Rule[] = [
  {
    id: "font-family-literal",
    message:
      "A literal font family ignores the font the user chose. Use var(--font-family-sans), var(--font-family-mono) or their aliases.",
    files: (file) => hasExt("css", "tsx", "ts")(file) && except(FONT_SOURCE)(file),
    scan: (text) => {
      // `var(--font-family-sans, "Inter")` follows the user's setting; the literal is only its fallback.
      const withoutVariables = (value: string) => value.replace(/var\((?:[^()]|\([^()]*\))*\)/g, "")
      const hits: Hit[] = []
      const add = (token: string | undefined, at: number | undefined, whole: string) => {
        if (token && FAMILY_NAME.test(withoutVariables(token))) hits.push({ line: toPos(text, at!), key: hash(whole.trim()) })
      }
      for (const match of text.matchAll(/font-family\s*:\s*([^;}]+)/g)) add(match[1], match.index, match[0])
      for (const match of text.matchAll(/fontFamily\s*:\s*(["'`])([^"'`]+)\1/g)) add(match[2], match.index, match[0])
      for (const match of text.matchAll(/\bfont-\[([^\]\s]+)\]/g)) if (!match[1]!.includes("var(")) add(match[1], match.index, match[0])
      return hits
    },
  },
  {
    id: "font-face-location",
    message: `${FONT_SOURCE} is the only place the app declares font faces.`,
    files: (file) => hasExt("css", "tsx", "ts")(file) && except(FONT_SOURCE)(file),
    scan: lines(/@font-face/),
  },
  {
    id: "line-height-solid",
    message:
      "A solid or 13px line box clips Inter descenders in truncating containers. Use --line-height-compact (16px) for 13px text and --line-height-base (20px) for body text.",
    files: hasExt("css", "tsx", "ts"),
    scan: lines(/\bleading-none\b|line-height\s*:\s*1\s*[;}"']|leading-\[(1|13px)\]|line-height\s*:\s*13px\b/),
  },
  {
    id: "scrollbar-native",
    message:
      "scrollbar-width other than none and scrollbar-color make Chromium drop the shared scrollbar style. Hide a bar with no-scrollbar or scrollbar-width: none.",
    files: (file) => hasExt("css")(file) && except(SCROLLBAR_SOURCE)(file),
    scan: lines(/scrollbar-width\s*:\s*(thin|auto)\b|scrollbar-color\s*:/),
  },
  {
    id: "has-style-attribute",
    message:
      "Selecting on style inside :has() restyles the ancestors of every element whose inline style changes. Set a data- attribute instead.",
    files: hasExt("css", "tsx", "ts"),
    scan: lines(/:has\([^)]*\[\s*style/),
  },
  {
    id: "jsx-literal-copy",
    message:
      "User-visible copy goes through i18n: add the key to the package's en.ts and render it with t(...). Wrap text that is deliberately not copy, such as a command, in {\"...\"}.",
    files: (file) => hasExt("tsx")(file) && !/\.lab\.|\/lab\//.test(file),
    scan: (text) => {
      const { literals, stoppedAt } = jsxScan(text)
      // Fail closed: a file the scanner could not read to the end is an error, never a silent pass.
      if (stoppedAt < text.length) throw new Error(`line ${toPos(text, stoppedAt)}: the JSX scanner stopped here, so the rest of the file is unchecked`)
      return literals.map((literal) => ({
        line: toPos(text, literal.start),
        key: hash(`${literal.attribute ?? "text"}:${literal.value.trim()}`),
      }))
    },
  },
  {
    id: "glossary-term",
    message: "GLOSSARY.md names this concept differently. Use its canonical name and none of its Avoid list.",
    files: (file) => /\/i18n\/[^/]+\.ts$/.test(file),
    scan: lines(AVOIDED_TERM),
  },
  {
    id: "transition-impure",
    message:
      "transition must stay pure: no I/O, timers, signals, awaits or clocks. The driver at the edge does that work and reports back as an event.",
    files: (file) => file.endsWith("-machine.ts"),
    scan: (text) =>
      transitionBodies(text).flatMap((fn) => {
        const impure = fn.body.match(IMPURE)
        return impure ? [{ line: toPos(text, fn.start), key: hash(`${fn.name}:${[...new Set(impure)].sort().join(",")}`) }] : []
      }),
  },
]

/** Visits each character of `text` from `from` on that is code, so not whitespace, a comment or a string.
 *  A visitor returns the index to continue from, or false to stop. Returns the index it stopped at. */
function code(text: string, from: number, visit: (index: number, char: string) => number | false | void): number {
  let prev = ""
  let i = from
  while (i < text.length) {
    const char = text[i]!
    const next = text[i + 1] ?? ""
    if (char === "/" && (next === "/" || next === "*")) {
      const end = next === "/" ? text.indexOf("\n", i) : text.indexOf("*/", i + 2)
      if (end < 0) return text.length
      i = next === "/" ? end : end + 2
    } else if (char === '"' || char === "'" || char === "`") {
      const end = stringEnd(text, i)
      if (end < 0) return text.length
      prev = char
      i = end + 1
    } else {
      // A slash opens a regex literal after an operator or an opening bracket; `/>` and `</` belong to JSX.
      if (char === "/" && (prev === "" || /[,(=:[!&|?{;]/.test(prev))) {
        const end = regexEnd(text, i)
        if (end >= 0) {
          prev = "/"
          i = end + 1
          continue
        }
      }
      if (/\S/.test(char)) {
        const jump = visit(i, char)
        if (jump === false) return i
        prev = jump === undefined ? char : (text[jump - 1] ?? "")
        i = jump === undefined ? i + 1 : jump
      } else i++
    }
  }
  return text.length
}

/** The index of the quote that closes the string opened at `start`, or -1. */
function stringEnd(text: string, start: number): number {
  const quote = text[start]!
  for (let i = start + 1; i < text.length; i++) {
    const char = text[i]!
    if (char === "\\") i++
    else if (char === quote) return i
    else if (quote === "`" && char === "$" && text[i + 1] === "{") {
      const end = pairEnd(text, i + 1, "{", "}")
      if (end < 0) return -1
      i = end
    }
  }
  return -1
}

/** The index of the regex literal's closing slash, or -1 when `start` opens a division that runs to a line break. */
function regexEnd(text: string, start: number): number {
  let cls = false
  for (let i = start + 1; i < text.length; i++) {
    const char = text[i]!
    if (char === "\\") i++
    else if (char === "\n") return -1
    else if (char === "[") cls = true
    else if (char === "]") cls = false
    else if (char === "/" && !cls) return i
  }
  return -1
}

/** The index of the `close` that matches the `open` at `start`, or -1. */
function pairEnd(text: string, start: number, open: string, close: string): number {
  if (text[start] !== open) return -1
  let depth = 0
  let end = -1
  code(text, start, (index, char) => {
    if (char === open) depth++
    else if (char === close && --depth === 0) {
      end = index
      return false
    }
  })
  return end
}

/** Every exported `transition…` function in a machine module, with the code of its body. A driver that
 *  waits on timers lives in the same module, so the scan must stop where the transition ends. */
function transitionBodies(text: string): { name: string; start: number; body: string }[] {
  const found: { name: string; start: number; body: string }[] = []
  const signature = /export\s+(?:function|const)\s+((?:is|can|should)?[Tt]ransition\w*)(?:<[^>()]*?>)?\s*(?:=\s*)?\(/g
  for (const match of text.matchAll(signature)) {
    const params = pairEnd(text, match.index! + match[0].length - 1, "(", ")")
    if (params < 0) continue
    // From `)` to the body: past a return type, past `=>`. `first` marks the token after `=>`.
    let arrow = false
    let first = false
    let body: { start: number; end: number } | undefined
    let tail: { start: number; end: number } | undefined
    let previous = params
    code(text, params + 1, (index, char) => {
      // An arrow's expression body ends at the next declaration, with or without a semicolon.
      if (arrow && /\n\s*(?:export|function|const|let|var|return)\b/.test(text.slice(previous + 1, index))) return false
      previous = index
      if (arrow && tail) tail.end = index
      if (char === "=" && text[index + 1] === ">") {
        arrow = first = true
        tail = { start: index + 1, end: index }
        return index + 1
      }
      const pair =
        char === "(" || char === "[" || char === "<"
          ? pairEnd(text, index, char, char === "(" ? ")" : char === "[" ? "]" : ">")
          : char === "{"
            ? pairEnd(text, index, "{", "}")
            : index
      if (pair < 0) return false
      if (char === "(" && first) body = { start: index, end: pair }
      // Before `=>`, a brace is the return type's object literal or the body of a function declaration.
      else if (char === "{" && (arrow || blockOpensBody(text, index, pair))) body = { start: index, end: pair }
      if (body) return false
      first = false
      if (char === "{" || char === "(" || char === "[" || char === "<") {
        previous = pair
        if (tail) tail.end = pair
        return pair + 1
      }
      return char === ";" || char === "}" || char === "=" ? false : undefined
    })
    body ??= arrow && tail && tail.end > tail.start ? tail : undefined
    if (!body) continue
    // Only code, with its spacing: a comment may well say that something has to await a fresh check.
    const spaced = new Array(body.end - body.start + 1).fill(" ")
    code(text, body.start, (index, char) => {
      if (index > body.end) return false
      spaced[index - body.start] = char
    })
    found.push({ name: match[1]!, start: match.index!, body: spaced.join("") })
  }
  return found
}

/** True when the brace pair is a function body rather than an object type used as the return type. */
function blockOpensBody(text: string, start: number, end: number): boolean {
  const inner = text.slice(start + 1, end).trim()
  return !/^(readonly\s*)?\w+\??\s*[:,]/.test(inner) || /\breturn\b|\bcase\b/.test(inner)
}

const COPY_ATTRIBUTES = new Set([
  "title",
  "placeholder",
  "aria-label",
  "aria-description",
  "aria-placeholder",
  "alt",
  "label",
  "description",
  "tooltip",
])

type JsxLiteral = { start: number; value: string; attribute?: string }
type JsxScan = { literals: JsxLiteral[]; stoppedAt: number }

/** Literal copy in JSX: text children with a letter in them, and string values of copy attributes.
 *  Expression children, entities and punctuation are not copy. `stoppedAt` is where the scan ended: short of
 *  the end of the text, the file was not read to the end and the caller must not trust the result. */
function jsxScan(text: string): JsxScan {
  const literals: JsxLiteral[] = []
  let unread = text.length
  // Scans code between `from` and `to`; JSX met in it is read by `element`.
  const walk = (from: number, to: number) => {
    const stopped = code(text, from, (index, char) => {
      if (index >= to) return false
      if (char === "<" && tagAt(index)) return element(index, to)
      return undefined
    })
    if (stopped < to && stopped < unread) unread = stopped
  }
  // `<` that opens a tag rather than a comparison or a generic.
  const tagAt = (index: number) =>
    /[A-Za-z/>]/.test(text[index + 1] ?? "") && !/[A-Za-z0-9_$)\]}>]/.test(text[index - 1] ?? "")

  const element = (open: number, to: number): number | false | undefined => {
    const name = /^<([A-Za-z][\w.:-]*)/.exec(text.slice(open, open + 80))?.[1]
    let attrsFrom = open + 1 + (name?.length ?? 0)
    // Type arguments (`<Select<string | null>`) come before the attributes; `=>` inside them is not a closing bracket.
    if (name && text[attrsFrom] === "<") {
      let depth = 0
      let end = -1
      code(text, attrsFrom, (index, char) => {
        if (char === "<") depth++
        else if (char === ">" && text[index - 1] !== "=" && --depth === 0) {
          end = index
          return false
        }
      })
      if (end < 0) return false
      attrsFrom = end + 1
    }
    let depth = 0
    let close = -1
    code(text, attrsFrom, (index, char) => {
      if (index >= to) return false
      if (char === "{") depth++
      else if (char === "}") depth--
      else if (char === ">" && depth === 0) {
        close = index
        return false
      }
    })
    if (close < 0) return false
    if (!isElement(text, attrsFrom, close)) return undefined
    let last = close - 1
    while (/\s/.test(text[last] ?? "")) last--
    const selfClosing = name !== undefined && text[last] === "/"
    attributes(attrsFrom, selfClosing ? last : close)
    if (selfClosing) return close + 1
    return children(close + 1, to, name ?? "")
  }

  const children = (from: number, to: number, name: string): number | false => {
    let i = from
    while (i < to) {
      const char = text[i]!
      if (char === "{") {
        const end = pairEnd(text, i, "{", "}")
        if (end < 0) return false
        walk(i + 1, end)
        i = end + 1
      } else if (char === "<") {
        const closing = /^<\s*\/\s*(?:[\w.:-]+\s*)?>/.exec(text.slice(i, i + 80))
        if (closing) return i + closing[0].length
        const end = element(i, to)
        if (end === false || end === undefined || end <= i) return false
        i = end
      } else {
        const end = indexAfter(text, i, to, /[<{]/)
        const value = text.slice(i, end).replace(/&#?[a-z0-9]+;/gi, "")
        if (/\p{L}/u.test(value)) literals.push({ start: i, value })
        i = end
      }
    }
    return name ? false : to
  }

  const attributes = (from: number, to: number) => {
    let name = ""
    code(text, from, (index, char) => {
      if (index >= to) return false
      if (char === "{") {
        const end = pairEnd(text, index, "{", "}")
        return end < 0 ? false : end + 1
      }
      if (/[\w:-]/.test(char)) {
        name += char
        return
      }
      if (char !== "=") {
        name = ""
        return
      }
      let quote = index + 1
      while (/\s/.test(text[quote] ?? "")) quote++
      if (!/["']/.test(text[quote] ?? "")) return
      const end = stringEnd(text, quote)
      if (end < 0) return false
      const value = text.slice(quote + 1, end)
      if (COPY_ATTRIBUTES.has(name) && /\p{L}/u.test(value)) literals.push({ start: quote, value, attribute: name })
      name = ""
      return end + 1
    })
  }

  walk(0, text.length)
  return { literals, stoppedAt: unread }
}

const indexAfter = (text: string, from: number, to: number, stop: RegExp) => {
  let i = from
  while (i < to && !stop.test(text[i]!)) i++
  return i
}

/** Whether `<Name` at `attrsFrom - name.length` is a JSX tag rather than a generic or a comparison. Attributes
 *  follow the name after whitespace and are names, `=` and `{…}` groups; a generic lists `extends`, commas or types. */
function isElement(text: string, attrsFrom: number, close: number): boolean {
  if (text[close + 1] === "(") return false
  const first = text.slice(attrsFrom, attrsFrom + 12)
  if (/^\s*(extends|in|out|keyof)\b/.test(first)) return false
  let ok = text.slice(attrsFrom, close).trim() === ""
  code(text, attrsFrom, (index, char) => {
    if (index >= close) return false
    if (char === "{") {
      const end = pairEnd(text, index, "{", "}")
      return end < 0 ? false : end + 1
    }
    if (!/[\w\s.:/-]/.test(char) && char !== "=") {
      ok = false
      return false
    }
    ok = true
  })
  return ok
}

type Baseline = Record<string, Record<string, number>>
type Finding = Hit & { rule: string; file: string; message?: string }

function scanTree(): { files: number; findings: Finding[] } {
  const findings: Finding[] = []
  let count = 0
  for (const dir of PACKAGES) {
    const cwd = join(root, dir)
    for (const entry of new Bun.Glob("**/*.{css,tsx,ts}").scanSync({ cwd, onlyFiles: true })) {
      const file = `${dir}/${entry.replaceAll("\\", "/")}`
      if (isTest(file)) continue
      count++
      const text = readFileSync(join(cwd, entry), "utf8")
      for (const rule of rules) {
        if (!rule.files(file)) continue
        try {
          findings.push(...rule.scan(text).map((hit) => ({ rule: rule.id, file, ...hit })))
        } catch (error) {
          // A rule that cannot read a file fails the run instead of passing it.
          findings.push({ rule: `${rule.id} (scanner)`, file, line: 0, key: "unread", message: (error as Error).message })
        }
      }
    }
  }
  return { files: count, findings }
}

if (import.meta.main) {
  const { files, findings } = scanTree()
  const unread = findings.filter((hit) => hit.message)
  const violations = findings.filter((hit) => !hit.message)
  for (const hit of unread) console.error(`${hit.file}: ${hit.message}`)

  if (process.argv.includes("--update-baseline")) {
    const baseline: Baseline = {}
    for (const hit of violations) {
      baseline[hit.rule] ??= {}
      const key = `${hit.file}:${hit.key}`
      baseline[hit.rule]![key] = (baseline[hit.rule]![key] ?? 0) + 1
    }
    writeFileSync(baselinePath, JSON.stringify(baseline, null, 2) + "\n")
    console.log(`baseline: ${violations.length} existing violations in ${Object.keys(baseline).length} rules; ${unread.length} unread files (never baselined)`)
    process.exit(unread.length > 0 ? 1 : 0)
  }

  const left = structuredClone(JSON.parse(readFileSync(baselinePath, "utf8")) as Baseline)
  const fresh = violations.filter((hit) => {
    const key = `${hit.file}:${hit.key}`
    const count = left[hit.rule]?.[key]
    if (count === undefined) return true
    if (count > 1) left[hit.rule]![key] = count - 1
    else delete left[hit.rule]![key]
    return false
  })
  const stale = Object.entries(left).flatMap(([rule, entries]) => Object.keys(entries).map((key) => `${rule}: ${key}`))
  const message = new Map(rules.map((rule) => [rule.id, rule.message]))
  for (const hit of fresh) console.error(`${hit.file}:${hit.line}: ${hit.rule}: ${message.get(hit.rule)}`)
  for (const entry of stale) console.error(`scripts/lint-baseline.json: stale entry ${entry}: the violation is gone, remove the entry`)
  console.log(
    `lint-styles: ${files} files, ${fresh.length} new violations, ${stale.length} stale baseline entries, ${violations.length - fresh.length} baselined, ${unread.length} unread`,
  )
  process.exit(fresh.length + stale.length + unread.length > 0 ? 1 : 0)
}

export { rules, code, jsxScan, transitionBodies, isTest }
